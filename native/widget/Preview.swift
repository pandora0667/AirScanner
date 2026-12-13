// Renders the widget's views to PNG files, so its appearance can be checked without
// adding it to the desktop:  npm run widget:preview
//
// Compiled together with WidgetViews.swift only. It stands in for the system by adding
// the content margin, the background, the rounded mask and a backdrop. Those values are
// approximations of the real widget chrome; the content inside them is the real code.

import AppKit
import ImageIO
import SwiftUI
import UniformTypeIdentifiers

// Approximations of the system's widget chrome.
private let frameMargin: CGFloat = 16
private let frameRadius: CGFloat = 22

struct WidgetFrame<Content: View>: View {
    var layout: WidgetLayout
    var colorScheme: ColorScheme
    @ViewBuilder var content: Content

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: frameRadius, style: .continuous)
        content
            .padding(frameMargin)
            .frame(width: layout.size.width, height: layout.size.height)
            .background(WidgetBackgroundView())
            .clipShape(shape)
            .overlay(shape.strokeBorder(Color.primary.opacity(colorScheme == .dark ? 0.14 : 0.06), lineWidth: 0.5))
            .compositingGroup()
            .shadow(color: .black.opacity(colorScheme == .dark ? 0.45 : 0.18), radius: 10, x: 0, y: 4)
            .padding(20)
            .background(colorScheme == .dark ? Color(red: 0.23, green: 0.24, blue: 0.27) : Color(red: 0.80, green: 0.82, blue: 0.86))
            .environment(\.colorScheme, colorScheme)
    }
}

/// A fixed time of day, so the sheets do not change from run to run.
private let previewTime = Calendar.current.date(from: DateComponents(year: 2026, month: 1, day: 5, hour: 9, minute: 41))

/// The states worth looking at, including the ones where data is missing.
func previewStates(_ language: WidgetLanguage) -> [(name: String, state: WidgetState)] {
    [
        ("strong", WidgetState(connected: true, name: "Home Wi-Fi", rssi: -48, channel: 5, band: "6", linkRateMbps: 2401, nearby: 27, issues: 0, readAt: previewTime, language: language)),
        ("weak-with-issues", WidgetState(connected: true, name: "CoffeeShop_Guest_Network_2.4G", rssi: -79, channel: 11, band: "2.4", linkRateMbps: 72, nearby: 41, issues: 2, readAt: previewTime, language: language)),
        // Scripts that draw marks above and below the line: nothing of the name may be cut.
        ("tall-script", WidgetState(connected: true, name: "\u{0E17}\u{0E35}\u{0E48}\u{0E19}\u{0E35}\u{0E48} \u{1000}\u{103C}\u{102D}\u{102F}", rssi: -61, channel: 44, band: "5", linkRateMbps: 650, nearby: 8, issues: 0, readAt: previewTime, language: language)),
        // AirScanner is running but has not scanned since joining: a name, no counts yet.
        ("before-scan", WidgetState(connected: true, name: "Home Wi-Fi", rssi: -63, channel: 149, band: "5", linkRateMbps: 866, readAt: previewTime, language: language)),
        // AirScanner not running: radio values only, no name and no counts.
        ("radio-only", WidgetState(connected: true, rssi: -57, channel: 36, band: "5", linkRateMbps: 1200, readAt: previewTime, language: language)),
        ("disconnected", WidgetState(connected: false, nearby: 14, readAt: previewTime, language: language)),
        // Neither the radio nor AirScanner could be asked.
        ("unavailable", WidgetState(connected: false, unavailable: true, readAt: previewTime, language: language)),
        // What the gallery shows, and (redacted) what the system shows before the first reading.
        ("sample", WidgetState.sample(language)),
    ]
}

func writePNG(_ image: CGImage, to url: URL) throws {
    guard let destination = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil) else {
        throw CocoaError(.fileWriteUnknown)
    }
    CGImageDestinationAddImage(destination, image, nil)
    guard CGImageDestinationFinalize(destination) else { throw CocoaError(.fileWriteUnknown) }
}

@main
enum Preview {
    @MainActor
    static func main() throws {
        let arguments = CommandLine.arguments.dropFirst()
        let directory = URL(fileURLWithPath: arguments.first ?? "widget-preview", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)

        for language in [WidgetLanguage.ko, .en] {
            for (name, state) in previewStates(language) {
                // One sheet per state: small and medium, light above dark.
                let sheet = VStack(spacing: 0) {
                    ForEach([ColorScheme.light, .dark], id: \.self) { scheme in
                        HStack(spacing: 0) {
                            ForEach(WidgetLayout.allCases, id: \.self) { layout in
                                WidgetFrame(layout: layout, colorScheme: scheme) {
                                    WidgetContentView(state: state, layout: layout)
                                }
                                if name == "sample" {
                                    WidgetFrame(layout: layout, colorScheme: scheme) {
                                        WidgetContentView(state: state, layout: layout).redacted(reason: .placeholder)
                                    }
                                }
                            }
                        }
                    }
                }
                let renderer = ImageRenderer(content: sheet)
                renderer.scale = 2
                renderer.isOpaque = true
                guard let image = renderer.cgImage else {
                    FileHandle.standardError.write(Data("could not render \(name)\n".utf8))
                    exit(1)
                }
                let file = directory.appendingPathComponent("\(language.rawValue)-\(name).png")
                try writePNG(image, to: file)
                print("wrote \(file.path)")
            }
        }
    }
}
