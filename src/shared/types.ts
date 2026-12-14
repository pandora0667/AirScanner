// Types shared by the main process, the preload bridge and the renderer.

export type Band = '2.4' | '5' | '6'
export type ChannelWidth = 20 | 40 | 80 | 160 | 320
export const BANDS: Band[] = ['2.4', '5', '6']

export interface ChannelInfo {
  /** Primary channel number. */
  number: number
  band: Band
  width: ChannelWidth
  /** Frequency span the BSS occupies, in MHz. */
  lowMHz: number
  highMHz: number
}

export type Authorization =
  | 'authorized'
  | 'not-determined'
  | 'denied'
  | 'restricted'
  | 'services-disabled'
  | 'unknown'

// ---------------------------------------------------------------------------------------
// Security

export type SecurityProtocol = 'open' | 'owe' | 'wep' | 'wpa' | 'wpa2' | 'wpa3'

/**
 * How well a network's encryption protects its traffic.
 * open: none · broken: WEP · weak: WPA1/TKIP only · fair: WPA2 that still allows WPA1/TKIP ·
 * good: WPA2-AES, WPA2/WPA3 transition, OWE · strong: WPA3 only.
 */
export type SecurityLevel = 'open' | 'broken' | 'weak' | 'fair' | 'good' | 'strong'

export interface SecurityInfo {
  /** Display label such as "WPA2/WPA3 Personal". Protocol names are not translated. */
  label: string
  level: SecurityLevel
  protocols: SecurityProtocol[]
  enterprise: boolean
  /** Pairwise ciphers, e.g. ["CCMP"]. Empty when the beacon data is unavailable. */
  ciphers: string[]
  /** Protected Management Frames (802.11w). null when unknown. */
  pmf: 'required' | 'capable' | 'none' | null
  /** Wi-Fi Protected Setup advertised. */
  wps: boolean
}

// ---------------------------------------------------------------------------------------
// Networks

export type WifiGeneration = 'wifi7' | 'wifi6e' | 'wifi6' | 'wifi5' | 'wifi4' | 'legacy'

export interface WifiNetwork {
  /** BSSID when macOS reveals it, otherwise a per-scan placeholder id. */
  id: string
  ssid: string | null
  /** The AP does not broadcast its name. Only meaningful when `identified` is true. */
  hidden: boolean
  bssid: string | null
  /** False when Location Services is not granted and macOS withholds SSID/BSSID. */
  identified: boolean
  vendor: string | null
  /** BSSID is locally administered, so it has no registered vendor. */
  localMac: boolean
  rssi: number
  /** Signal-to-noise ratio in dB, using the noise floor measured by this Mac. */
  snr: number | null
  /** True when `snr` uses the noise floor of the Mac's current channel as an approximation. */
  snrEstimated: boolean
  channel: ChannelInfo
  security: SecurityInfo
  generation: WifiGeneration
  /** Highest 802.11 amendment advertised, e.g. "802.11ax". */
  standard: string
  /** Theoretical maximum PHY rate for the advertised capabilities, in Mbps. */
  maxRateMbps: number | null
  streams: number | null
  /** Channel utilization reported by the AP (0–1). */
  utilization: number | null
  /** Number of associated clients reported by the AP. */
  stationCount: number | null
  beaconInterval: number
  countryCode: string | null
  ibss: boolean
  firstSeen: number
  lastSeen: number
  /** Seen in the most recent scan. */
  active: boolean
  connected: boolean
  /** Fast-roaming aids the access point announces. Absent when its beacon could not be read. */
  roaming?: RoamingSupport
  /** Wi-Fi 7 multi-link operation: the device this access point is a link of, and how many links may run at once. */
  mlo?: { mldAddress: string | null; maxLinks: number | null } | null
  /** Wi-Fi 6 BSS colour, which lets overlapping networks on one channel ignore each other. */
  bssColor?: number | null
  /** The 6 GHz power class the access point runs under. */
  powerClass?: PowerClass | null
}

export interface RoamingSupport {
  /** 802.11k: radio measurement, by which a client learns of neighbouring access points. */
  k: boolean
  /** 802.11v: BSS transition management, by which the network suggests a better one. */
  v: boolean
  /** 802.11r: fast transition, which shortens the handshake when moving between them. */
  r: boolean
}

/** 6 GHz regulatory power class: low power indoor, standard power, very low power. */
export type PowerClass = 'lpi' | 'sp' | 'vlp'

