// Channel ↔ frequency math, occupied spans, congestion scoring and channel recommendations.

import type { Band, ChannelInfo, ChannelWidth, WifiNetwork } from './types'

/** Center frequency (MHz) of a 20 MHz primary channel. */
export function channelFrequency(band: Band, channel: number): number {
  if (band === '2.4') return channel === 14 ? 2484 : 2407 + 5 * channel
  if (band === '5') return 5000 + 5 * channel
  return 5950 + 5 * channel
}

/** First channel of each contiguous 5 GHz range; bonded channels never straddle these. */
const FIVE_GHZ_RANGES: { first: number; last: number }[] = [
  { first: 36, last: 64 },
  { first: 100, last: 144 },
  { first: 149, last: 177 },
]

export interface SpanHint {
  /** 2.4 GHz 40 MHz only: whether the secondary channel sits above the primary. */
  secondaryAbove?: boolean
  /** Center frequency of the whole bonded channel, when the beacon states it. */
  centerMHz?: number
}

/** Frequency span occupied by the bonded channel that contains `primary`. */
export function channelSpan(
  band: Band,
  primary: number,
  width: ChannelWidth,
  hint: SpanHint = {},
): { lowMHz: number; highMHz: number } {
  const center = channelFrequency(band, primary)
  if (hint.centerMHz !== undefined && Math.abs(hint.centerMHz - center) <= width / 2) {
    return { lowMHz: hint.centerMHz - width / 2, highMHz: hint.centerMHz + width / 2 }
  }
  if (width === 20) return { lowMHz: center - 10, highMHz: center + 10 }

  if (band === '2.4') {
    // Only 40 MHz exists here. Without the beacon's offset, assume the conventional layout.
    const above = hint.secondaryAbove ?? primary <= 7
    return above ? { lowMHz: center - 10, highMHz: center + 30 } : { lowMHz: center - 30, highMHz: center + 10 }
  }

  const slots = width / 20
  if (band === '5') {
    const range = FIVE_GHZ_RANGES.find((r) => primary >= r.first && primary <= r.last)
    const index = range ? (primary - range.first) / 4 : NaN
    if (!range || !Number.isInteger(index)) return { lowMHz: center - width / 2, highMHz: center + width / 2 }
    const start = Math.floor(index / slots) * slots
    const lowMHz = channelFrequency('5', range.first + 4 * start) - 10
    return { lowMHz, highMHz: lowMHz + width }
  }

  const index = (primary - 1) / 4
  if (!Number.isInteger(index)) return { lowMHz: center - width / 2, highMHz: center + width / 2 }
  const start = Math.floor(index / slots) * slots
  const lowMHz = channelFrequency('6', 1 + 4 * start) - 10
  return { lowMHz, highMHz: lowMHz + width }
}

export function makeChannel(band: Band, number: number, width: ChannelWidth, hint?: SpanHint): ChannelInfo {
  return { number, band, width, ...channelSpan(band, number, width, hint) }
}

/** 5 GHz channels that require radar detection (DFS) in most regulatory domains. */
export function isDfsChannel(band: Band, channel: number): boolean {
  return band === '5' && channel >= 52 && channel <= 144
}

/** 6 GHz preferred scanning channels: where clients look first, so APs should sit on one. */
export function isPscChannel(band: Band, channel: number): boolean {
  return band === '6' && channel >= 5 && (channel - 5) % 16 === 0
}

// Countries whose 2.4 GHz band stops at channel 11. Everywhere else allows 1–13.
const ELEVEN_CHANNEL_COUNTRIES = new Set(['US', 'CA', 'MX', 'TW', 'CO', 'DO', 'GT', 'PA', 'PR', 'UZ'])

/** 20 MHz primary channels assumed when the hardware does not report its own list. */
export function defaultChannels(band: Band, countryCode: string | null): number[] {
  if (band === '2.4') {
    const last = countryCode && ELEVEN_CHANNEL_COUNTRIES.has(countryCode.toUpperCase()) ? 11 : 13
    return Array.from({ length: last }, (_, i) => i + 1)
  }
  if (band === '5') {
    const channels: number[] = []
    for (const range of [
      { first: 36, last: 64 },
      { first: 100, last: 144 },
      { first: 149, last: 165 },
    ]) {
      for (let ch = range.first; ch <= range.last; ch += 4) channels.push(ch)
    }
    return channels
  }
  const channels: number[] = []
  for (let ch = 1; ch <= 233; ch += 4) channels.push(ch)
  return channels
}

