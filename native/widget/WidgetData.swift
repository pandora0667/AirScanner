// Where the widget's data comes from, and how the two sources are combined.
//
// A widget extension is sandboxed, and macOS only gives Wi-Fi names to processes with
// Location access, so the widget cannot learn the network name itself. Two sources are
// combined:
//
//   1. A snapshot that AirScanner hands over while it runs (WidgetFeed.swift): the
//      name, and counts from its last scan and security analysis.
//   2. CoreWLAN, read here directly: signal, channel and link rate, always current and
//      available even when AirScanner is not running.
//
// Radio values come from CoreWLAN when it answers. The name and the counts come from the
// snapshot only while it is recent and describes the link the radio is on now; otherwise
// they are left out rather than shown stale.
//
// No WidgetKit here, so the self-test (Check.swift) can compile this file too.

import CoreWLAN
import Foundation

// MARK: - Sources

/// The JSON document inside the sealed file. Field names match `WidgetSnapshot` in
/// src/main/widget.ts.
struct SnapshotFile: Decodable, Equatable {
    var v: Int
    /// When the app wrote the document. Milliseconds since 1970, like `linkAt`.
    var t: Double
    var lang: String?
    var connected: Bool
    var ssid: String?
    var rssi: Int?
    var channel: Int?
    var band: String?
    var txRate: Double?
    /// When the app last read the link from the radio. A running app whose link reading
    /// has stopped (helper gone, Mac just woken) still writes, with an old `linkAt`.
    var linkAt: Double?
    /// Nil until a scan has run recently enough to count.
    var networks: Int?
    /// Nil until a scan has covered the network the Mac is on now.
    var issues: Int?
    /// Scanning is paused, so counts that are missing are not about to arrive.
    var paused: Bool?

    static let version = 2
    /// The app rewrites the file at least every minute while it runs. Three missed
    /// writes mean it has stopped.
    static let freshFor: TimeInterval = 180
    /// How long a reading built with a name and counts may stay on screen. The system
    /// reloads a widget every 15 to 60 minutes, not when the network changes, so a
    /// shorter limit would blank the name between reloads while AirScanner is running.
    /// The time shown on the widget says how old the reading is.
    static let keepFor: TimeInterval = 60 * 60
    static let maxBytes = 4 * 1024

    func isFresh(at now: Date) -> Bool { Self.recent(t, at: now) }
    func linkIsFresh(at now: Date) -> Bool { linkAt.map { Self.recent($0, at: now) } ?? false }

    private static func recent(_ milliseconds: Double, at now: Date) -> Bool {
        let age = now.timeIntervalSince1970 - milliseconds / 1000
        return age >= -60 && age <= freshFor
    }

    static func decode(_ data: Data) -> SnapshotFile? {
        guard data.count <= maxBytes,
              var file = try? JSONDecoder().decode(SnapshotFile.self, from: data),
              file.v == version, file.isPlausible
        else { return nil }
        file.ssid = cleanName(file.ssid)
        return file
    }

    /// Only values a real snapshot can hold. Whatever the file says ends up on the
    /// desktop, so anything else means the document is not AirScanner's.
    private var isPlausible: Bool {
        if let band, !["2.4", "5", "6"].contains(band) { return false }
        if let rssi, !(-120...0).contains(rssi) { return false }
        if let channel, !(1...233).contains(channel) { return false }
        if let txRate, !(0...100_000).contains(txRate) { return false }
        if let networks, !(0...9_999).contains(networks) { return false }
        if let issues, !(0...9_999).contains(issues) { return false }
        if let lang, lang.count > 8 { return false }
        return t.isFinite && (linkAt?.isFinite ?? true)
    }

    /// A network name is at most 32 bytes, so 32 characters is the most a real one has.
    /// Control characters and the ones that reorder text are dropped, so a name cannot
    /// disguise what the widget shows. A name that would draw nothing is no name: the
    /// widget then says "connected" instead of showing a blank line.
    static func cleanName(_ name: String?) -> String? {
        guard let name else { return nil }
        var scalars = String.UnicodeScalarView()
        for scalar in name.unicodeScalars where !isHazard(scalar) {
            scalars.append(scalar)
        }
        let cleaned = String(String(scalars).trimmingCharacters(in: .whitespacesAndNewlines).prefix(32))
        return cleaned.unicodeScalars.contains(where: isVisible) ? cleaned : nil
    }

    private static func isVisible(_ scalar: Unicode.Scalar) -> Bool {
        let category = scalar.properties.generalCategory
        return !scalar.properties.isDefaultIgnorableCodePoint && !scalar.properties.isWhitespace
            && category != .nonspacingMark && category != .enclosingMark
            && scalar.value != 0x2800 // the blank Braille pattern
    }

