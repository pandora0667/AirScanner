// The widget's model and views.
//
// This file is compiled into two programs: the WidgetKit extension (AirScannerWidget.swift)
// and the preview renderer (Preview.swift), which draws the same views to PNG files so the
// widget can be checked without adding it to the desktop. To stay shareable it imports
// SwiftUI only: no WidgetKit, no outer padding and no background. The system supplies the
// margins and the container background in a real widget; the preview adds stand-ins.

import SwiftUI

// MARK: - Model

enum WidgetLanguage: String {
    case en, ko

    /// The language of the first system preference this widget has strings for.
    static var system: WidgetLanguage {
        for identifier in Locale.preferredLanguages {
            // By language code, not by prefix: "kok" (Konkani) is not Korean.
            if let language = Locale(identifier: identifier).language.languageCode?.identifier.lowercased(),
               let match = WidgetLanguage(rawValue: language) {
                return match
            }
        }
        return .en
    }
}

/// Everything the widget shows, as a plain value.
struct WidgetState: Equatable {
    var connected: Bool
    /// Nothing is known about the link: the radio could not be read and AirScanner has
    /// not reported recently. Not the same as being disconnected.
    var unavailable: Bool = false
    /// The network's name. Nil when it is not known, because AirScanner has not reported
    /// recently (the widget itself may not read names).
    var name: String?
    /// Received signal strength in dBm.
    var rssi: Int?
    var channel: Int?
    /// "2.4", "5" or "6" (GHz).
    var band: String?
    var linkRateMbps: Double?
    /// Networks in range and unresolved security issues from AirScanner's last scan.
    /// Nil when AirScanner has not reported recently.
    var nearby: Int?
    var issues: Int?
    /// When these values were read. A widget is redrawn when the system chooses, so the
    /// time is shown with them.
    var readAt: Date?
    var language: WidgetLanguage = .system

    static func sample(_ language: WidgetLanguage) -> WidgetState {
        WidgetState(connected: true, name: "Home Wi-Fi", rssi: -52, channel: 36, band: "5", linkRateMbps: 866, nearby: 12, issues: 0, language: language)
    }
}

/// The same five steps, thresholds and words the app uses.
enum SignalQuality {
    case none, poor, weak, fair, good, excellent

    init(rssi: Int?) {
        guard let rssi else { self = .none; return }
        switch rssi {
        case (-50)...: self = .excellent
        case (-60)...: self = .good
        case (-70)...: self = .fair
        case (-80)...: self = .weak
        default: self = .poor
        }
    }

    /// Status colour. It only ever fills a mark (bars, dot) beside a word: never the text.
    var tint: Color {
        switch self {
        case .none: return .secondary
        case .poor: return Color(red: 0.86, green: 0.24, blue: 0.24)
        case .weak: return Color(red: 0.95, green: 0.54, blue: 0.35)
        case .fair: return Color(red: 0.98, green: 0.70, blue: 0.08)
        case .good, .excellent: return Color(red: 0.04, green: 0.67, blue: 0.14)
        }
    }
}

/// Lit bars out of four, matching the app's signal glyph.
func signalBars(rssi: Int?) -> Int {
    guard let rssi else { return 0 }
    if rssi >= -55 { return 4 }
    if rssi >= -67 { return 3 }
    if rssi >= -78 { return 2 }
    if rssi >= -88 { return 1 }
    return 0
}

// MARK: - Strings

struct WidgetStrings {
    var notConnected: String
    var connected: String
    var unavailable: String
    var channel: String
    var band: String
    var linkRate: String
    var nearby: String
    var noIssues: String
    var issues: (Int) -> String
    var openApp: String
    var noNetwork: String
    /// Spoken in place of a missing value.
    var notAvailable: String
    var quality: (SignalQuality) -> String

