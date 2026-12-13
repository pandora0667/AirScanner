// What the scan loop keeps of the signal: the readings of the network in use and of the
// networks the user follows outlive their place in the list and a restart; everything
// else goes with the list. The Wi-Fi client and Electron are stand-ins, the store keeps
// what it is given as text (as the real one does, encrypted), and time is simulated.

import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HISTORY_KEEP_MS, HISTORY_RECENT_MS } from '@shared/history'
import type { RawInterface, RawNetwork } from '@shared/network'

const disk = vi.hoisted(() => new Map<string, string>())

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: { isPackaged: false, getPath: () => '/nonexistent', getAppPath: () => '/nonexistent', getVersion: () => '0.0.0', getPreferredSystemLanguages: () => ['en-US'] },
    powerMonitor: Object.assign(new EventEmitter(), { isOnBatteryPower: () => false }),
    Notification: class {
      static isSupported(): boolean {
        return false
      }
    },
    safeStorage: {},
  }
})

vi.mock('../src/main/store', () => ({
  Store: class<T> {
    private value: T
    constructor(
      private readonly name: string,
      defaults: () => T,
      migrate: (stored: unknown) => T = (stored) => stored as T,
    ) {
      this.value = disk.has(name) ? migrate(JSON.parse(disk.get(name)!)) : defaults()
    }
    get(): T {
      return this.value
    }
    set(value: T): void {
      this.value = value
      disk.set(this.name, JSON.stringify(value))
    }
    update(change: (value: T) => T): void {
      this.set(change(this.value))
    }
  },
}))

vi.mock('../src/main/oui', () => ({ vendorOf: () => null }))

const { powerMonitor } = (await import('electron')) as unknown as { powerMonitor: EventEmitter }
const { ScanService } = await import('../src/main/scanner')
const { SettingsService } = await import('../src/main/settings')
const { AlertCenter } = await import('../src/main/alerts')

// Made-up access points.
const HOME = '02:00:00:00:00:01'
const NEIGHBOUR = '02:00:00:00:00:02'
const PASSING = '02:00:00:00:00:03'
const START = Date.parse('2026-12-13T00:00:00Z')
const MINUTE = 60_000

function network(bssid: string, ssid: string, rssi = -55): RawNetwork {
  return { ssid, bssid, rssi, noise: -92, channel: { number: 36, band: '5', width: 80 }, security: ['wpa2-personal'], phy: ['11ax'], beaconInterval: 100, countryCode: 'KR', ibss: false, ie: null }
}

const ALL = [network(HOME, 'Home'), network(NEIGHBOUR, 'Neighbour', -70), network(PASSING, 'Passing', -80)]

class FakeHelper extends EventEmitter {
  status: 'starting' | 'ready' | 'unavailable' = 'starting'
  networks: RawNetwork[] = ALL
  link: RawInterface = {
    name: 'en0',
    power: true,
    ssid: 'Home',
    bssid: HOME,
    rssi: -55,
    noise: -92,
    txRate: 866,
    txPower: 100,
    channel: { number: 36, band: '5', width: 80 },
    phy: '11ax',
    security: 'wpa2-personal',
    countryCode: 'KR',
    hardwareAddress: null,
    connected: true,
  }

  start(): void {
    this.status = 'ready'
    this.emit('authorization', 'authorized')
    this.emit('status', 'ready')
  }
  stop(): void {}
  markHealthy(): void {}

  async request(command: string): Promise<unknown> {
    if (command === 'interface') return { ...this.link }
    if (command === 'channels') return { channels: [] }
    if (command === 'scan') return { timestamp: Date.now(), cached: false, authorization: 'authorized', interface: { ...this.link }, networks: this.networks }
    throw new Error(`unexpected command ${command}`)
  }

  /** This Mac leaves the network, and all of them go out of range. */
  moveAway(): void {
    this.networks = []
    this.link = { ...this.link, connected: false, ssid: null, bssid: null, channel: null, security: 'none' }
    this.emit('wifi', 'link')
  }
}

