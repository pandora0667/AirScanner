// The scan loop's own promises: what the window is told when scans fail, and when the
// user is warned about the network this Mac is using. The Wi-Fi client, Electron and the
// stores are stand-ins; time is simulated.

import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RawInterface, RawNetwork } from '@shared/network'
import type { AlertEvent } from '@shared/types'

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
    constructor(_name: string, defaults: () => T) {
      this.value = defaults()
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
  },
}))

vi.mock('../src/main/oui', () => ({ vendorOf: () => null }))

const { powerMonitor } = (await import('electron')) as unknown as { powerMonitor: EventEmitter }
const { ScanService } = await import('../src/main/scanner')
const { SettingsService } = await import('../src/main/settings')
const { AlertCenter } = await import('../src/main/alerts')
const { HelperError } = await import('../src/main/helper')

// Made-up access points.
const HOME = '02:00:00:00:00:01'
const NEIGHBOUR = '02:00:00:00:00:02'
const CAFE = '02:00:00:00:00:03'
const START = Date.parse('2026-12-07T00:00:00Z')

function network(bssid: string | null, ssid: string | null, security: string[] = ['wpa2-personal']): RawNetwork {
  return { ssid, bssid, rssi: -55, noise: -92, channel: { number: 36, band: '5', width: 80 }, security, phy: ['11ax'], beaconInterval: 100, countryCode: 'KR', ibss: false, ie: null }
}

class FakeHelper extends EventEmitter {
  status: 'starting' | 'ready' | 'unavailable' = 'starting'
  scans = 0
  /** What a scan is refused with, if anything; and whether it answers from the system's cache. */
  refusal: [code: string, message: string] | null = null
  cached = false
  networks: RawNetwork[] = [network(HOME, 'Home'), network(NEIGHBOUR, 'Neighbour')]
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
    if (command === 'scan') {
      this.scans++
      if (this.refusal) throw new HelperError(...this.refusal)
      return { timestamp: Date.now(), cached: this.cached, authorization: 'authorized', interface: { ...this.link }, networks: this.networks }
    }
    throw new Error(`unexpected command ${command}`)
  }

  /** The radio reports a change, as CoreWLAN events do. */
  change(patch: Partial<RawInterface>, event = 'ssid'): void {
    this.link = { ...this.link, ...patch }
    this.emit('wifi', event)
  }

  leave(): void {
    this.change({ connected: false, ssid: null, bssid: null, channel: null, security: 'none' }, 'link')
  }
}

let helper: FakeHelper
let scanner: InstanceType<typeof ScanService>
let alerts: AlertEvent[]

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const threats = () => alerts.filter((alert) => alert.kind === 'threat').map((alert) => alert.finding?.kind)

async function boot(): Promise<void> {
  const settings = new SettingsService()
  const center = new AlertCenter(settings)
  center.on('alert', (alert) => alerts.push(alert))
  scanner = new ScanService(helper as never, settings, center)
  scanner.start()
  await pass(2000)
}

beforeEach(() => {
  vi.useFakeTimers({ now: START })
  helper = new FakeHelper()
  alerts = []
  powerMonitor.removeAllListeners()
})

afterEach(() => {
  scanner?.stop()
  vi.useRealTimers()
})

describe('scans that do not work', () => {
  it('counts the failures in a row, says why, and starts again from zero once one works', async () => {
    await boot()
    expect(scanner.getState()).toMatchObject({ error: null, failures: 0, cached: false, scanCount: 1 })
    helper.refusal = ['scan-failed', 'The operation could not be completed (16)']
    await scanner.scan()
    expect(scanner.getState()).toMatchObject({ error: { code: 'scan-failed', message: 'The operation could not be completed (16)' }, failures: 1, scanning: false })
    await scanner.scan()
    expect(scanner.getState().failures).toBe(2)
    // What was found before is still there to look at, and still dated.
    expect(scanner.getState().networks).toHaveLength(2)
    expect(scanner.getState().lastScanAt).toBe(START)

    helper.refusal = null
    await scanner.scan()
    expect(scanner.getState()).toMatchObject({ error: null, failures: 0 })
  })

  it('keeps trying by itself after a failure', async () => {
    await boot()
    helper.refusal = ['timeout', 'Wi-Fi helper did not answer "scan"']
    const before = helper.scans
    await pass(120_000)
    expect(helper.scans).toBeGreaterThan(before + 2)
    expect(scanner.getState().failures).toBeGreaterThan(2)
    helper.refusal = null
    await pass(60_000)
    expect(scanner.getState()).toMatchObject({ error: null, failures: 0 })
  })

  it('says when the result is what the system still had from an earlier scan', async () => {
    helper.cached = true
    await boot()
    expect(scanner.getState()).toMatchObject({ cached: true, error: null })
    helper.cached = false
    await scanner.scan()
    expect(scanner.getState().cached).toBe(false)
  })
})

