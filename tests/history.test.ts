// The rules for what is kept of the signal over time, and of the networks the user
// follows: the same ones for the main process, which stores the readings, and for the
// window, which draws them.

import { describe, expect, it } from 'vitest'
import {
  HISTORY_KEEP_MS,
  HISTORY_RECENT_MS,
  MAX_TRACKED,
  appendSample,
  cleanTracked,
  extendHistory,
  isKept,
  isSignalSample,
  noteNetworks,
  storedSamples,
  thinSamples,
  type KeptInfo,
} from '@shared/history'
import type { ScanState, SignalSample } from '@shared/types'
import { network } from './helpers'

const NOW = Date.parse('2026-12-13T12:00:00Z')
const MINUTE = 60_000
const HOUR = 3600_000

/** A reading every 15 seconds from `from` to `to` (ages, newest last). */
function readings(fromAge: number, toAge: number, stepMs = 15_000): SignalSample[] {
  const samples: SignalSample[] = []
  for (let t = NOW - fromAge; t <= NOW - toAge; t += stepMs) samples.push({ t, rssi: -60 })
  return samples
}

describe('thinning', () => {
  it('leaves the last hour as it was read', () => {
    const recent = readings(HOUR, 0)
    expect(thinSamples(recent, NOW)).toEqual(recent)
  })

  it('keeps one reading a minute of what is older, the first of each minute', () => {
    const old = readings(3 * HOUR, 2 * HOUR)
    const kept = thinSamples(old, NOW)
    // Four readings a minute became one.
    expect(kept.length).toBeGreaterThanOrEqual(60)
    expect(kept.length).toBeLessThanOrEqual(61)
    for (let i = 1; i < kept.length; i++) expect(kept[i].t - kept[i - 1].t).toBe(MINUTE)
    expect(kept[0]).toBe(old[0])
  })

  it('drops what is older than a day', () => {
    const samples = [{ t: NOW - HISTORY_KEEP_MS - 1, rssi: -70 }, { t: NOW - HISTORY_KEEP_MS, rssi: -71 }, { t: NOW, rssi: -72 }]
    expect(thinSamples(samples, NOW).map((s) => s.rssi)).toEqual([-71, -72])
  })

  it('thins a reading only once it is older than the hour', () => {
    const edge = [{ t: NOW - HISTORY_RECENT_MS, rssi: -1 }, { t: NOW - HISTORY_RECENT_MS + 1, rssi: -2 }, { t: NOW - HISTORY_RECENT_MS + 2, rssi: -3 }]
    expect(thinSamples(edge, NOW)).toHaveLength(3)
    // A millisecond later the first two share a minute beyond the hour, or one of them does.
    expect(thinSamples(edge, NOW + 2).length).toBeLessThan(3)
  })

  it('gives the same result however often it is applied', () => {
    const samples = readings(5 * HOUR, 0)
    const once = thinSamples(samples, NOW)
    expect(thinSamples(once, NOW)).toEqual(once)
    // Thinned as time went by, a reading at a time, or all at once at the end: the same.
    let grown: SignalSample[] = []
    for (const sample of samples) grown = appendSample(grown, sample)
    expect(grown).toEqual(thinSamples(samples, samples[samples.length - 1].t))
  })

  it('stays within a size that can be stored and drawn, however long the app runs', () => {
    const day = thinSamples(readings(30 * HOUR, 0, 2000), NOW)
    // An hour of readings every two seconds, and a reading a minute for the 23 before.
    expect(day.length).toBeLessThanOrEqual(1800 + 23 * 60 + 2)
    expect(NOW - day[0].t).toBeLessThanOrEqual(HISTORY_KEEP_MS)
  })

  it('does not change the list it is given', () => {
    const samples = readings(3 * HOUR, 0)
    const copy = [...samples]
    appendSample(samples, { t: NOW + 1000, rssi: -50 })
    expect(samples).toEqual(copy)
  })
})

