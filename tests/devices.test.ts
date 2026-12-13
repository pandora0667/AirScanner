// The device scan and the connection details from end to end, with the system stood in
// for: the real DeviceScanner and getConnectionDetails run against canned answers of
// ping, arp, dig, ifconfig, the name servers and the app's own view of the neighbour
// table. Nothing here touches the network.

import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import type { Neighbor } from '@shared/lan'
import type { LinkInfo } from '@shared/types'

const ROUTER = '00:11:22:0f:f9:70'
const PHONE = 'c0:6c:0c:2a:fb:d2'
const PLUG = '68:09:47:49:e6:94'
const TABLET = '44:9e:8b:8b:37:92'
/** This Mac's address on the network (a private Wi-Fi address) and its hardware address. */
const IN_USE = '5e:aa:bb:63:be:3f'
const HARDWARE = 'd0:11:e5:89:0c:d3'
const HIDDEN = '02:00:00:00:00:00'

const system = vi.hoisted(() => ({
  /** This Mac on the Wi-Fi network, and its address on Ethernet when it has one. */
  address: '',
  netmask: '',
  gateway: '',
  ethernet: null as string | null,
  /** With Ethernet plugged in, the default route is its router's. */
  ethernetGateway: null as string | null,
  nameservers: [] as string[],
  /** What `arp -an` prints, and `arp -n <ip>`. */
  arp: '',
  /** What the app's own process sees. */
  neighbors: [] as { ip: string; mac: string; interface: string }[],
  /** Hosts that answer a ping. */
  answering: new Set<string>(),
  pings: [] as string[][],
  digs: [] as string[][],
  /** How long a device takes to answer dig, in milliseconds. */
  digDelay: 0,
  /** Names the network's name server knows, and what dig prints for the others. */
  dns: new Map<string, string>(),
  mdns: new Map<string, string>(),
  /** Reverse lookups made, with the servers they went to; and any made through the system's resolver. */
  lookups: [] as { ip: string; servers: string[] }[],
  systemLookups: 0,
  /** The hardware address ifconfig prints, and the one this process reads of itself. */
  ifconfigMac: '',
  ownMac: '',
  /** Where the scan's own packets went: [port, address]. */
  packets: [] as [number, string][],
  /** What is on disk from an earlier run, and the stores opened since. */
  stored: undefined as unknown,
  stores: [] as { get(): unknown; reset(): void }[],
}))

vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => '/nonexistent' } }))

vi.mock('../src/main/exec', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/main/exec')>()),
  run: async (command: string, args: string[]): Promise<string> => {
    const last = args[args.length - 1]
    switch (command) {
      case '/sbin/ping':
        system.pings.push(args)
        return `1 packets transmitted, ${system.answering.has(last) ? 1 : 0} packets received`
      case '/usr/sbin/arp':
        if (args[0] === '-an') return system.arp
        return system.arp.split('\n').find((line) => line.includes(`(${last})`)) ?? `${last} (${last}) -- no entry`
      case '/usr/bin/dig':
        system.digs.push(args)
        if (system.digDelay > 0) await new Promise((resolve) => setTimeout(resolve, system.digDelay))
        // dig prints its complaint on standard output when nothing answers.
        return system.mdns.get(args[args.indexOf('-x') + 1]) ?? ';; connection timed out; no servers could be reached\n'
      case '/sbin/route':
        if (system.ethernetGateway) return `   route to: default\n    gateway: ${system.ethernetGateway}\n  interface: en0\n`
        return `   route to: default\n    gateway: ${system.gateway}\n  interface: en1\n`
      case '/usr/sbin/ipconfig':
        return `Router : ${system.gateway}\nConfigMethod : DHCP\n`
      case '/usr/sbin/scutil':
        return `DNS configuration\n\nresolver #1\n${system.nameservers.map((server, index) => `  nameserver[${index}] : ${server}`).join('\n')}\n`
      case '/sbin/ifconfig':
        return `en1: flags=8863<UP> mtu 1500\n\tether ${system.ifconfigMac}\n`
      default:
        throw new Error(`unexpected command ${command}`)
    }
  },
}))

vi.mock('../src/main/neighbors', () => ({ readNeighbors: () => system.neighbors }))
vi.mock('../src/main/oui', () => ({ vendorOf: (mac: string) => (mac.startsWith('00:11:22') ? 'Router Maker' : null) }))

// In memory. Like the real one, it hands what was stored to the repair function, and a
// reset puts the defaults back at once.
vi.mock('../src/main/store', () => ({
  Store: class<T> {
    private value: T
    constructor(
      _name: string,
      private readonly defaults: () => T,
      repair: (stored: unknown) => T = (stored) => stored as T,
    ) {
      this.value = system.stored === undefined ? defaults() : repair(structuredClone(system.stored))
      system.stores.push(this)
    }
    get(): T {
      return this.value
    }
    set(value: T): void {
      this.value = value
    }
    reset(): void {
      this.value = this.defaults()
    }
  },
}))

vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:os')>()),
  networkInterfaces: () => {
    const entry = (address: string, mac: string) => ({ address, netmask: system.netmask, family: 'IPv4', mac, internal: false, cidr: null })
    return {
      ...(system.ethernet ? { en0: [entry(system.ethernet, 'aa:bb:cc:00:00:01')] } : {}),
      en1: [entry(system.address, system.ownMac)],
    }
  },
}))

// The scan announces itself with one multicast packet; a test must not send it.
vi.mock('node:dgram', () => ({
  createSocket: () => ({
    on() {},
    close() {},
    send(_message: unknown, port: number, address: string, sent: () => void) {
      system.packets.push([port, address])
      sent()
    },
  }),
}))

vi.mock('node:dns', () => ({
  promises: {
    Resolver: class {
      private servers: string[] = []
      setServers(servers: string[]): void {
        this.servers = servers
      }
      async reverse(ip: string): Promise<string[]> {
        system.lookups.push({ ip, servers: this.servers })
        const name = system.dns.get(ip)
        if (!name) throw new Error('ENOTFOUND')
        return [name]
      }
    },
    // The system's own resolver may be anywhere; the scan must not go through it.
    reverse: async (): Promise<string[]> => {
      system.systemLookups++
      throw new Error('ENOTFOUND')
    },
  },
}))

const { DeviceScanner } = await import('../src/main/devices')
const { getConnectionDetails } = await import('../src/main/netinfo')

const on = (name: string, entries: [string, string][]): Neighbor[] => entries.map(([ip, mac]) => ({ ip, mac, interface: name }))
const arpLines = (name: string, entries: [string, string][]): string =>
  entries.map(([ip, mac]) => `? (${ip}) at ${mac} on ${name} ifscope [ethernet]`).join('\n')

/** The table after a sweep of this network, this Mac's own row included. */
const TABLE: [string, string][] = [
  ['192.168.10.1', ROUTER],
  ['192.168.10.50', PHONE],
  ['192.168.10.44', PLUG],
  ['192.168.10.130', IN_USE],
  ['192.168.10.255', 'ff:ff:ff:ff:ff:ff'],
]

/** An app opened normally: its own process sees the addresses, the tools it starts do not. */
function openedNormally(table = TABLE): void {
  system.neighbors = on('en1', table)
  system.arp = ''
  system.ownMac = IN_USE
  system.ifconfigMac = HIDDEN
}

/** An app started from a terminal: the other way round. */
function startedFromTerminal(table = TABLE): void {
  system.neighbors = []
  system.arp = arpLines('en1', table)
  system.ownMac = HIDDEN
  system.ifconfigMac = IN_USE
}

const link = { interfaceName: 'en1', hardwareAddress: HARDWARE } as LinkInfo

async function scan(scanner: InstanceType<typeof DeviceScanner>) {
  const running = scanner.scan(link)
  await vi.advanceTimersByTimeAsync(5000)
  return running
}