/** The link as it was on one side of a roam. */
export interface RoamPoint {
  bssid: string | null
  channel: number | null
  band: Band | null
  rssi: number | null
}

export interface RoamEvent {
  t: number
  ssid: string | null
  /** roam: on to another access point of the same network. reconnect: back on the same one after a drop. */
  kind: 'roam' | 'reconnect'
  from: RoamPoint
  to: RoamPoint
  /** How long the link was seen down in between, in ms; 0 when it never was. */
  gapMs: number
}

export interface LinkInfo {
  interfaceName: string | null
  power: boolean
  connected: boolean
  ssid: string | null
  bssid: string | null
  rssi: number | null
  noise: number | null
  snr: number | null
  /** Negotiated transmit rate in Mbps. */
  txRate: number | null
  /** Transmit power in mW. */
  txPower: number | null
  channel: ChannelInfo | null
  standard: string | null
  security: string | null
  /**
   * Set when the interface itself reports one of the weak kinds of security for the
   * network in use: no encryption, WEP, or the first WPA. Known without a scan and
   * without Location Services, unlike everything a beacon tells.
   */
  weakSecurity?: 'open' | 'broken' | 'weak' | null
  countryCode: string | null
  hardwareAddress: string | null
}

export interface SignalSample {
  t: number
  rssi: number
}

export interface LinkSample {
  t: number
  rssi: number
  noise: number | null
  txRate: number | null
}

export interface SignalHistory {
  /** Per-network samples keyed by network id, one per scan in which it was seen. */
  networks: Record<string, SignalSample[]>
  /** Dense samples of the connected link. */
  link: LinkSample[]
  /** The networks the user follows on the Signal chart: network id to colour slot. */
  tracked?: Record<string, number>
  /**
   * The networks whose readings are kept when they leave the list (followed, or used
   * within the day): what to call them while out of range, and when this Mac was last
   * connected to them (0: never).
   */
  kept?: Record<string, { ssid: string | null; channel: number; band: Band; connectedAt: number }>
}

/** test: held off while a speed test runs, so scanning cannot distort its measurements. */
export type PauseReason = 'user' | 'background' | 'suspended' | 'test' | null

export interface ScanState {
  /** The latest moves between access points of the network in use, newest first. */
  roams?: RoamEvent[]
  helper: 'starting' | 'ready' | 'unavailable'
  /** Location Services status as the helper reports it. */
  authorization: Authorization
  /**
   * macOS is revealing network names and BSSIDs. Judged from the scan data itself, which
   * is what matters; `authorization` only explains why when it is false.
   */
  identified: boolean
  scanning: boolean
  paused: PauseReason
  /** Interval currently in effect, after battery and background adjustments. */
  effectiveIntervalSec: number
  lastScanAt: number | null
  lastScanDurationMs: number | null
  scanCount: number
  error: { code: string; message: string } | null
  /** Scans that have failed in a row; 0 after one that worked. */
  failures?: number
  /** The last scan could not run and returned what the system still had from an earlier one. */
  cached?: boolean
  link: LinkInfo | null
  networks: WifiNetwork[]
  findings: SecurityFinding[]
  /** Regulatory domain in effect (from the connected AP or the strongest beacons). */
  countryCode: string | null
  /** 20 MHz primary channels this Mac may use, per band, in the current domain. */
  supportedChannels: Record<Band, number[]>
}

// ---------------------------------------------------------------------------------------
// Security findings and alerts

export type Severity = 'high' | 'medium' | 'low' | 'info'

export type FindingKind =
  | 'evil-twin'
  | 'unfamiliar-ap'
  | 'lookalike-ssid'
  | 'security-downgrade'
  | 'connected-open'
  | 'connected-weak'
  | 'open-network'
  | 'wep-network'
  | 'weak-encryption'
  | 'mixed-vendors'
  | 'wps-enabled'

export interface SecurityFinding {
  /** Stable across scans so a finding is only announced once. */
  id: string
  kind: FindingKind
  severity: Severity
  ssid: string | null
  networkIds: string[]
  involvesConnected: boolean
  /** Values interpolated into the localized description. */
  params: Record<string, string | number>
}

export type AlertKind =
  | 'new-network'
  | 'new-device'
  | 'ssid-changed'
  | 'signal-low'
  | 'signal-recovered'
  | 'threat'
  | 'report-generated'
  | 'report-failed'

export interface AlertEvent {
  id: string
  t: number
  kind: AlertKind
  severity: Severity
  params: Record<string, string | number>
  /** Set for `threat` alerts. */
  finding?: SecurityFinding
}

