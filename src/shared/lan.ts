// Pure helpers for local network discovery.

import { normalizeMac } from './signal'

/** Largest subnet probed in full (a /22). Bigger ones are narrowed to the local /24. */
const MAX_HOSTS = 1022

export function toInt(ip: string): number {
  return ip.split('.').reduce((value, octet) => (value << 8) + Number(octet), 0) >>> 0
}

function toIp(value: number): string {
  return [24, 16, 8, 0].map((shift) => (value >>> shift) & 0xff).join('.')
}

/** Whether two IPv4 addresses lie in the same network of the given prefix length. */
export function onSameSubnet(a: string, b: string, prefix: number): boolean {
  const isAddress = (text: string) => /^\d+\.\d+\.\d+\.\d+$/.test(text) && text.split('.').every((octet) => Number(octet) <= 255)
  if (!isAddress(a) || !isAddress(b) || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0
  return (((toInt(a) ^ toInt(b)) & mask) >>> 0) === 0
}

/**
 * The addresses a device scan probes: the subnet of `ip`, or the local /24 of a very
 * large one. The router is probed even when it lies outside that part of its network:
 * whether the system shows it is how a hidden neighbour table is told from an empty one.
 */
export function hostRange(ip: string, prefix: number, gateway: string | null = null): { subnet: string; hosts: string[]; truncated: boolean } {
  let effective = Math.min(30, Math.max(8, prefix))
  let truncated = false
  if (2 ** (32 - effective) - 2 > MAX_HOSTS) {
    effective = 24
    truncated = true
  }
  const mask = (0xffffffff << (32 - effective)) >>> 0
  const network = (toInt(ip) & mask) >>> 0
  const broadcast = (network | ~mask) >>> 0
  const hosts: string[] = []
  for (let address = network + 1; address < broadcast; address++) hosts.push(toIp(address))
  if (gateway !== null && onSameSubnet(gateway, ip, prefix) && !hosts.includes(gateway)) hosts.push(gateway)
  return { subnet: `${toIp(network)}/${effective}`, hosts, truncated }
}

/** One row of the system's IPv4 neighbour (ARP) table. */
export interface Neighbor {
  ip: string
  mac: string
  /** The interface the neighbour was seen on, e.g. "en0". */
  interface: string
}

/** What macOS reports in place of a hardware address it is hiding. */
const PLACEHOLDER_MAC = '02:00:00:00:00:00'

/** A device's own address: not a broadcast or multicast entry, and not a hidden one. */
function deviceAddress(ip: string, rawMac: string): string | null {
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip) || !/^[0-9a-f]{1,2}(:[0-9a-f]{1,2}){5}$/i.test(rawMac.trim())) return null
  const mac = normalizeMac(rawMac)
  if (mac === 'ff:ff:ff:ff:ff:ff' || mac === PLACEHOLDER_MAC) return null
  if (Number(ip.split('.')[0]) >= 224) return null // multicast
  return mac
}

/** Parses `arp -an` into ip → mac for one interface. */
export function parseArpTable(output: string, interfaceName: string): Map<string, string> {
  const table = new Map<string, string>()
  for (const line of output.split('\n')) {
    const match = line.match(/\((\d+\.\d+\.\d+\.\d+)\) at ([0-9a-f:]+) on (\S+)/i)
    if (!match || match[3] !== interfaceName) continue
    const mac = deviceAddress(match[1], match[2])
    if (mac) table.set(match[1], mac)
  }
  return table
}

/** The same table from neighbour entries read directly from the system. */
export function neighborTable(entries: readonly Neighbor[], interfaceName: string): Map<string, string> {
  const table = new Map<string, string>()
  for (const entry of entries) {
    if (entry.interface !== interfaceName) continue
    const mac = deviceAddress(entry.ip, entry.mac)
    if (mac) table.set(entry.ip, mac)
  }
  return table
}

/** What a native module handed over, kept only where it has the shape of an entry. */
export function validNeighbors(list: unknown): Neighbor[] {
  if (!Array.isArray(list)) return []
  return list.filter(
    (entry): entry is Neighbor =>
      typeof entry === 'object' && entry !== null && typeof entry.ip === 'string' && typeof entry.mac === 'string' && typeof entry.interface === 'string',
  )
}