/** Frequency ranges drawn for each band. 5 GHz is three separate ranges. */
export function bandSegments(band: Band, channels: number[]): { lowMHz: number; highMHz: number }[] {
  if (band === '2.4') {
    const last = Math.max(13, ...channels.filter((c) => c <= 14))
    return [{ lowMHz: 2400, highMHz: channelFrequency('2.4', last) + 12 }]
  }
  if (band === '5') {
    return FIVE_GHZ_RANGES.map((r) => ({
      lowMHz: channelFrequency('5', r.first) - 10,
      highMHz: channelFrequency('5', r.last) + 10,
    }))
  }
  return [{ lowMHz: 5945, highMHz: 7125 }]
}

// ---------------------------------------------------------------------------------------
// Congestion scoring

export type CongestionLevel = 'clear' | 'light' | 'moderate' | 'heavy'

/**
 * How much a neighbour at `rssi` matters, 0–1. Squared so that a strong neighbour
 * outweighs several faint ones, which matches how airtime contention behaves.
 */
export function signalWeight(rssi: number): number {
  const linear = Math.min(1, Math.max(0, (rssi + 95) / 60))
  return linear * linear
}

export function congestionLevel(score: number): CongestionLevel {
  if (score < 0.15) return 'clear'
  if (score < 0.6) return 'light'
  if (score < 1.5) return 'moderate'
  return 'heavy'
}

interface Span {
  lowMHz: number
  highMHz: number
}

function overlapMHz(a: Span, b: Span): number {
  return Math.max(0, Math.min(a.highMHz, b.highMHz) - Math.max(a.lowMHz, b.lowMHz))
}

export interface SpanLoad {
  score: number
  level: CongestionLevel
  /** Networks whose span overlaps this one. */
  overlapping: number
  /** Of those, how many overlap only partially (adjacent-channel interference). */
  partial: number
  strongest: { ssid: string | null; rssi: number } | null
}

/** Interference a BSS occupying `span` would see from `networks`. */
export function scoreSpan(span: Span, networks: WifiNetwork[]): SpanLoad {
  let score = 0
  let overlapping = 0
  let partial = 0
  let strongest: SpanLoad['strongest'] = null
  const width = span.highMHz - span.lowMHz

  for (const network of networks) {
    const overlap = overlapMHz(span, network.channel)
    if (overlap <= 0) continue
    const fraction = overlap / Math.min(width, network.channel.highMHz - network.channel.lowMHz)
    // A fully overlapping neighbour shares airtime politely (CSMA). A partially overlapping
    // one cannot be decoded and behaves like noise, which is worse per unit of signal.
    const isPartial = fraction < 0.99
    const load = network.utilization === null ? 1 : 0.5 + network.utilization
    score += signalWeight(network.rssi) * fraction * (isPartial ? 1.5 : 1) * load
    overlapping++
    if (isPartial) partial++
    if (!strongest || network.rssi > strongest.rssi) strongest = { ssid: network.ssid, rssi: network.rssi }
  }

  return { score, level: congestionLevel(score), overlapping, partial, strongest }
}

export interface ChannelLoad extends SpanLoad {
  channel: number
  dfs: boolean
}

export interface ChannelOption extends SpanLoad {
  band: Band
  /** Primary channel to set on the router. */
  channel: number
  width: ChannelWidth
  lowMHz: number
  highMHz: number
  dfs: boolean
}

export interface BandAnalysis {
  band: Band
  /** Active networks in this band, including the user's own. */
  networkCount: number
  /** Load every 20 MHz channel sees from neighbouring networks, for the congestion chart. */
  channels: ChannelLoad[]
  /** Width the options were evaluated at: the user's AP width, or a band default. */
  width: ChannelWidth
  /** Candidate channels, best first. */
  options: ChannelOption[]
  /** The user's own AP in this band, scored against its neighbours. */
  current: ChannelOption | null
  best: ChannelOption | null
  /** keep: current channel is already near the best · switch: `best` is clearly better. */
  verdict: 'keep' | 'switch' | null
}

const DEFAULT_WIDTH: Record<Band, ChannelWidth> = { '2.4': 20, '5': 80, '6': 160 }
const WIDEST: Record<Band, ChannelWidth> = { '2.4': 40, '5': 160, '6': 320 }