let helper: FakeHelper
let scanner: InstanceType<typeof ScanService> | null

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

/**
 * Starts the app, as a first start or as the next one with what the last one stored:
 * at home, or `away` from it, with nothing in range.
 */
async function boot(away = false): Promise<void> {
  helper = new FakeHelper()
  if (away) helper.moveAway()
  const settings = new SettingsService()
  scanner = new ScanService(helper as never, settings, new AlertCenter(settings))
  scanner.start()
  await pass(2000)
}

function quit(): void {
  scanner?.stop()
  scanner = null
}

/** The id the scanner gave the network of that name. */
function idOf(ssid: string): string {
  const found = scanner!.getState().networks.find((n) => n.ssid === ssid)
  if (!found) throw new Error(`${ssid} is not listed`)
  return found.id
}

const stored = () => JSON.parse(disk.get('signal-history') ?? 'null') as { tracked: Record<string, number>; info: Record<string, unknown>; networks: Record<string, { t: number; rssi: number }[]> } | null
const listed = () => scanner!.getState().networks.map((n) => n.ssid)

beforeEach(() => {
  vi.useFakeTimers({ now: START })
  disk.clear()
  powerMonitor.removeAllListeners()
})

afterEach(() => {
  quit()
  vi.useRealTimers()
})

describe('what is kept when a network leaves the list', () => {
  it('the readings of the network in use and of followed ones, not of the others', async () => {
    await boot()
    const [home, neighbour, passing] = [idOf('Home'), idOf('Neighbour'), idOf('Passing')]
    scanner!.setTracked({ [neighbour]: 1 })
    await pass(2 * MINUTE)
    const before = scanner!.getHistory().networks
    expect(before[home].length).toBeGreaterThan(3)
    expect(before[passing].length).toBeGreaterThan(3)

    helper.moveAway()
    await pass(10 * MINUTE)
    expect(listed()).toEqual([])
    const after = scanner!.getHistory()
    expect(after.networks[home]).toEqual(before[home])
    expect(after.networks[neighbour]).toEqual(before[neighbour])
    expect(after.networks[passing]).toBeUndefined()
    // And they can still be named, which the list no longer does.
    expect(after.kept).toMatchObject({ [home]: { ssid: 'Home', channel: 36, band: '5' }, [neighbour]: { ssid: 'Neighbour', connectedAt: 0 } })
    expect(after.kept?.[passing]).toBeUndefined()
  })

  it('goes on from them when the network is back', async () => {
    await boot()
    const home = idOf('Home')
    await pass(MINUTE)
    const before = scanner!.getHistory().networks[home]
    helper.moveAway()
    await pass(10 * MINUTE)
    helper.networks = ALL
    await pass(MINUTE)
    const after = scanner!.getHistory().networks[home]
    expect(after.slice(0, before.length)).toEqual(before)
    expect(after.length).toBeGreaterThan(before.length)
    expect(after[before.length].t - before[before.length - 1].t).toBeGreaterThan(9 * MINUTE)
  })

  it('lets a followed network go once it is no longer followed', async () => {
    await boot()
    const neighbour = idOf('Neighbour')
    scanner!.setTracked({ [neighbour]: 1 })
    await pass(MINUTE)
    helper.moveAway()
    await pass(10 * MINUTE)
    expect(scanner!.getHistory().networks[neighbour]).toBeDefined()

    scanner!.setTracked({})
    const history = scanner!.getHistory()
    expect(history.tracked).toEqual({})
    expect(history.networks[neighbour]).toBeUndefined()
    expect(history.kept?.[neighbour]).toBeUndefined()
    expect(stored()?.networks[neighbour]).toBeUndefined()
  })

  it('lets the network that was in use go a day after this Mac left it', async () => {
    await boot()
    const home = idOf('Home')
    await pass(MINUTE)
    helper.moveAway()
    await pass(10 * MINUTE)
    quit()
    expect(stored()?.networks[home]).toBeDefined()

    // Within the day it is back, wherever the app is started.
    vi.setSystemTime(START + HISTORY_KEEP_MS - 30 * MINUTE)
    await boot(true)
    // (A minute of readings, by now thinned to one a minute.)
    expect(scanner!.getHistory().networks[home].length).toBeGreaterThanOrEqual(1)
    quit()

    vi.setSystemTime(START + HISTORY_KEEP_MS + 30 * MINUTE)
    await boot(true)
    expect(scanner!.getHistory().networks[home]).toBeUndefined()
    await pass(6 * MINUTE)
    expect(stored()).toMatchObject({ networks: {}, info: {} })
  })
})

