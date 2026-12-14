// "Who's on my network?": finds the devices on the local subnet with a ping sweep and
// the neighbour (ARP) table. Nothing here leaves the local network: the pings and the
// multicast name queries stay on the link, and only name servers on the network itself
// are asked about its addresses.

import { createSocket } from 'node:dgram'
import { promises as dns } from 'node:dns'
import { EventEmitter } from 'node:events'
import { networkInterfaces } from 'node:os'
import { isLocalMac } from '@shared/security'
import { deviceTable, hostRange, hostnameFrom, onSameSubnet, rememberNames, rememberNetwork, setLabel, toInt } from '@shared/lan'
import { DEVICE_PORTS } from '@shared/services'
import type { AlertKind, ConnectionDetails, DeviceScanProgress, DeviceScanResult, LanDevice, LinkInfo, Settings, Severity } from '@shared/types'
import { mapLimit, run } from './exec'
import { openPorts } from './probe'
import { readNeighbors } from './neighbors'
import { getConnectionDetails } from './netinfo'
import { vendorOf } from './oui'
import { Store } from './store'

/**
 * A resolver that asks only the name servers on this network itself, usually the router,
 * which knows the names its DHCP clients gave. A server elsewhere (a public resolver, a
 * VPN's) knows nothing about these addresses and has no business learning them; null
 * when there is no other kind.
 */
function localResolver(details: ConnectionDetails): dns.Resolver | null {
  const { ipv4, prefix } = details
  if (!ipv4 || prefix === null) return null
  const servers = details.dnsServers.filter((server) => onSameSubnet(server, ipv4, prefix))
  if (servers.length === 0) return null
  try {
    const resolver = new dns.Resolver({ timeout: 1000, tries: 1 })
    resolver.setServers(servers)
    return resolver
  } catch {
    return null
  }
}

async function hostnameOf(ip: string, resolver: dns.Resolver | null): Promise<string | null> {
  if (resolver) {
    const viaDns = await Promise.race([
      // Unlike dig, Node's resolver leaves a space in a name as it is; hostnameFrom takes
      // it the way dig writes it, and the first of several names that is one.
      resolver.reverse(ip).then((names) => names.map((name) => name.replace(/ /g, '\\032')).join('\n'), () => undefined),
      new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 1500)),
    ])
    const name = hostnameFrom(viaDns)
    if (name) return name
  }
  // Apple devices and printers answer reverse lookups over multicast DNS.
  const viaMdns = await run('/usr/bin/dig', ['+short', '+time=1', '+tries=1', '-x', ip, '@224.0.0.251', '-p', '5353'], 2500)
  return hostnameFrom(viaMdns)
}

/**
 * Sends one multicast DNS query. macOS shows its Local Network permission prompt the
 * first time an app does something like this. The scan itself was seen to work without
 * the permission (the neighbour table is readable, and the tools the app starts are
 * not held back); what the permission is needed for is the app's own multicast, such as
 * the question the router is asked about itself (netinfo.ts).
 */
function touchLocalNetwork(): Promise<void> {
  return new Promise((resolve) => {
    const socket = createSocket({ type: 'udp4', reuseAddr: true })
    const done = () => {
      try {
        socket.close()
      } catch {
        // already closed
      }
      resolve()
    }
    socket.on('error', done)
    // Header (one question) + PTR query for _services._dns-sd._udp.local.
    const query = Buffer.concat([
      Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]),
      ...['_services', '_dns-sd', '_udp', 'local'].map((label) => Buffer.concat([Buffer.from([label.length]), Buffer.from(label)])),
      Buffer.from([0, 0, 12, 0, 1]),
    ])
    socket.send(query, 5353, '224.0.0.251', () => setTimeout(done, 300))
  })
}

interface DeviceMemory {
  /** network key → mac → first seen */
  networks: Record<string, Record<string, number>>
  /** network key → mac → the name the device last answered with */
  names: Record<string, Record<string, string>>
  /** mac → the name the user gave the device */
  labels: Record<string, string>
  last: DeviceScanResult | null
}

/** What the scanner needs of the rest of the app; all of it optional, for tests. */
export interface DeviceScannerOptions {
  /** Where "a new device appeared" is announced. */
  alerts?: { add(kind: AlertKind, severity: Severity, params: Record<string, string | number>): void }
  settings?: { get(): Settings }
  /** The link to scan when the app looks by itself. */
  link?: () => LinkInfo | null
  onBattery?: () => boolean
}

/** How often it is checked whether a look at the network is due. */
const WATCH_TICK_MS = 60_000