describe('warnings about the network in use', () => {
  it('says nothing about a properly encrypted one', async () => {
    await boot()
    await pass(60_000)
    expect(threats()).toEqual([])
    expect(scanner.getState().findings.filter((finding) => finding.involvesConnected && finding.severity === 'high')).toEqual([])
  })

  it('warns about an unencrypted one that the last scan saw', async () => {
    helper.link = { ...helper.link, ssid: 'Cafe', bssid: CAFE, security: 'none' }
    helper.networks = [network(CAFE, 'Cafe', ['none'])]
    await boot()
    expect(threats()).toEqual(['connected-open'])
    expect(alerts[0]).toMatchObject({ severity: 'high', finding: { params: { ssid: 'Cafe' } } })
  })

  it('warns without Location Services, when macOS gives no names at all', async () => {
    // Names and addresses withheld: the scan cannot tell which network is in use, but
    // the interface still says its link is not encrypted.
    helper.link = { ...helper.link, ssid: null, bssid: null, security: 'none' }
    helper.networks = [network(null, null, ['none']), network(null, null)]
    await boot()
    expect(scanner.getState().identified).toBe(false)
    expect(threats()).toEqual(['connected-open'])
    expect(scanner.getState().findings).toMatchObject([{ kind: 'connected-open', involvesConnected: true, networkIds: [] }])
  })

  it.each([
    ['wep', 'connected-weak'],
    ['wpa-personal', 'connected-weak'],
    ['none', 'connected-open'],
  ])('warns at once about a network joined since the last scan (%s)', async (security, kind) => {
    await boot()
    // Scanning is paused, so nothing will look at the new surroundings.
    scanner.setPaused(true)
    helper.leave()
    await pass(1000)
    const scans = helper.scans
    helper.change({ connected: true, ssid: 'Cafe', bssid: CAFE, channel: { number: 6, band: '2.4', width: 20 }, security })
    await pass(1000)
    expect(helper.scans).toBe(scans)
    expect(threats()).toEqual([kind])
  })

  it.each(['wpa2-personal', 'wpa3-personal', 'personal', 'wpa2-enterprise', 'owe', 'unknown'])('does not judge a network it has not scanned by a mode that is not plainly weak (%s)', async (security) => {
    await boot()
    scanner.setPaused(true)
    helper.leave()
    await pass(1000)
    helper.change({ connected: true, ssid: 'Office', bssid: CAFE, channel: { number: 6, band: '2.4', width: 20 }, security })
    await pass(1000)
    expect(threats()).toEqual([])
  })

  it('warns once for one connection, however it comes to know of it', async () => {
    await boot()
    scanner.setPaused(true)
    helper.leave()
    await pass(1000)
    // First from the link alone ...
    helper.change({ connected: true, ssid: 'Cafe', bssid: CAFE, channel: { number: 6, band: '2.4', width: 20 }, security: 'none' })
    await pass(1000)
    expect(threats()).toEqual(['connected-open'])
    // ... then a scan sees the access point, and the link is read many more times.
    helper.networks = [network(CAFE, 'Cafe', ['none'])]
    scanner.setPaused(false)
    await pass(5 * 60_000)
    // The finding is now the scan's own, and there is one of it.
    expect(scanner.getState().findings.filter((finding) => finding.kind === 'connected-open').map((finding) => finding.networkIds.length)).toEqual([1])
    expect(threats()).toEqual(['connected-open'])
    // Roaming to another access point of the same network is the same connection.
    const SECOND = '02:00:00:00:00:04'
    helper.networks = [network(CAFE, 'Cafe', ['none']), network(SECOND, 'Cafe', ['none'])]
    await scanner.scan()
    helper.change({ bssid: SECOND }, 'bssid')
    await pass(60_000)
    expect(threats()).toEqual(['connected-open'])
  })

  it('does not warn a second time when names become available during the connection', async () => {
    helper.link = { ...helper.link, ssid: null, bssid: null, security: 'none' }
    helper.networks = [network(null, null, ['none'])]
    await boot()
    expect(threats()).toEqual(['connected-open'])
    // Location Services is allowed: the same network now has a name and an address,
    // and the finding about it a different identity.
    helper.networks = [network(CAFE, 'Cafe', ['none'])]
    helper.link = { ...helper.link, bssid: CAFE }
    await scanner.scan()
    expect(scanner.getState().identified).toBe(true)
    expect(scanner.getState().findings.filter((finding) => finding.kind === 'connected-open')).toHaveLength(1)
    await pass(60_000)
    expect(threats()).toEqual(['connected-open'])
  })

  it('warns again when the network is joined again later, but not each time within hours', async () => {
    helper.link = { ...helper.link, ssid: 'Cafe', bssid: CAFE, security: 'none' }
    helper.networks = [network(CAFE, 'Cafe', ['none'])]
    await boot()
    expect(threats()).toHaveLength(1)
    const rejoin = async () => {
      helper.leave()
      await pass(3000)
      helper.change({ connected: true, ssid: 'Cafe', bssid: CAFE, channel: { number: 36, band: '5', width: 80 }, security: 'none' })
      await pass(30_000)
    }
    // The lid is closed and opened a few times over lunch.
    await rejoin()
    await rejoin()
    expect(threats()).toHaveLength(1)
    // Staying on it for the rest of the day brings no warning out of nowhere.
    await pass(20 * 3600_000)
    expect(threats()).toHaveLength(1)
    // The next morning it is joined again.
    await rejoin()
    expect(threats()).toHaveLength(2)
    // A different unencrypted network is a different matter, even minutes later.
    helper.leave()
    await pass(3000)
    helper.networks = [network(NEIGHBOUR, 'Airport', ['none'])]
    helper.change({ connected: true, ssid: 'Airport', bssid: NEIGHBOUR, channel: { number: 36, band: '5', width: 80 }, security: 'none' })
    await pass(30_000)
    expect(threats()).toHaveLength(3)
  })

  it('starts afresh after Clear Data', async () => {
    helper.link = { ...helper.link, ssid: 'Cafe', bssid: CAFE, security: 'none' }
    helper.networks = [network(CAFE, 'Cafe', ['none'])]
    await boot()
    expect(threats()).toHaveLength(1)
    scanner.forget()
    helper.leave()
    await pass(3000)
    helper.change({ connected: true, ssid: 'Cafe', bssid: CAFE, channel: { number: 36, band: '5', width: 80 }, security: 'none' })
    await pass(30_000)
    expect(threats()).toHaveLength(2)
  })
})

