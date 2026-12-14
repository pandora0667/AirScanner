// Connection diagnostics: how readings of the router and the internet become outages
// with a cause, what a path and its addresses say about address translation, and how
// the system's tools are read. The service is run with a stand-in for those tools.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadedLatency, qualityAdvice } from '@shared/advice'
import {
  MAX_OUTAGES,
  OUTAGE_AFTER,
  addressKind,
  median,
  natVerdict,
  parseDigTime,
  parsePingTime,
  parseTraceroute,
  resolversToTest,
  storedMonitor,
  summarizeMonitor,
  traceResult,
  trackOutages,
  type MonitorSample,
  type MonitorUpdate,
  type Outage,
} from '@shared/diagnostics'
import type { QualityResult } from '@shared/types'

const T = Date.parse('2026-12-14T09:00:00Z')

const system = vi.hoisted(() => ({
  gateway: '192.168.0.1' as string | null,
  /** target → round-trip time in ms; a target without an entry does not answer */
  pings: {} as Record<string, number>,
  traceroute: '',
  /** resolver → query time in ms; a resolver without an entry times out */
  dig: {} as Record<string, number>,
  nameServers: ['192.168.0.1'],
  commands: [] as string[],
}))

vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => '/nonexistent' } }))
vi.mock('../src/main/neighbors', () => ({ readNeighbors: () => [] }))
vi.mock('../src/main/oui', () => ({ vendorOf: () => null }))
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
  },
}))
vi.mock('../src/main/exec', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/main/exec')>()),
  run: async (command: string, args: string[]): Promise<string> => {
    system.commands.push(`${command} ${args.join(' ')}`)
    const last = args[args.length - 1]
    switch (command) {
      case '/sbin/route':
        return system.gateway ? `   route to: default\n    gateway: ${system.gateway}\n  interface: en0\n` : ''
      case '/sbin/ping':
        return last in system.pings
          ? `64 bytes from ${last}: icmp_seq=0 ttl=57 time=${system.pings[last]} ms\n1 packets transmitted, 1 packets received, 0.0% packet loss\n`
          : `Request timeout for icmp_seq 0\n1 packets transmitted, 0 packets received, 100.0% packet loss\n`
      case '/usr/sbin/traceroute':
        return system.traceroute
      case '/usr/sbin/scutil':
        return `DNS configuration\n\nresolver #1\n${system.nameServers.map((server, i) => `  nameserver[${i}] : ${server}`).join('\n')}\n\nresolver #2\n  domain : local\n`
      case '/usr/bin/dig': {
        const server = args[0].slice(1)
        return server in system.dig
          ? `;; ->>HEADER<<- opcode: QUERY, status: NOERROR, id: 1\n;; Query time: ${system.dig[server]} msec\n;; SERVER: ${server}#53\n`
          : ';; connection timed out; no servers could be reached\n'
      }
      default:
        throw new Error(`unexpected command ${command}`)
    }
  },
}))

const { Diagnostics } = await import('../src/main/diagnostics')

const sample = (t: number, gateway: number | null, internet: number | null): MonitorSample => ({ t, gateway, internet })
/** Readings 5 s apart; each letter is one: `.` both answer, `i` the internet does not, `x` neither does. */
function readings(pattern: string): MonitorSample[] {
  return [...pattern].map((kind, i) => sample(T + i * 5000, kind === 'x' ? null : 2, kind === '.' ? 12 : null))
}
/** Feeds readings one at a time, as the monitor does. */
function outagesAfter(pattern: string): Outage[] {
  const all = readings(pattern)
  let outages: Outage[] = []
  for (let i = 1; i <= all.length; i++) outages = trackOutages(outages, all.slice(0, i))
  return outages
}

