// Parser for the 802.11 information elements carried in beacons and probe responses.
// CoreWLAN exposes only a summary of each network; the raw elements add channel load,
// exact security suites, stream counts and Wi-Fi 6/7 capabilities.

import type { ChannelWidth, PowerClass, RoamingSupport } from './types'

export interface RsnInfo {
  pairwise: string[]
  akms: string[]
  pmfRequired: boolean
  pmfCapable: boolean
}

export interface ParsedIE {
  /** Legacy rates in Mbps. */
  rates: number[]
  ht: { streams: number; width40: boolean; shortGi: boolean } | null
  /** Secondary channel position for 40 MHz operation. */
  htSecondary: 'above' | 'below' | null
  vht: { streams: number; maxMcs: 7 | 8 | 9; shortGi: boolean } | null
  he: { streams: number; maxMcs: 7 | 9 | 11 } | null
  eht: { streams: number; maxMcs: 9 | 11 | 13; width320: boolean } | null
  /** Operating width and center channel from the EHT Operation element. */
  ehtOperation: { width: ChannelWidth; centerChannel: number } | null
  bssLoad: { stationCount: number; utilization: number } | null
  rsn: RsnInfo | null
  /** Legacy WPA (version 1) element. */
  wpa: { pairwise: string[]; akms: string[] } | null
  wps: boolean
  oweTransition: boolean
  country: string | null
  /** Fast-roaming aids the access point announces: 802.11k, 802.11v and 802.11r. */
  roaming: RoamingSupport
  /** Wi-Fi 7 multi-link operation: the AP is one of several links of a multi-link device. */
  mlo: { mldAddress: string | null; maxLinks: number | null } | null
  /** From HE Operation: the BSS colour, and on 6 GHz the power class the AP runs under. */
  bssColor: number | null
  powerClass: PowerClass | null
}

const CIPHERS: Record<number, string> = {
  1: 'WEP-40',
  2: 'TKIP',
  4: 'CCMP',
  5: 'WEP-104',
  8: 'GCMP',
  9: 'GCMP-256',
  10: 'CCMP-256',
}

const AKMS: Record<number, string> = {
  1: '802.1X',
  2: 'PSK',
  3: 'FT-802.1X',
  4: 'FT-PSK',
  5: '802.1X-SHA256',
  6: 'PSK-SHA256',
  8: 'SAE',
  9: 'FT-SAE',
  11: 'SUITE-B',
  12: 'SUITE-B-192',
  13: 'FT-802.1X-SHA384',
  18: 'OWE',
  24: 'SAE-EXT',
  25: 'FT-SAE-EXT',
}

export function decodeBase64(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function u16(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8)
}

function u32(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0
}

/** Reads a suite list: a 16-bit count followed by 4-byte OUI+type selectors. */
function readSuites(
  bytes: Uint8Array,
  offset: number,
  names: Record<number, string>,
): { values: string[]; next: number } | null {
  if (offset + 2 > bytes.length) return null
  const count = u16(bytes, offset)
  const next = offset + 2 + count * 4
  if (next > bytes.length) return null
  const values: string[] = []
  for (let i = 0; i < count; i++) {
    const name = names[bytes[offset + 2 + i * 4 + 3]]
    if (name && !values.includes(name)) values.push(name)
  }
  return { values, next }
}

function parseRsn(body: Uint8Array): RsnInfo | null {
  // version(2) group(4) pairwise-list akm-list capabilities(2); everything after version
  // is optional and defaults to CCMP / 802.1X.
  if (body.length < 2) return null
  const info: RsnInfo = { pairwise: ['CCMP'], akms: ['802.1X'], pmfRequired: false, pmfCapable: false }
  if (body.length < 8) return info
  const pairwise = readSuites(body, 6, CIPHERS)
  if (!pairwise) return info
  info.pairwise = pairwise.values
  const akms = readSuites(body, pairwise.next, AKMS)
  if (!akms) return info
  info.akms = akms.values
  if (akms.next + 2 <= body.length) {
    const capabilities = u16(body, akms.next)
    info.pmfRequired = (capabilities & 0x40) !== 0
    info.pmfCapable = (capabilities & 0x80) !== 0
  }
  return info
}

function parseWpa(body: Uint8Array): ParsedIE['wpa'] {
  // After the 4-byte OUI+type: version(2) group(4) pairwise-list akm-list.
  const info = { pairwise: ['TKIP'], akms: ['PSK'] }
  const pairwise = readSuites(body, 10, CIPHERS)
  if (!pairwise) return info
  info.pairwise = pairwise.values
  const akms = readSuites(body, pairwise.next, AKMS)
  if (akms) info.akms = akms.values
  return info
}