/**
 * Identifies the radio behind a BSS. One radio usually broadcasts several networks
 * (guest, IoT, a hidden mesh backhaul) whose BSSIDs differ only in the first and last
 * octets, all on the same channel.
 */
function radioKey(network: WifiNetwork): string | null {
  return network.bssid ? `${network.channel.band}:${network.channel.number}:${network.bssid.slice(3, 14)}` : null
}

/**
 * The user's own access points: the connected BSS, everything sharing its network name
 * (mesh nodes, other bands), and every other network those same radios broadcast.
 * Changing a router's channel moves all of them together, so none is a neighbour.
 */
export function ownNetworkIds(networks: WifiNetwork[]): Set<string> {
  const connected = networks.find((n) => n.connected)
  const ids = new Set<string>()
  if (!connected) return ids
  const radios = new Set<string>()
  for (const network of networks) {
    if (network.connected || (connected.ssid !== null && network.ssid === connected.ssid)) {
      ids.add(network.id)
      const radio = radioKey(network)
      if (radio) radios.add(radio)
    }
  }
  for (const network of networks) {
    const radio = radioKey(network)
    if (radio && radios.has(radio)) ids.add(network.id)
  }
  return ids
}

function candidateChannels(band: Band, width: ChannelWidth, supported: number[]): number[] {
  if (band === '2.4') {
    // The only three 20 MHz channels that do not overlap one another.
    return [1, 6, 11].filter((c) => supported.includes(c))
  }
  // One candidate per bonded block; the primary is the PSC (6 GHz) or the lowest channel.
  const blocks = new Map<number, number[]>()
  for (const channel of supported) {
    const { lowMHz, highMHz } = channelSpan(band, channel, width)
    if (highMHz - lowMHz !== width) continue
    const members = blocks.get(lowMHz) ?? []
    members.push(channel)
    blocks.set(lowMHz, members)
  }
  const result: number[] = []
  for (const members of blocks.values()) {
    if (members.length < width / 20) continue // block is cut off by the regulatory domain
    members.sort((a, b) => a - b)
    result.push(members.find((c) => isPscChannel(band, c)) ?? members[0])
  }
  return result.sort((a, b) => a - b)
}

export function analyzeBand(band: Band, allNetworks: WifiNetwork[], supportedChannels: number[]): BandAnalysis {
  const supported = supportedChannels.length > 0 ? supportedChannels : defaultChannels(band, null)
  const active = allNetworks.filter((n) => n.active && n.channel.band === band)
  const own = ownNetworkIds(allNetworks)
  const neighbours = active.filter((n) => !own.has(n.id))
  const ownHere = active.filter((n) => own.has(n.id)).sort((a, b) => b.rssi - a.rssi)[0] ?? null

  const channels: ChannelLoad[] = supported.map((channel) => ({
    channel,
    dfs: isDfsChannel(band, channel),
    ...scoreSpan(channelSpan(band, channel, 20), neighbours),
  }))

  const width = ownHere ? (Math.min(ownHere.channel.width, WIDEST[band]) as ChannelWidth) : DEFAULT_WIDTH[band]
  const toOption = (channel: number, hint?: Span): ChannelOption => {
    const span = hint ?? channelSpan(band, channel, width)
    return { band, channel, width, ...span, dfs: isDfsChannel(band, channel), ...scoreSpan(span, neighbours) }
  }

  // Non-DFS wins ties: DFS channels can force the router off the air when radar is detected.
  const rank = (option: ChannelOption) => option.score + (option.dfs ? 0.05 : 0)
  const options = candidateChannels(band, width, supported)
    .map((channel) => toOption(channel))
    .sort((a, b) => rank(a) - rank(b) || a.channel - b.channel)

  const current = ownHere ? toOption(ownHere.channel.number, ownHere.channel) : null
  // Within the user's own block there is nothing to gain from another primary channel,
  // so that candidate is the channel they already use.
  if (current) {
    for (const option of options) {
      if (option.lowMHz === current.lowMHz && option.highMHz === current.highMHz) option.channel = current.channel
    }
  }
  const best = options[0] ?? null

  let verdict: BandAnalysis['verdict'] = null
  if (current && best) {
    const sameBlock = best.lowMHz === current.lowMHz && best.highMHz === current.highMHz
    const clearlyBetter = best.score < current.score * 0.7 && current.score - best.score > 0.2
    verdict = !sameBlock && clearlyBetter ? 'switch' : 'keep'
  }

  return { band, networkCount: active.length, channels, width, options, current, best, verdict }
}