describe('outages', () => {
  it('are not made of a lost packet or two', () => {
    expect(outagesAfter('..i..ii..')).toEqual([])
  })

  it('begin with the first of several rounds without the internet and end with the first answer', () => {
    expect(outagesAfter(`..${'i'.repeat(OUTAGE_AFTER)}`)).toEqual([{ from: T + 10_000, to: null, cause: 'upstream' }])
    expect(outagesAfter('..iiii..')).toEqual([{ from: T + 10_000, to: T + 30_000, cause: 'upstream' }])
  })

  it('are put down to this side when the router did not answer either, and beyond it when it did', () => {
    expect(outagesAfter('.xxxx.')[0]).toMatchObject({ cause: 'local' })
    expect(outagesAfter('.iiii.')[0]).toMatchObject({ cause: 'upstream' })
    // Mostly the router: one answer of its own in between does not change that.
    expect(outagesAfter('.xxixx.')[0]).toMatchObject({ cause: 'local' })
    // The cause is settled as the outage goes on: it began beyond the router and stayed there.
    expect(outagesAfter('.iiiiix.')[0]).toMatchObject({ cause: 'upstream' })
  })

  it('are listed newest first, each on its own', () => {
    const outages = outagesAfter('.iii..xxxx..')
    expect(outages).toEqual([
      { from: T + 30_000, to: T + 50_000, cause: 'local' },
      { from: T + 5000, to: T + 20_000, cause: 'upstream' },
    ])
  })

  it('are kept up to a limit', () => {
    let outages: Outage[] = Array.from({ length: MAX_OUTAGES }, (_, i) => ({ from: i, to: i + 1, cause: 'local' as const }))
    outages = trackOutages(outages, readings('iii'))
    expect(outages).toHaveLength(MAX_OUTAGES)
    expect(outages[0]).toMatchObject({ from: T, to: null })
  })

  it('leave the list as it is when there is nothing to add', () => {
    const before: Outage[] = [{ from: 1, to: 2, cause: 'local' }]
    expect(trackOutages(before, [])).toEqual(before)
    expect(trackOutages(before, readings('..'))).toEqual(before)
  })
})

describe('the monitor in figures', () => {
  it('averages what answered and counts what did not, over the window asked for', () => {
    const all = [sample(T - 60_000, 100, 100), sample(T, 2, 10), sample(T + 5000, 4, null), sample(T + 10_000, null, null), sample(T + 15_000, 3, 20)]
    expect(summarizeMonitor(all, T)).toEqual({ count: 4, gatewayAvgMs: 3, internetAvgMs: 15, gatewayLoss: 0.25, internetLoss: 0.5 })
    expect(summarizeMonitor([], T)).toEqual({ count: 0, gatewayAvgMs: null, internetAvgMs: null, gatewayLoss: 0, internetLoss: 0 })
  })

  it('comes out of storage with only what is a reading or an outage', () => {
    const stored = {
      enabled: 'yes',
      samples: [sample(T + 5000, 2, 9), null, { t: T, gateway: 'fast', internet: 1 }, sample(T, null, 12), { t: T + 1, gateway: -4, internet: 1 }],
      outages: [{ from: T, to: null, cause: 'local' }, { from: T, to: T + 1, cause: 'weather' }, 'x', { from: T - 9000, to: T - 5000, cause: 'upstream' }],
    }
    expect(storedMonitor(stored)).toEqual({
      enabled: false,
      samples: [sample(T, null, 12), sample(T + 5000, 2, 9)],
      outages: [{ from: T, to: null, cause: 'local' }, { from: T - 9000, to: T - 5000, cause: 'upstream' }],
    })
    for (const value of [null, 'text', 3, []]) expect(storedMonitor(value)).toEqual({ enabled: false, samples: [], outages: [] })
    expect(storedMonitor({ enabled: true }).enabled).toBe(true)
  })
})

describe('addresses', () => {
  it('are told apart by where they belong', () => {
    for (const ip of ['10.0.0.1', '172.16.0.1', '172.31.255.254', '192.168.1.1']) expect(addressKind(ip)).toBe('private')
    for (const ip of ['100.64.0.1', '100.127.255.254']) expect(addressKind(ip)).toBe('cgnat')
    for (const ip of ['1.1.1.1', '172.15.0.1', '172.32.0.1', '100.63.0.1', '100.128.0.1', '192.169.0.1', '8.8.8.8']) expect(addressKind(ip)).toBe('public')
    expect(addressKind('169.254.3.4')).toBe('link-local')
    expect(addressKind('127.0.0.1')).toBe('loopback')
    for (const text of ['', 'ms', '1.2.3', '1.2.3.4.5', '256.1.1.1', '1.2.3.x', '2.104']) expect(addressKind(text)).toBeNull()
  })
})