    static func of(_ language: WidgetLanguage) -> WidgetStrings {
        switch language {
        case .ko:
            return WidgetStrings(
                notConnected: "연결 안 됨",
                connected: "연결됨",
                unavailable: "Wi-Fi 상태 확인 불가",
                channel: "채널",
                band: "대역",
                linkRate: "링크 속도",
                nearby: "주변",
                noIssues: "보안 문제 없음",
                issues: { "보안 문제 \($0)건" },
                openApp: "AirScanner에서 확인",
                noNetwork: "확인할 네트워크 없음",
                notAvailable: "정보 없음",
                quality: { quality in
                    switch quality {
                    case .none: return "신호 없음"
                    case .poor: return "나쁨"
                    case .weak: return "약함"
                    case .fair: return "보통"
                    case .good: return "좋음"
                    case .excellent: return "매우 좋음"
                    }
                })
        case .en:
            return WidgetStrings(
                notConnected: "Not connected",
                connected: "Connected",
                unavailable: "Wi-Fi status unavailable",
                channel: "Channel",
                band: "Band",
                linkRate: "Link rate",
                nearby: "Nearby",
                noIssues: "No security issues",
                issues: { $0 == 1 ? "1 security issue" : "\($0) security issues" },
                openApp: "Open AirScanner",
                noNetwork: "No network to check",
                notAvailable: "Not available",
                quality: { quality in
                    switch quality {
                    case .none: return "No signal"
                    case .poor: return "Poor"
                    case .weak: return "Weak"
                    case .fair: return "Fair"
                    case .good: return "Good"
                    case .excellent: return "Excellent"
                    }
                })
        }
    }
}

extension WidgetState {
    var strings: WidgetStrings { .of(language) }
    var quality: SignalQuality { connected ? SignalQuality(rssi: rssi) : .none }

    var displayName: String {
        if unavailable { return strings.unavailable }
        guard connected else { return strings.notConnected }
        return name ?? strings.connected
    }

    var symbol: String {
        if unavailable { return "wifi.exclamationmark" }
        return connected ? "wifi" : "wifi.slash"
    }

    /// The system's region and clock settings with the widget's language, so the time
    /// reads in the same language as the words around it.
    var locale: Locale {
        var components = Locale.Components(locale: .current)
        components.languageComponents.languageCode = Locale.LanguageCode(language.rawValue)
        return Locale(components: components)
    }

    /// The time of the reading, written out here rather than left to the widget host,
    /// which would format it in the system's language.
    var readAtText: String? {
        readAt?.formatted(Date.FormatStyle(date: .omitted, time: .shortened).locale(locale))
    }

    var channelText: String { connected ? channel.map { "\($0)" } ?? "–" : "–" }
    var bandText: String { connected ? band.map { "\($0) GHz" } ?? "–" : "–" }
    var nearbyText: String { nearby.map { "\($0)" } ?? "–" }

    var linkRateText: String {
        guard connected, let rate = linkRateMbps else { return "–" }
        // 999.5 and up would round to "1000 Mbps".
        return rate >= 999.5 ? String(format: "%.1f Gbps", rate / 1000) : String(format: "%.0f Mbps", rate)
    }
}

// MARK: - Pieces

/// Which layout to draw. The extension maps the widget family onto this.
enum WidgetLayout: String, CaseIterable {
    case small, medium

    /// Sizes of the macOS small and medium widgets, in points.
    var size: CGSize {
        switch self {
        case .small: return CGSize(width: 170, height: 170)
        case .medium: return CGSize(width: 364, height: 170)
        }
    }
}

/// Four ascending bars; the first `level` are lit.
struct SignalBarsView: View {
    var level: Int
    var tint: Color

