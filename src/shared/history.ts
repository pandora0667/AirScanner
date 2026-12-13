// How signal readings are kept over time, and which networks the user follows.
//
// A reading every few seconds is worth keeping as it is for the last hour. Beyond that
// one a minute shows the day well enough, and nothing older than a day is kept. The same
// rule is applied where the readings are recorded (the main process, which also stores
// them) and where they are drawn (the window), so the two never disagree.

import type { Band, ScanState, SignalSample } from './types'

/** Readings no older than this are kept as they were taken. */
export const HISTORY_RECENT_MS = 3600_000
/** Readings older than this are dropped. */
export const HISTORY_KEEP_MS = 24 * 3600_000
/** Between the two, one reading is kept for each step of this length. */
export const HISTORY_STEP_MS = 60_000

/** Networks the user can follow on the Signal chart at once. */
export const MAX_TRACKED = 6

/** `samples` (in time order) as they are to be kept at `now`. */
export function thinSamples<T extends { t: number }>(samples: readonly T[], now: number): T[] {
  const kept: T[] = []
  let step = Number.NaN
  for (const sample of samples) {
    const age = now - sample.t
    if (age > HISTORY_KEEP_MS) continue
    if (age > HISTORY_RECENT_MS) {
      const current = Math.floor(sample.t / HISTORY_STEP_MS)
      if (current === step) continue
      step = current
    }
    kept.push(sample)
  }
  return kept
}

/** `samples` with one more reading, and what has grown old thinned or dropped. */
export function appendSample<T extends { t: number }>(samples: readonly T[], sample: T): T[] {
  return thinSamples([...samples, sample], sample.t)
}

/** Readings as they come out of storage: only well-formed ones, in time order, thinned for `now`. */
export function storedSamples<T extends { t: number }>(stored: unknown, isSample: (value: unknown) => value is T, now: number): T[] {
  if (!Array.isArray(stored)) return []
  return thinSamples(
    stored.filter(isSample).sort((a, b) => a.t - b.t),
    now,
  )
}

/** What is remembered of a followed network, so that it can still be named when it is out of range. */
export interface TrackedInfo {
  ssid: string | null
  channel: number
  band: Band
}

export function trackedInfoOf(network: { ssid: string | null; channel: { number: number; band: Band } }): TrackedInfo {
  return { ssid: network.ssid, channel: network.channel.number, band: network.channel.band }
}

/** What is remembered of a network whose readings are kept, and when this Mac was last connected to it (0: never). */
export interface KeptInfo extends TrackedInfo {
  connectedAt: number
}

/**
 * Whether a network's readings outlive its place in the list, and a restart: the ones
 * the user follows, and the ones this Mac was connected to within the day. All the
 * others are neighbours passing by, kept only while they are listed.
 */
export function isKept(id: string, tracked: Readonly<Record<string, number>>, info: Readonly<Record<string, KeptInfo>>, now: number): boolean {
  return id in tracked || now - (info[id]?.connectedAt || -Infinity) <= HISTORY_KEEP_MS
}

type SeenNetwork = { id: string; identified: boolean; connected: boolean; ssid: string | null; channel: { number: number; band: Band } }

/**
 * `info` after a scan that saw `networks`: the ones in use or followed are noted as
 * they are now, and the ones whose readings are no longer kept are let go.
 */
export function noteNetworks(
  info: Readonly<Record<string, KeptInfo>>,
  networks: readonly SeenNetwork[],
  tracked: Readonly<Record<string, number>>,
  now: number,
): Record<string, KeptInfo> {
  const next: Record<string, KeptInfo> = {}
  for (const [id, entry] of Object.entries(info)) {
    if (isKept(id, tracked, info, now)) next[id] = entry
  }
  for (const network of networks) {
    if (!network.identified || !(network.connected || network.id in tracked)) continue
    next[network.id] = { ...trackedInfoOf(network), connectedAt: network.connected ? now : (info[network.id]?.connectedAt ?? 0) }
  }
  return next
}

export function isSignalSample(value: unknown): value is SignalSample {
  const sample = value as SignalSample | null
  return typeof sample === 'object' && sample !== null && Number.isFinite(sample.t) && Number.isFinite(sample.rssi)
}

/**
 * The window's copy of the per-network history after a scan: this scan's readings are
 * added, and networks that have left the list are let go, except the ones in `keep`
 * (see `isKept`), whose line has to stay, with its gap, until they come back.
 */
export function extendHistory(history: Readonly<Record<string, SignalSample[]>>, scan: ScanState, keep: Iterable<string>): Record<string, SignalSample[]> {
  const next: Record<string, SignalSample[]> = {}
  const now = scan.lastScanAt ?? 0
  for (const id of keep) {
    const samples = history[id]
    if (!samples) continue
    // No new reading will thin these, so what has grown old is thinned here.
    const thinned = thinSamples(samples, now)
    if (thinned.length > 0) next[id] = thinned.length === samples.length ? samples : thinned
  }
  for (const network of scan.networks) {
    if (!network.identified) continue
    const samples = history[network.id] ?? []
    const seenNow = network.lastSeen === scan.lastScanAt
    const last = samples[samples.length - 1]
    next[network.id] = seenNow && last?.t !== network.lastSeen ? appendSample(samples, { t: network.lastSeen, rssi: network.rssi }) : samples
  }
  return next
}

/**
 * The followed networks, network id to colour slot, made safe to keep: at most
 * MAX_TRACKED of them, each in a slot of its own.
 */
export function cleanTracked(value: unknown): Record<string, number> {
  const tracked: Record<string, number> = {}
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return tracked
  const used = new Set<number>()
  for (const [id, slot] of Object.entries(value)) {
    if (id === '' || id.length > 64 || !Number.isInteger(slot) || slot < 0 || slot >= MAX_TRACKED || used.has(slot)) continue
    used.add(slot)
    tracked[id] = slot
  }
  return tracked
}