// As printed by traceroute on macOS.
const PATH = `traceroute to 1.1.1.1 (1.1.1.1), 20 hops max, 40 byte packets
 1  192.168.0.1  2.104 ms  1.512 ms  1.433 ms
 2  * * *
 3  10.20.30.1  5.100 ms *  6.250 ms
 4  203.0.113.5  9.800 ms
    203.0.113.9  10.100 ms  9.900 ms
 5  1.1.1.1  12.000 ms  11.500 ms  11.900 ms
`

describe('a traced path', () => {
  it('is read a hop at a time: who answered, how fast, and what was lost', () => {
    expect(parseTraceroute(PATH)).toEqual([
      { hop: 1, addresses: ['192.168.0.1'], times: [2.104, 1.512, 1.433], lost: 0 },
      { hop: 2, addresses: [], times: [], lost: 3 },
      { hop: 3, addresses: ['10.20.30.1'], times: [5.1, 6.25], lost: 1 },
      { hop: 4, addresses: ['203.0.113.5', '203.0.113.9'], times: [9.8, 10.1, 9.9], lost: 0 },
      { hop: 5, addresses: ['1.1.1.1'], times: [12, 11.5, 11.9], lost: 0 },
    ])
    expect(parseTraceroute('')).toEqual([])
    expect(parseTraceroute('traceroute: unknown host\n')).toEqual([])
  })

  it('says whether the destination was reached', () => {
    expect(traceResult('1.1.1.1', PATH).reached).toBe(true)
    expect(traceResult('1.1.1.1', PATH.split('\n').slice(0, 5).join('\n')).reached).toBe(false)
    expect(traceResult('1.1.1.1', '')).toMatchObject({ hops: [], reached: false })
  })

  it('counts the private routers before the internet: one is normal, two are a router behind a router', () => {
    const hops = (...addresses: (string | null)[]) => addresses.map((address, i) => ({ hop: i + 1, addresses: address ? [address] : [], times: [1], lost: 0 }))
    expect(natVerdict(hops('192.168.0.1', '203.0.113.1', '1.1.1.1'))).toEqual({ privateHops: 1, doubleNat: false, cgnat: false })
    expect(natVerdict(hops('192.168.0.1', '192.168.1.1', '203.0.113.1'))).toEqual({ privateHops: 2, doubleNat: true, cgnat: false })
    // A silent hop in between is neither.
    expect(natVerdict(hops('192.168.0.1', null, '10.0.0.1', '203.0.113.1'))).toMatchObject({ privateHops: 2, doubleNat: true })
    // A private address inside the provider's network, past the first public one, does not count.
    expect(natVerdict(hops('192.168.0.1', '203.0.113.1', '10.9.9.9', '1.1.1.1'))).toMatchObject({ privateHops: 1, doubleNat: false })
    expect(natVerdict([])).toEqual({ privateHops: 0, doubleNat: false, cgnat: false })
  })

  it('tells a provider that shares one address among customers', () => {
    const hops = [{ hop: 1, addresses: ['192.168.0.1'], times: [1], lost: 0 }, { hop: 2, addresses: ['100.72.0.1'], times: [4], lost: 0 }, { hop: 3, addresses: ['203.0.113.1'], times: [8], lost: 0 }]
    expect(natVerdict(hops)).toEqual({ privateHops: 1, doubleNat: false, cgnat: true })
  })
})

