// Self-test for the widget's data handling:  npm run widget:check
//
// Compiled with WidgetViews.swift, WidgetData.swift and WidgetFeed.swift. It checks that
// the sealed snapshot the app writes (src/main/widget.ts, src/main/widget-seal.ts) can
// be opened and decoded, that the key hand-over behaves, and that the rules for
// combining the snapshot with the radio's own readings hold. Everything runs on values
// and a temporary folder; the real files are never touched.

import CryptoKit
import Foundation

var failures = 0

func expect(_ condition: @autoclosure () -> Bool, _ message: String) {
    if condition() {
        print("ok    \(message)")
    } else {
        print("FAIL  \(message)")
        failures += 1
    }
}

/// Set from another thread when a check had to be helped along.
final class Flag: @unchecked Sendable {
    private let lock = NSLock()
    private var value = false
    var isSet: Bool { lock.lock(); defer { lock.unlock() }; return value }
    func set() { lock.lock(); value = true; lock.unlock() }
}

func hex(_ text: String) -> Data {
    var data = Data()
    var index = text.startIndex
    while index < text.endIndex {
        let next = text.index(index, offsetBy: 2)
        data.append(UInt8(text[index..<next], radix: 16)!)
        index = next
    }
    return data
}

/// What the app does, in Swift, so the hand-over can be tested end to end here. The real
/// writer is `seal` in src/main/widget-seal.ts; the fixed vector below ties the two.
func seal(_ plaintext: Data, to recipient: Curve25519.KeyAgreement.PublicKey) -> Data {
    let sender = Curve25519.KeyAgreement.PrivateKey()
    let senderPublic = sender.publicKey.rawRepresentation
    let secret = try! sender.sharedSecretFromKeyAgreement(with: recipient)
    let key = secret.hkdfDerivedSymmetricKey(
        using: SHA256.self, salt: senderPublic + recipient.rawRepresentation, sharedInfo: SealedSnapshot.info, outputByteCount: 32)
    let box = try! AES.GCM.seal(plaintext, using: key, authenticating: SealedSnapshot.magic)
    return SealedSnapshot.magic + senderPublic + box.combined!
}

let now = Date(timeIntervalSince1970: 1_800_000_000)

func snapshot(
    ageSeconds: Double = 5, linkAgeSeconds: Double = 5, connected: Bool = true, ssid: String? = "Home", channel: Int? = 36,
    band: String? = "5", networks: Int? = 9, issues: Int? = 2, paused: Bool? = false
) -> SnapshotFile {
    SnapshotFile(
        v: SnapshotFile.version, t: (now.timeIntervalSince1970 - ageSeconds) * 1000, lang: "ko", connected: connected, ssid: ssid,
        rssi: -60, channel: channel, band: band, txRate: 400, linkAt: (now.timeIntervalSince1970 - linkAgeSeconds) * 1000,
        networks: networks, issues: issues, paused: paused)
}

func json(_ text: String) -> SnapshotFile? { SnapshotFile.decode(Data(text.utf8)) }

