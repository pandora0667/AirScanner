// Network configuration of the Wi-Fi interface, read from the system's own tools.

import { createSocket } from 'node:dgram'
import { networkInterfaces } from 'node:os'
import { neighborMac } from '@shared/lan'
import { normalizeMac } from '@shared/signal'
import type { ConnectionDetails, LinkInfo, PublicIpInfo, RouterInfo } from '@shared/types'
import { run } from './exec'
import { readNeighbors } from './neighbors'
import { vendorOf } from './oui'

/** What macOS reports in place of a hardware address the app is not allowed to see. */
const PLACEHOLDER_MAC = '02:00:00:00:00:00'

function realMac(mac: string | null | undefined): string | null {
  const normalized = mac ? normalizeMac(mac) : null
  return normalized && normalized !== PLACEHOLDER_MAC ? normalized : null
}

function maskToPrefix(mask: string): number | null {
  const parts = mask.split('.').map(Number)
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return null
  const bits = parts.map((p) => p.toString(2).padStart(8, '0')).join('')
  return /^1*0*$/.test(bits) ? bits.indexOf('0') === -1 ? 32 : bits.indexOf('0') : null
}

/** ipconfig prints lease times as local "MM/DD/YYYY HH:MM:SS". */
function parseLeaseTime(text: string | undefined): number | null {
  const match = text?.match(/(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}):(\d{2})/)
  if (!match) return null
  const [, month, day, year, hour, minute, second] = match.map(Number)
  return new Date(year, month - 1, day, hour, minute, second).getTime()
}

/** How traffic to `target` (an address, or `default`) leaves this Mac: the next hop and the interface. */
export async function routeTo(target: string): Promise<{ gateway: string | null; interfaceName: string | null }> {
  const output = await run('/sbin/route', ['-n', 'get', target])
  return {
    gateway: output.match(/gateway:\s*(\S+)/)?.[1] ?? null,
    interfaceName: output.match(/interface:\s*(\S+)/)?.[1] ?? null,
  }
}

export function defaultRoute(): Promise<{ gateway: string | null; interfaceName: string | null }> {
  return routeTo('default')
}

export async function macOf(ip: string, interfaceName: string | null = null): Promise<string | null> {
  // Asked in this process first: macOS hides the answer from `arp` when an app runs it.
  const direct = neighborMac(readNeighbors(), ip, interfaceName)
  if (direct) return direct
  const output = await run('/usr/sbin/arp', ['-n', ip])
  return realMac(output.match(/ at ([0-9a-f:]{11,17}) /i)?.[1])
}

/** The name servers ordinary lookups use, the first one first. */
export async function dnsServers(): Promise<string[]> {
  return (await dnsConfiguration()).servers
}

