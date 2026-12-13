// The WidgetKit extension: the timeline and the system-facing wrapper around the shared
// views (WidgetViews.swift). The data comes from WidgetData.swift and WidgetFeed.swift.

import SwiftUI
import WidgetKit

// MARK: - Timeline

struct StatusEntry: TimelineEntry {
    let date: Date
    let state: WidgetState
}

/// Small things the extension remembers between timeline builds.
enum Memory {
    private static let languageKey = "language"
    private static let settlingKey = "settlingStreak"

    /// The app's language outlives its snapshot, so the widget does not change language
    /// whenever AirScanner quits.
    static var language: WidgetLanguage {
        get { UserDefaults.standard.string(forKey: languageKey).flatMap(WidgetLanguage.init(rawValue:)) ?? .system }
        set { UserDefaults.standard.set(newValue.rawValue, forKey: languageKey) }
    }

    /// How many builds in a row asked to be repeated soon.
    static var settlingStreak: Int {
        get { UserDefaults.standard.integer(forKey: settlingKey) }
        set { UserDefaults.standard.set(newValue, forKey: settlingKey) }
    }
}

/// One look at both sources.
func readNow(_ now: Date = Date()) -> Reading {
    let loaded = FeedStore.standard?.load(now: now)
    if let language = loaded?.snapshot?.lang.flatMap(WidgetLanguage.init(rawValue:)) {
        Memory.language = language
    }
    return currentReading(
        snapshot: loaded?.snapshot, live: LiveLink.read(), published: loaded?.published ?? false, now: now, language: Memory.language)
}

struct StatusProvider: TimelineProvider {
    /// What the widget asks for. The system decides how often it really reloads: about
    /// every 15 to 60 minutes for a widget that is looked at.
    private static let interval: TimeInterval = 5 * 60
    /// Asked for while AirScanner is about to say more, a few times at most. A state
    /// that never settles (the helper not answering, a verdict that never comes) must
    /// not use up the reload budget.
    private static let settlingInterval: TimeInterval = 60
    private static let settlingLimit = 3

    func placeholder(in context: Context) -> StatusEntry {
        StatusEntry(date: Date(), state: .sample(.system))
    }

    func getSnapshot(in context: Context, completion: @escaping (StatusEntry) -> Void) {
        // The gallery preview shows representative values, not this Mac's network.
        completion(StatusEntry(date: Date(), state: context.isPreview ? .sample(.system) : readNow().state))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<StatusEntry>) -> Void) {
        let now = Date()
        let reading = readNow(now)
        var entries = [StatusEntry(date: now, state: reading.state)]
        // Signal strength cannot be predicted, so there is nothing to schedule ahead
        // except forgetting: once the reading is old, the name and the counts that came
        // from AirScanner are dropped without waiting for the system to reload.
        if let expired = reading.expired {
            entries.append(StatusEntry(date: now.addingTimeInterval(SnapshotFile.keepFor), state: expired))
        }

        let streak = reading.settling ? Memory.settlingStreak + 1 : 0
        Memory.settlingStreak = streak
        let soon = reading.settling && streak <= Self.settlingLimit
        completion(Timeline(entries: entries, policy: .after(now.addingTimeInterval(soon ? Self.settlingInterval : Self.interval))))
    }
}

// MARK: - Widget

struct StatusWidgetView: View {
    @Environment(\.widgetFamily) private var family
    var entry: StatusEntry

    var body: some View {
        WidgetContentView(state: entry.state, layout: family == .systemSmall ? .small : .medium)
            .containerBackground(for: .widget) { WidgetBackgroundView() }
    }
}

struct StatusWidget: Widget {
    private var korean: Bool { WidgetLanguage.system == .ko }

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "com.airscanner.app.widget.status", provider: StatusProvider()) { entry in
            StatusWidgetView(entry: entry)
        }
        .configurationDisplayName(korean ? "Wi-Fi 상태" : "Wi-Fi Status")
        .description(korean ? "연결된 네트워크의 신호 강도, 채널, 링크 속도와 주변 네트워크 수를 보여줍니다." : "Signal strength, channel and link rate of the connected network, and how many networks are nearby.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

@main
struct AirScannerWidgets: WidgetBundle {
    var body: some Widget {
        StatusWidget()
    }
}
