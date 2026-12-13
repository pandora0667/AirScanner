// AirScanner Wi-Fi helper, for development runs.
//
// The packaged app reads Wi-Fi inside its own process (native/wifi), with the same
// messages. A development run cannot: the Electron it runs in has no usage description
// to ask for Location Services with. So there this tiny agent app owns the CoreWLAN +
// Location Services access. Keep the two in step when a message changes.
//
// macOS only reveals SSIDs and BSSIDs to a process that holds Location Services
// authorization, and that authorization is tied to an app bundle — so this runs as its
// own bundle and talks to the Electron main process over newline-delimited JSON:
//
//   stdin   {"id":1,"cmd":"scan"}                      requests
//   stdout  {"id":1,"ok":true,"data":{...}}            responses
//   stdout  {"event":"authorization","status":"..."}   unsolicited events
//
// The helper exits when stdin closes, so it never outlives the app.

import AppKit
import CoreLocation
import CoreWLAN
import Foundation

let helperVersion = 1

// MARK: - Output

enum Output {
    private static let lock = NSLock()

    static func send(_ object: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: object, options: []) else { return }
        lock.lock()
        defer { lock.unlock() }
        FileHandle.standardOutput.write(data)
        FileHandle.standardOutput.write(Data([0x0A]))
    }

    static func reply(_ id: Any?, data: [String: Any]) {
        send(["id": id ?? NSNull(), "ok": true, "data": data])
    }

    static func fail(_ id: Any?, code: String, message: String) {
        send(["id": id ?? NSNull(), "ok": false, "error": ["code": code, "message": message]])
    }
}

// MARK: - CoreWLAN → JSON mapping

func bandName(_ band: CWChannelBand) -> Any {
    switch band {
    case .band2GHz: return "2.4"
    case .band5GHz: return "5"
    case .band6GHz: return "6"
    default: return NSNull()
    }
}

func widthMHz(_ width: CWChannelWidth) -> Any {
    switch width {
    case .width20MHz: return 20
    case .width40MHz: return 40
    case .width80MHz: return 80
    case .width160MHz: return 160
    default: return NSNull()
    }
}

func channelJSON(_ channel: CWChannel?) -> Any {
    guard let channel = channel else { return NSNull() }
    return [
        "number": channel.channelNumber,
        "band": bandName(channel.channelBand),
        "width": widthMHz(channel.channelWidth),
    ]
}

let securityNames: [(CWSecurity, String)] = [
    (.none, "none"),
    (.WEP, "wep"),
    (.dynamicWEP, "dynamic-wep"),
    (.wpaPersonal, "wpa-personal"),
    (.wpaPersonalMixed, "wpa-personal-mixed"),
    (.wpa2Personal, "wpa2-personal"),
    (.personal, "personal"),
    (.wpaEnterprise, "wpa-enterprise"),
    (.wpaEnterpriseMixed, "wpa-enterprise-mixed"),
    (.wpa2Enterprise, "wpa2-enterprise"),
    (.enterprise, "enterprise"),
    (.wpa3Personal, "wpa3-personal"),
    (.wpa3Enterprise, "wpa3-enterprise"),
    (.wpa3Transition, "wpa3-transition"),
    (.OWE, "owe"),
    (.oweTransition, "owe-transition"),
]

func securityName(_ security: CWSecurity) -> String {
    securityNames.first { $0.0 == security }?.1 ?? "unknown"
}

let phyNames: [(CWPHYMode, String)] = [
    (.mode11a, "11a"),
    (.mode11b, "11b"),
    (.mode11g, "11g"),
    (.mode11n, "11n"),
    (.mode11ac, "11ac"),
    (.mode11ax, "11ax"),
    (.mode11be, "11be"),
]

func phyName(_ mode: CWPHYMode) -> Any {
    phyNames.first { $0.0 == mode }?.1 ?? NSNull()
}

func orNull(_ value: Any?) -> Any { value ?? NSNull() }

func networkJSON(_ network: CWNetwork) -> [String: Any] {
    [
        "ssid": orNull(network.ssid),
        "bssid": orNull(network.bssid),
        "rssi": network.rssiValue,
        "noise": network.noiseMeasurement,
        "channel": channelJSON(network.wlanChannel),
        "security": securityNames.filter { network.supportsSecurity($0.0) }.map { $0.1 },
        "phy": phyNames.filter { network.supportsPHYMode($0.0) }.map { $0.1 },
        "beaconInterval": network.beaconInterval,
        "countryCode": orNull(network.countryCode),
        "ibss": network.ibss,
        "ie": orNull(network.informationElementData?.base64EncodedString()),
    ]
}

func interfaceJSON(_ iface: CWInterface) -> [String: Any] {
    [
        "name": orNull(iface.interfaceName),
        "power": iface.powerOn(),
        "ssid": orNull(iface.ssid()),
        "bssid": orNull(iface.bssid()),
        "rssi": iface.rssiValue(),
        "noise": iface.noiseMeasurement(),
        "txRate": iface.transmitRate(),
        "txPower": iface.transmitPower(),
        "channel": channelJSON(iface.wlanChannel()),
        "phy": phyName(iface.activePHYMode()),
        "security": securityName(iface.security()),
        "countryCode": orNull(iface.countryCode()),
        "hardwareAddress": orNull(iface.hardwareAddress()),
        "connected": iface.wlanChannel() != nil && iface.rssiValue() != 0,
    ]
}

// MARK: - Location authorization

func authorizationName(_ status: CLAuthorizationStatus) -> String {
    switch status {
    case .notDetermined: return "not-determined"
    case .restricted: return "restricted"
    case .denied: return "denied"
    case .authorizedAlways, .authorizedWhenInUse: return "authorized"
    @unknown default: return "unknown"
    }
}

