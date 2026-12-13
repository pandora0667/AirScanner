// The window's side of following networks on the Signal chart: the choice comes back
// from the main process at the start, goes to it when it changes, and a network that is
// out of range keeps its place (and its line) until the user lets it go. The main
// process is a stand-in behind `window.api`.
//
// (In a folder of its own because it is checked with the window's TypeScript settings,
// tsconfig.web.json, unlike the other tests.)

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeChannel } from '@shared/channels'
import { DEFAULT_SETTINGS } from '@shared/defaults'
import { MAX_TRACKED } from '@shared/history'
import type { ScanState, SignalHistory, WifiNetwork } from '@shared/types'

let made = 0

/** A network as far as the store looks at one. */
function network(fields: { ssid: string; rssi: number; connected?: boolean }): WifiNetwork {
  const id = `02:00:00:00:01:${(++made).toString(16).padStart(2, '0')}`
  return { id, bssid: id, identified: true, active: true, connected: false, lastSeen: 0, firstSeen: 0, channel: makeChannel('5', 36, 80), ...fields } as WifiNetwork
}

const NOW = Date.parse('2026-12-13T12:00:00Z')

const main = {
  history: { networks: {}, link: [] } as SignalHistory,
  scan: null as ScanState | null,
  sent: [] as Record<string, number>[],
  publish: (_scan: ScanState): void => {},
}

const api = {
  app: { whenReady: async () => {}, getInfo: async () => null, onNavigate: () => () => {} },
  settings: { get: async () => DEFAULT_SETTINGS, onChanged: () => () => {} },
  alerts: { list: async () => [], onNew: () => () => {} },
  scan: {
    getState: async () => main.scan,
    getHistory: async () => main.history,
    setTracked: async (tracked: Record<string, number>) => void main.sent.push({ ...tracked }),
    onState: (listener: (scan: ScanState) => void) => {
      main.publish = listener
      return () => {}
    },
    onLinkSample: () => () => {},
  },
}

vi.stubGlobal('window', { api })
vi.stubGlobal('navigator', { languages: ['en-US'] })

/** A scan result as the main process publishes it: `count` scans so far, the last one at `at`. */
function scanOf(networks: WifiNetwork[], count: number, at: number): ScanState {
  return {
    helper: 'ready',
    authorization: 'authorized',
    identified: true,
    scanning: false,
    paused: null,
    effectiveIntervalSec: 15,
    lastScanAt: at,
    lastScanDurationMs: 900,
    scanCount: count,
    error: null,
    link: null,
    networks: networks.map((n) => ({ ...n, lastSeen: at })),
    findings: [],
    countryCode: 'KR',
    supportedChannels: { '2.4': [], '5': [], '6': [] },
  }
}

const home = network({ ssid: 'Home', rssi: -50, connected: true })
const strong = network({ ssid: 'Strong', rssi: -55 })
const middling = network({ ssid: 'Middling', rssi: -65 })
const weak = network({ ssid: 'Weak', rssi: -80 })
const all = [weak, middling, home, strong]

/** A fresh window: the store module is loaded anew, as a window that opens does. */
async function open(history: SignalHistory, scan: ScanState) {
  vi.resetModules()
  main.history = history
  main.scan = scan
  main.sent = []
  const { initApp, useApp } = await import('../../src/renderer/src/store')
  await initApp()
  return useApp
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
})

describe('the networks on the Signal chart', () => {
  it('start as the network in use and its two strongest neighbours, which is not a choice to remember', async () => {
    const useApp = await open({ networks: {}, link: [] }, scanOf(all, 1, NOW))
    expect(useApp.getState().tracked).toEqual({ [home.id]: 0, [strong.id]: 1, [middling.id]: 2 })
    expect(main.sent).toEqual([])
  })

  it('are the ones the user chose, when there are any, in the colours they had', async () => {
    const useApp = await open({ networks: {}, link: [], tracked: { [weak.id]: 4, [home.id]: 1 } }, scanOf(all, 7, NOW))
    expect(useApp.getState().tracked).toEqual({ [weak.id]: 4, [home.id]: 1 })
    // Later scans do not put the strongest back.
    main.publish(scanOf(all, 8, NOW + 15_000))
    expect(useApp.getState().tracked).toEqual({ [weak.id]: 4, [home.id]: 1 })
  })

  it('are not taken from the main process as they come: a choice that cannot be one is dropped', async () => {
    const tracked = { [weak.id]: 4, [home.id]: 4, [strong.id]: 17 } as Record<string, number>
    const useApp = await open({ networks: {}, link: [], tracked }, scanOf(all, 7, NOW))
    expect(useApp.getState().tracked).toEqual({ [weak.id]: 4 })
  })

  it('go to the main process whenever the user changes them', async () => {
    const useApp = await open({ networks: {}, link: [] }, scanOf(all, 1, NOW))
    useApp.getState().toggleTracked(weak.id)
    useApp.getState().toggleTracked(strong.id)
    expect(main.sent).toEqual([
      { [home.id]: 0, [strong.id]: 1, [middling.id]: 2, [weak.id]: 3 },
      { [home.id]: 0, [middling.id]: 2, [weak.id]: 3 },
    ])
    // The colour that came free is the next one given out.
    useApp.getState().toggleTracked(strong.id)
    expect(useApp.getState().tracked[strong.id]).toBe(1)
  })

  it('never number more than the chart has colours', async () => {
    const many = Array.from({ length: 9 }, (_, i) => network({ ssid: `n${i}`, rssi: -40 - i }))
    const useApp = await open({ networks: {}, link: [] }, scanOf(many, 1, NOW))
    for (const n of many) if (!(n.id in useApp.getState().tracked)) useApp.getState().toggleTracked(n.id)
    const tracked = useApp.getState().tracked
    expect(Object.keys(tracked)).toHaveLength(MAX_TRACKED)
    expect(Object.values(tracked).sort()).toEqual([0, 1, 2, 3, 4, 5])
  })
})

