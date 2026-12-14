// Following the link from one access point to the next: what counts as roaming, and
// when this Mac is holding on to a weak access point although a better one is in sight.

import type { Band, LinkInfo, RoamEvent, WifiNetwork } from './types'

/** Roam events kept, newest first. */
export const MAX_ROAM_EVENTS = 200
/** A link that comes back later than this was not roaming: the Mac was away or asleep. */
export const RECONNECT_WINDOW_MS = 60_000
/** Below this signal a stronger access point of the same network is worth pointing out. */
export const STICKY_BELOW_DBM = -70
/** How much stronger that access point has to be. */
export const STICKY_GAIN_DB = 12

/** One reading of the link while it was up. */
export interface LinkPoint {
  t: number
  ssid: string | null
  bssid: string | null
  channel: number | null
  band: Band | null
  rssi: number | null
}

export function linkPoint(link: LinkInfo, t: number): LinkPoint | null {
  if (!link.connected) return null
  return { t, ssid: link.ssid, bssid: link.bssid, channel: link.channel?.number ?? null, band: link.channel?.band ?? null, rssi: link.rssi }
}

/**
 * What happened between the last reading of the link and this one: a move to another
 * access point of the same network, a return to the same one after a drop, or nothing
 * worth recording. `wasDown` says whether the link was seen down in between.
 */
export function roamBetween(last: LinkPoint | null, now: LinkPoint, wasDown: boolean): RoamEvent | null {
  // Without Location Services macOS names neither the network nor the access point.
  if (!last || !last.bssid || !now.bssid) return null
  if (last.ssid !== now.ssid) return null
  const gapMs = wasDown ? now.t - last.t : 0
  if (gapMs > RECONNECT_WINDOW_MS) return null
  const moved = last.bssid !== now.bssid
  if (!moved && !wasDown) return null
  const point = ({ bssid, channel, band, rssi }: LinkPoint) => ({ bssid, channel, band, rssi })
  return { t: now.t, ssid: now.ssid, kind: moved ? 'roam' : 'reconnect', from: point(last), to: point(now), gapMs }
}

/** The stronger access point of the network in use that this Mac is not moving to, if there is one. */
export function stickyClient(link: LinkInfo | null, networks: readonly WifiNetwork[]): { better: WifiNetwork; gainDb: number } | null {
  if (!link?.connected || link.rssi === null || link.ssid === null || link.rssi > STICKY_BELOW_DBM) return null
  const own = networks.find((network) => network.connected)
  let better: WifiNetwork | null = null
  for (const network of networks) {
    if (!network.active || !network.identified || network.connected || network.ssid !== link.ssid) continue
    // Another network that merely carries the same name is not somewhere to roam to.
    if (own && network.security.label !== own.security.label) continue
    if (!better || network.rssi > better.rssi) better = network
  }
  if (!better || better.rssi - link.rssi < STICKY_GAIN_DB) return null
  return { better, gainDb: better.rssi - link.rssi }
}

function isPoint(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false
  const point = value as Record<string, unknown>
  const optional = (field: unknown, type: string) => field === null || typeof field === type
  return optional(point.bssid, 'string') && optional(point.channel, 'number') && optional(point.band, 'string') && optional(point.rssi, 'number')
}

/** Roam events as they come out of storage: only well-formed ones, newest first, no more than are kept. */
export function storedRoams(stored: unknown): RoamEvent[] {
  if (!Array.isArray(stored)) return []
  return stored
    .filter((value): value is RoamEvent => {
      if (typeof value !== 'object' || value === null) return false
      const event = value as Record<string, unknown>
      return (
        Number.isFinite(event.t) &&
        (event.ssid === null || typeof event.ssid === 'string') &&
        (event.kind === 'roam' || event.kind === 'reconnect') &&
        isPoint(event.from) &&
        isPoint(event.to) &&
        Number.isFinite(event.gapMs)
      )
    })
    .sort((a, b) => b.t - a.t)
    .slice(0, MAX_ROAM_EVENTS)
}