async function dnsConfiguration(): Promise<{ servers: string[]; searchDomains: string[] }> {
  const output = await run('/usr/sbin/scutil', ['--dns'])
  // The first resolver is the one ordinary lookups use; later ones are scoped or mDNS.
  const first = output.split(/\nresolver #\d+\n/)[1] ?? ''
  const collect = (pattern: RegExp) => [...first.matchAll(pattern)].map((m) => m[1])
  return {
    servers: collect(/nameserver\[\d+\]\s*:\s*(\S+)/g),
    searchDomains: collect(/search domain\[\d+\]\s*:\s*(\S+)/g),
  }
}

export async function getConnectionDetails(link: LinkInfo | null): Promise<ConnectionDetails> {
  const route = await defaultRoute()
  const interfaceName = link?.interfaceName ?? route.interfaceName
  const addresses = interfaceName ? (networkInterfaces()[interfaceName] ?? []) : []
  const v4 = addresses.find((a) => a.family === 'IPv4' && !a.internal)

  const [summary, dns, ifconfig] = await Promise.all([
    interfaceName ? run('/usr/sbin/ipconfig', ['getsummary', interfaceName]) : '',
    dnsConfiguration(),
    interfaceName ? run('/sbin/ifconfig', [interfaceName]) : '',
  ])

  // The default route may belong to another interface (Ethernet); the Wi-Fi router is
  // then the one DHCP handed out on this interface.
  const gateway =
    (route.interfaceName === interfaceName ? route.gateway : null) ?? summary.match(/\bRouter : (\S+)/)?.[1] ?? null
  const gatewayMac = gateway ? await macOf(gateway, interfaceName) : null

  return {
    interfaceName,
    ipv4: v4?.address ?? null,
    subnetMask: v4?.netmask ?? null,
    prefix: v4 ? maskToPrefix(v4.netmask) : null,
    ipv6: addresses.filter((a) => a.family === 'IPv6' && !a.internal).map((a) => a.address),
    gateway,
    gatewayMac,
    gatewayVendor: gatewayMac ? vendorOf(gatewayMac) : null,
    dnsServers: dns.servers,
    searchDomains: dns.searchDomains,
    dhcp: {
      enabled: /ConfigMethod : DHCP/.test(summary),
      server: summary.match(/server_identifier \(ip\): (\S+)/)?.[1] ?? null,
      leaseStart: parseLeaseTime(summary.match(/LeaseStartTime : (.+)/)?.[1]),
      leaseEnd: parseLeaseTime(summary.match(/LeaseExpirationTime : (.+)/)?.[1]),
    },
    // The address in use on this network, which with a private Wi-Fi address is not the
    // hardware one. Recent macOS gives it to only one of this process and ifconfig (see
    // neighbors.ts) and a placeholder to the other; CoreWLAN only knows the hardware address.
    macAddress:
      realMac(addresses.find((a) => realMac(a.mac))?.mac) ??
      realMac(ifconfig.match(/\bether ([0-9a-f:]{17})/i)?.[1]) ??
      realMac(link?.hardwareAddress),
    mtu: Number(ifconfig.match(/\bmtu (\d+)/)?.[1]) || null,
    link,
  }
}

/** Asks Cloudflare which address this connection appears from. User-initiated only. */
export async function getPublicIp(): Promise<PublicIpInfo> {
  const response = await fetch('https://1.1.1.1/cdn-cgi/trace', { signal: AbortSignal.timeout(8000) })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const fields = new Map(
    (await response.text())
      .split('\n')
      .map((line) => line.split('=') as [string, string])
      .filter((pair) => pair.length === 2),
  )
  const ip = fields.get('ip')
  if (!ip) throw new Error('No address in response')
  return { ip, country: fields.get('loc') ?? null, colo: fields.get('colo') ?? null }
}

// ---------------------------------------------------------------------------------------
// Router identification over UPnP

const SSDP_ADDRESS = '239.255.255.250'
const SSDP_PORT = 1900

/** Collects SSDP responses sent from `gateway` and returns their LOCATION and SERVER headers. */
export function ssdpDiscover(gateway: string, timeoutMs: number): Promise<{ location: string; server: string | null }[]> {
  return new Promise((resolve) => {
    const found = new Map<string, { location: string; server: string | null }>()
    const socket = createSocket({ type: 'udp4', reuseAddr: true })
    const finish = () => {
      try {
        socket.close()
      } catch {
        // already closed
      }
      resolve([...found.values()])
    }
    socket.on('error', finish)
    socket.on('message', (message, remote) => {
      if (remote.address !== gateway) return
      const text = message.toString('utf8')
      const location = text.match(/^location:\s*(\S+)/im)?.[1]
      if (location) found.set(location, { location, server: text.match(/^server:\s*(.+?)\s*$/im)?.[1] ?? null })
    })
    socket.bind(() => {
      for (const target of ['upnp:rootdevice', 'urn:schemas-upnp-org:device:InternetGatewayDevice:1']) {
        const request = [
          'M-SEARCH * HTTP/1.1',
          `HOST: ${SSDP_ADDRESS}:${SSDP_PORT}`,
          'MAN: "ssdp:discover"',
          'MX: 2',
          `ST: ${target}`,
          '',
          '',
        ].join('\r\n')
        // Multicast reaches routers that only listen there; unicast reaches the rest.
        socket.send(request, SSDP_PORT, SSDP_ADDRESS)
        socket.send(request, SSDP_PORT, gateway)
      }
    })
    setTimeout(finish, timeoutMs)
  })
}

function xmlTag(xml: string, tag: string): string | null {
  const value = xml.match(new RegExp(`<${tag}>\\s*([^<]*?)\\s*</${tag}>`, 'i'))?.[1]
  if (!value) return null
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .slice(0, 200)
}

const NOT_FOUND: RouterInfo = {
  found: false,
  friendlyName: null,
  manufacturer: null,
  modelName: null,
  modelNumber: null,
  modelDescription: null,
  firmware: null,
  server: null,
  presentationUrl: null,
}

export async function getRouterInfo(gateway: string | null): Promise<RouterInfo> {
  if (!gateway) return NOT_FOUND
  const responses = await ssdpDiscover(gateway, 3000)

  for (const { location, server } of responses) {
    try {
      const url = new URL(location)
      // Only ever fetch from the router itself, whatever the response claims.
      if (url.hostname !== gateway || !/^https?:$/.test(url.protocol)) continue
      const response = await fetch(url, { signal: AbortSignal.timeout(4000) })
      if (!response.ok) continue
      const xml = (await response.text()).slice(0, 200_000)
      const device = xml.match(/<device>[\s\S]*?(?=<deviceList>|<serviceList>|<\/device>)/i)?.[0] ?? xml
      const presentation = xmlTag(device, 'presentationURL')
      return {
        found: true,
        friendlyName: xmlTag(device, 'friendlyName'),
        manufacturer: xmlTag(device, 'manufacturer'),
        modelName: xmlTag(device, 'modelName'),
        modelNumber: xmlTag(device, 'modelNumber'),
        modelDescription: xmlTag(device, 'modelDescription'),
        firmware: xmlTag(device, 'firmwareVersion') ?? xmlTag(device, 'softwareVersion'),
        server,
        presentationUrl: presentation && /^https?:\/\//i.test(presentation) ? presentation : null,
      }
    } catch {
      // Try the next description URL.
    }
  }
  return responses.length > 0 ? { ...NOT_FOUND, server: responses[0].server } : NOT_FOUND
}