final class Authorizer: NSObject, CLLocationManagerDelegate {
    let manager = CLLocationManager()

    override init() {
        super.init()
        manager.delegate = self
    }

    var status: String {
        guard CLLocationManager.locationServicesEnabled() else { return "services-disabled" }
        return authorizationName(manager.authorizationStatus)
    }

    func request() {
        manager.requestWhenInUseAuthorization()
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        Output.send(["event": "authorization", "status": status])
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {}
}

// MARK: - Wi-Fi events

final class EventMonitor: NSObject, CWEventDelegate {
    private let client: CWWiFiClient

    init(client: CWWiFiClient) {
        self.client = client
        super.init()
        client.delegate = self
        for type in [CWEventType.powerDidChange, .ssidDidChange, .bssidDidChange, .linkDidChange, .countryCodeDidChange] {
            try? client.startMonitoringEvent(with: type)
        }
    }

    private func emit(_ type: String) {
        Output.send(["event": "wifi", "type": type])
    }

    func powerStateDidChangeForWiFiInterface(withName interfaceName: String) { emit("power") }
    func ssidDidChangeForWiFiInterface(withName interfaceName: String) { emit("ssid") }
    func bssidDidChangeForWiFiInterface(withName interfaceName: String) { emit("bssid") }
    func linkDidChangeForWiFiInterface(withName interfaceName: String) { emit("link") }
    func countryCodeDidChangeForWiFiInterface(withName interfaceName: String) { emit("country") }
}

// MARK: - Command handling

final class Helper {
    let client = CWWiFiClient.shared()
    let authorizer = Authorizer()
    // Scans block for seconds and must not overlap, so they get a serial queue of their own.
    let wifiQueue = DispatchQueue(label: "airscanner.wifi")
    // Link readings use a second client and queue so they keep flowing during a scan.
    let linkClient = CWWiFiClient()
    let linkQueue = DispatchQueue(label: "airscanner.link")
    var monitor: EventMonitor?

    func start() {
        monitor = EventMonitor(client: client)
        Output.send(["event": "ready", "version": helperVersion, "authorization": authorizer.status])

        let reader = Thread { [unowned self] in
            while let line = readLine(strippingNewline: true) {
                self.handle(line: line)
            }
            exit(0) // stdin closed: the app is gone.
        }
        reader.stackSize = 1 << 20
        reader.start()
    }

    private func handle(line: String) {
        guard !line.isEmpty else { return }
        guard let data = line.data(using: .utf8),
              let request = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let command = request["cmd"] as? String
        else {
            Output.fail(nil, code: "bad-request", message: "Malformed request")
            return
        }
        let id = request["id"]

        switch command {
        case "status":
            DispatchQueue.main.async { Output.reply(id, data: self.statusJSON()) }
        case "authorize":
            DispatchQueue.main.async {
                self.authorizer.request()
                Output.reply(id, data: self.statusJSON())
            }
        case "interface":
            linkQueue.async {
                guard let iface = self.linkClient.interface() else {
                    Output.fail(id, code: "no-interface", message: "No Wi-Fi interface found")
                    return
                }
                Output.reply(id, data: interfaceJSON(iface))
            }
        case "channels":
            wifiQueue.async {
                guard let iface = self.client.interface() else {
                    Output.fail(id, code: "no-interface", message: "No Wi-Fi interface found")
                    return
                }
                let channels = (iface.supportedWLANChannels() ?? []).map { channelJSON($0) }
                Output.reply(id, data: ["channels": channels])
            }
        case "scan":
            let cachedOnly = request["cached"] as? Bool ?? false
            wifiQueue.async { self.scan(id: id, cachedOnly: cachedOnly) }
        case "quit":
            exit(0)
        default:
            Output.fail(id, code: "unknown-command", message: "Unknown command: \(command)")
        }
    }

    private func statusJSON() -> [String: Any] {
        [
            "version": helperVersion,
            "authorization": authorizer.status,
            "interface": orNull(client.interface()?.interfaceName),
            "power": client.interface()?.powerOn() ?? false,
        ]
    }

    private func scan(id: Any?, cachedOnly: Bool) {
        guard let iface = client.interface() else {
            Output.fail(id, code: "no-interface", message: "No Wi-Fi interface found")
            return
        }
        guard iface.powerOn() else {
            Output.fail(id, code: "power-off", message: "Wi-Fi is turned off")
            return
        }

        var networks: Set<CWNetwork> = []
        var cached = cachedOnly
        if cachedOnly {
            networks = iface.cachedScanResults() ?? []
        } else {
            do {
                networks = try iface.scanForNetworks(withSSID: nil, includeHidden: true)
            } catch {
                // The radio is often busy (another scan in flight); the cache is still useful.
                if let fallback = iface.cachedScanResults(), !fallback.isEmpty {
                    networks = fallback
                    cached = true
                } else {
                    let nsError = error as NSError
                    Output.fail(id, code: "scan-failed", message: "\(nsError.localizedDescription) (\(nsError.code))")
                    return
                }
            }
        }

        Output.reply(id, data: [
            "timestamp": Int(Date().timeIntervalSince1970 * 1000),
            "cached": cached,
            "authorization": authorizer.status,
            "interface": interfaceJSON(iface),
            "networks": networks.map(networkJSON),
        ])
    }
}

// MARK: - Entry point

setvbuf(stdout, nil, _IOLBF, 0)
signal(SIGPIPE, SIG_IGN)

let application = NSApplication.shared
application.setActivationPolicy(.accessory)

let helper = Helper()
helper.start()
application.run()