/**
 * One neighbour's hardware address. The entry on the given interface is preferred: the
 * same address can be a different device on another network (two routers that are both
 * 192.168.0.1). Without one, any interface's entry for it will do.
 */
export function neighborMac(entries: readonly Neighbor[], ip: string, interfaceName: string | null): string | null {
  let elsewhere: string | null = null
  for (const entry of entries) {
    if (entry.ip !== ip) continue
    const mac = deviceAddress(entry.ip, entry.mac)
    if (!mac) continue
    if (interfaceName === null || entry.interface === interfaceName) return mac
    elsewhere ??= mac
  }
  return elsewhere
}

export interface DeviceTableInput {
  /** What `arp -an` printed. */
  arp: string
  /** The table as this process sees it. */
  neighbors: readonly Neighbor[]
  interfaceName: string
  /** Every address that was probed. */
  hosts: readonly string[]
  /** This Mac's address on the network, and its hardware address where the table lacks it. */
  self: string
  selfMac: string | null
  gateway: string | null
  /** How many of the probed hosts answered. */
  answered: number
}

export interface DeviceTable {
  /** Address and hardware address ('' when unknown) of every device found; this Mac is last. */
  entries: [ip: string, mac: string][]
  /** The router is in range and in neither view of the table: macOS is hiding it. */
  blocked: boolean
  /**
   * Whether this is a full look at the network, fit to be remembered as its known
   * devices: the table was visible and at least one host answered the sweep, so the
   * sweep did go out. A table with entries proves nothing by itself, since the system's
   * own traffic keeps the router and a few others in it.
   */
  complete: boolean
}

/**
 * Puts the device list together from the two views of the neighbour table. macOS shows
 * the table to one of them: to the app's own process when it was opened normally, to
 * `arp` when it was started from a terminal. Where both have an address, the app's own
 * view wins.
 */
export function deviceTable(input: DeviceTableInput): DeviceTable {
  const table = new Map([...parseArpTable(input.arp, input.interfaceName), ...neighborTable(input.neighbors, input.interfaceName)])
  const inRange = new Set(input.hosts)
  // The table has a row for this Mac too. It is listed once, with the address it uses
  // on this network (a private Wi-Fi address is not the hardware one).
  const entries = [...table].filter(([ip]) => inRange.has(ip) && ip !== input.self)
  entries.push([input.self, table.get(input.self) ?? input.selfMac ?? ''])
  const blocked = input.gateway !== null && inRange.has(input.gateway) && !table.has(input.gateway)
  return { entries, blocked, complete: !blocked && input.answered > 0 }
}