const isRecord = (value: unknown): boolean => typeof value === 'object' && value !== null && !Array.isArray(value)

/** What an earlier version stored had no names; anything else amiss is started afresh. */
function repair(stored: unknown): DeviceMemory {
  const value = (isRecord(stored) ? stored : {}) as Partial<DeviceMemory>
  return {
    networks: value.networks && isRecord(value.networks) ? value.networks : {},
    names: value.names && isRecord(value.names) ? value.names : {},
    labels: value.labels && isRecord(value.labels) ? value.labels : {},
    last: value.last && isRecord(value.last) ? value.last : null,
  }
}

const SERVICE_PORTS = DEVICE_PORTS.map((entry) => entry.port)

export class DeviceScanner extends EventEmitter<{ progress: [DeviceScanProgress] }> {
  /** The open ports found by the last look for services, and the scan they belong to. */
  private services: { scannedAt: number; ports: Map<string, number[]> } | null = null
  private probing: Promise<DeviceScanResult | null> | null = null
  private readonly memory = new Store<DeviceMemory>('devices', () => ({ networks: {}, names: {}, labels: {}, last: null }), repair)
  private running: Promise<DeviceScanResult> | null = null
  /** Counts the times everything was to be forgotten, and what the count was when a scan was last asked for. */
  private forgotten = 0
  private asked = 0

  private watchTimer: NodeJS.Timeout | null = null

  constructor(private readonly options: DeviceScannerOptions = {}) {
    super()
  }

  /** The last scan, with the names the user has given since. */
  getLast(): DeviceScanResult | null {
    const { last, labels } = this.memory.get()
    if (!last) return null
    // What the devices offer is a look at the moment: it is added here, not stored.
    const services = this.services?.scannedAt === last.t ? this.services.ports : null
    return { ...last, devices: last.devices.map((device) => ({ ...device, label: labels[device.mac] ?? null, ...(services?.has(device.ip) ? { ports: services.get(device.ip) } : {}) })) }
  }

  /**
   * Asks every device of the last scan which services it offers, by trying the common
   * ports. Only devices that scan found are asked: this is not a way to probe arbitrary
   * addresses.
   */
  probeServices(): Promise<DeviceScanResult | null> {
    this.probing ??= this.runProbe().finally(() => {
      this.probing = null
    })
    return this.probing
  }

  private async runProbe(): Promise<DeviceScanResult | null> {
    const last = this.memory.get().last
    if (!last) return null
    const targets = last.devices.filter((device) => !device.isSelf)
    const ports = new Map<string, number[]>()
    let done = 0
    this.emit('progress', { done, total: targets.length })
    await mapLimit(targets, 8, async (device) => {
      ports.set(device.ip, await openPorts(device.ip, SERVICE_PORTS))
      this.emit('progress', { done: ++done, total: targets.length })
    })
    this.services = { scannedAt: last.t, ports }
    return this.getLast()
  }

  /** Names a device, or with an empty name goes back to the one it gives itself. */
  setLabel(mac: unknown, label: unknown): DeviceScanResult | null {
    const memory = this.memory.get()
    const labels = setLabel(memory.labels, mac, label)
    if (labels) this.memory.set({ ...memory, labels })
    return this.getLast()
  }

  /**
   * Starts looking at the network by itself, as often as the settings say (never, by
   * default): a new device is then announced without anyone pressing Scan. Not on
   * battery, where a sweep of the whole network is not worth its cost.
   */
  watch(): void {
    this.watchTimer ??= setInterval(() => {
      const { settings, link, onBattery } = this.options
      const minutes = settings?.get().deviceWatchMin ?? 0
      const current = link?.() ?? null
      if (minutes <= 0 || !current?.connected || this.running || onBattery?.()) return
      if (Date.now() - (this.memory.get().last?.t ?? 0) < minutes * 60_000) return
      // A failed look is tried again at the next tick; there is nobody to tell.
      this.scan(current).catch(() => {})
    }, WATCH_TICK_MS)
  }

  stop(): void {
    if (this.watchTimer) clearInterval(this.watchTimer)
    this.watchTimer = null
  }

  /**
   * Clear Data: the stores are being emptied. A scan already under way still shows what
   * it finds, but stores none of it: what it saw of the network belongs to before.
   * Unless it is asked for again afterwards, which makes it a scan the user wants kept.
   */
  forget(): void {
    this.forgotten++
    this.services = null
  }

  scan(link: LinkInfo | null): Promise<DeviceScanResult> {
    this.asked = this.forgotten
    this.running ??= this.run(link).finally(() => {
      this.running = null
    })
    return this.running
  }