describe('the user\'s own access points', () => {
  const NODE = '02:00:00:00:00:05'
  const STRANGER = '02:aa:bb:cc:00:06'
  const unfamiliar = () => scanner.getState().findings.filter((finding) => finding.kind === 'unfamiliar-ap')

  it('are those in sight when the network is first joined; one that turns up later has to be confirmed', async () => {
    helper.networks = [network(HOME, 'Home'), network(NODE, 'Home'), network(NEIGHBOUR, 'Neighbour')]
    await boot()
    await pass(60_000)
    expect(unfamiliar()).toEqual([])
    // Days later another access point broadcasts the name.
    await pass(24 * 3600_000)
    helper.networks = [...helper.networks, network(STRANGER, 'Home')]
    await scanner.scan()
    expect(unfamiliar()).toMatchObject([{ id: `unfamiliar:${STRANGER}`, severity: 'high', params: { ssid: 'Home', bssid: STRANGER } }])
    expect(threats()).toEqual(['unfamiliar-ap'])
    // It is warned about once, however long it stays.
    await pass(3600_000)
    expect(threats()).toEqual(['unfamiliar-ap'])
    // The user installed it: confirmed, the warning goes and stays away.
    scanner.trustAccessPoint(STRANGER)
    expect(unfamiliar()).toEqual([])
    await pass(3600_000)
    expect(unfamiliar()).toEqual([])
    expect(threats()).toEqual(['unfamiliar-ap'])
  })

  it('do not include one just because this Mac is connected to it', async () => {
    await boot()
    await pass(10 * 60_000)
    // A copy that knows the password; the Mac roams onto it while the real one is in sight.
    helper.networks = [network(HOME, 'Home'), network(STRANGER, 'Home')]
    await scanner.scan()
    helper.change({ bssid: STRANGER }, 'bssid')
    await pass(60_000)
    expect(unfamiliar()).toMatchObject([{ severity: 'high', involvesConnected: true }])
  })

  it('are learned afresh where none of the known ones is in sight', async () => {
    await boot()
    await pass(10 * 60_000)
    // The same network at another site: other access points, the known one out of range.
    helper.networks = [network(NODE, 'Home'), network(STRANGER, 'Home')]
    helper.change({ bssid: NODE }, 'bssid')
    await scanner.scan()
    await pass(60_000)
    expect(unfamiliar()).toEqual([])
    // Back where both sites overlap, all of them are known.
    helper.networks = [network(HOME, 'Home'), network(NODE, 'Home'), network(STRANGER, 'Home')]
    await scanner.scan()
    expect(unfamiliar()).toEqual([])
  })

  it('are not claimed for a network this Mac never joined, nor for an unencrypted one', async () => {
    await boot()
    await pass(10 * 60_000)
    helper.networks = [network(HOME, 'Home'), network(NEIGHBOUR, 'Neighbour'), network(STRANGER, 'Neighbour')]
    await scanner.scan()
    expect(unfamiliar()).toEqual([])

    helper.leave()
    await pass(3000)
    helper.networks = [network(CAFE, 'Cafe', ['none'])]
    helper.change({ connected: true, ssid: 'Cafe', bssid: CAFE, channel: { number: 36, band: '5', width: 80 }, security: 'none' })
    await pass(10 * 60_000)
    helper.networks = [network(CAFE, 'Cafe', ['none']), network(STRANGER, 'Cafe', ['none'])]
    await scanner.scan()
    expect(unfamiliar()).toEqual([])
  })

  it('ignores a confirmation that names nothing it knows', async () => {
    await boot()
    await pass(10 * 60_000)
    // Not seen yet, so there is nothing to confirm: it is still warned about when it turns up.
    for (const nothing of [STRANGER, '', null, 7, 'Home']) expect(() => scanner.trustAccessPoint(nothing)).not.toThrow()
    helper.networks = [network(HOME, 'Home'), network(STRANGER, 'Home')]
    await scanner.scan()
    expect(unfamiliar()).toHaveLength(1)
  })
})