// ---------------------------------------------------------------------------------------
// Connection details, router and devices

export interface ConnectionDetails {
  interfaceName: string | null
  ipv4: string | null
  subnetMask: string | null
  /** Prefix length of `subnetMask`. */
  prefix: number | null
  ipv6: string[]
  gateway: string | null
  gatewayMac: string | null
  gatewayVendor: string | null
  dnsServers: string[]
  searchDomains: string[]
  dhcp: {
    enabled: boolean
    server: string | null
    leaseStart: number | null
    leaseEnd: number | null
  }
  macAddress: string | null
  mtu: number | null
  link: LinkInfo | null
}

export interface PublicIpInfo {
  ip: string
  /** Two-letter country reported by the lookup service. */
  country: string | null
  /** Edge location code of the lookup service. */
  colo: string | null
}

export interface RouterInfo {
  found: boolean
  friendlyName: string | null
  manufacturer: string | null
  modelName: string | null
  modelNumber: string | null
  modelDescription: string | null
  firmware: string | null
  /** Raw SSDP SERVER header, which often carries OS and UPnP stack versions. */
  server: string | null
  presentationUrl: string | null
}

export interface LanDevice {
  ip: string
  mac: string
  hostname: string | null
  /** The name the user gave this device. Shown in place of `hostname`. */
  label?: string | null
  /** The device did not answer this time: `hostname` is the name it gave on an earlier scan. */
  nameRemembered?: boolean
  vendor: string | null
  localMac: boolean
  isSelf: boolean
  isGateway: boolean
  /** Not present in earlier scans of this network. */
  isNew: boolean
  firstSeen: number
  /** The TCP ports the device accepted a connection on when its services were last looked for. Absent until then. */
  ports?: number[]
}

export interface DeviceScanResult {
  t: number
  /**
   * macOS showed this app nothing of the network: the router was probed and is in
   * neither view of the neighbour table, so only this Mac could be listed.
   */
  blocked: boolean
  subnet: string
  /** True when the subnet was larger than the scan limit and only part of it was probed. */
  truncated: boolean
  devices: LanDevice[]
}

export interface DeviceScanProgress {
  done: number
  total: number
}

// ---------------------------------------------------------------------------------------
// Quality test

export interface PingStats {
  target: string
  sent: number
  received: number
  /** 0–1 */
  loss: number
  minMs: number | null
  avgMs: number | null
  maxMs: number | null
  /** Mean absolute difference between consecutive round-trip times. */
  jitterMs: number | null
}

/** What the traffic to the internet leaves this Mac through: Wi-Fi, a VPN's tunnel, or another connection (wired, tethered). */
export type RouteKind = 'wifi' | 'vpn' | 'other'

export interface TestRoute {
  interfaceName: string
  kind: RouteKind
}

export interface QualityResult {
  id: string
  t: number
  /**
   * How the test's traffic left this Mac, where that could be told. Anything but Wi-Fi
   * means the figures are not the Wi-Fi network's alone. Results from before this was
   * recorded have none.
   */
  route?: TestRoute | null
  ssid: string | null
  bssid: string | null
  rssi: number | null
  noise: number | null
  txRate: number | null
  channel: ChannelInfo | null
  /** Latency to the local router: isolates the Wi-Fi hop. */
  gateway: PingStats | null
  /** Latency to the internet. */
  internet: PingStats | null
  downloadMbps: number | null
  uploadMbps: number | null
  /**
   * Latency to the internet while the download and the upload were running. Far above
   * the idle figure it means a queue is filling up on the way (bufferbloat): calls and
   * games stutter whenever something else uses the line. Older results have none.
   */
  loaded?: { download: PingStats | null; upload: PingStats | null } | null
  /** Stage that failed, if any, with the reason. */
  errors: Partial<Record<QualityStage, string>>
}

export type QualityStage = 'gateway' | 'internet' | 'download' | 'upload'

export interface QualityProgress {
  stage: QualityStage | 'done'
  /** 0–1 within the stage. */
  progress: number
  /** Live throughput during download/upload, Mbps. */
  currentMbps?: number
  partial: Partial<QualityResult>
}

// ---------------------------------------------------------------------------------------
// Site survey (heatmap and router placement)

export interface SurveyPoint {
  id: string
  /** Position on the plan, 0–1 from the top-left corner. */
  x: number
  y: number
  rssi: number
  noise: number | null
  txRate: number | null
  bssid: string | null
  t: number
}