/** A label of a host name: letters, digits, and the few signs people put in device names. */
const HOST_LABEL = /^[\p{L}\p{M}\p{N}_'’()-](?:[\p{L}\p{M}\p{N}_'’() -]*[\p{L}\p{M}\p{N}_'’()-])?$/u

/**
 * Undoes the escaping DNS tools apply to names: `\DDD` is one byte (of UTF-8, for
 * anything beyond ASCII) and `\X` the character X. Bytes that are not text come out
 * as replacement characters, which no host name label accepts.
 */
function unescapeName(text: string): string {
  return text.replace(/((?:\\\d{3})+)|\\(.)/g, (_match, bytes: string | undefined, character: string) =>
    bytes ? new TextDecoder().decode(Uint8Array.from(bytes.match(/\d{3}/g) ?? [], Number)) : character,
  )
}

/**
 * The host name in a lookup's answer, without its trailing dot or a local suffix. Null
 * when no line of it is a name: a tool that gets no answer prints its complaint where
 * the answer would be (dig: ";; connection timed out; no servers could be reached").
 * Such prose has spaces, while dig writes a space inside a name as \032. (Node's
 * resolver does not: its caller escapes the space before handing a name over.)
 */
export function hostnameFrom(answer: string | undefined): string | null {
  for (const line of (answer ?? '').split('\n')) {
    const raw = line.trim().replace(/\.$/, '')
    if (raw === '' || /\s/.test(raw)) continue
    const name = unescapeName(raw)
    if (name.length > 253 || /^\d+\.\d+\.\d+\.\d+$/.test(name)) continue
    if (!name.split('.').every((label) => HOST_LABEL.test(label))) continue
    return name.replace(/\.(local|lan|home|internal|localdomain)$/i, '')
  }
  return null
}

/** Most names kept for one network. Beyond that, the ones not heard or used for longest go. */
export const MAX_REMEMBERED_NAMES = 2048

/**
 * Gives each device the name it answered with, or failing that the one it answered with
 * on an earlier scan. A device is asked once, over Wi-Fi, and often enough the question
 * or the answer is lost; one that sleeps (a phone) rarely answers at all. Names are kept
 * by hardware address, so a device without one is only ever given what it just said.
 *
 * Returns the names in the order of `devices`, and what to remember from now on.
 */
export function rememberNames(
  remembered: Readonly<Record<string, unknown>>,
  devices: readonly (readonly [ip: string, mac: string])[],
  answers: readonly (string | null)[],
): { names: (string | null)[]; remembered: Record<string, string> } {
  // In the order they were last heard or used: a Map keeps that order, oldest first.
  const known = new Map<string, string>()
  for (const [mac, name] of Object.entries(remembered)) {
    if (typeof name === 'string' && name !== '') known.set(mac, name)
  }
  // Several addresses can sit behind one hardware address (clients of a range extender,
  // a gateway answering for a whole hotel network). Such an address says nothing about
  // which device is which, so those rows get only what they answered themselves.
  const rows = new Map<string, number>()
  for (const [, mac] of devices) rows.set(mac, (rows.get(mac) ?? 0) + 1)
  const names = devices.map(([, mac], index) => {
    const own = mac !== '' && rows.get(mac) === 1
    const name = answers[index] || (own ? known.get(mac) : undefined) || null
    if (own && name) {
      known.delete(mac)
      known.set(mac, name)
    }
    return name
  })
  for (const mac of known.keys()) {
    if (known.size <= MAX_REMEMBERED_NAMES) break
    known.delete(mac)
  }
  return { names, remembered: Object.fromEntries(known) }
}

/** Networks whose devices are remembered; the ones scanned longest ago are let go. */
export const MAX_REMEMBERED_NETWORKS = 32

/**
 * Puts what was learned about one network into a per-network record, as the most
 * recently scanned, and drops the networks scanned longest ago beyond the limit.
 */
export function rememberNetwork<T>(networks: Readonly<Record<string, T>>, key: string, value: T): Record<string, T> {
  const kept = Object.entries(networks).filter(([name]) => name !== key)
  kept.push([key, value])
  return Object.fromEntries(kept.slice(-MAX_REMEMBERED_NETWORKS))
}

/** Most names the user can have given to devices; beyond that the ones set longest ago go. */
export const MAX_DEVICE_LABELS = 4096

/**
 * A name the user gives a device, made fit to keep and to show: one line, without
 * invisible or direction-changing characters, of a sensible length. Empty when nothing
 * is left, which means "no name".
 */
export function cleanLabel(text: unknown): string {
  if (typeof text !== 'string') return ''
  return text
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64)
    .trim()
}

/**
 * Gives the device with this hardware address a name, or takes it away with an empty
 * one. Names go by hardware address alone, not by network: they are the user's own and
 * must survive a new router. Null when the address is not one.
 */
export function setLabel(labels: Readonly<Record<string, unknown>>, mac: unknown, label: unknown): Record<string, string> | null {
  if (typeof mac !== 'string' || !/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/.test(mac)) return null
  const kept = Object.entries(labels).filter((entry): entry is [string, string] => entry[0] !== mac && typeof entry[1] === 'string' && entry[1] !== '')
  const name = cleanLabel(label)
  if (name !== '') kept.push([mac, name])
  return Object.fromEntries(kept.slice(-MAX_DEVICE_LABELS))
}