    var body: some View {
        GeometryReader { proxy in
            let count = 4
            let spacing = proxy.size.width * 0.09
            let barWidth = (proxy.size.width - spacing * CGFloat(count - 1)) / CGFloat(count)
            HStack(alignment: .bottom, spacing: spacing) {
                ForEach(0..<count, id: \.self) { index in
                    RoundedRectangle(cornerRadius: barWidth * 0.3, style: .continuous)
                        .fill(index < level ? AnyShapeStyle(tint) : AnyShapeStyle(Color.primary.opacity(0.16)))
                        .frame(width: barWidth, height: proxy.size.height * CGFloat(index + 1) / CGFloat(count))
                }
            }
            .frame(width: proxy.size.width, height: proxy.size.height, alignment: .bottom)
        }
        .accessibilityHidden(true)
    }
}

/// Header, network name and signal read-out: the whole small widget, and the left part
/// of the medium one.
struct SignalSummaryView: View {
    @Environment(\.redactionReasons) private var redactionReasons
    var state: WidgetState
    /// Whether to say where to look when nothing is known. The medium widget says it in
    /// its security line instead.
    var showsHint = true

    /// While the system shows the placeholder there is no reading, so nothing is lit.
    private var placeholder: Bool { redactionReasons.contains(.placeholder) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 4) {
                Image(systemName: state.symbol)
                Text("Wi-Fi")
                Spacer(minLength: 4)
                if let time = state.readAtText {
                    Text(verbatim: time)
                        .fontWeight(.regular)
                        .monospacedDigit()
                }
            }
            .font(.system(size: 11, weight: .semibold))
            .foregroundStyle(.secondary)
            .lineLimit(1)

            Text(state.displayName)
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(.primary)
                .lineLimit(2)
                .truncationMode(.middle)
                .minimumScaleFactor(0.85)
                // A name can stack accents far above its line; they stop short of the
                // header. The margin keeps tone marks and below-base letters (Thai,
                // Burmese, Devanagari, Khmer with two subscripts), which are drawn
                // outside the text's own box. Below the name there is room to spare.
                .padding(EdgeInsets(top: 4, leading: 4, bottom: 12, trailing: 4))
                .clipped()
                .padding(EdgeInsets(top: -4, leading: -4, bottom: -12, trailing: -4))
                .padding(.top, 4)

            Spacer(minLength: 4)

            HStack(alignment: .bottom, spacing: 0) {
                VStack(alignment: .leading, spacing: 1) {
                    // No reading to show when there is no link: the status line says so.
                    if state.connected, let rssi = state.rssi {
                        HStack(alignment: .firstTextBaseline, spacing: 3) {
                            Text(verbatim: "\(rssi)")
                                .font(.system(size: 30, weight: .bold, design: .rounded))
                                .foregroundStyle(.primary)
                            Text("dBm")
                                .font(.system(size: 11, weight: .medium))
                                .foregroundStyle(.secondary)
                        }
                    }
                    if state.unavailable {
                        // Nothing was read, so there is no signal to describe.
                        if showsHint {
                            Text(state.strings.openApp)
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(.secondary)
                        }
                    } else {
                        // A status dot carries the colour; the word stays in text ink.
                        HStack(spacing: 4) {
                            Circle()
                                .fill(placeholder ? Color.secondary : state.quality.tint)
                                .frame(width: 7, height: 7)
                            Text(state.strings.quality(state.quality))
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(.secondary)
                        }
                    }
                }
                .lineLimit(1)
                .fixedSize()
                Spacer(minLength: 6)
                // Unlit bars would read as "no signal", which is not what is known.
                if !state.unavailable {
                    SignalBarsView(level: state.connected && !placeholder ? signalBars(rssi: state.rssi) : 0, tint: state.quality.tint)
                        .frame(width: 38, height: 34)
                        .padding(.bottom, 3)
                }
            }
        }
        .accessibilityElement(children: .combine)
    }
}

