// How AirScanner's snapshot reaches the widget.
//
// The extension is sandboxed. AirScanner could write into its container, but macOS may
// then ask the user to let AirScanner read other apps' data, and an App Group needs a
// signing team. So the hand-over runs through a folder of AirScanner's that this
// extension's entitlements open to it (widget.entitlements):
//
//   ~/Library/Caches/AirScannerWidget/key/public.key    written here (read-write)
//   ~/Library/Caches/AirScannerWidget/feed/wifi.sealed  written by the app (read-only)
//
// The snapshot holds the network's name, so the app encrypts it to the public key in
// the first file. The private half stays inside the extension's container, so the
// snapshot means nothing to whatever only reads files (backups, sync, tools that scan
// the caches folder). It does not stop a program running as the user, which can replace
// the key file; an App Group or keychain access group would, once there is a signing
// team. The key file is also the sign that a widget is in use: the app writes nothing
// until it appears and stops once it has gone unrefreshed for a few days
// (src/main/widget.ts).
//
// No WidgetKit here, so the self-test (Check.swift) can compile this file too.

import CryptoKit
import Foundation

/// The sealed-file format. `seal` in src/main/widget-seal.ts writes it:
///
///     "ASW1" | sender's one-time X25519 public key (32) | nonce (12) | ciphertext | tag (16)
///
/// The AES-256-GCM key is HKDF-SHA256 over the X25519 shared secret, salted with both
/// public keys. The four magic bytes are authenticated as associated data.
enum SealedSnapshot {
    static let magic = Data("ASW1".utf8)
    static let info = Data("AirScanner widget feed v1".utf8)
    /// Far above any real snapshot. Anything larger was not written by AirScanner.
    static let maxBytes = 8 * 1024

    static func open(_ sealed: Data, with key: Curve25519.KeyAgreement.PrivateKey) -> Data? {
        let bytes = [UInt8](sealed)
        guard bytes.count >= 4 + 32 + 12 + 16, bytes.count <= maxBytes, Data(bytes[0..<4]) == magic else { return nil }
        let sender = Data(bytes[4..<36])
        guard let senderKey = try? Curve25519.KeyAgreement.PublicKey(rawRepresentation: sender),
              let secret = try? key.sharedSecretFromKeyAgreement(with: senderKey),
              let box = try? AES.GCM.SealedBox(combined: Data(bytes[36...]))
        else { return nil }
        let symmetric = secret.hkdfDerivedSymmetricKey(
            using: SHA256.self, salt: sender + key.publicKey.rawRepresentation, sharedInfo: info, outputByteCount: 32)
        return try? AES.GCM.open(box, using: symmetric, authenticating: magic)
    }
}

/// The user's home folder. `NSHomeDirectory()` names the sandbox container instead.
func realHomeDirectory() -> URL? {
    guard let entry = getpwuid(getuid()), let directory = entry.pointee.pw_dir else { return nil }
    return URL(fileURLWithPath: String(cString: directory), isDirectory: true)
}

/// The widget's side of the hand-over: its key pair and the two shared files.
struct FeedStore {
    /// Where the private key is kept: inside the extension's container.
    var privateDirectory: URL
    /// The folder shared with AirScanner.
    var sharedDirectory: URL

    /// The public key file is rewritten this often, so its date shows the widget is in use.
    static let republishAfter: TimeInterval = 6 * 3600
    /// A running AirScanner answers a new key file within a minute. For this long after
    /// the file was written, a missing snapshot may just not have arrived yet.
    static let answerWithin: TimeInterval = 120

    var privateKeyFile: URL { privateDirectory.appendingPathComponent("widget-feed.key") }
    var publicKeyFile: URL { sharedDirectory.appendingPathComponent("key/public.key") }
    var sealedFile: URL { sharedDirectory.appendingPathComponent("feed/wifi.sealed") }

    /// The store the extension uses. Nil if the system will not say where things live.
    static var standard: FeedStore? {
        guard let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first,
              let home = realHomeDirectory()
        else { return nil }
        return FeedStore(
            privateDirectory: support,
            sharedDirectory: home.appendingPathComponent("Library/Caches/AirScannerWidget", isDirectory: true))
    }

    /// The widget's private key, created on first use.
    func privateKey() -> Curve25519.KeyAgreement.PrivateKey? {
        if let data = try? Data(contentsOf: privateKeyFile),
           let key = try? Curve25519.KeyAgreement.PrivateKey(rawRepresentation: data) {
            return key
        }
        let key = Curve25519.KeyAgreement.PrivateKey()
        do {
            try FileManager.default.createDirectory(at: privateDirectory, withIntermediateDirectories: true)
            try key.rawRepresentation.write(to: privateKeyFile, options: [.atomic])
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: privateKeyFile.path)
        } catch {
            // A key that cannot be kept would differ on every reload and never match
            // what the app sealed to; better to have none.
            return nil
        }
        return key
    }

    /// Puts the public key where AirScanner looks for it, if AirScanner has made the
    /// folder. Returns true when the file was written, false when it was already current
    /// or could not be written.
    @discardableResult
    func publish(_ key: Curve25519.KeyAgreement.PublicKey, now: Date = Date()) -> Bool {
        let raw = key.rawRepresentation
        let modified = (try? FileManager.default.attributesOfItem(atPath: publicKeyFile.path))?[.modificationDate] as? Date
        if let modified, abs(now.timeIntervalSince(modified)) < Self.republishAfter, (try? Data(contentsOf: publicKeyFile)) == raw {
            return false
        }
        // Atomic, so the app never reads half a key.
        return (try? raw.write(to: publicKeyFile, options: [.atomic])) != nil
    }

    /// The sealed file, if it is a plain file of a believable size. The size is checked
    /// on the open file, not on its name, so a link to something large or endless is not
    /// followed, and the read stops at the limit whatever the file claims.
    func readSealed() -> Data? {
        let descriptor = open(sealedFile.path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
        guard descriptor >= 0 else { return nil }
        let handle = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
        var info = stat()
        guard fstat(descriptor, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG, info.st_size <= SealedSnapshot.maxBytes,
              let data = try? handle.read(upToCount: SealedSnapshot.maxBytes + 1), data.count <= SealedSnapshot.maxBytes
        else { return nil }
        return data
    }

    /// Whether the key file was written so recently that AirScanner may not have
    /// answered it yet. Read from the file, so every build (and every widget) within
    /// that time gets the same answer, not only the one that wrote it.
    func awaitingAnswer(now: Date = Date()) -> Bool {
        guard let modified = (try? FileManager.default.attributesOfItem(atPath: publicKeyFile.path))?[.modificationDate] as? Date
        else { return false }
        return abs(now.timeIntervalSince(modified)) < Self.answerWithin
    }

    /// Everything one timeline build does with the files: make sure the key is published,
    /// then read and open whatever the app has left.
    func load(now: Date = Date()) -> (snapshot: SnapshotFile?, published: Bool) {
        guard let key = privateKey() else { return (nil, false) }
        publish(key.publicKey, now: now)
        let published = awaitingAnswer(now: now)
        guard let sealed = readSealed(), let json = SealedSnapshot.open(sealed, with: key) else { return (nil, published) }
        return (SnapshotFile.decode(json), published)
    }
}