/** Highest spatial stream count in a 2-bits-per-stream MCS map, and the best MCS tier seen. */
function readMcsMap(map: number): { streams: number; tier: number } {
  let streams = 0
  let tier = 0
  for (let nss = 1; nss <= 8; nss++) {
    const value = (map >> ((nss - 1) * 2)) & 0x3
    if (value === 3) continue
    streams = nss
    tier = Math.max(tier, value)
  }
  return { streams, tier }
}

function parseHt(body: Uint8Array): ParsedIE['ht'] {
  if (body.length < 7) return null
  const capabilities = u16(body, 0)
  let streams = 0
  for (let i = 0; i < 4; i++) if (body[3 + i] !== 0) streams = i + 1
  if (streams === 0) return null
  const width40 = (capabilities & 0x02) !== 0
  const shortGi = (capabilities & (width40 ? 0x40 : 0x20)) !== 0
  return { streams, width40, shortGi }
}

function parseVht(body: Uint8Array): ParsedIE['vht'] {
  if (body.length < 12) return null
  const capabilities = u32(body, 0)
  // Tx map: what the AP can send to us.
  const { streams, tier } = readMcsMap(u16(body, 8))
  if (streams === 0) return null
  return { streams, maxMcs: ([7, 8, 9] as const)[tier], shortGi: (capabilities & 0x60) !== 0 }
}

/** PHY capability bits that decide which MCS maps follow in HE/EHT capabilities. */
function heWidthBits(body: Uint8Array): { wide: boolean; width160: boolean; width80p80: boolean } {
  const phy0 = body[6] ?? 0
  return { wide: (phy0 & 0x06) !== 0, width160: (phy0 & 0x08) !== 0, width80p80: (phy0 & 0x10) !== 0 }
}

function parseHe(body: Uint8Array): ParsedIE['he'] {
  // MAC capabilities (6) + PHY capabilities (11), then Rx/Tx MCS maps per width.
  if (body.length < 21) return null
  const { width160 } = heWidthBits(body)
  let best = readMcsMap(u16(body, 19))
  if (width160 && body.length >= 25) {
    const wide = readMcsMap(u16(body, 23))
    if (wide.streams > 0) best = { streams: Math.max(best.streams, wide.streams), tier: Math.max(best.tier, wide.tier) }
  }
  if (best.streams === 0) return null
  return { streams: best.streams, maxMcs: ([7, 9, 11] as const)[best.tier] }
}

function parseEht(body: Uint8Array, heBody: Uint8Array | null): ParsedIE['eht'] {
  // MAC capabilities (2) + PHY capabilities (9), then one 3-byte map per supported width:
  // ≤80, then 160 (if HE says so), then 320 (if EHT says so). Each byte packs the max
  // Rx/Tx streams for MCS 0–9, 10–11 and 12–13.
  if (body.length < 14) return null
  const width320 = (body[2] & 0x02) !== 0
  const width160 = heBody ? heWidthBits(heBody).width160 : false
  const maps = 1 + (width160 ? 1 : 0) + (width320 ? 1 : 0)

  let streams = 0
  let maxMcs: 9 | 11 | 13 = 9
  for (let m = 0; m < maps; m++) {
    const offset = 11 + m * 3
    if (offset + 3 > body.length) break
    const tiers = [body[offset] >> 4, body[offset + 1] >> 4, body[offset + 2] >> 4]
    streams = Math.max(streams, ...tiers)
    if (tiers[2] > 0) maxMcs = 13
    else if (tiers[1] > 0 && maxMcs < 11) maxMcs = 11
  }
  if (streams === 0) return null
  return { streams, maxMcs, width320 }
}

function parseEhtOperation(body: Uint8Array): ParsedIE['ehtOperation'] {
  // parameters(1) basic MCS set(4) [control(1) ccfs0(1) ccfs1(1)]
  if (body.length < 8 || (body[0] & 0x01) === 0) return null
  const width = ([20, 40, 80, 160, 320] as const)[body[5] & 0x07]
  if (!width) return null
  // ccfs1 is the center of the full channel for 160/320 MHz; ccfs0 otherwise.
  const centerChannel = width >= 160 && body[7] !== 0 ? body[7] : body[6]
  return { width, centerChannel }
}

const hex = (byte: number): string => byte.toString(16).padStart(2, '0')

