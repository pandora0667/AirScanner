// Roaming between the access points of one network: what is recorded as a move, what
// as a drop and return, and when this Mac is said to be holding on to a weak one.

import { describe, expect, it } from 'vitest'
import { MAX_ROAM_EVENTS, RECONNECT_WINDOW_MS, linkPoint, roamBetween, stickyClient, storedRoams, type LinkPoint } from '@shared/roaming'
import type { LinkInfo, RoamEvent } from '@shared/types'
import { SECURITY, network } from './helpers'

const T = Date.parse('2026-12-14T09:00:00Z')
const A = '02:00:00:00:00:0a'
const B = '02:00:00:00:00:0b'

const at = (bssid: string | null, t: number, rssi = -60, ssid: string | null = 'Home'): LinkPoint => ({ t, ssid, bssid, channel: 36, band: '5', rssi })
const link = (overrides: Partial<LinkInfo> = {}): LinkInfo =>
  ({ interfaceName: 'en0', power: true, connected: true, ssid: 'Home', bssid: A, rssi: -75, noise: -92, snr: 17, txRate: 300, txPower: 100, channel: network({ band: '5', channelNumber: 36, width: 80 }).channel, ...overrides }) as LinkInfo

describe('moves between access points', () => {
  it('records a move to another access point of the same network, with both sides', () => {
    const event = roamBetween(at(A, T, -74), at(B, T + 1000, -52), false)
    expect(event).toEqual({
      t: T + 1000,
      ssid: 'Home',
      kind: 'roam',
      from: { bssid: A, channel: 36, band: '5', rssi: -74 },
      to: { bssid: B, channel: 36, band: '5', rssi: -52 },
      gapMs: 0,
    })
  })

  it('says how long the link was down on the way', () => {
    expect(roamBetween(at(A, T), at(B, T + 4000), true)).toMatchObject({ kind: 'roam', gapMs: 4000 })
  })

  it('records a drop and return to the same access point as a reconnection', () => {
    expect(roamBetween(at(A, T), at(A, T + 7000), true)).toMatchObject({ kind: 'reconnect', gapMs: 7000, from: { bssid: A }, to: { bssid: A } })
  })

  it('records nothing while the link simply stays where it is', () => {
    expect(roamBetween(at(A, T), at(A, T + 1000), false)).toBeNull()
    expect(roamBetween(null, at(A, T), false)).toBeNull()
  })

  it('does not call joining another network roaming', () => {
    expect(roamBetween(at(A, T), at(B, T + 1000, -50, 'Cafe'), false)).toBeNull()
    expect(roamBetween(at(A, T), at(B, T + 3000, -50, 'Cafe'), true)).toBeNull()
  })

  it('does not call it roaming when the Mac was away or asleep in between', () => {
    expect(roamBetween(at(A, T), at(B, T + RECONNECT_WINDOW_MS + 1, -50), true)).toBeNull()
    expect(roamBetween(at(A, T), at(A, T + RECONNECT_WINDOW_MS + 1), true)).toBeNull()
    expect(roamBetween(at(A, T), at(B, T + RECONNECT_WINDOW_MS, -50), true)).not.toBeNull()
  })

  it('records nothing where macOS withholds the access point, as it does without Location Services', () => {
    expect(roamBetween(at(null, T, -60, null), at(null, T + 1000, -50, null), false)).toBeNull()
    expect(roamBetween(at(A, T), at(null, T + 1000), false)).toBeNull()
  })

  it('reads a point off the link only while it is up', () => {
    expect(linkPoint(link(), T)).toEqual({ t: T, ssid: 'Home', bssid: A, channel: 36, band: '5', rssi: -75 })
    expect(linkPoint(link({ connected: false }), T)).toBeNull()
    expect(linkPoint(link({ channel: null }), T)).toMatchObject({ channel: null, band: null })
  })
})

describe('holding on to a weak access point', () => {
  const own = network({ ssid: 'Home', bssid: A, rssi: -75, connected: true })
  const near = network({ ssid: 'Home', bssid: B, rssi: -50 })

  it('is said when another access point of the network is much stronger', () => {
    expect(stickyClient(link(), [own, near])).toEqual({ better: near, gainDb: 25 })
  })

  it('is not said while the signal in use is still fine, or the other is hardly better', () => {
    expect(stickyClient(link({ rssi: -62 }), [{ ...own, rssi: -62 }, near])).toBeNull()
    expect(stickyClient(link(), [own, { ...near, rssi: -66 }])).toBeNull()
    expect(stickyClient(link(), [own, { ...near, rssi: -63 }])).toEqual({ better: { ...near, rssi: -63 }, gainDb: 12 })
  })

  it('names the strongest of several', () => {
    const nearer = network({ ssid: 'Home', rssi: -44 })
    expect(stickyClient(link(), [own, near, nearer])?.better).toBe(nearer)
  })

  it('does not point at another network, at one of the same name secured differently, or at one out of range', () => {
    expect(stickyClient(link(), [own, network({ ssid: 'Other', rssi: -40 })])).toBeNull()
    expect(stickyClient(link(), [own, { ...near, security: SECURITY.open }])).toBeNull()
    expect(stickyClient(link(), [own, { ...near, active: false }])).toBeNull()
    expect(stickyClient(link(), [own, { ...near, identified: false }])).toBeNull()
  })

  it('is not said without a connection, a signal or a name', () => {
    expect(stickyClient(null, [own, near])).toBeNull()
    expect(stickyClient(link({ connected: false }), [own, near])).toBeNull()
    expect(stickyClient(link({ rssi: null }), [own, near])).toBeNull()
    expect(stickyClient(link({ ssid: null }), [own, near])).toBeNull()
  })
})

describe('roam events out of storage', () => {
  const event = (t: number): RoamEvent => ({ t, ssid: 'Home', kind: 'roam', from: { bssid: A, channel: 36, band: '5', rssi: -70 }, to: { bssid: B, channel: 149, band: '5', rssi: -50 }, gapMs: 0 })

  it('come back newest first, as many as are kept', () => {
    const many = Array.from({ length: MAX_ROAM_EVENTS + 20 }, (_, i) => event(T + i))
    const kept = storedRoams(many)
    expect(kept).toHaveLength(MAX_ROAM_EVENTS)
    expect(kept[0].t).toBe(T + MAX_ROAM_EVENTS + 19)
  })

  it('leave out what is not an event', () => {
    const stored = [event(T), null, 'x', { ...event(T + 1), kind: 'jump' }, { ...event(T + 2), from: null }, { ...event(T + 3), gapMs: 'long' }, { ...event(T + 4), to: { bssid: 5 } }, { t: T }]
    expect(storedRoams(stored)).toEqual([event(T)])
    for (const value of [null, undefined, 'text', {}, 7]) expect(storedRoams(value)).toEqual([])
  })
})
