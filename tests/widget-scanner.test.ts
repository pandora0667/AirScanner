// The widget feed together with the real scanner: what reaches the widget when the
// link, the radio or the scan schedule changes, and what Clear Data leaves behind.
// The Wi-Fi helper, Electron and the stores are stand-ins; time is simulated.

import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RawInterface, RawNetwork } from '@shared/network'
import { openSealed } from './helpers'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())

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
    ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler) },
    safeStorage: {},
    shell: {},
    dialog: {},
    BrowserWindow: {},
  }
})

// In-memory stores. Like the real ones, a reset puts the defaults back at once and
// finishes removing the files a moment later.
vi.mock('../src/main/store', () => {
  const stores = new Set<{ reset(): void }>()
  class Store<T> {
    private value: T
    constructor(
      _name: string,
      private readonly defaults: () => T,
    ) {
      this.value = defaults()
      stores.add(this)
    }
    get(): T {
      return this.value
    }
    set(value: T): void {
      this.value = value
    }
    update(change: (value: T) => T): void {
      this.value = change(this.value)
    }
    reset(): void {
      this.value = this.defaults()
    }
  }
  return {
    Store,
    resetAllStores: async () => {
      for (const store of stores) store.reset()
      await new Promise((resolve) => setTimeout(resolve, 5))
    },
    dataPath: () => '/nonexistent',
    encryptionAvailable: () => true,
  }
})

vi.mock('../src/main/oui', () => ({ vendorOf: () => null }))

const { powerMonitor } = (await import('electron')) as unknown as { powerMonitor: EventEmitter }
const { IPC } = await import('@shared/api')
const { ScanService } = await import('../src/main/scanner')
const { SettingsService } = await import('../src/main/settings')
const { AlertCenter } = await import('../src/main/alerts')
const { HelperError } = await import('../src/main/helper')
const { registerIpc } = await import('../src/main/ipc')
const { WidgetFeed } = await import('../src/main/widget')
const { publicKeyOf } = await import('../src/main/widget-seal')

// Made-up access points.
const AP_ONE = '02:00:00:00:00:01'
const AP_TWO = '02:00:00:00:00:02'
const AP_OTHER = '02:00:00:00:00:03'
const START = Date.parse('2026-12-06T00:00:00Z')
const widgetPrivateKey = createHash('sha256').update('widget scanner test').digest()

function network(bssid: string, ssid: string, security: string[] = ['wpa3-personal']): RawNetwork {
  return { ssid, bssid, rssi: -55, noise: -92, channel: { number: 36, band: '5', width: 80 }, security, phy: ['11ax'], beaconInterval: 100, countryCode: 'KR', ibss: false, ie: null }
}

class FakeHelper extends EventEmitter {
  status: 'starting' | 'ready' | 'unavailable' = 'starting'
  scans = 0
  /** How long a scan takes. */
  scanMs = 0
  /** Answer a scan from earlier results even though the radio is off, as the real helper can. */
  answerWhenOff = false
  networks: RawNetwork[] = []
  link: RawInterface = {
    name: 'en0',
    power: true,
    ssid: 'OpenNet',
    bssid: AP_ONE,
    rssi: -55,
    noise: -92,
    txRate: 866,
    txPower: 100,
    channel: { number: 36, band: '5', width: 80 },
    phy: '11ax',
    security: 'none',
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
    if (command === 'scan') {
      this.scans++
      if (this.scanMs > 0) await new Promise((resolve) => setTimeout(resolve, this.scanMs))
      if (!this.link.power && !this.answerWhenOff) throw new HelperError('power-off', 'Wi-Fi is turned off')
      return { timestamp: Date.now(), cached: false, authorization: 'authorized', interface: { ...this.link }, networks: this.networks }
    }
    throw new Error(`unexpected command ${command}`)
  }

  /** The radio reports a change, as CoreWLAN events do. */
  change(patch: Partial<RawInterface>, event = 'bssid'): void {
    this.link = { ...this.link, ...patch }
    this.emit('wifi', event)
  }
}

let root: string
let directory: string
let helper: FakeHelper
let settings: InstanceType<typeof SettingsService>
let scanner: InstanceType<typeof ScanService>
let feed: InstanceType<typeof WidgetFeed>

const sealedFile = () => join(directory, 'feed', 'wifi.sealed')

function snapshot(): Record<string, unknown> | null {
  if (!existsSync(sealedFile())) return null
  return JSON.parse(openSealed(readFileSync(sealedFile()), widgetPrivateKey).toString()) as Record<string, unknown>
}

/** Lets time pass, running timers and the promises they resolve. */
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