describe('what is stored', () => {
  it('is written while the app runs and when it quits, and is back at the next start', async () => {
    await boot()
    const [home, neighbour, passing] = [idOf('Home'), idOf('Neighbour'), idOf('Passing')]
    scanner!.setTracked({ [neighbour]: 4 })
    await pass(5 * MINUTE + 1000)
    const written = stored()!
    expect(written.tracked).toEqual({ [neighbour]: 4 })
    expect(written.networks[home].length).toBeGreaterThan(10)
    expect(Object.keys(written.networks).sort()).toEqual([home, neighbour].sort())
    // A neighbour nobody asked about is not written down.
    expect(JSON.stringify(written)).not.toContain(passing)
    expect(JSON.stringify(written)).not.toContain('Passing')

    // Two more minutes, then the app quits: they are not lost.
    await pass(2 * MINUTE)
    const atQuit = scanner!.getHistory().networks[home]
    quit()
    expect(stored()!.networks[home]).toEqual(atQuit)

    vi.setSystemTime(Date.now() + 20 * MINUTE)
    await boot()
    const history = scanner!.getHistory()
    expect(history.tracked).toEqual({ [neighbour]: 4 })
    expect(history.networks[home].slice(0, atQuit.length)).toEqual(atQuit)
    expect(history.networks[neighbour].length).toBeGreaterThan(10)
    expect(history.kept).toMatchObject({ [neighbour]: { ssid: 'Neighbour' } })
  })

  it('has the followed networks back before any scan has seen them', async () => {
    await boot()
    const neighbour = idOf('Neighbour')
    scanner!.setTracked({ [neighbour]: 2 })
    await pass(MINUTE)
    quit()

    // The next start is somewhere else: nothing in range.
    await boot(true)
    await pass(30_000)
    const history = scanner!.getHistory()
    expect(history.tracked).toEqual({ [neighbour]: 2 })
    expect(history.kept?.[neighbour]).toMatchObject({ ssid: 'Neighbour', channel: 36, band: '5' })
    expect(history.networks[neighbour].length).toBeGreaterThan(2)
  })

  it('holds a reading a minute of what is older than an hour, and nothing older than a day', async () => {
    await boot()
    const home = idOf('Home')
    await pass(3 * 3600_000)
    const samples = scanner!.getHistory().networks[home]
    const now = Date.now()
    const old = samples.filter((s) => now - s.t > HISTORY_RECENT_MS)
    const recent = samples.filter((s) => now - s.t <= HISTORY_RECENT_MS)
    expect(old.length).toBeGreaterThan(100)
    expect(old.length).toBeLessThanOrEqual(121)
    for (let i = 1; i < old.length; i++) expect(old[i].t - old[i - 1].t).toBeGreaterThanOrEqual(45_000)
    // Every scan of the last hour is there.
    expect(recent.length).toBeGreaterThan(200)
    quit()

    // A day and a half later, none of it is left to come back.
    vi.setSystemTime(now + 36 * 3600_000)
    await boot(true)
    expect(scanner!.getHistory().networks).toEqual({})
  })

  it('does not hold the link readings taken every second', async () => {
    await boot()
    await pass(6 * MINUTE)
    expect(scanner!.getHistory().link.length).toBeGreaterThan(300)
    expect(Object.keys(stored()!).sort()).toEqual(['info', 'networks', 'tracked'])
  })

  it('is read with care: what is not what it should be is left out', async () => {
    const t = START - 10 * MINUTE
    disk.set(
      'signal-history',
      JSON.stringify({
        tracked: { good: 0, twin: 0, far: 9, [`${'x'.repeat(80)}`]: 1 },
        info: { good: { ssid: 'Good', channel: 6, band: '2.4', connectedAt: 0 }, odd: { ssid: 7, channel: 'six', band: '9' }, list: [1, 2], bare: { channel: 1, band: '5' } },
        networks: { good: [{ t, rssi: -61 }, { t: 'x', rssi: -1 }, null, { t: t + 15_000, rssi: -62 }], odd: 'nothing', empty: [], old: [{ t: START - 2 * HISTORY_KEEP_MS, rssi: -50 }] },
        link: [{ t, rssi: -50 }],
      }),
    )
    await boot()
    const history = scanner!.getHistory()
    expect(history.tracked).toEqual({ good: 0 })
    expect(history.networks.good).toEqual([{ t, rssi: -61 }, { t: t + 15_000, rssi: -62 }])
    for (const id of ['odd', 'empty', 'old']) expect(history.networks[id]).toBeUndefined()
    expect(history.kept?.good).toEqual({ ssid: 'Good', channel: 6, band: '2.4', connectedAt: 0 })
    expect(history.kept?.odd).toBeUndefined()
    expect(history.kept?.list).toBeUndefined()
    // A stored link history, from nowhere this app writes, is not taken either.
    expect(history.link.every((sample) => sample.t >= START)).toBe(true)
  })

  it.each([null, 'text', 12, [], { tracked: 'all', info: null, networks: [] }])('starts empty from %j', async (value) => {
    disk.set('signal-history', JSON.stringify(value))
    await boot()
    const history = scanner!.getHistory()
    expect(history.tracked).toEqual({})
    expect(Object.keys(history.networks).sort()).toEqual([idOf('Home'), idOf('Neighbour'), idOf('Passing')].sort())
  })
})