describe('readings out of storage', () => {
  it('are taken only when they are readings, in time order', () => {
    const stored = [{ t: NOW - 1000, rssi: -60 }, null, 'x', { t: 'soon', rssi: -1 }, { t: NOW - 3000 }, { t: NOW - 2000, rssi: -61 }, { t: NOW, rssi: Number.NaN }]
    expect(storedSamples(stored, isSignalSample, NOW)).toEqual([{ t: NOW - 2000, rssi: -61 }, { t: NOW - 1000, rssi: -60 }])
  })

  it('are none when what was stored is not a list', () => {
    for (const stored of [null, undefined, 'text', 12, { 0: { t: NOW, rssi: -60 } }]) expect(storedSamples(stored, isSignalSample, NOW)).toEqual([])
  })

  it('leave out what has grown too old while the app was closed', () => {
    const stored = [...readings(30 * HOUR, 26 * HOUR), ...readings(10 * MINUTE, 0)]
    const kept = storedSamples(stored, isSignalSample, NOW)
    expect(kept).toEqual(readings(10 * MINUTE, 0))
  })
})

describe('the followed networks', () => {
  it('are kept as they were chosen', () => {
    expect(cleanTracked({ a: 0, b: 3, c: 5 })).toEqual({ a: 0, b: 3, c: 5 })
  })

  it('never share a colour, and never number more than the chart has colours', () => {
    expect(cleanTracked({ a: 1, b: 1, c: 2 })).toEqual({ a: 1, c: 2 })
    const many = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`n${i}`, i % MAX_TRACKED]))
    const cleaned = cleanTracked(many)
    expect(Object.keys(cleaned)).toHaveLength(MAX_TRACKED)
    expect(new Set(Object.values(cleaned)).size).toBe(MAX_TRACKED)
  })

  it('leave out what cannot be a place on the chart', () => {
    expect(cleanTracked({ a: -1, b: MAX_TRACKED, c: 1.5, d: '2', e: null, '': 3, [`${'x'.repeat(65)}`]: 4, ok: 4 })).toEqual({ ok: 4 })
    for (const value of [null, undefined, 'a', 3, [['a', 0]], [0, 1]]) expect(cleanTracked(value)).toEqual({})
  })
})

describe('which networks are kept', () => {
  const info = (connectedAt: number): KeptInfo => ({ ssid: 'Home', channel: 36, band: '5', connectedAt })

  it('the followed ones, and the ones this Mac was on within the day', () => {
    expect(isKept('a', { a: 0 }, {}, NOW)).toBe(true)
    expect(isKept('a', {}, { a: info(NOW - HISTORY_KEEP_MS) }, NOW)).toBe(true)
    expect(isKept('a', {}, { a: info(NOW - HISTORY_KEEP_MS - 1) }, NOW)).toBe(false)
    // Named because it was followed once, but never used.
    expect(isKept('a', {}, { a: info(0) }, NOW)).toBe(false)
    expect(isKept('a', {}, {}, NOW)).toBe(false)
  })

  it('notes the network in use and the followed ones as a scan sees them', () => {
    const home = network({ ssid: 'Home', connected: true, band: '5', channelNumber: 36 })
    const followed = network({ ssid: 'Cafe', band: '2.4', channelNumber: 6 })
    const passing = network({ ssid: 'Passing' })
    const noted = noteNetworks({}, [home, followed, passing], { [followed.id]: 2 }, NOW)
    expect(noted).toEqual({
      [home.id]: { ssid: 'Home', channel: 36, band: '5', connectedAt: NOW },
      [followed.id]: { ssid: 'Cafe', channel: 6, band: '2.4', connectedAt: 0 },
    })
  })

  it('remembers when this Mac was last on a network that it has left', () => {
    const home = network({ ssid: 'Home', connected: true })
    const before = noteNetworks({}, [home], {}, NOW)
    const after = noteNetworks(before, [{ ...home, connected: false }], { [home.id]: 0 }, NOW + HOUR)
    expect(after[home.id].connectedAt).toBe(NOW)
    // Out of sight altogether: what is known of it stays as it was.
    expect(noteNetworks(before, [], {}, NOW + HOUR)).toEqual(before)
  })

  it('lets go of a network a day after this Mac left it, unless it is followed', () => {
    const home = network({ ssid: 'Home', connected: true })
    const before = noteNetworks({}, [home], {}, NOW)
    const later = NOW + HISTORY_KEEP_MS + 1
    expect(noteNetworks(before, [], {}, later)).toEqual({})
    expect(noteNetworks(before, [], { [home.id]: 0 }, later)).toEqual(before)
    // And one that stops being followed, having never been used, at once.
    const cafe = network({ ssid: 'Cafe' })
    const followed = noteNetworks({}, [cafe], { [cafe.id]: 0 }, NOW)
    expect(noteNetworks(followed, [], {}, NOW + 1000)).toEqual({})
  })

  it('takes no note of a network whose name macOS withheld', () => {
    const unnamed = network({ identified: false, connected: true })
    expect(noteNetworks({}, [unnamed], { [unnamed.id]: 0 }, NOW)).toEqual({})
  })
})