    private static func isHazard(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.properties.generalCategory {
        case .control, .lineSeparator, .paragraphSeparator, .surrogate, .unassigned: return true
        default: break
        }
        switch scalar.value {
        // Direction marks, embeddings, overrides and isolates.
        case 0x061C, 0x200E, 0x200F, 0x202A...0x202E, 0x2066...0x2069: return true
        default: return false
        }
    }
}

/// The radio's view of the current link.
struct LiveLink {
    var connected: Bool
    var rssi: Int?
    var channel: Int?
    var band: String?
    var txRate: Double?

    /// Nil when CoreWLAN is unreachable or the Mac has no Wi-Fi interface.
    static func read() -> LiveLink? {
        guard let interface = CWWiFiClient.shared().interface() else { return nil }
        // Read once: a link that drops between two reads must not come out as "0 dBm".
        let rssi = interface.rssiValue()
        guard interface.powerOn(), let channel = interface.wlanChannel(), rssi != 0 else {
            return LiveLink(connected: false)
        }
        let band: String?
        switch channel.channelBand {
        case .band2GHz: band = "2.4"
        case .band5GHz: band = "5"
        case .band6GHz: band = "6"
        default: band = nil
        }
        let rate = interface.transmitRate()
        return LiveLink(connected: true, rssi: rssi, channel: channel.channelNumber, band: band, txRate: rate > 0 ? rate : nil)
    }
}

// MARK: - Combining them

/// What one look at the sources produces.
struct Reading {
    /// What to show now.
    var state: WidgetState
    /// The same reading without what the snapshot contributed, shown once the reading
    /// is `SnapshotFile.keepFor` old. Nil when the snapshot contributed nothing.
    var expired: WidgetState?
    /// AirScanner is running and about to say more, so it is worth looking again soon.
    var settling: Bool
}

/// Combines the two sources into what the widget shows.
func currentState(snapshot: SnapshotFile?, live: LiveLink?, now: Date = Date()) -> WidgetState {
    currentReading(snapshot: snapshot, live: live, now: now).state
}

/// `published` says the widget's key was just written, which a running AirScanner
/// answers with a snapshot within a minute. `language` is used when the snapshot does
/// not name one.
func currentReading(
    snapshot: SnapshotFile?, live: LiveLink?, published: Bool = false, now: Date = Date(), language fallback: WidgetLanguage = .system
) -> Reading {
    let language = snapshot?.lang.flatMap(WidgetLanguage.init(rawValue:)) ?? fallback
    let fresh = snapshot.flatMap { $0.isFresh(at: now) ? $0 : nil }
    // The app's reading of the link, when it is recent enough to speak for the link.
    let reported = fresh.flatMap { $0.linkIsFresh(at: now) ? $0 : nil }

    guard let live else {
        // The radio cannot be read from here. A recent report from the app stands in for
        // it. Without one nothing is known, which is not the same as "not connected".
        let unknown = WidgetState(connected: false, unavailable: true, readAt: now, language: language)
        // A running app whose own reading is old (just woken, helper restarting) will say more soon.
        guard let reported else { return Reading(state: unknown, expired: nil, settling: published || fresh != nil) }
        let state = WidgetState(
            connected: reported.connected,
            name: reported.connected ? reported.ssid : nil,
            rssi: reported.connected ? reported.rssi : nil,
            channel: reported.connected ? reported.channel : nil,
            band: reported.connected ? reported.band : nil,
            linkRateMbps: reported.connected ? reported.txRate : nil,
            nearby: reported.networks,
            issues: reported.connected ? reported.issues : nil,
            readAt: now, language: language)
        return Reading(state: state, expired: unknown, settling: reported.connected && awaitingScan(reported, named: true))
    }

    let radioOnly = WidgetState(
        connected: live.connected, rssi: live.rssi, channel: live.channel, band: live.band, linkRateMbps: live.txRate,
        readAt: now, language: language)
    guard let fresh else { return Reading(state: radioOnly, expired: nil, settling: published) }

    var state = radioOnly
    state.nearby = fresh.networks
    // The name and the security verdict belong to one network. Use them only if the app
    // read the link recently and saw it on the channel the radio is on now.
    let sameLink = live.connected && reported?.connected == true && reported?.channel == live.channel && reported?.band == live.band
    if sameLink, let reported {
        state.name = reported.ssid
        state.issues = reported.issues
    }
    // The app is running but has not caught up with the radio, or has not scanned yet.
    let settling = live.connected ? !sameLink || awaitingScan(fresh, named: sameLink) : fresh.connected
    return Reading(state: state, expired: state == radioOnly ? nil : radioOnly, settling: settling)
}

/// Whether the app is about to scan and fill in what the snapshot leaves out. Not while
/// scanning is paused, and a missing verdict only counts for a network the app can name:
/// without Location access there never is one.
private func awaitingScan(_ snapshot: SnapshotFile, named: Bool) -> Bool {
    guard snapshot.paused != true else { return false }
    return snapshot.networks == nil || (named && snapshot.ssid != nil && snapshot.issues == nil)
}
