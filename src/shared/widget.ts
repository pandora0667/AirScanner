// What AirScanner tells its desktop widget (native/widget), and when it has something
// worth telling. The widget shows whatever it is given for up to an hour, so the
// snapshot only states what is current: a link the app has just read, counts from a
// scan that is recent, and a security verdict only for the network the Mac is on now.

import type { ScanState } from './types'

/** The document the widget decodes: `SnapshotFile` in native/widget/WidgetData.swift. */
export interface WidgetSnapshot {
  v: 2
  /** When the document was written (ms since 1970). */
  t: number
  lang: string
  connected: boolean
  ssid: string | null
  rssi: number | null
  channel: number | null
  band: string | null
  txRate: number | null
  /** When the link was last read from the radio; null when there is no reading to vouch for. */
  linkAt: number | null
  /** Networks in range; null until a recent scan can say. */
  networks: number | null
  /** Security findings that need attention; null until a scan has covered this network. */
  issues: number | null
  /** Scanning is paused, so missing counts are not about to arrive. */
  paused: boolean
}

export interface WidgetSnapshotInput {
  state: ScanState
  /** Resolved UI language, so the widget matches the app. */
  language: string
  now: number
  /** When `state.link` was read, and when the Mac last joined or left a network (0 = never). */
  linkReadAt: number
  linkChangedAt: number
}

/** A scan this old no longer describes the surroundings, unless the scan interval itself is longer. */
const SCAN_FRESH_MS = 5 * 60_000

export function buildWidgetSnapshot({ state, language, now, linkReadAt, linkChangedAt }: WidgetSnapshotInput): WidgetSnapshot {
  // Without the helper, `state.link` is only the last thing it said.
  const link = state.helper === 'ready' && linkReadAt > 0 ? state.link : null
  const connected = Boolean(link?.connected)

  const scannedAt = state.lastScanAt
  const scanFresh = scannedAt !== null && now - scannedAt <= Math.max(3 * state.effectiveIntervalSec * 1000, SCAN_FRESH_MS)
  // The verdict is about one network. A scan from before the Mac joined it says nothing,
  // and neither does one that did not see the access point the Mac is on: the analysis
  // judges the connection by that entry, so without it "no issues" would be a guess.
  const scanCoversLink =
    scanFresh &&
    scannedAt >= linkChangedAt &&
    state.networks.some((network) => network.active && network.identified && network.connected)

  return {
    v: 2,
    t: now,
    lang: language,
    connected,
    ssid: connected ? (link?.ssid ?? null) : null,
    rssi: connected && typeof link?.rssi === 'number' ? Math.round(link.rssi) : null,
    channel: connected ? (link?.channel?.number ?? null) : null,
    band: connected ? (link?.channel?.band ?? null) : null,
    txRate: connected ? (link?.txRate ?? null) : null,
    linkAt: link ? linkReadAt : null,
    networks: scanFresh ? state.networks.filter((network) => network.active).length : null,
    issues:
      connected && scanCoversLink && state.identified
        ? state.findings.filter((finding) => finding.severity === 'high' || finding.severity === 'medium').length
        : null,
    paused: state.paused !== null,
  }
}

/** Changes in this are written at once; anything else waits for the next routine write. */
export function widgetSnapshotIdentity(snapshot: WidgetSnapshot): string {
  return [snapshot.connected, snapshot.ssid, snapshot.channel, snapshot.band, snapshot.issues, snapshot.networks === null, snapshot.paused].join('|')
}