export interface Survey {
  id: string
  name: string
  createdAt: number
  updatedAt: number
  ssid: string | null
  /** Floor plan as a data URL; null uses a blank grid. */
  floorPlan: string | null
  /** Width divided by height of the plan area. */
  aspect: number
  /** Where the router currently is, if the user marked it. */
  router: { x: number; y: number } | null
  points: SurveyPoint[]
}

export interface Measurement {
  rssi: number
  noise: number | null
  txRate: number | null
  bssid: string | null
  ssid: string | null
  samples: number
}

// ---------------------------------------------------------------------------------------
// Reports

export type ReportFormat = 'pdf' | 'csv' | 'json'

export interface ReportSchedule {
  enabled: boolean
  frequency: 'hourly' | 'daily' | 'weekly'
  /** Local time of day, "HH:MM". Used by daily and weekly schedules. */
  time: string
  /** 0 = Sunday. Used by weekly schedules. */
  weekday: number
  formats: ReportFormat[]
  /** Output folder; null means ~/Documents/AirScanner Reports. */
  folder: string | null
  email: {
    enabled: boolean
    to: string
    from: string
    host: string
    port: number
    /** Implicit TLS (usually port 465). Otherwise STARTTLS is required. */
    secure: boolean
    user: string
  }
  lastRunAt: number | null
}

export interface ReportResult {
  files: string[]
  emailed: boolean
  emailError: string | null
}

// ---------------------------------------------------------------------------------------
// Settings

export type Language = 'en' | 'ko'
export type Accent = 'blue' | 'purple' | 'pink' | 'orange' | 'green' | 'graphite'

export type NetworkColumn =
  | 'signal'
  | 'snr'
  | 'channel'
  | 'band'
  | 'width'
  | 'security'
  | 'generation'
  | 'maxRate'
  | 'utilization'
  | 'vendor'
  | 'bssid'
  | 'lastSeen'

export interface FavoriteNetwork {
  /** `ssid:<name>` for named networks, `bssid:<address>` for hidden ones. */
  key: string
  ssid: string | null
  bssid: string | null
  addedAt: number
}

export interface NotificationSettings {
  enabled: boolean
  signalDrop: boolean
  /** dBm below which the connected network counts as weak. */
  signalThreshold: number
  newNetwork: boolean
  /** A device that was not on this network before. */
  newDevice: boolean
  ssidChange: boolean
  threats: boolean
}

export interface Settings {
  language: 'system' | Language
  theme: 'system' | 'light' | 'dark'
  accent: Accent
  density: 'comfortable' | 'compact'
  columns: NetworkColumn[]
  scanIntervalSec: number
  /** How long a network stays listed after it stops appearing in scans. */
  retainLostSec: number
  /** What scanning does while no window is visible. */
  backgroundMode: 'pause' | 'slow' | 'normal'
  slowOnBattery: boolean
  showTray: boolean
  /** Keep the desktop widget supplied with the current network's name and status. */
  widget: boolean
  /** Minutes between looks at the devices on the network that the app takes by itself; 0 for never. */
  deviceWatchMin: number
  notifications: NotificationSettings
  favorites: FavoriteNetwork[]
  report: ReportSchedule
}

export type DeepPartial<T> = T extends (infer U)[]
  ? U[]
  : T extends object
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T

export interface AppInfo {
  version: string
  electron: string
  macos: string
  arch: string
  /** Resolved UI language after applying the "system" setting. */
  language: Language
  /** Stored data is encrypted with a key held in the macOS Keychain. */
  encryptionAvailable: boolean
  dataPath: string
  smtpPasswordSet: boolean
  /** A support mailbox is configured, so feedback can be sent. */
  supportAvailable: boolean
  /** A privacy policy page is configured, so the app can link to it. */
  privacyPolicyAvailable?: boolean
  /** This copy of the app has a desktop widget to feed (packaged app on macOS 14 or later). */
  widgetAvailable: boolean
  /** When the next scheduled report is due, or null if scheduling is off. */
  nextReportAt: number | null
  defaultReportFolder: string
}

export type SystemPane = 'location' | 'localNetwork' | 'network' | 'wifi' | 'notifications'
export type Page =
  | 'networks'
  | 'signal'
  | 'channels'
  | 'security'
  | 'survey'
  | 'quality'
  | 'diagnostics'
  | 'connection'
  | 'devices'
  | 'reports'
  | 'settings'
  | 'help'