beforeEach(() => {
  vi.useFakeTimers()
  Object.assign(system, { address: '192.168.10.130', netmask: '255.255.255.0', gateway: '192.168.10.1', ethernet: null, ethernetGateway: null, nameservers: ['192.168.10.1'] })
  system.answering = new Set(['192.168.10.1', '192.168.10.50'])
  system.pings = []
  system.digs = []
  system.digDelay = 0
  // As Node's resolver returns names: no trailing dot, a space left as it is.
  system.dns = new Map([['192.168.10.1', 'router.lan']])
  system.mdns = new Map([['192.168.10.50', 'iPhone.local.\n']])
  system.lookups = []
  system.systemLookups = 0
  system.packets = []
  system.stored = undefined
  system.stores = []
  openedNormally()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('device scan', () => {
  it('lists the devices the app\'s own process can see, where arp shows it nothing', async () => {
    const result = await scan(new DeviceScanner())
    expect(result).toMatchObject({ blocked: false, subnet: '192.168.10.0/24', truncated: false })
    expect(result.devices.map((device) => [device.ip, device.mac, device.hostname])).toEqual([
      ['192.168.10.1', ROUTER, 'router'],
      // Nothing knows a name for it: no name, and never dig's complaint in its place.
      ['192.168.10.44', PLUG, null],
      ['192.168.10.50', PHONE, 'iPhone'],
      ['192.168.10.130', IN_USE, null],
    ])
    expect(result.devices[0]).toMatchObject({ isGateway: true, isSelf: false, vendor: 'Router Maker' })
  })

  it('lists the same devices from arp when started from a terminal', async () => {
    startedFromTerminal()
    const result = await scan(new DeviceScanner())
    expect(result.blocked).toBe(false)
    expect(result.devices.map((device) => [device.ip, device.mac])).toEqual([
      ['192.168.10.1', ROUTER],
      ['192.168.10.44', PLUG],
      ['192.168.10.50', PHONE],
      ['192.168.10.130', IN_USE],
    ])
  })

  it('lists this Mac once, with the address it uses on the network', async () => {
    for (const arrange of [openedNormally, startedFromTerminal]) {
      arrange()
      const own = (await scan(new DeviceScanner())).devices.filter((device) => device.ip === '192.168.10.130')
      expect(own).toHaveLength(1)
      expect(own[0]).toMatchObject({ mac: IN_USE, isSelf: true, isNew: false, localMac: true, vendor: null })
    }
  })

  it('pings every other host once, through the interface being scanned', async () => {
    await scan(new DeviceScanner())
    expect(system.pings).toHaveLength(253)
    expect(system.pings.every((args) => args.slice(0, 3).join(' ') === '-n -b en1')).toBe(true)
    expect(system.pings.some((args) => args.includes('192.168.10.130'))).toBe(false)
    // The one packet of its own announces the scan to macOS, over multicast DNS on the link.
    expect(system.packets).toEqual([[5353, '224.0.0.251']])
  })

  it('reports its progress, and runs one sweep for requests that arrive together', async () => {
    const scanner = new DeviceScanner()
    const progress: { done: number; total: number }[] = []
    scanner.on('progress', (step) => progress.push(step))
    const first = scanner.scan(link)
    const second = scanner.scan(link)
    await vi.advanceTimersByTimeAsync(5000)
    expect(await second).toBe(await first)
    expect(system.pings).toHaveLength(253)
    expect(progress.length).toBeGreaterThan(10)
    expect(progress.every((step, index) => step.total === 254 && (index === 0 || step.done > progress[index - 1].done))).toBe(true)
    expect(progress.at(-1)).toEqual({ done: 254, total: 254 })
  })

  it('can scan again after a scan that failed', async () => {
    const scanner = new DeviceScanner()
    system.address = ''
    await expect(scanner.scan(link)).rejects.toThrow('Not connected')
    system.address = '192.168.10.130'
    expect((await scan(scanner)).devices).toHaveLength(4)
  })

  it('says macOS is hiding the devices when neither view has the router', async () => {
    system.neighbors = []
    const result = await scan(new DeviceScanner())
    expect(result.blocked).toBe(true)
    // Its own address the system still tells it.
    expect(result.devices.map((device) => [device.ip, device.mac, device.isSelf])).toEqual([['192.168.10.130', IN_USE, true]])
  })

  it('looks for the router of a large network although it lies outside the part that is swept', async () => {
    Object.assign(system, { address: '10.4.7.20', netmask: '255.255.0.0', gateway: '10.4.0.1', nameservers: ['10.4.0.1'] })
    system.answering = new Set(['10.4.0.1'])
    // Hidden: without the router among the hosts there would be no way to tell.
    system.neighbors = []
    const hidden = await scan(new DeviceScanner())
    expect(hidden).toMatchObject({ blocked: true, truncated: true, subnet: '10.4.7.0/24' })
    expect(system.pings.filter((args) => args.includes('10.4.0.1'))).toEqual([['-n', '-b', 'en1', '-c', '1', '-W', '700', '-t', '1', '10.4.0.1']])
    expect(system.pings).toHaveLength(254)
    // Visible: the router is listed with the part that was swept.
    system.neighbors = on('en1', [['10.4.0.1', ROUTER], ['10.4.7.9', PHONE], ['10.4.7.20', IN_USE], ['10.4.200.3', TABLET]])
    const visible = await scan(new DeviceScanner())
    expect(visible.blocked).toBe(false)
    expect(visible.devices.map((device) => [device.ip, device.isGateway])).toEqual([['10.4.0.1', true], ['10.4.7.9', false], ['10.4.7.20', false]])
  })

  it('asks only name servers on the network itself about its addresses', async () => {
    await scan(new DeviceScanner())
    expect(system.lookups).toHaveLength(4)
    expect(system.lookups.every((lookup) => lookup.servers.join() === '192.168.10.1')).toBe(true)

    // A public resolver, or a VPN's, is told nothing: names then come from the devices themselves.
    for (const elsewhere of [['1.1.1.1', '8.8.8.8'], ['10.8.0.1'], ['2606:4700:4700::1111'], []]) {
      system.lookups = []
      system.nameservers = elsewhere
      const result = await scan(new DeviceScanner())
      expect(system.lookups).toEqual([])
      expect(result.devices.map((device) => device.hostname)).toEqual([null, null, 'iPhone', null])
    }

    // Of several, only the local one.
    system.nameservers = ['1.1.1.1', '192.168.10.1', '192.168.11.1']
    await scan(new DeviceScanner())
    expect(new Set(system.lookups.map((lookup) => lookup.servers.join()))).toEqual(new Set(['192.168.10.1']))
    expect(system.systemLookups).toBe(0)
    // The devices themselves are asked over multicast DNS, which stays on the link; a
    // dig without that address would go to whatever resolver the system has.
    expect(system.digs.length).toBeGreaterThan(10)
    expect(system.digs.every((args) => args.slice(-3).join(' ') === '@224.0.0.251 -p 5353')).toBe(true)
  })

  it('takes names as Node\'s resolver hands them over', async () => {
    // A space is left as it is (dig would write \032), other signs are escaped.
    system.dns = new Map([
      ['192.168.10.1', 'Living Room.lan'],
      ['192.168.10.44', String.raw`HP LaserJet \(2\).lan`],
      ['192.168.10.50', String.raw`\236\132\156\236\158\172 \235\167\165.lan`],
    ])
    const result = await scan(new DeviceScanner())
    expect(result.devices.map((device) => device.hostname)).toEqual(['Living Room', 'HP LaserJet (2)', '서재 맥', null])
  })

  it('marks devices that were not there on the last full scan', async () => {
    const scanner = new DeviceScanner()
    // The first look at a network has nothing to compare with.
    expect((await scan(scanner)).devices.some((device) => device.isNew)).toBe(false)
    openedNormally([...TABLE, ['192.168.10.80', TABLET]])
    const second = await scan(scanner)
    expect(second.devices.filter((device) => device.isNew).map((device) => device.ip)).toEqual(['192.168.10.80'])
    expect((await scan(scanner)).devices.some((device) => device.isNew)).toBe(false)
    expect(scanner.getLast()?.devices).toHaveLength(5)
  })

  it('does not take a hidden or unanswered look for the list of known devices', async () => {
    const scanner = new DeviceScanner()
    // Hidden: only this Mac.
    system.neighbors = []
    expect((await scan(scanner)).blocked).toBe(true)
    // The router is in the table (the system talks to it anyway) but no host answered
    // the sweep, so it may not have gone out at all.
    openedNormally([TABLE[0], TABLE[3]])
    system.answering = new Set()
    expect(await scan(scanner)).toMatchObject({ blocked: false, devices: [{ ip: '192.168.10.1' }, { ip: '192.168.10.130' }] })
    // Nor does this Mac answering itself on its Ethernet address show that it went out.
    system.ethernet = '192.168.10.131'
    system.answering = new Set(['192.168.10.131'])
    await scan(scanner)
    // Now a real look: had any of those been remembered, every device would be "new".
    openedNormally()
    system.answering = new Set(['192.168.10.1'])
    expect((await scan(scanner)).devices.some((device) => device.isNew)).toBe(false)
  })
})

describe('remembered device names', () => {
  const names = (result: { devices: { ip: string; hostname: string | null }[] }) => Object.fromEntries(result.devices.map((device) => [device.ip, device.hostname]))

  it('keeps the name a device gave before when it does not answer this time', async () => {
    const scanner = new DeviceScanner()
    expect(names(await scan(scanner))).toMatchObject({ '192.168.10.1': 'router', '192.168.10.50': 'iPhone', '192.168.10.44': null })
    // The phone sleeps and the router's name server is silent: no answers at all.
    system.dns = new Map()
    system.mdns = new Map()
    expect(names(await scan(scanner))).toMatchObject({ '192.168.10.1': 'router', '192.168.10.50': 'iPhone', '192.168.10.44': null })
    // A device heard for the first time now is remembered from now on.
    system.mdns = new Map([['192.168.10.44', 'smart-plug.local.\n']])
    await scan(scanner)
    system.mdns = new Map()
    expect(names(await scan(scanner))).toMatchObject({ '192.168.10.1': 'router', '192.168.10.50': 'iPhone', '192.168.10.44': 'smart-plug' })
  })

  it('goes by the device, not the address, and takes what it says now over what it said before', async () => {
    const scanner = new DeviceScanner()
    await scan(scanner)
    // The phone has a new address, and a new name; another device took its old address.
    openedNormally([TABLE[0], ['192.168.10.77', PHONE], ['192.168.10.50', TABLET], TABLE[3]])
    system.mdns = new Map([['192.168.10.77', 'Kims-iPhone.local.\n']])
    expect(names(await scan(scanner))).toEqual({ '192.168.10.1': 'router', '192.168.10.50': null, '192.168.10.77': 'Kims-iPhone', '192.168.10.130': null })
    system.mdns = new Map()
    expect(names(await scan(scanner))).toMatchObject({ '192.168.10.50': null, '192.168.10.77': 'Kims-iPhone' })
  })

  it('keeps names apart by network', async () => {
    const scanner = new DeviceScanner()
    await scan(scanner)
    system.dns = new Map()
    system.mdns = new Map()
    // Another network with the same numbering: its router is another device, and so is
    // whatever has the phone's address there. The phone's hardware address could turn up
    // there too, but what it is called at home is not carried along.
    openedNormally([['192.168.10.1', 'aa:bb:cc:00:00:01'], ['192.168.10.50', PHONE], TABLE[3]])
    expect(names(await scan(scanner))).toEqual({ '192.168.10.1': null, '192.168.10.50': null, '192.168.10.130': null })
    // Back home, the names are still there.
    openedNormally()
    expect(names(await scan(scanner))).toMatchObject({ '192.168.10.1': 'router', '192.168.10.50': 'iPhone' })
  })

  it('still knows the names after the app is started again', async () => {
    await scan(new DeviceScanner())
    // What the first run left on disk is what the next one opens.
    system.stored = system.stores[0].get()
    system.dns = new Map()
    system.mdns = new Map()
    const restarted = new DeviceScanner()
    expect(names(restarted.getLast()!)).toMatchObject({ '192.168.10.1': 'router', '192.168.10.50': 'iPhone' })
    expect(names(await scan(restarted))).toMatchObject({ '192.168.10.1': 'router', '192.168.10.50': 'iPhone', '192.168.10.44': null })
  })

  it('carries on from what an earlier version stored, which had no names', async () => {
    system.stored = { networks: { [ROUTER]: { [ROUTER]: 1, [PHONE]: 1, [IN_USE]: 1 } }, last: null }
    const scanner = new DeviceScanner()
    const first = await scan(scanner)
    // What was known before still counts: only the plug is new.
    expect(first.devices.filter((device) => device.isNew).map((device) => device.ip)).toEqual(['192.168.10.44'])
    system.mdns = new Map()
    expect(names(await scan(scanner))).toMatchObject({ '192.168.10.50': 'iPhone' })
  })

  it.each([[null], ['text'], [[]], [{ networks: 'gone', names: [], last: 'x' }], [{ networks: { [ROUTER]: 'x' }, names: { [ROUTER]: 7 } }]])(
    'starts afresh from a stored value it cannot use (%j)',
    async (stored) => {
      system.stored = stored
      const scanner = new DeviceScanner()
      expect(scanner.getLast()).toBeNull()
      const result = await scan(scanner)
      expect(result.devices).toHaveLength(4)
      expect(result.devices.some((device) => device.isNew)).toBe(false)
    },
  )

  it('stores nothing of a scan that was running when the data was cleared', async () => {
    const scanner = new DeviceScanner()
    await scan(scanner)
    // A second scan is under way when the user clears all data.
    system.mdns = new Map([['192.168.10.44', 'smart-plug.local.\n']])
    const running = scanner.scan(link)
    await vi.advanceTimersByTimeAsync(100)
    system.stores[0].reset()
    scanner.forget()
    await vi.advanceTimersByTimeAsync(5000)
    // It still shows what it found ...
    expect(names(await running)).toMatchObject({ '192.168.10.44': 'smart-plug' })
    // ... but neither that nor anything from before the clearing is stored.
    expect(system.stores[0].get()).toEqual({ networks: {}, names: {}, labels: {}, last: null })
    expect(scanner.getLast()).toBeNull()
    system.dns = new Map()
    system.mdns = new Map()
    const after = await scan(scanner)
    expect(names(after)).toEqual({ '192.168.10.1': null, '192.168.10.44': null, '192.168.10.50': null, '192.168.10.130': null })
    expect(after.devices.some((device) => device.isNew)).toBe(false)
  })

  it('marks a name that is remembered, not heard in this scan', async () => {
    const scanner = new DeviceScanner()
    const remembered = (result: { devices: { ip: string; nameRemembered?: boolean }[] }) => Object.fromEntries(result.devices.map((device) => [device.ip, device.nameRemembered]))
    expect(remembered(await scan(scanner))).toEqual({ '192.168.10.1': false, '192.168.10.44': false, '192.168.10.50': false, '192.168.10.130': false })
    system.mdns = new Map()
    expect(remembered(await scan(scanner))).toMatchObject({ '192.168.10.1': false, '192.168.10.50': true, '192.168.10.44': false })
    // What is shown when the page is opened again says so too.
    expect(remembered(scanner.getLast()!)).toMatchObject({ '192.168.10.50': true })
    expect(names(scanner.getLast()!)).toMatchObject({ '192.168.10.50': 'iPhone' })
  })

  it('gives rows that share one hardware address only the names they answer with themselves', async () => {
    // Clients behind a range extender all show its hardware address.
    const EXTENDER = 'e8:de:27:00:00:60'
    const behind: [string, string][] = [TABLE[0], ['192.168.10.60', EXTENDER], ['192.168.10.61', EXTENDER], ['192.168.10.62', EXTENDER], TABLE[3]]
    openedNormally(behind)
    system.mdns = new Map([['192.168.10.61', 'Kims-iPhone.local.\n']])
    const scanner = new DeviceScanner()
    const expected = { '192.168.10.60': null, '192.168.10.61': 'Kims-iPhone', '192.168.10.62': null }
    expect(names(await scan(scanner))).toMatchObject(expected)
    expect(names(await scan(scanner))).toMatchObject(expected)
    // The extender itself speaks, the phone is silent: nobody takes anybody's name.
    system.mdns = new Map([['192.168.10.60', 'extender.local.\n']])
    expect(names(await scan(scanner))).toMatchObject({ '192.168.10.60': 'extender', '192.168.10.61': null, '192.168.10.62': null })
  })

  it('files what it remembers under the router even when the router only showed during the scan', async () => {
    // First run: the table is hidden until the user allows Local Network, mid-sweep.
    const scanner = new DeviceScanner()
    system.neighbors = []
    const running = scanner.scan(link)
    await vi.advanceTimersByTimeAsync(100)
    system.neighbors = on('en1', TABLE)
    await vi.advanceTimersByTimeAsync(5000)
    expect(names(await running)).toMatchObject({ '192.168.10.50': 'iPhone' })
    // The next scan knows the router from the start, and finds the names again.
    system.dns = new Map()
    system.mdns = new Map()
    const second = await scan(scanner)
    expect(names(second)).toMatchObject({ '192.168.10.1': 'router', '192.168.10.50': 'iPhone' })
    expect(second.devices.some((device) => device.isNew)).toBe(false)
    expect(Object.keys((system.stores[0].get() as { names: object }).names)).toEqual([ROUTER])
  })

  it('keeps the names through a look at the network that found less', async () => {
    const scanner = new DeviceScanner()
    await scan(scanner)
    // No host answers the sweep (so it is not a full look), yet the plug says its name.
    system.answering = new Set()
    system.dns = new Map()
    system.mdns = new Map([['192.168.10.44', 'smart-plug.local.\n']])
    expect(names(await scan(scanner))).toMatchObject({ '192.168.10.1': 'router', '192.168.10.50': 'iPhone', '192.168.10.44': 'smart-plug' })
    system.mdns = new Map()
    expect(names(await scan(scanner))).toMatchObject({ '192.168.10.1': 'router', '192.168.10.50': 'iPhone', '192.168.10.44': 'smart-plug' })
  })

  it('stores a scan that is asked for again after the data was cleared, though it was already running', async () => {
    const scanner = new DeviceScanner()
    const first = scanner.scan(link)
    await vi.advanceTimersByTimeAsync(100)
    system.stores[0].reset()
    scanner.forget()
    // Back on the Devices page the user presses Scan; the sweep is still going.
    const again = scanner.scan(link)
    expect(again).toBe(first)
    await vi.advanceTimersByTimeAsync(5000)
    await again
    expect(scanner.getLast()?.devices).toHaveLength(4)
  })

  it('forgets every time it is told, not only the first', async () => {
    const scanner = new DeviceScanner()
    for (let round = 0; round < 2; round++) {
      await scan(scanner)
      expect(scanner.getLast()).not.toBeNull()
      const running = scanner.scan(link)
      await vi.advanceTimersByTimeAsync(100)
      system.stores[0].reset()
      scanner.forget()
      await vi.advanceTimersByTimeAsync(5000)
      await running
      expect(system.stores[0].get()).toEqual({ networks: {}, names: {}, labels: {}, last: null })
    }
  })

  it('does not write back names cleared while it was still asking the devices for theirs', async () => {
    const scanner = new DeviceScanner()
    await scan(scanner)
    system.dns = new Map()
    system.mdns = new Map()
    // The devices are slow to answer, and the data is cleared while the scan waits for
    // them: the sweep is over, the names of before have not been read yet.
    system.digDelay = 2000
    const running = scanner.scan(link)
    await vi.advanceTimersByTimeAsync(1200)
    expect(system.digs.length).toBeGreaterThan(0)
    system.stores[0].reset()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(names(await running)).toMatchObject({ '192.168.10.1': null, '192.168.10.50': null })
    const stored = system.stores[0].get() as { names: Record<string, Record<string, string>> }
    expect(Object.values(stored.names).flatMap((known) => Object.values(known))).toEqual([])
  })

  it('does not bring back cleared data even without being told, when a scan ends after the clearing', async () => {
    const scanner = new DeviceScanner()
    await scan(scanner)
    system.dns = new Map()
    system.mdns = new Map()
    const running = scanner.scan(link)
    await vi.advanceTimersByTimeAsync(100)
    system.stores[0].reset()
    await vi.advanceTimersByTimeAsync(5000)
    // Read before the clearing, the old names and the old list of known devices would be written back.
    expect(names(await running)).toMatchObject({ '192.168.10.1': null, '192.168.10.50': null })
    expect(Object.values((system.stores[0].get() as { names: Record<string, object> }).names).every((known) => Object.keys(known).length === 0)).toBe(true)
  })
})

describe('names the user gives to devices', () => {
  const shown = (result: { devices: { ip: string; label?: string | null; hostname: string | null }[] } | null) =>
    Object.fromEntries((result?.devices ?? []).map((device) => [device.ip, [device.label ?? null, device.hostname]]))

  it('shows the name at once, keeps it through later scans, and takes it away again', async () => {
    const scanner = new DeviceScanner()
    await scan(scanner)
    expect(shown(scanner.setLabel(PLUG, '  거실 플러그  '))).toMatchObject({ '192.168.10.44': ['거실 플러그', null], '192.168.10.50': [null, 'iPhone'] })
    expect(shown(scanner.getLast())).toMatchObject({ '192.168.10.44': ['거실 플러그', null] })
    // The device keeps the name it gives itself next to the user's.
    expect(shown(scanner.setLabel(PHONE, 'Kim'))).toMatchObject({ '192.168.10.50': ['Kim', 'iPhone'] })
    expect(shown(await scan(scanner))).toMatchObject({ '192.168.10.44': ['거실 플러그', null], '192.168.10.50': ['Kim', 'iPhone'] })
    expect(shown(scanner.setLabel(PHONE, ''))).toMatchObject({ '192.168.10.50': [null, 'iPhone'], '192.168.10.44': ['거실 플러그', null] })
  })

  it('goes by the device wherever it is: a new router or another network does not lose it', async () => {
    const scanner = new DeviceScanner()
    await scan(scanner)
    scanner.setLabel(PHONE, 'Kim')
    // The router was replaced; the phone also has a new address.
    openedNormally([['192.168.10.1', 'aa:bb:cc:00:00:01'], ['192.168.10.77', PHONE], TABLE[3]])
    expect(shown(await scan(scanner))).toMatchObject({ '192.168.10.77': ['Kim', null] })
  })

  it('is still there after the app is started again, and gone after Clear Data', async () => {
    const first = new DeviceScanner()
    await scan(first)
    first.setLabel(PLUG, 'Plug')
    system.stored = system.stores[0].get()
    const restarted = new DeviceScanner()
    expect(shown(restarted.getLast())).toMatchObject({ '192.168.10.44': ['Plug', null] })
    system.stores[1].reset()
    expect(restarted.getLast()).toBeNull()
    expect(shown(await scan(restarted))).toMatchObject({ '192.168.10.44': [null, null] })
  })

  it('turns down what is not a device or not a name', async () => {
    const scanner = new DeviceScanner()
    await scan(scanner)
    for (const [mac, label] of [['not-a-mac', 'x'], ['', 'x'], [null, 'x'], [PLUG.toUpperCase(), 'x'], [PLUG, 7], [PLUG, '\u200b \n']] as [unknown, unknown][]) {
      expect(shown(scanner.setLabel(mac, label))).toMatchObject({ '192.168.10.44': [null, null] })
    }
    expect((system.stores[0].get() as { labels: object }).labels).toEqual({})
  })
})

describe('new devices', () => {
  type Announced = { kind: string; severity: string; params: Record<string, string | number> }
  const announcing = () => {
    const announced: Announced[] = []
    return { announced, alerts: { add: (kind: string, severity: string, params: Record<string, string | number>) => announced.push({ kind, severity, params }) } }
  }

  it('are announced when a full look finds them, by the best name there is', async () => {
    const { announced, alerts } = announcing()
    const scanner = new DeviceScanner({ alerts })
    // The first look at a network has nothing to compare with.
    await scan(scanner)
    expect(announced).toEqual([])
    openedNormally([...TABLE, ['192.168.10.80', TABLET], ['192.168.10.81', '00:11:22:00:00:81'], ['192.168.10.82', '9a:00:00:00:00:82']])
    system.mdns.set('192.168.10.80', 'iPad-2.local.\n')
    await scan(scanner)
    // Its own name, else its maker, else its address.
    expect(announced).toEqual([{ kind: 'new-device', severity: 'info', params: { count: 3, names: 'iPad-2, Router Maker, 192.168.10.82' } }])
    await scan(scanner)
    expect(announced).toHaveLength(1)
  })

  it('are not announced from a look that may have missed devices', async () => {
    const { announced, alerts } = announcing()
    const scanner = new DeviceScanner({ alerts })
    await scan(scanner)
    openedNormally([...TABLE, ['192.168.10.80', TABLET]])
    system.answering = new Set()
    const partial = await scan(scanner)
    expect(partial.devices.find((device) => device.ip === '192.168.10.80')).toMatchObject({ isNew: true })
    expect(announced).toEqual([])
    // The next full look does announce it, once.
    system.answering = new Set(['192.168.10.1'])
    await scan(scanner)
    await scan(scanner)
    expect(announced).toHaveLength(1)
  })

  describe('looked for by the app itself', () => {
    const settings = (deviceWatchMin: number) => ({ get: () => ({ deviceWatchMin }) as never })
    const connected = { ...link, connected: true }

    it('as often as the settings say', async () => {
      const scanner = new DeviceScanner({ settings: settings(30), link: () => connected, onBattery: () => false })
      scanner.watch()
      scanner.watch()
      // Never looked before: the first check finds a look due.
      await vi.advanceTimersByTimeAsync(65_000)
      expect(scanner.getLast()).not.toBeNull()
      const first = scanner.getLast()!.t
      await vi.advanceTimersByTimeAsync(25 * 60_000)
      expect(scanner.getLast()!.t).toBe(first)
      await vi.advanceTimersByTimeAsync(6 * 60_000)
      expect(scanner.getLast()!.t).toBeGreaterThan(first)
      // Once stopped it looks no more.
      scanner.stop()
      const last = scanner.getLast()!.t
      await vi.advanceTimersByTimeAsync(2 * 3600_000)
      expect(scanner.getLast()!.t).toBe(last)
    })

    const cases: [string, { minutes: number; link: LinkInfo | null; battery: boolean }][] = [
      ['it is switched off', { minutes: 0, link: connected, battery: false }],
      ['the Mac is on battery', { minutes: 15, link: connected, battery: true }],
      ['there is no connection', { minutes: 15, link: { ...link, connected: false }, battery: false }],
      ['there is no link at all', { minutes: 15, link: null, battery: false }],
    ]
    it.each(cases)('not when %s', async (_name, situation) => {
      const scanner = new DeviceScanner({ settings: settings(situation.minutes), link: () => situation.link, onBattery: () => situation.battery })
      scanner.watch()
      await vi.advanceTimersByTimeAsync(3 * 3600_000)
      expect(scanner.getLast()).toBeNull()
      expect(system.pings).toEqual([])
      scanner.stop()
    })

    it('carries on after a look that failed', async () => {
      const scanner = new DeviceScanner({ settings: settings(15), link: () => connected, onBattery: () => false })
      scanner.watch()
      system.address = ''
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(scanner.getLast()).toBeNull()
      system.address = '192.168.10.130'
      await vi.advanceTimersByTimeAsync(70_000)
      expect(scanner.getLast()).not.toBeNull()
      scanner.stop()
    })
  })
})

describe('connection details', () => {
  it('reads the router\'s address from the app\'s own view, on the interface in question', async () => {
    system.neighbors = [...on('en0', [['192.168.10.1', 'aa:aa:aa:00:00:01']]), ...on('en1', TABLE)]
    expect(await getConnectionDetails(link)).toMatchObject({ interfaceName: 'en1', gateway: '192.168.10.1', gatewayMac: ROUTER, gatewayVendor: 'Router Maker' })
    // Only known through the other interface: still the best answer there is.
    system.neighbors = on('en0', [['192.168.10.1', ROUTER]])
    expect((await getConnectionDetails(link)).gatewayMac).toBe(ROUTER)
  })

  it('takes the Wi-Fi network\'s router although the default route is Ethernet\'s', async () => {
    Object.assign(system, { ethernet: '172.16.0.5', ethernetGateway: '172.16.0.1' })
    expect(await getConnectionDetails(link)).toMatchObject({ interfaceName: 'en1', ipv4: '192.168.10.130', gateway: '192.168.10.1', gatewayMac: ROUTER })
    // The scan is of the Wi-Fi network too, and judged by its router.
    const scanner = new DeviceScanner()
    expect((await scan(scanner)).devices[0]).toMatchObject({ ip: '192.168.10.1', isGateway: true })
    system.neighbors = []
    expect((await scan(scanner)).blocked).toBe(true)
  })

  it('falls back to arp for the router when the app\'s own view is empty', async () => {
    startedFromTerminal()
    expect((await getConnectionDetails(link)).gatewayMac).toBe(ROUTER)
    system.arp = ''
    expect((await getConnectionDetails(link)).gatewayMac).toBeNull()
  })

  it('reports the address in use on the network, from whichever side macOS shows it to', async () => {
    expect((await getConnectionDetails(link)).macAddress).toBe(IN_USE)
    startedFromTerminal()
    expect((await getConnectionDetails(link)).macAddress).toBe(IN_USE)
    // Hidden from both: the hardware address CoreWLAN knows, or nothing.
    system.ifconfigMac = HIDDEN
    expect((await getConnectionDetails(link)).macAddress).toBe(HARDWARE)
    expect((await getConnectionDetails({ ...link, hardwareAddress: null })).macAddress).toBeNull()
  })
})