async function boot(): Promise<void> {
  settings = new SettingsService()
  scanner = new ScanService(helper as never, settings, new AlertCenter(settings))
  feed = new WidgetFeed(scanner, settings, { directory, available: true })
  feed.start()
  // The widget has already published its key.
  mkdirSync(join(directory, 'key'), { recursive: true })
  writeFileSync(join(directory, 'key', 'public.key'), publicKeyOf(widgetPrivateKey))
  // Dated by the test's clock, not the real one, which the key's age is measured against.
  utimesSync(join(directory, 'key', 'public.key'), new Date(), new Date())
  scanner.start()
  await pass(2000)
}

beforeEach(() => {
  vi.useFakeTimers({ now: START })
  root = mkdtempSync(join(tmpdir(), 'airscanner-scanner-test-'))
  directory = join(root, 'AirScannerWidget')
  helper = new FakeHelper()
  helper.networks = [network(AP_ONE, 'OpenNet', ['none']), network(AP_OTHER, 'Neighbour')]
  handlers.clear()
  powerMonitor.removeAllListeners()
})

afterEach(() => {
  feed?.stop()
  scanner?.stop()
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true })
})

describe('widget feed with the scanner', () => {
  it('reports the network with what the last scan found about it', async () => {
    await boot()
    expect(snapshot()).toMatchObject({ connected: true, ssid: 'OpenNet', channel: 36, band: '5', networks: 2, issues: 1, paused: false })
  })

  it('gives no verdict after roaming to an access point no scan has seen', async () => {
    await boot()
    expect(snapshot()).toMatchObject({ issues: 1 })
    // Scanning is paused, so nothing will look at the new access point.
    scanner.setPaused(true)
    helper.change({ bssid: AP_TWO })
    await pass(500)
    // Not "0 issues": the open network is still open, the analysis just cannot see it.
    expect(snapshot()).toMatchObject({ ssid: 'OpenNet', issues: null, paused: true })
    await pass(4 * 60_000)
    expect(snapshot()).toMatchObject({ issues: null })
    expect(helper.scans).toBe(1)

    // Once a scan has seen it, the verdict is back.
    helper.networks = [network(AP_ONE, 'OpenNet', ['none']), network(AP_TWO, 'OpenNet', ['none'])]
    scanner.setPaused(false)
    await pass(3000)
    expect(snapshot()).toMatchObject({ issues: 1, paused: false })
  })

  it('keeps the verdict when roaming to an access point the scan did see', async () => {
    helper.networks = [network(AP_ONE, 'OpenNet', ['none']), network(AP_TWO, 'OpenNet', ['none'])]
    await boot()
    scanner.setPaused(true)
    helper.change({ bssid: AP_TWO })
    await pass(500)
    expect(snapshot()).toMatchObject({ ssid: 'OpenNet', issues: 1 })
  })

  it('gives no verdict for a network joined since the last scan', async () => {
    await boot()
    scanner.setPaused(true)
    helper.change({ ssid: 'Cafe', bssid: AP_OTHER }, 'ssid')
    await pass(500)
    // The surroundings are still those of the last scan; the verdict is not about this network.
    expect(snapshot()).toMatchObject({ ssid: 'Cafe', networks: 2, issues: null })
  })

  it('does not count networks while Wi-Fi is off', async () => {
    await boot()
    helper.change({ power: false, connected: false, ssid: null, bssid: null, channel: null }, 'power')
    await pass(500)
    expect(snapshot()).toMatchObject({ connected: false, ssid: null, networks: null, issues: null })
    await pass(4 * 60_000)
    expect(snapshot()).toMatchObject({ networks: null })

    helper.change({ power: true, connected: true, ssid: 'OpenNet', bssid: AP_ONE, channel: { number: 36, band: '5', width: 80 } }, 'power')
    await pass(4000)
    expect(snapshot()).toMatchObject({ connected: true, networks: 2, issues: 1 })
  })

  it('keeps reading the link while hidden and paused, so the name stays current', async () => {
    await boot()
    scanner.setVisible(false)
    scanner.setPaused(true)
    let oldest = 0
    for (let second = 0; second < 600; second++) {
      await pass(1000)
      const now = snapshot()
      oldest = Math.max(oldest, (now?.t as number) - (now?.linkAt as number))
    }
    // The widget accepts a link reading up to 180 seconds old.
    expect(oldest).toBeLessThan(120_000)
    expect(snapshot()).toMatchObject({ ssid: 'OpenNet', paused: true })
  })

  it('records when the link was read and when the network changed', async () => {
    await boot()
    const first = scanner.linkTimes
    expect(first.readAt).toBeGreaterThan(START)
    await pass(10_000)
    helper.change({ bssid: AP_TWO })
    await pass(100)
    // A roam within the network is a new reading, not a new network.
    expect(scanner.linkTimes.readAt).toBeGreaterThan(first.readAt)
    expect(scanner.linkTimes.changedAt).toBe(first.changedAt)
    helper.change({ ssid: 'Cafe' }, 'ssid')
    await pass(100)
    expect(scanner.linkTimes.changedAt).toBeGreaterThan(first.changedAt)
  })

  it('waits for the radio after waking before it scans again', async () => {
    await boot()
    powerMonitor.emit('suspend')
    await pass(2 * 3600_000)
    const before = helper.scans
    powerMonitor.emit('resume')
    await pass(2500)
    expect(helper.scans).toBe(before)
    await pass(1000)
    expect(helper.scans).toBe(before + 1)
  })

  it('holds that wait when Wi-Fi events arrive as the radio reconnects', async () => {
    await boot()
    powerMonitor.emit('suspend')
    await pass(2 * 3600_000)
    const before = helper.scans
    powerMonitor.emit('resume')
    await pass(500)
    helper.change({ bssid: AP_ONE }, 'link')
    await pass(2000)
    expect(helper.scans).toBe(before)
    await pass(1000)
    expect(helper.scans).toBe(before + 1)
  })

  it('does not stretch that wait when the clock is set back after waking', async () => {
    await boot()
    powerMonitor.emit('suspend')
    await pass(2 * 3600_000)
    const before = helper.scans
    powerMonitor.emit('resume')
    await pass(500)
    vi.setSystemTime(Date.now() - 3600_000)
    helper.change({ bssid: AP_ONE }, 'link')
    await pass(3100)
    expect(helper.scans).toBe(before + 1)
  })

  it('does not count networks from a scan that ended with Wi-Fi off', async () => {
    await boot()
    // The radio is switched off while a scan is running, and the scan still answers
    // (from before): its networks are not in range of a radio that is off. The scan is
    // timed between two link readings, so its answer is the first to see the radio off.
    await pass(100)
    helper.scanMs = 500
    void scanner.scan()
    await pass(200)
    helper.link = { ...helper.link, power: false, connected: false, ssid: null, bssid: null, channel: null }
    helper.answerWhenOff = true
    await pass(350)
    expect(scanner.getState()).toMatchObject({ networks: [], lastScanAt: null, link: { power: false } })
    await pass(1500)
    expect(snapshot()).toMatchObject({ connected: false, networks: null })
  })

  it('says nothing about the link once the helper has stopped answering', async () => {
    await boot()
    helper.status = 'unavailable'
    helper.emit('status', 'unavailable')
    await pass(60_000)
    expect(snapshot()).toMatchObject({ connected: false, ssid: null, linkAt: null, issues: null })
  })
})