describe('what the tools print', () => {
  it('ping: the time of an answer, none for a timeout', () => {
    expect(parsePingTime('64 bytes from 1.1.1.1: icmp_seq=0 ttl=57 time=11.906 ms\n')).toBe(11.906)
    expect(parsePingTime('64 bytes from 192.168.0.1: icmp_seq=0 ttl=64 time<1 ms\n')).toBe(1)
    expect(parsePingTime('Request timeout for icmp_seq 0\n')).toBeNull()
    expect(parsePingTime('')).toBeNull()
  })

  it('dig: the query time of an answer, none for a refusal or a timeout', () => {
    expect(parseDigTime(';; ->>HEADER<<- opcode: QUERY, status: NOERROR, id: 7\n;; Query time: 23 msec\n')).toBe(23)
    expect(parseDigTime(';; ->>HEADER<<- opcode: QUERY, status: SERVFAIL, id: 7\n;; Query time: 23 msec\n')).toBeNull()
    expect(parseDigTime(';; connection timed out; no servers could be reached\n')).toBeNull()
  })

  it('the median is the middle value, or the mean of the two in the middle', () => {
    expect(median([30, 10, 20])).toBe(20)
    expect(median([40, 10, 20, 30])).toBe(25)
    expect(median([])).toBeNull()
  })

  it('compares the name server in use with the public ones, each once', () => {
    expect(resolversToTest('192.168.0.1').map((r) => r.label)).toEqual(['current', 'cloudflare', 'google', 'quad9'])
    // Already one of the public ones: it is not asked twice.
    expect(resolversToTest('8.8.8.8').map((r) => r.server)).toEqual(['1.1.1.1', '8.8.8.8', '9.9.9.9'])
    expect(resolversToTest(null)).toHaveLength(3)
    expect(resolversToTest('fe80::1')).toHaveLength(3)
  })
})

describe('latency under load', () => {
  const ping = (avgMs: number) => ({ target: 'x', sent: 20, received: 20, loss: 0, minMs: avgMs, avgMs, maxMs: avgMs, jitterMs: 1 })
  const result = (overrides: Partial<QualityResult> = {}): QualityResult => ({
    id: '1', t: 0, ssid: 'home', bssid: null, rssi: -50, noise: -92, txRate: 866, channel: null,
    gateway: ping(3), internet: ping(12), downloadMbps: 400, uploadMbps: 100, errors: {}, ...overrides,
  })

  it('is the worse of the two transfers, graded by how far it rises above the idle figure', () => {
    expect(loadedLatency(result({ loaded: { download: ping(14), upload: ping(15) } }))).toEqual({ loadedMs: 15, increaseMs: 3, grade: 'A' })
    expect(loadedLatency(result({ loaded: { download: ping(40), upload: ping(20) } }))).toMatchObject({ increaseMs: 28, grade: 'B' })
    expect(loadedLatency(result({ loaded: { download: ping(60), upload: null } }))).toMatchObject({ grade: 'C' })
    expect(loadedLatency(result({ loaded: { download: null, upload: ping(180) } }))).toMatchObject({ grade: 'D' })
    expect(loadedLatency(result({ loaded: { download: ping(400), upload: ping(30) } }))).toMatchObject({ loadedMs: 400, grade: 'F' })
    // Quicker under load than idle is not a negative queue.
    expect(loadedLatency(result({ loaded: { download: ping(9), upload: ping(10) } }))).toMatchObject({ increaseMs: 0, grade: 'A' })
  })

  it('is not made up where it was not measured', () => {
    expect(loadedLatency(result())).toBeNull()
    expect(loadedLatency(result({ loaded: null }))).toBeNull()
    expect(loadedLatency(result({ loaded: { download: null, upload: null } }))).toBeNull()
    expect(loadedLatency(result({ internet: null, loaded: { download: ping(40), upload: ping(40) } }))).toBeNull()
  })

  it('is advised on only when the rise is large', () => {
    const keys = (r: QualityResult) => qualityAdvice(r).map((a) => a.key)
    expect(keys(result({ loaded: { download: ping(40), upload: ping(30) } }))).toEqual(['all-good'])
    const warned = qualityAdvice(result({ loaded: { download: ping(90), upload: ping(30) } }))
    expect(warned).toEqual([{ key: 'bufferbloat', tone: 'warn', params: { increase: 78, loaded: 90, grade: 'D' } }])
    expect(qualityAdvice(result({ loaded: { download: ping(300), upload: ping(30) } }))[0]).toMatchObject({ key: 'bufferbloat', tone: 'bad' })
  })
})