  private async run(link: LinkInfo | null): Promise<DeviceScanResult> {
    const details = await getConnectionDetails(link)
    if (!details.ipv4 || details.prefix === null || !details.interfaceName) {
      throw new Error('Not connected to a network')
    }
    const { subnet, hosts, truncated } = hostRange(details.ipv4, details.prefix, details.gateway)
    const { ipv4, interfaceName } = details
    await touchLocalNetwork()

    // Pinging fills the neighbour table even for devices that ignore the ping itself.
    // Each ping is bound to the interface being scanned: with Ethernet on the same
    // network they would otherwise leave through it and fill in its neighbours instead.
    // An answer shows the sweep went out, unless it is this Mac answering itself on
    // another of its interfaces.
    const own = new Set(Object.values(networkInterfaces()).flatMap((addresses) => (addresses ?? []).map((address) => address.address)))
    let done = 0
    let answered = 0
    await mapLimit(hosts, 64, async (host) => {
      if (host !== ipv4) {
        // -n: ping must not look up names itself; that would go through the system's resolver.
        const output = await run('/sbin/ping', ['-n', '-b', interfaceName, '-c', '1', '-W', '700', '-t', '1', host], 2500)
        if (/\b1 packets received/.test(output) && !own.has(host)) answered++
      }
      done++
      if (done % 8 === 0 || done === hosts.length) this.emit('progress', { done, total: hosts.length })
    })

    // The table is read two ways, because macOS shows it to one or the other: to this
    // process itself when the app was opened normally (then `arp` comes back empty), and
    // to `arp` when the app was started from a terminal.
    const { entries, blocked, complete } = deviceTable({
      arp: await run('/usr/sbin/arp', ['-an']),
      neighbors: readNeighbors(),
      interfaceName,
      hosts,
      self: ipv4,
      selfMac: details.macAddress,
      gateway: details.gateway,
      answered,
    })

    const resolver = localResolver(details)
    const answers = await mapLimit(entries, 16, ([ip]) => hostnameOf(ip, resolver))

    // What is remembered is read only now, with nothing left to wait for: had it been
    // read before the scan, a Clear Data in the meantime would be undone on writing.
    // A network goes by its router's hardware address, taken from the table as it is
    // now: read before the sweep it may still have been hidden, and what is remembered
    // would land under the subnet instead and not be found again.
    const networkKey = entries.find(([ip]) => ip === details.gateway)?.[1] || details.gatewayMac || subnet
    const memory = this.memory.get()
    const knownBefore = isRecord(memory.networks[networkKey]) ? memory.networks[networkKey] : undefined
    const known = { ...knownBefore }
    const now = Date.now()
    // A device that did not answer this time keeps the name it gave before.
    const { names, remembered } = rememberNames(isRecord(memory.names[networkKey]) ? memory.names[networkKey] : {}, entries, answers)

    const devices: LanDevice[] = entries.map(([ip, mac], index) => {
      const firstSeen = known[mac] ?? now
      if (mac) known[mac] = firstSeen
      const localMac = isLocalMac(mac)
      return {
        ip,
        mac,
        hostname: names[index],
        label: (mac && memory.labels[mac]) || null,
        nameRemembered: names[index] !== null && !answers[index],
        vendor: localMac ? null : vendorOf(mac),
        localMac,
        isSelf: ip === details.ipv4,
        isGateway: ip === details.gateway,
        // Only meaningful once this network has been scanned before.
        isNew: ip !== details.ipv4 && knownBefore !== undefined && knownBefore[mac] === undefined,
        firstSeen,
      }
    })
    devices.sort((a, b) => toInt(a.ip) - toInt(b.ip))

    const result: DeviceScanResult = { t: now, blocked, subnet, truncated, devices }
    if (this.asked !== this.forgotten) return result
    // Only a full look at the network may reset what counts as "new" on it. Names are
    // true whenever they were heard.
    this.memory.set({
      ...memory,
      networks: complete ? rememberNetwork(memory.networks, networkKey, known) : memory.networks,
      names: rememberNetwork(memory.names, networkKey, remembered),
      last: result,
    })
    // Only a full look says a device was not there before; a partial one misses some.
    const fresh = complete ? devices.filter((device) => device.isNew) : []
    if (fresh.length > 0) {
      const called = fresh.map((device) => device.label ?? device.hostname ?? device.vendor ?? device.ip)
      this.options.alerts?.add('new-device', 'info', { count: fresh.length, names: called.slice(0, 3).join(', ') + (called.length > 3 ? '…' : '') })
    }
    return result
  }
}