struct MetricView: View {
    var title: String
    var value: String
    var symbol: String
    /// Read out when there is no value; the dash on screen means nothing spoken.
    var missing: String

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            HStack(spacing: 3) {
                Image(systemName: symbol)
                Text(title)
            }
            .font(.system(size: 10, weight: .semibold))
            .foregroundStyle(.secondary)
            Text(value)
                .font(.system(size: 15, weight: .semibold, design: .rounded))
                .monospacedDigit()
                .foregroundStyle(.primary)
        }
        .lineLimit(1)
        .minimumScaleFactor(0.8)
        .frame(maxWidth: .infinity, alignment: .leading)
        // One element per metric, so a value is never read apart from its title.
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(title)
        .accessibilityValue(value == "–" ? missing : value)
    }
}

/// One line about security: the count from AirScanner's analysis, or why there is none.
struct SecurityLineView: View {
    @Environment(\.redactionReasons) private var redactionReasons
    var state: WidgetState

    private var content: (symbol: String, tint: Color, text: String, muted: Bool) {
        if redactionReasons.contains(.placeholder) || state.unavailable {
            return ("arrow.up.forward.app", .secondary, state.strings.openApp, true)
        }
        guard state.connected else { return ("shield.slash", .secondary, state.strings.noNetwork, true) }
        guard let issues = state.issues else { return ("arrow.up.forward.app", .secondary, state.strings.openApp, true) }
        if issues > 0 {
            return ("exclamationmark.shield.fill", Color(red: 0.95, green: 0.54, blue: 0.35), state.strings.issues(issues), false)
        }
        return ("checkmark.shield.fill", Color(red: 0.04, green: 0.67, blue: 0.14), state.strings.noIssues, false)
    }

    var body: some View {
        let content = content
        HStack(spacing: 5) {
            Image(systemName: content.symbol)
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(content.tint)
                .accessibilityHidden(true)
            Text(content.text)
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(content.muted ? .secondary : .primary)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 5)
        .background(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .fill(content.muted ? Color.primary.opacity(0.07) : content.tint.opacity(0.14))
        )
    }
}

// MARK: - Layouts

struct MediumWidgetView: View {
    var state: WidgetState

    var body: some View {
        HStack(alignment: .top, spacing: 14) {
            SignalSummaryView(state: state, showsHint: false)
                .frame(width: 138)

            Rectangle()
                .fill(Color.primary.opacity(0.1))
                .frame(width: 1)

            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .top, spacing: 8) {
                    MetricView(title: state.strings.channel, value: state.channelText, symbol: "dot.radiowaves.left.and.right", missing: state.strings.notAvailable)
                    MetricView(title: state.strings.band, value: state.bandText, symbol: "waveform", missing: state.strings.notAvailable)
                }
                Spacer(minLength: 4)
                HStack(alignment: .top, spacing: 8) {
                    MetricView(title: state.strings.linkRate, value: state.linkRateText, symbol: "speedometer", missing: state.strings.notAvailable)
                    MetricView(title: state.strings.nearby, value: state.nearbyText, symbol: "antenna.radiowaves.left.and.right", missing: state.strings.notAvailable)
                }
                Spacer(minLength: 6)
                SecurityLineView(state: state)
            }
        }
    }
}

/// Entry point for both programs: content only, filling the space it is given.
struct WidgetContentView: View {
    var state: WidgetState
    var layout: WidgetLayout

    var body: some View {
        Group {
            switch layout {
            case .small: SignalSummaryView(state: state)
            case .medium: MediumWidgetView(state: state)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

/// The widget's backdrop. The extension hands it to the system as the container
/// background; the preview draws it directly.
struct WidgetBackgroundView: View {
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        LinearGradient(
            colors: colorScheme == .dark
                ? [Color(red: 0.17, green: 0.18, blue: 0.21), Color(red: 0.10, green: 0.11, blue: 0.13)]
                : [Color(red: 1.00, green: 1.00, blue: 1.00), Color(red: 0.93, green: 0.95, blue: 0.98)],
            startPoint: .top,
            endPoint: .bottom
        )
    }
}