describe('Clear Data and the widget feed', () => {
  const forgetDevices = vi.fn()

  function register(): () => Promise<void> {
    forgetDevices.mockClear()
    const emitter = () => new EventEmitter()
    registerIpc({
      scanner,
      settings,
      widget: feed,
      alerts: emitter(),
      devices: Object.assign(emitter(), { forget: forgetDevices }),
      quality: emitter(),
      diagnostics: Object.assign(emitter(), { forget: () => {} }),
      audit: { forget: () => {} },
      reports: emitter(),
      window: () => null,
    } as never)
    return handlers.get(IPC.appClearData) as () => Promise<void>
  }

  it('keeps a switched-off feed off, even while the stores are being reset', async () => {
    await boot()
    settings.update({ widget: false })
    expect(snapshot()).toBeNull()
    const clearData = register()

    const done = clearData()
    // The stores are back to their defaults and the files are still being removed:
    // a scanner event now must not find the feed switched on.
    helper.change({ bssid: AP_TWO })
    await pass(2)
    expect(snapshot()).toBeNull()
    await pass(100)
    await done
    expect(settings.get().widget).toBe(false)
    await pass(60_000)
    expect(snapshot()).toBeNull()
  })

  it('removes the snapshot and writes a current one when the feed is on', async () => {
    await boot()
    expect(snapshot()).toMatchObject({ networks: 2, issues: 1 })
    const clearData = register()
    const cleared = vi.spyOn(feed, 'clear')
    helper.scanMs = 2000
    const done = clearData()
    // At once, with the stores: a device scan ending while the files are still being
    // removed must already know.
    expect(forgetDevices).toHaveBeenCalledOnce()
    await pass(10)
    await done
    expect(cleared).toHaveBeenCalledOnce()
    // A device scan still running is told too, so it stores nothing of what it finds.
    expect(forgetDevices).toHaveBeenCalledOnce()
    // Everything remembered is gone, so until the next scan there are no counts.
    expect(settings.get().widget).toBe(true)
    expect(snapshot()).toMatchObject({ ssid: 'OpenNet', networks: null, issues: null })
    await pass(3000)
    expect(snapshot()).toMatchObject({ networks: 2, issues: 1 })
  })
})