describe('the choice of networks to follow', () => {
  it('is taken only as far as it can be one', async () => {
    await boot()
    scanner!.setTracked({ a: 0, b: 0, c: 9, '': 1, d: 2 })
    expect(scanner!.getHistory().tracked).toEqual({ a: 0, d: 2 })
    for (const nonsense of [null, 'all', 3, [1, 2]]) {
      scanner!.setTracked(nonsense)
      expect(scanner!.getHistory().tracked).toEqual({})
    }
    scanner!.setTracked(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`n${i}`, i % 6])))
    expect(Object.keys(scanner!.getHistory().tracked ?? {})).toHaveLength(6)
  })

  it('is stored at once, not at the next save', async () => {
    await boot()
    const neighbour = idOf('Neighbour')
    scanner!.setTracked({ [neighbour]: 3 })
    expect(stored()).toMatchObject({ tracked: { [neighbour]: 3 }, info: { [neighbour]: { ssid: 'Neighbour' } } })
  })

  it('is forgotten with everything else by Clear Data', async () => {
    await boot()
    const [home, neighbour] = [idOf('Home'), idOf('Neighbour')]
    scanner!.setTracked({ [neighbour]: 3 })
    await pass(MINUTE)
    scanner!.forget()
    expect(scanner!.getHistory()).toMatchObject({ networks: {}, tracked: {}, kept: {}, link: [] })

    // What is written afterwards starts from nothing: no reading from before.
    const clearedAt = Date.now()
    await pass(6 * MINUTE)
    const written = stored()!
    expect(written.tracked).toEqual({})
    expect(Object.keys(written.networks)).toEqual([home])
    expect(written.networks[home].every((sample) => sample.t >= clearedAt)).toBe(true)
  })
})