func checkDocument() {
    // The exact shape src/main/widget.ts writes, including nulls.
    let file = json(#"{"v":2,"t":1796486400000,"lang":"ko","connected":true,"ssid":"카페 Wi-Fi","rssi":-48,"channel":5,"band":"6","txRate":2401,"linkAt":1796486399000,"networks":27,"issues":0,"paused":false}"#)
    expect(file != nil, "decodes the document the app writes")
    expect(file?.ssid == "카페 Wi-Fi" && file?.band == "6" && file?.txRate == 2401 && file?.issues == 0 && file?.linkAt == 1_796_486_399_000 && file?.paused == false, "reads its fields")
    let nulls = json(#"{"v":2,"t":1,"lang":"en","connected":false,"ssid":null,"rssi":null,"channel":null,"band":null,"txRate":null,"linkAt":null,"networks":null,"issues":null}"#)
    expect(nulls != nil && nulls?.ssid == nil && nulls?.issues == nil && nulls?.networks == nil, "accepts nulls for everything optional")
    expect(json(#"{"v":1,"t":1,"connected":true}"#) == nil, "rejects the previous format")
    expect(json(#"{"v":3,"t":1,"connected":true}"#) == nil, "rejects a newer format it does not understand")
    expect(json("{") == nil, "rejects a truncated document")

    // Values no real snapshot holds mean the document is not AirScanner's.
    expect(json(#"{"v":2,"t":1,"connected":true,"band":"7"}"#) == nil, "rejects an unknown band")
    expect(json(#"{"v":2,"t":1,"connected":true,"rssi":5}"#) == nil, "rejects a positive signal")
    expect(json(#"{"v":2,"t":1,"connected":true,"issues":-1}"#) == nil, "rejects a negative count")
    expect(json(#"{"v":2,"t":1,"connected":true,"channel":900}"#) == nil, "rejects an impossible channel")
    let long = String(repeating: "x", count: 5000)
    expect(json(#"{"v":2,"t":1,"connected":true,"ssid":"\#(long)"}"#) == nil, "rejects an oversized document")
    expect(json(#"{"v":2,"t":1,"connected":true,"ssid":"Ho\u202eme\u0007 "}"#)?.ssid == "Home", "strips control and text-direction characters from the name")
    expect(json(#"{"v":2,"t":1,"connected":true,"ssid":"\#(String(repeating: "가", count: 40))"}"#)?.ssid?.count == 32, "limits the name's length")
    expect(json(#"{"v":2,"t":1,"connected":true,"ssid":"\u0000"}"#)?.ssid == nil, "treats a name with nothing printable as no name")
    // Characters that are neither control nor white space, and still draw nothing.
    for invisible in ["\\ufeff", "\\u2060\\u200d", "\\u3164", "\\u115f\\u1160", "\\u00ad", "\\u2800", "\\u0301\\u0302"] {
        expect(json(#"{"v":2,"t":1,"connected":true,"ssid":"\#(invisible)"}"#)?.ssid == nil, "treats the invisible name \(invisible) as no name")
    }
    expect(json(#"{"v":2,"t":1,"connected":true,"ssid":"Cafe\u0301 \ud83d\udc68\u200d\ud83d\udc69"}"#)?.ssid == "Cafe\u{301} \u{1F468}\u{200D}\u{1F469}", "keeps accents and joined emoji in a visible name")
}

func checkSeal() {
    // Written by `seal` in src/main/widget-seal.ts with fixed keys and nonce. The same
    // bytes are pinned in tests/widget.test.ts, so a change on either side fails.
    let recipient = try! Curve25519.KeyAgreement.PrivateKey(
        rawRepresentation: hex("6fc29543dbacfc96e431db4b1107f1f6f094903ea84a22e0564139cb98ff3e35"))
    let sealed = Data(base64Encoded: "QVNXMZbSscRNyReqYBRMNnZbDJckfQXtcOhBOeflYph+3rkQAAECAwQFBgcICQoLVQSKUkvHbaL5fCtf9id4eJQNeTTd8nnctQirUrKIX0zNUghs8EbfnbzN4HvGv2BYABxW9MPvrBJryixjwe9RkvnWFyXc+l7JQXu7WbbER5emgsP874NHyguWr9TppcCzRRsAkz7EplzGwgNRjczubXHZ/wN35keYgRP/00/ricApqrAqSTsIEd3XrSE7irGo0FALyHnPh4SJhht1x2WXs28KPf9JQ5RWjfqC7VSOkF1GzX03Fm4ijIXwCoA=")!
    expect(recipient.publicKey.rawRepresentation == hex("59333ad79017016e860a4d3e54e3d662dc5e6418efdc84a779b005999bdd0c2f"), "derives the same public key as the app's side")
    let opened = SealedSnapshot.open(sealed, with: recipient)
    expect(opened.flatMap(SnapshotFile.decode)?.ssid == "카페 Wi-Fi", "opens a file sealed by the app's code")

    var tampered = [UInt8](sealed)
    tampered[60] ^= 1
    expect(SealedSnapshot.open(Data(tampered), with: recipient) == nil, "refuses a file that was altered")
    var renamed = [UInt8](sealed)
    renamed[3] = UInt8(ascii: "2")
    expect(SealedSnapshot.open(Data(renamed), with: recipient) == nil, "refuses another format's magic")
    expect(SealedSnapshot.open(sealed, with: Curve25519.KeyAgreement.PrivateKey()) == nil, "cannot be opened with another key")
    expect(SealedSnapshot.open(sealed.prefix(40), with: recipient) == nil, "refuses a truncated file")
    expect(SealedSnapshot.open(Data(count: SealedSnapshot.maxBytes + 1), with: recipient) == nil, "refuses an oversized file")
    expect(SealedSnapshot.open(seal(Data("{}".utf8), to: recipient.publicKey), with: recipient) == Data("{}".utf8), "the test's own sealing matches the format")
}

func checkStore() {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("airscanner-widget-check-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let store = FeedStore(
        privateDirectory: root.appendingPathComponent("container", isDirectory: true),
        sharedDirectory: root.appendingPathComponent("shared", isDirectory: true))
    let later = Date()

    guard let key = store.privateKey() else {
        expect(false, "creates a private key")
        return
    }
    expect(store.privateKey()?.rawRepresentation == key.rawRepresentation, "keeps the same private key across reloads")
    let mode = (try? FileManager.default.attributesOfItem(atPath: store.privateKeyFile.path))?[.posixPermissions] as? NSNumber
    expect(mode?.intValue == 0o600, "the private key is readable by the user only")

    // The app has not made the shared folder: nothing to publish into, and no crash.
    expect(!store.publish(key.publicKey, now: later) && store.load(now: later).snapshot == nil, "publishes nothing until the app has made the folder")

    // What the app does at start.
    try! FileManager.default.createDirectory(at: store.publicKeyFile.deletingLastPathComponent(), withIntermediateDirectories: true)
    try! FileManager.default.createDirectory(at: store.sealedFile.deletingLastPathComponent(), withIntermediateDirectories: true)
    expect(store.publish(key.publicKey, now: later), "publishes the public key once the folder exists")
    expect((try? Data(contentsOf: store.publicKeyFile)) == key.publicKey.rawRepresentation, "the published file is the raw 32-byte key")
    expect(!store.publish(key.publicKey, now: later), "does not rewrite a current key")
    expect(store.publish(key.publicKey, now: later.addingTimeInterval(FeedStore.republishAfter + 60)), "rewrites it after a while, as a sign the widget is in use")
    try! Data(count: 32).write(to: store.publicKeyFile)
    expect(store.publish(key.publicKey, now: later), "replaces a key file that is not its own")

    let loaded = store.load(now: later)
    expect(loaded.snapshot == nil, "no snapshot until the app writes one")
    expect(loaded.published && store.load(now: later).published, "a key written moments ago counts as just published, for every build")
    expect(!store.load(now: later.addingTimeInterval(FeedStore.answerWithin + 60)).published, "but not once AirScanner has had time to answer")
    let document = #"{"v":2,"t":1,"lang":"en","connected":true,"ssid":"Home","rssi":-50,"channel":36,"band":"5","txRate":866,"linkAt":1,"networks":3,"issues":0}"#
    try! seal(Data(document.utf8), to: key.publicKey).write(to: store.sealedFile)
    expect(store.load(now: later).snapshot?.ssid == "Home", "reads and opens the app's sealed snapshot")
    try! seal(Data(document.utf8), to: Curve25519.KeyAgreement.PrivateKey().publicKey).write(to: store.sealedFile)
    expect(store.load(now: later).snapshot == nil, "ignores a snapshot sealed to another key")
    try! Data(count: SealedSnapshot.maxBytes + 1).write(to: store.sealedFile)
    expect(store.readSealed() == nil, "does not read an oversized file")

    // A link in the file's place is not followed, whatever it points at.
    let large = root.appendingPathComponent("large")
    try! Data(count: 1_000_000).write(to: large)
    try! FileManager.default.removeItem(at: store.sealedFile)
    try! FileManager.default.createSymbolicLink(at: store.sealedFile, withDestinationURL: large)
    expect(store.readSealed() == nil, "does not follow a link in place of the sealed file")
    let small = root.appendingPathComponent("small")
    try! seal(Data(document.utf8), to: key.publicKey).write(to: small)
    try! FileManager.default.removeItem(at: store.sealedFile)
    try! FileManager.default.createSymbolicLink(at: store.sealedFile, withDestinationURL: small)
    expect(store.readSealed() == nil, "nor one to a file it would accept under its own name")
    try! FileManager.default.removeItem(at: store.sealedFile)
    let pipe = store.sealedFile.path
    expect(mkfifo(pipe, 0o600) == 0, "a named pipe can stand in for the sealed file")
    // Opening a pipe the wrong way waits for a writer for ever, and then nothing would
    // end this run. So a writer turns up after a while: if it was needed, the check fails.
    let released = Flag()
    DispatchQueue.global().asyncAfter(deadline: .now() + 3) {
        released.set()
        close(open(pipe, O_WRONLY))
    }
    expect(store.readSealed() == nil && !released.isSet, "does not wait on a named pipe in place of the sealed file")
}

func checkCombining() {
    let live = LiveLink(connected: true, rssi: -47, channel: 36, band: "5", txRate: 866)
    let korean = WidgetStrings.of(.ko)

    // Fresh snapshot of the network the radio is on: everything is shown.
    var reading = currentReading(snapshot: snapshot(), live: live, now: now)
    var state = reading.state
    expect(state.name == "Home" && state.issues == 2 && state.nearby == 9, "fresh snapshot supplies name and counts")
    expect(state.rssi == -47 && state.linkRateMbps == 866, "radio readings win over the snapshot's")
    expect(state.language == .ko && state.readAt == now, "follows the app's language and records when it was read")
    expect(reading.expired?.name == nil && reading.expired?.issues == nil && reading.expired?.nearby == nil && reading.expired?.rssi == -47, "the later entry keeps the radio values and drops the rest")
    expect(reading.expired?.readAt == now, "the later entry still shows when the values were read")
    expect(!reading.settling, "a complete reading asks for nothing more")

    // The Mac moved to another network since the snapshot: its name must not be shown.
    reading = currentReading(snapshot: snapshot(), live: LiveLink(connected: true, rssi: -70, channel: 11, band: "2.4", txRate: 72), now: now)
    state = reading.state
    expect(state.name == nil && state.issues == nil, "a snapshot of another channel does not name this network")
    expect(state.nearby == 9 && state.channel == 11, "but nearby count and live channel still show")
    expect(reading.settling && reading.expired != nil, "and the widget looks again soon, since the app is about to catch up")

    // The app is alive but its reading of the link is old (helper gone, Mac just woken).
    reading = currentReading(snapshot: snapshot(linkAgeSeconds: 900), live: live, now: now)
    expect(reading.state.name == nil && reading.state.issues == nil && reading.state.nearby == 9, "an old link reading does not name the network")

    // The app has not scanned since joining: a name but no counts yet.
    reading = currentReading(snapshot: snapshot(networks: nil, issues: nil), live: live, now: now)
    expect(reading.state.name == "Home" && reading.state.issues == nil && reading.state.nearby == nil && reading.settling, "before the first scan there is a name but no verdict")
    // Just joined: the last scan still counts the surroundings, the verdict is a scan away.
    reading = currentReading(snapshot: snapshot(issues: nil), live: live, now: now)
    expect(reading.state.name == "Home" && reading.state.nearby == 9 && reading.state.issues == nil && reading.settling, "a verdict that is one scan away is worth a second look")
    // Scanning is paused: nothing more is coming, so the widget does not keep asking.
    reading = currentReading(snapshot: snapshot(networks: nil, issues: nil, paused: true), live: live, now: now)
    expect(reading.state.name == "Home" && !reading.settling, "while scanning is paused missing counts are not waited for")
    reading = currentReading(snapshot: snapshot(linkAgeSeconds: 900, networks: nil, issues: nil, paused: true), live: live, now: now)
    expect(reading.state.name == nil && reading.settling, "though a paused app that has not re-read the link yet is")
    // Without Location access the app has no name and never a verdict.
    reading = currentReading(snapshot: snapshot(ssid: nil, issues: nil), live: live, now: now)
    expect(reading.state.name == nil && !reading.settling, "a verdict that cannot come is not waited for")

    // Stale snapshot (app not running): radio values only.
    reading = currentReading(snapshot: snapshot(ageSeconds: 3600, linkAgeSeconds: 3600), live: live, now: now)
    state = reading.state
    expect(state.connected && state.name == nil && state.nearby == nil && state.issues == nil, "stale snapshot is ignored")
    expect(state.language == .ko, "though its language is still used")
    expect(state.displayName == korean.connected, "an unknown name reads as plain \"connected\"")
    expect(reading.expired == nil && !reading.settling, "with nothing from the app there is nothing to drop or wait for")
    expect(currentReading(snapshot: nil, live: live, published: true, now: now).settling, "a key just published is worth a second look")
    expect(currentReading(snapshot: nil, live: live, now: now, language: .en).state.language == .en, "without a snapshot the remembered language is used")

    // Radio says disconnected: never show a network, whatever the snapshot claims.
    reading = currentReading(snapshot: snapshot(), live: LiveLink(connected: false), now: now)
    state = reading.state
    expect(!state.connected && !state.unavailable && state.name == nil && state.displayName == korean.notConnected, "disconnected radio overrides the snapshot")
    expect(state.issues == nil && reading.settling, "and the app's verdict is not carried over")

    // No radio access: a fresh report from the app stands in; otherwise nothing is known.
    reading = currentReading(snapshot: snapshot(), live: nil, now: now)
    state = reading.state
    expect(state.connected && state.name == "Home" && state.rssi == -60, "without radio access a fresh snapshot is shown as is")
    expect(reading.expired?.unavailable == true, "and gives way to \"unavailable\" when it gets old")
    reading = currentReading(snapshot: snapshot(issues: nil), live: nil, now: now)
    expect(reading.state.name == "Home" && reading.settling, "without radio access a verdict that is one scan away is waited for too")
    reading = currentReading(snapshot: snapshot(networks: nil, issues: nil, paused: true), live: nil, now: now)
    expect(reading.state.name == "Home" && !reading.settling, "but not while scanning is paused")
    state = currentState(snapshot: snapshot(ageSeconds: 3600), live: nil, now: now)
    expect(!state.connected && state.unavailable && state.displayName == korean.unavailable, "without radio access a stale snapshot shows \"unavailable\", not \"not connected\"")
    state = currentState(snapshot: snapshot(linkAgeSeconds: 900), live: nil, now: now)
    expect(state.unavailable, "as does a snapshot whose link reading is old")
    state = currentState(snapshot: nil, live: nil, now: now)
    expect(state.unavailable && state.nearby == nil, "no sources at all shows \"unavailable\"")

    expect(snapshot(ageSeconds: SnapshotFile.freshFor - 1).isFresh(at: now) && !snapshot(ageSeconds: SnapshotFile.freshFor + 1).isFresh(at: now), "a snapshot is fresh for three heartbeats")
    expect(!snapshot(ageSeconds: -120).isFresh(at: now), "a snapshot from the future is not trusted")
}

func checkPresentation() {
    expect(SignalQuality(rssi: -50) == .excellent && SignalQuality(rssi: -51) == .good && SignalQuality(rssi: -81) == .poor, "quality steps match the app")
    expect(signalBars(rssi: -55) == 4 && signalBars(rssi: -68) == 2 && signalBars(rssi: -90) == 0 && signalBars(rssi: nil) == 0, "bar steps match the app")
    expect(WidgetState(connected: true, linkRateMbps: 999.6).linkRateText == "1.0 Gbps" && WidgetState(connected: true, linkRateMbps: 866).linkRateText == "866 Mbps", "link rate never reads \"1000 Mbps\"")
    expect(WidgetState(connected: false, unavailable: true).symbol == "wifi.exclamationmark" && WidgetState(connected: false).symbol == "wifi.slash", "unavailable and disconnected look different")
    let english = WidgetState(connected: true, readAt: now, language: .en)
    let korean = WidgetState(connected: true, readAt: now, language: .ko)
    expect(english.locale.language.languageCode?.identifier == "en" && korean.locale.language.languageCode?.identifier == "ko", "the time is formatted in the widget's language")
    // On a 24-hour clock the two read the same, by design.
    let twelveHour = Locale.current.hourCycle == .oneToTwelve || Locale.current.hourCycle == .zeroToEleven
    expect(!twelveHour || english.readAtText != korean.readAtText, "and morning and afternoon are written in that language")
    expect(english.locale.region == Locale.current.region && english.readAtText?.isEmpty == false && WidgetState(connected: true).readAtText == nil, "with the system's region, and only when there is a reading")
}

@main
enum Check {
    static func main() {
        checkDocument()
        checkSeal()
        checkStore()
        checkCombining()
        checkPresentation()
        print(failures == 0 ? "all checks passed" : "\(failures) check(s) failed")
        exit(failures == 0 ? 0 : 1)
    }
}