describe('the diagnostics service', () => {
  let service: InstanceType<typeof Diagnostics>
  let updates: MonitorUpdate[]

  beforeEach(() => {
    vi.useFakeTimers({ now: T })
    system.gateway = '192.168.0.1'
    system.pings = { '192.168.0.1': 2.5, '1.1.1.1': 11 }
    system.commands = []
    service = new Diagnostics()
    updates = []
    service.on('monitor', (update) => updates.push(update))
    service.start()
  })

  afterEach(() => {
    service.stop()
    vi.useRealTimers()
  })

  it('asks nothing of the network until the monitor is switched on', async () => {
    await vi.advanceTimersByTimeAsync(60_000)
    expect(system.commands).toEqual([])
    expect(service.getMonitor()).toEqual({ enabled: false, samples: [], outages: [] })
  })

  it('reads the router and the internet every five seconds once it is on, and stops when switched off', async () => {
    expect(service.setMonitor(true).enabled).toBe(true)
    await vi.advanceTimersByTimeAsync(10_500)
    expect(service.getMonitor().samples).toEqual([sample(T, 2.5, 11), sample(T + 5000, 2.5, 11), sample(T + 10_000, 2.5, 11)])
    expect(updates).toHaveLength(3)
    service.setMonitor(false)
    const asked = system.commands.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(system.commands).toHaveLength(asked)
    expect(service.getMonitor().samples).toHaveLength(3)
  })

  it('records an outage beyond the router, and its end', async () => {
    service.setMonitor(true)
    await vi.advanceTimersByTimeAsync(5500)
    delete system.pings['1.1.1.1']
    await vi.advanceTimersByTimeAsync(20_000)
    expect(service.getMonitor().outages).toEqual([{ from: T + 10_000, to: null, cause: 'upstream' }])
    system.pings['1.1.1.1'] = 14
    await vi.advanceTimersByTimeAsync(5000)
    expect(service.getMonitor().outages).toEqual([{ from: T + 10_000, to: T + 30_000, cause: 'upstream' }])
    expect(updates[updates.length - 1].outages).toEqual(service.getMonitor().outages)
  })

  it('does not record an outage while there is no network at all', async () => {
    system.gateway = null
    service.setMonitor(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(service.getMonitor()).toMatchObject({ samples: [], outages: [] })
    expect(system.commands.some((command) => command.startsWith('/sbin/ping'))).toBe(false)
  })

  it('forgets its readings, and is off again, after Clear Data', async () => {
    service.setMonitor(true)
    await vi.advanceTimersByTimeAsync(10_500)
    service.forget()
    expect(service.getMonitor()).toEqual({ enabled: false, samples: [], outages: [] })
    const asked = system.commands.length
    await vi.advanceTimersByTimeAsync(30_000)
    expect(system.commands).toHaveLength(asked)
  })

  it('traces the path to the internet and reads address translation off it', async () => {
    system.traceroute = PATH
    const result = await service.trace()
    expect(result).toMatchObject({ target: '1.1.1.1', reached: true, nat: { privateHops: 2, doubleNat: true, cgnat: false } })
    expect(result.hops).toHaveLength(5)
  })

  it('compares the name server in use with the public ones', async () => {
    system.nameServers = ['192.168.0.1']
    system.dig = { '192.168.0.1': 48, '1.1.1.1': 9, '8.8.8.8': 14 }
    const results = await service.dnsBenchmark()
    expect(results).toEqual([
      { server: '192.168.0.1', label: 'current', medianMs: 48, failures: 0, queries: 5 },
      { server: '1.1.1.1', label: 'cloudflare', medianMs: 9, failures: 0, queries: 5 },
      { server: '8.8.8.8', label: 'google', medianMs: 14, failures: 0, queries: 5 },
      { server: '9.9.9.9', label: 'quad9', medianMs: null, failures: 5, queries: 5 },
    ])
  })
})
