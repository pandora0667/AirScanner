// Turns the helper's raw CoreWLAN output into the app's network model.

import { channelFrequency, makeChannel } from './channels'
import { decodeBase64, estimateMaxRate, parseInformationElements, type ParsedIE } from './ie'
import { describeSecurity, isLocalMac } from './security'
import { normalizeMac } from './signal'
import type { Authorization, Band, ChannelInfo, ChannelWidth, LinkInfo, RouteKind, WifiGeneration, WifiNetwork } from './types'

export interface RawChannel {
  number: number
  band: Band | null
  width: number | null
}

export interface RawNetwork {
  ssid: string | null
  bssid: string | null
  rssi: number
  noise: number
  channel: RawChannel | null
  security: string[]
  phy: string[]
  beaconInterval: number
  countryCode: string | null
  ibss: boolean
  /** Base64 information elements. */
  ie: string | null
}

export interface RawInterface {
  name: string | null
  power: boolean
  ssid: string | null
  bssid: string | null
  rssi: number
  noise: number
  txRate: number
  txPower: number
  channel: RawChannel | null
  phy: string | null
  security: string
  countryCode: string | null
  hardwareAddress: string | null
  connected: boolean
}

export interface RawScan {
  timestamp: number
  cached: boolean
  authorization: Authorization
  interface: RawInterface
  networks: RawNetwork[]
}

const WIDTHS: ChannelWidth[] = [20, 40, 80, 160, 320]

function toChannel(raw: RawChannel | null, ie: ParsedIE | null): ChannelInfo | null {
  if (!raw || !raw.band) return null
  let width = WIDTHS.includes(raw.width as ChannelWidth) ? (raw.width as ChannelWidth) : 20
  let centerMHz: number | undefined
  // CoreWLAN tops out at 160 MHz; a Wi-Fi 7 AP states its real width in EHT Operation.
  if (ie?.ehtOperation && ie.ehtOperation.width > width) {
    width = ie.ehtOperation.width
    centerMHz = channelFrequency(raw.band, ie.ehtOperation.centerChannel)
  }
  const secondaryAbove = ie?.htSecondary ? ie.htSecondary === 'above' : undefined
  return makeChannel(raw.band, raw.number, width, { centerMHz, secondaryAbove })
}

const SECURITY_LABELS: Record<string, string> = {
  none: 'Open',
  wep: 'WEP',
  'dynamic-wep': 'WEP',
  'wpa-personal': 'WPA Personal',
  'wpa-personal-mixed': 'WPA/WPA2 Personal',
  'wpa2-personal': 'WPA2 Personal',
  personal: 'WPA2/WPA3 Personal',
  'wpa-enterprise': 'WPA Enterprise',
  'wpa-enterprise-mixed': 'WPA/WPA2 Enterprise',
  'wpa2-enterprise': 'WPA2 Enterprise',
  enterprise: 'WPA2/WPA3 Enterprise',
  'wpa3-personal': 'WPA3 Personal',
  'wpa3-enterprise': 'WPA3 Enterprise',
  'wpa3-transition': 'WPA2/WPA3 Personal',
  owe: 'OWE',
  'owe-transition': 'Open + OWE',
}

/** The interface's security modes that are weak whatever else is true of the network. */
const WEAK_MODES: Record<string, NonNullable<LinkInfo['weakSecurity']>> = {
  none: 'open',
  wep: 'broken',
  'dynamic-wep': 'broken',
  'wpa-personal': 'weak',
  'wpa-enterprise': 'weak',
}

/** The interfaces a VPN brings: tunnels, IPsec and PPP. */
const VPN_INTERFACE = /^(utun|tun|tap|wg|ipsec|ppp|gpd)\d+$/

/**
 * What the interface that carries the traffic to the internet is, next to the Wi-Fi
 * interface. Null when it cannot be told: no route, or no Wi-Fi interface known to
 * compare with.
 */
export function routeKind(interfaceName: string | null, wifiInterface: string | null): RouteKind | null {
  if (!interfaceName) return null
  if (VPN_INTERFACE.test(interfaceName)) return 'vpn'
  if (!wifiInterface) return null
  return interfaceName === wifiInterface ? 'wifi' : 'other'
}

export function buildLink(raw: RawInterface): LinkInfo {
  const connected = raw.power && raw.connected
  const rssi = connected && raw.rssi !== 0 ? raw.rssi : null
  const noise = connected && raw.noise !== 0 ? raw.noise : null
  return {
    interfaceName: raw.name,
    power: raw.power,
    connected,
    ssid: connected ? raw.ssid : null,
    bssid: connected && raw.bssid ? normalizeMac(raw.bssid) : null,
    rssi,
    noise,
    snr: rssi !== null && noise !== null ? rssi - noise : null,
    txRate: connected && raw.txRate > 0 ? raw.txRate : null,
    txPower: connected && raw.txPower > 0 ? raw.txPower : null,
    channel: connected ? toChannel(raw.channel, null) : null,
    standard: connected && raw.phy ? `802.${raw.phy}` : null,
    security: connected ? (SECURITY_LABELS[raw.security] ?? null) : null,
    weakSecurity: connected ? (WEAK_MODES[raw.security] ?? null) : null,
    countryCode: raw.countryCode,
    hardwareAddress: raw.hardwareAddress ? normalizeMac(raw.hardwareAddress) : null,
  }
}