/** Radio Measurement (802.11k) is on when the element is there and announces any capability. */
function parseRadioMeasurement(body: Uint8Array): boolean {
  return body.length >= 1 && body.some((byte) => byte !== 0)
}

/** Basic Multi-Link element (after the extension id): who the links belong to and how many may run at once. */
function parseMultiLink(body: Uint8Array): ParsedIE['mlo'] {
  if (body.length < 3) return null
  const control = u16(body, 0)
  // Type 0 is the basic variant, the one beacons carry; the others describe single exchanges.
  if ((control & 0x07) !== 0) return null
  const info = body.subarray(2)
  const length = info[0]
  if (length < 7 || info.length < length) return { mldAddress: null, maxLinks: null }
  const mldAddress = Array.from(info.subarray(1, 7), hex).join(':')
  // Optional fields follow in this order, each present when its bit of the control field is set.
  let offset = 7
  if (control & 0x0010) offset += 1 // link id
  if (control & 0x0020) offset += 1 // BSS parameters change count
  if (control & 0x0040) offset += 2 // medium synchronization delay
  if (control & 0x0080) offset += 2 // EML capabilities
  const maxLinks = control & 0x0100 && offset + 2 <= length ? (u16(info, offset) & 0x0f) + 1 : null
  return { mldAddress, maxLinks }
}

const POWER_CLASSES: (PowerClass | null)[] = ['lpi', 'sp', 'vlp', 'lpi', 'sp']

/** HE Operation (after the extension id): the BSS colour and, on 6 GHz, the regulatory power class. */
function parseHeOperation(body: Uint8Array): { bssColor: number | null; powerClass: PowerClass | null } {
  if (body.length < 6) return { bssColor: null, powerClass: null }
  const parameters = body[0] | (body[1] << 8) | (body[2] << 16)
  const bssColor = body[3] & 0x3f
  let offset = 6
  if (parameters & (1 << 14)) offset += 3 // VHT operation information
  if (parameters & (1 << 15)) offset += 1 // co-hosted BSS
  let powerClass: PowerClass | null = null
  if (parameters & (1 << 17) && offset + 5 <= body.length) powerClass = POWER_CLASSES[(body[offset + 1] >> 3) & 0x07] ?? null
  return { bssColor: bssColor === 0 ? null : bssColor, powerClass }
}

export function parseInformationElements(bytes: Uint8Array): ParsedIE {
  const parsed: ParsedIE = {
    rates: [],
    ht: null,
    htSecondary: null,
    vht: null,
    he: null,
    eht: null,
    ehtOperation: null,
    bssLoad: null,
    rsn: null,
    wpa: null,
    wps: false,
    oweTransition: false,
    country: null,
    roaming: { k: false, v: false, r: false },
    mlo: null,
    bssColor: null,
    powerClass: null,
  }
  let heBody: Uint8Array | null = null
  let ehtBody: Uint8Array | null = null

  let offset = 0
  while (offset + 2 <= bytes.length) {
    const id = bytes[offset]
    const length = bytes[offset + 1]
    const end = offset + 2 + length
    if (end > bytes.length) break
    const body = bytes.subarray(offset + 2, end)
    offset = end

    switch (id) {
      case 1: // Supported Rates
      case 50: // Extended Supported Rates
        for (const raw of body) {
          const units = raw & 0x7f
          // Values from 123 up are BSS membership selectors, not rates.
          if (units > 0 && units < 123) parsed.rates.push(units / 2)
        }
        break
      case 7: // Country
        if (body.length >= 2) {
          const code = String.fromCharCode(body[0], body[1])
          if (/^[A-Z]{2}$/.test(code)) parsed.country = code
        }
        break
      case 11: // BSS Load
        if (body.length >= 3) parsed.bssLoad = { stationCount: u16(body, 0), utilization: body[2] / 255 }
        break
      case 45:
        parsed.ht = parseHt(body)
        break
      case 48:
        parsed.rsn = parseRsn(body)
        break
      case 54: // Mobility Domain: fast transition (802.11r)
        if (body.length >= 3) parsed.roaming.r = true
        break
      case 70: // RM Enabled Capabilities (802.11k)
        if (parseRadioMeasurement(body)) parsed.roaming.k = true
        break
      case 127: // Extended Capabilities: bit 19 is BSS transition (802.11v)
        if (body.length >= 3 && (body[2] & 0x08) !== 0) parsed.roaming.v = true
        break
      case 61: // HT Operation
        if (body.length >= 2) {
          const secondary = body[1] & 0x03
          parsed.htSecondary = secondary === 1 ? 'above' : secondary === 3 ? 'below' : null
        }
        break
      case 191:
        parsed.vht = parseVht(body)
        break
      case 221: // Vendor specific
        if (body.length >= 4) {
          const oui = (body[0] << 16) | (body[1] << 8) | body[2]
          if (oui === 0x0050f2 && body[3] === 1) parsed.wpa = parseWpa(body)
          else if (oui === 0x0050f2 && body[3] === 4) parsed.wps = true
          else if (oui === 0x506f9a && body[3] === 0x1c) parsed.oweTransition = true
        }
        break
      case 255: // Element ID extension
        if (body.length >= 1) {
          const extension = body[0]
          const rest = body.subarray(1)
          if (extension === 35) heBody = rest
          else if (extension === 108) ehtBody = rest
          else if (extension === 106) parsed.ehtOperation = parseEhtOperation(rest)
          else if (extension === 107) parsed.mlo = parseMultiLink(rest) ?? parsed.mlo
          else if (extension === 36) Object.assign(parsed, parseHeOperation(rest))
        }
        break
    }
  }

  // A fast-transition key suite says the same as the Mobility Domain element.
  if (parsed.rsn?.akms.some((akm) => akm.startsWith('FT-'))) parsed.roaming.r = true
  // EHT's layout depends on HE's width bits, so both wait until every element is read.
  if (heBody) parsed.he = parseHe(heBody)
  if (ehtBody) parsed.eht = parseEht(ehtBody, heBody)
  return parsed
}