describe('the window\'s copy of the history', () => {
  const scanOf = (networks: ReturnType<typeof network>[], at: number): ScanState => ({ networks, lastScanAt: at }) as ScanState

  it('gains this scan\'s reading of each network the scan saw', () => {
    const seen = network({ rssi: -55, lastSeen: NOW })
    const unseen = network({ rssi: -70, lastSeen: NOW - 15_000 })
    const history = { [seen.id]: [{ t: NOW - 15_000, rssi: -57 }], [unseen.id]: [{ t: NOW - 15_000, rssi: -70 }] }
    const next = extendHistory(history, scanOf([seen, unseen], NOW), [])
    expect(next[seen.id]).toEqual([{ t: NOW - 15_000, rssi: -57 }, { t: NOW, rssi: -55 }])
    // Still listed, but not heard this time: no reading is made up for it.
    expect(next[unseen.id]).toEqual([{ t: NOW - 15_000, rssi: -70 }])
  })

  it('does not count a scan twice', () => {
    const seen = network({ rssi: -55, lastSeen: NOW })
    const once = extendHistory({}, scanOf([seen], NOW), [])
    expect(extendHistory(once, scanOf([seen], NOW), [])).toEqual(once)
  })

  it('lets a network go with its place in the list, unless its history is kept', () => {
    const gone = network()
    const followed = network()
    const history = { [gone.id]: [{ t: NOW - 60_000, rssi: -80 }], [followed.id]: [{ t: NOW - 60_000, rssi: -62 }] }
    const next = extendHistory(history, scanOf([], NOW), [followed.id, 'never-seen'])
    expect(next).toEqual({ [followed.id]: [{ t: NOW - 60_000, rssi: -62 }] })
    // The very list is kept while nothing in it has grown old: nothing to draw again.
    expect(next[followed.id]).toBe(history[followed.id])
  })

  it('goes on from the kept readings when the network is back, the gap between them', () => {
    const back = network({ rssi: -66, lastSeen: NOW })
    const history = { [back.id]: [{ t: NOW - 20 * MINUTE, rssi: -62 }] }
    const away = extendHistory(history, scanOf([], NOW - MINUTE), [back.id])
    expect(extendHistory(away, scanOf([back], NOW), [back.id])[back.id]).toEqual([{ t: NOW - 20 * MINUTE, rssi: -62 }, { t: NOW, rssi: -66 }])
  })

  it('thins and drops the kept readings of a network that stays away', () => {
    const away = network()
    const history = { [away.id]: readings(2 * HOUR, HOUR + 30 * MINUTE) }
    const next = extendHistory(history, scanOf([], NOW), [away.id])
    expect(next[away.id].length).toBeLessThanOrEqual(31)
    expect(extendHistory(history, scanOf([], NOW + HISTORY_KEEP_MS), [away.id])).toEqual({})
  })

  it('takes no readings of networks whose names macOS withheld', () => {
    const unnamed = network({ identified: false, lastSeen: NOW })
    expect(extendHistory({}, scanOf([unnamed], NOW), [])).toEqual({})
  })
})