function generationOf(band: Band, phy: string[], ie: ParsedIE | null): { generation: WifiGeneration; standard: string } {
  const has = (mode: string) => phy.includes(mode)
  if (ie?.eht || has('11be')) return { generation: 'wifi7', standard: '802.11be' }
  if (ie?.he || has('11ax')) return { generation: band === '6' ? 'wifi6e' : 'wifi6', standard: '802.11ax' }
  if (ie?.vht || has('11ac')) return { generation: 'wifi5', standard: '802.11ac' }
  if (ie?.ht || has('11n')) return { generation: 'wifi4', standard: '802.11n' }
  if (band !== '2.4' || has('11a')) return { generation: 'legacy', standard: '802.11a' }
  const fast = ie ? ie.rates.some((r) => r > 11) : has('11g')
  return { generation: 'legacy', standard: fast ? '802.11g' : '802.11b' }
}

export type ScannedNetwork = Omit<WifiNetwork, 'firstSeen' | 'lastSeen' | 'active'>

/**
 * Converts one scan into networks. `vendorOf` resolves a normalized MAC address to its
 * manufacturer. Networks are de-duplicated by BSSID, keeping the strongest sighting.
 */
export function buildNetworks(
  scan: RawScan,
  link: LinkInfo,
  vendorOf: (mac: string) => string | null,
): ScannedNetwork[] {
  const result = new Map<string, ScannedNetwork>()
  const anonymousCounts = new Map<string, number>()
  // Strongest first, so anonymous ids stay as stable as they can between scans.
  const sorted = [...scan.networks].sort((a, b) => b.rssi - a.rssi)

  for (const raw of sorted) {
    const ie = raw.ie ? parseInformationElements(decodeBase64(raw.ie)) : null
    const channel = toChannel(raw.channel, ie)
    if (!channel) continue

    const bssid = raw.bssid ? normalizeMac(raw.bssid) : null
    let id = bssid
    if (!id) {
      const slot = `${channel.band}:${channel.number}`
      const index = anonymousCounts.get(slot) ?? 0
      anonymousCounts.set(slot, index + 1)
      id = `anon:${slot}:${index}`
    }
    if (result.has(id)) continue

    const connected = bssid !== null && bssid === link.bssid
    const sameBand = link.channel?.band === channel.band
    const snr = connected ? link.snr : link.noise !== null && sameBand ? raw.rssi - link.noise : null
    const rate = ie ? estimateMaxRate(ie, channel.width) : null
    const localMac = bssid ? isLocalMac(bssid) : false

    result.set(id, {
      id,
      ssid: raw.ssid && raw.ssid.length > 0 ? raw.ssid : null,
      // macOS withholds the BSSID together with the name, so a BSSID without a name
      // means the network really is hidden. The reported authorization status is not
      // used here: it can lag behind what the system actually hands over.
      hidden: bssid !== null && !(raw.ssid && raw.ssid.length > 0),
      bssid,
      identified: bssid !== null,
      vendor: bssid && !localMac ? vendorOf(bssid) : null,
      localMac,
      rssi: raw.rssi,
      snr,
      snrEstimated: snr !== null && !connected,
      channel,
      security: describeSecurity(raw.security, ie),
      ...generationOf(channel.band, raw.phy, ie),
      maxRateMbps: rate?.rateMbps ?? null,
      streams: rate?.streams ?? null,
      utilization: ie?.bssLoad?.utilization ?? null,
      stationCount: ie?.bssLoad?.stationCount ?? null,
      beaconInterval: raw.beaconInterval,
      countryCode: raw.countryCode ?? ie?.country ?? null,
      ibss: raw.ibss,
      connected,
      ...(ie ? { roaming: ie.roaming, mlo: ie.mlo, bssColor: ie.bssColor, powerClass: ie.powerClass } : {}),
    })
  }

  // Without Location access there is no BSSID to match, so fall back to the one network
  // on the link's channel whose signal agrees with the link's.
  const networks = [...result.values()]
  if (link.connected && link.channel && link.rssi !== null && !networks.some((n) => n.connected)) {
    const candidates = networks
      .filter((n) => !n.identified && n.channel.band === link.channel!.band && n.channel.number === link.channel!.number)
      .map((n) => ({ n, delta: Math.abs(n.rssi - link.rssi!) }))
      .filter((c) => c.delta <= 4)
      .sort((a, b) => a.delta - b.delta)
    if (candidates[0]) {
      candidates[0].n.connected = true
      candidates[0].n.snr = link.snr
      candidates[0].n.snrEstimated = false
    }
  }
  return networks
}