// ---------------------------------------------------------------------------------------
// Theoretical maximum PHY rate

// Mbps per spatial stream at the shortest guard interval, indexed by channel width.
const HT_RATE: Record<number, [number, number]> = { 20: [65, 72.2], 40: [135, 150] } // [long GI, short GI]
const VHT_RATE: Record<number, Record<number, number>> = {
  7: { 20: 72.2, 40: 150, 80: 325, 160: 650 },
  8: { 20: 86.7, 40: 180, 80: 390, 160: 780 },
  9: { 20: 86.7, 40: 200, 80: 433.3, 160: 866.7 },
}
const HE_RATE: Record<number, Record<number, number>> = {
  7: { 20: 86, 40: 172.1, 80: 360.3, 160: 720.6, 320: 1441.2 },
  9: { 20: 114.7, 40: 229.4, 80: 480.4, 160: 960.8, 320: 1921.5 },
  11: { 20: 143.4, 40: 286.8, 80: 600.5, 160: 1201, 320: 2402 },
  13: { 20: 172.1, 40: 344.1, 80: 720.6, 160: 1441.2, 320: 2882.4 },
}

export interface RateEstimate {
  /** Mbps, rounded to one decimal. */
  rateMbps: number
  streams: number
}

/** Best rate the AP's advertised capabilities allow at its operating `width`. */
export function estimateMaxRate(ie: ParsedIE, width: ChannelWidth): RateEstimate | null {
  const candidates: RateEstimate[] = []
  if (ie.eht) {
    const capped = Math.min(width, ie.eht.width320 ? 320 : 160)
    candidates.push({ rateMbps: HE_RATE[ie.eht.maxMcs][capped] * ie.eht.streams, streams: ie.eht.streams })
  }
  if (ie.he) {
    const capped = Math.min(width, 160)
    candidates.push({ rateMbps: HE_RATE[ie.he.maxMcs][capped] * ie.he.streams, streams: ie.he.streams })
  }
  if (ie.vht) {
    const capped = Math.min(width, 160)
    const rate = VHT_RATE[ie.vht.maxMcs][capped] * (ie.vht.shortGi ? 1 : 0.9)
    candidates.push({ rateMbps: rate * ie.vht.streams, streams: ie.vht.streams })
  }
  if (ie.ht) {
    const capped = ie.ht.width40 ? Math.min(width, 40) : 20
    candidates.push({ rateMbps: HT_RATE[capped][ie.ht.shortGi ? 1 : 0] * ie.ht.streams, streams: ie.ht.streams })
  }
  if (ie.rates.length > 0) candidates.push({ rateMbps: Math.max(...ie.rates), streams: 1 })
  if (candidates.length === 0) return null
  const best = candidates.reduce((a, b) => (b.rateMbps > a.rateMbps ? b : a))
  return { rateMbps: Math.round(best.rateMbps * 10) / 10, streams: best.streams }
}