describe('a followed network that goes out of range', () => {
  it('keeps its place, its name and its line, and goes on from them when it is back', async () => {
    const useApp = await open({ networks: {}, link: [] }, scanOf(all, 1, NOW))
    useApp.getState().toggleTracked(weak.id)
    main.publish(scanOf(all, 2, NOW + 15_000))
    const before = useApp.getState().history[weak.id]
    expect(before).toHaveLength(2)

    main.publish(scanOf([home], 3, NOW + 10 * 60_000))
    const away = useApp.getState()
    expect(away.scan.networks.map((n) => n.ssid)).toEqual(['Home'])
    expect(away.tracked[weak.id]).toBe(3)
    expect(away.kept[weak.id]).toMatchObject({ ssid: 'Weak', channel: weak.channel.number, band: weak.channel.band })
    // So does one that was put on the chart for the user, not by them.
    expect(away.tracked[strong.id]).toBe(1)
    expect(away.kept[strong.id]).toMatchObject({ ssid: 'Strong', connectedAt: 0 })
    expect(away.kept[home.id]).toMatchObject({ ssid: 'Home', connectedAt: NOW + 10 * 60_000 })
    expect(away.history[weak.id]).toEqual(before)
    // A network nobody followed went with the list.
    expect(away.history[middling.id]).toBeDefined()
    useApp.getState().toggleTracked(middling.id)
    main.publish(scanOf([home], 4, NOW + 10 * 60_000 + 15_000))
    expect(useApp.getState().history[middling.id]).toBeUndefined()

    main.publish(scanOf(all, 5, NOW + 20 * 60_000))
    expect(useApp.getState().history[weak.id]).toEqual([...before, { t: NOW + 20 * 60_000, rssi: -80 }])
  })

  it('gives its place back when the user lets it go, though it is not there to be picked', async () => {
    const many = Array.from({ length: 7 }, (_, i) => network({ ssid: `n${i}`, rssi: -40 - i }))
    const useApp = await open({ networks: {}, link: [] }, scanOf(many, 1, NOW))
    for (const n of many.slice(0, 6)) if (!(n.id in useApp.getState().tracked)) useApp.getState().toggleTracked(n.id)
    // All six places taken, and two of the six go out of range.
    main.publish(scanOf(many.slice(2), 2, NOW + 10 * 60_000))
    useApp.getState().toggleTracked(many[6].id)
    expect(many[6].id in useApp.getState().tracked).toBe(false)

    const gone = many[0].id
    const slot = useApp.getState().tracked[gone]
    useApp.getState().toggleTracked(gone)
    expect(gone in useApp.getState().tracked).toBe(false)
    expect(main.sent[main.sent.length - 1]).not.toHaveProperty(gone)
    useApp.getState().toggleTracked(many[6].id)
    expect(useApp.getState().tracked[many[6].id]).toBe(slot)
    // And with the next scan the line it had is let go too.
    main.publish(scanOf(many.slice(2), 3, NOW + 10 * 60_000 + 15_000))
    expect(useApp.getState().history[gone]).toBeUndefined()
    expect(useApp.getState().kept[gone]).toBeUndefined()
  })

  it('is known by name even when it is gone before the next scan', async () => {
    const useApp = await open({ networks: {}, link: [] }, scanOf(all, 1, NOW))
    useApp.getState().toggleTracked(weak.id)
    main.publish(scanOf([home], 2, NOW + 15_000))
    expect(useApp.getState().kept[weak.id]).toMatchObject({ ssid: 'Weak', connectedAt: 0 })
    expect(useApp.getState().history[weak.id]).toEqual([{ t: NOW, rssi: -80 }])
  })

  it('is known by name from the start, when the app is opened away from it', async () => {
    const samples = [{ t: NOW - 3600_000, rssi: -70 }]
    const stored: SignalHistory = {
      networks: { [weak.id]: samples },
      link: [],
      tracked: { [weak.id]: 2 },
      kept: { [weak.id]: { ssid: 'Weak', channel: 6, band: '2.4', connectedAt: 0 } },
    }
    const useApp = await open(stored, scanOf([home], 3, NOW))
    const state = useApp.getState()
    expect(state.tracked).toEqual({ [weak.id]: 2 })
    expect(state.kept[weak.id]).toMatchObject({ ssid: 'Weak' })
    expect(state.history[weak.id]).toEqual(samples)
  })
})

describe('Clear Data', () => {
  it('lets the choice and the lines go, and the chart starts as on a first run', async () => {
    const useApp = await open({ networks: {}, link: [], tracked: { [weak.id]: 4 } }, scanOf(all, 7, NOW))
    main.publish(scanOf(all, 8, NOW + 15_000))
    expect(useApp.getState().history[weak.id]).toHaveLength(2)

    // What the main process publishes when it has forgotten everything.
    main.publish({ ...scanOf([], 0, NOW + 20_000), lastScanAt: null })
    expect(useApp.getState()).toMatchObject({ tracked: {}, history: {}, kept: {}, autoTracked: false })
    main.publish(scanOf(all, 1, NOW + 30_000))
    expect(useApp.getState().tracked).toEqual({ [home.id]: 0, [strong.id]: 1, [middling.id]: 2 })
    expect(useApp.getState().history[weak.id]).toEqual([{ t: NOW + 30_000, rssi: -80 }])
  })
})