describe('roaming', () => {
  const NODE = '02:00:00:00:00:07'
  const up = { connected: true, ssid: 'Home', channel: { number: 36, band: '5', width: 80 }, security: 'wpa2-personal' } as const

  it('records a move to another access point of the network in use', async () => {
    helper.networks = [network(HOME, 'Home'), network(NODE, 'Home')]
    await boot()
    expect(scanner.getState().roams).toEqual([])
    helper.change({ bssid: NODE, rssi: -48 }, 'bssid')
    await pass(2000)
    expect(scanner.getState().roams).toMatchObject([{ kind: 'roam', ssid: 'Home', from: { bssid: HOME, rssi: -55 }, to: { bssid: NODE, rssi: -48 }, gapMs: 0 }])
    // Staying there adds nothing.
    await pass(30_000)
    expect(scanner.getState().roams).toHaveLength(1)
  })

  it('records a drop and return, with how long the link was down, newest first', async () => {
    await boot()
    helper.leave()
    await pass(5000)
    helper.change({ ...up, bssid: HOME }, 'link')
    await pass(2000)
    const [event] = scanner.getState().roams!
    expect(event).toMatchObject({ kind: 'reconnect', from: { bssid: HOME }, to: { bssid: HOME } })
    expect(event.gapMs).toBeGreaterThanOrEqual(4000)
    expect(event.gapMs).toBeLessThanOrEqual(8000)

    helper.change({ bssid: NODE }, 'bssid')
    await pass(2000)
    expect(scanner.getState().roams!.map((roam) => roam.kind)).toEqual(['roam', 'reconnect'])
  })

  it('does not record joining another network, nor a return after the Mac was long away', async () => {
    await boot()
    helper.change({ ssid: 'Cafe', bssid: CAFE }, 'ssid')
    await pass(2000)
    helper.leave()
    await pass(5 * 60_000)
    helper.change({ ...up, ssid: 'Cafe', bssid: CAFE }, 'link')
    await pass(2000)
    expect(scanner.getState().roams).toEqual([])
  })

  it('is forgotten by Clear Data', async () => {
    helper.networks = [network(HOME, 'Home'), network(NODE, 'Home')]
    await boot()
    helper.change({ bssid: NODE }, 'bssid')
    await pass(2000)
    expect(scanner.getState().roams).toHaveLength(1)
    scanner.forget()
    expect(scanner.getState().roams).toEqual([])
    // And the move away from the forgotten point is not recorded against it.
    helper.change({ bssid: HOME }, 'bssid')
    await pass(2000)
    expect(scanner.getState().roams).toEqual([])
  })
})
