// The network audit: a set of checks on the network this Mac is on, each with a verdict.
// Here are the verdicts themselves, made from what the main process collects, and the
// reading of what a router says over UPnP.

import { addressKind } from './diagnostics'
import { ROUTER_PORTS, portName, portRisk } from './services'

export type AuditStatus = 'ok' | 'info' | 'warn' | 'bad' | 'unknown'
export type AuditCheckId = 'arp' | 'gateway-mac' | 'dns-redirect' | 'dns-private' | 'upnp' | 'port-mappings' | 'router-ports' | 'nat'

export interface AuditCheck {
  id: AuditCheckId
  status: AuditStatus
  /** Which of the check's outcomes this is; the texts are looked up by it. */
  code: string
  params: Record<string, string | number>
  /** Lines to list under the verdict: the ports, the mappings. */
  details: string[]
}

export interface AuditResult {
  t: number
  checks: AuditCheck[]
}

const check = (id: AuditCheckId, status: AuditStatus, code: string, params: AuditCheck['params'] = {}, details: string[] = []): AuditCheck => ({ id, status, code, params, details })

/**
 * ARP spoofing shows as the router's address answering from the hardware address of
 * another machine on the network. A Wi-Fi extender does the same for everything behind
 * it, so this is a warning to look into, not proof.
 */
export function arpCheck(neighbors: readonly { ip: string; mac: string }[], gateway: string | null): AuditCheck {
  const router = gateway ? neighbors.find((neighbor) => neighbor.ip === gateway) : undefined
  if (!router) return check('arp', 'unknown', 'unknown')
  const sharing = neighbors.filter((neighbor) => neighbor.ip !== gateway && neighbor.mac === router.mac).map((neighbor) => neighbor.ip)
  if (sharing.length === 0) return check('arp', 'ok', 'ok')
  return check('arp', 'warn', 'shared', { mac: router.mac, n: sharing.length }, sharing.slice(0, 8))
}

/** The router's hardware address, against the one remembered for this network. */
export function gatewayMacCheck(remembered: string | null, current: string | null): AuditCheck {
  if (!current) return check('gateway-mac', 'unknown', 'unknown')
  if (!remembered) return check('gateway-mac', 'info', 'first', { mac: current })
  if (remembered === current) return check('gateway-mac', 'ok', 'same', { mac: current })
  return check('gateway-mac', 'warn', 'changed', { old: remembered, mac: current })
}

/**
 * A name that cannot exist was asked for. An answer means the name server makes one up:
 * a provider's search page, a captive portal, or something that rewrites answers.
 * `answers` is null when the question itself could not be asked.
 */
export function dnsRedirectCheck(answers: readonly string[] | null): AuditCheck {
  if (answers === null) return check('dns-redirect', 'unknown', 'unknown')
  if (answers.length === 0) return check('dns-redirect', 'ok', 'ok')
  return check('dns-redirect', 'warn', 'redirect', { address: answers[0] })
}

/** Well-known public names must not resolve to addresses inside a private network. */
export function dnsPrivateCheck(lookups: readonly { name: string; addresses: readonly string[] | null }[]): AuditCheck {
  const answered = lookups.filter((lookup) => lookup.addresses !== null && lookup.addresses.length > 0)
  if (answered.length === 0) return check('dns-private', 'unknown', 'unknown')
  for (const { name, addresses } of answered) {
    const inside = addresses!.find((address) => addressKind(address) !== 'public')
    if (inside) return check('dns-private', 'bad', 'private', { name, address: inside })
  }
  return check('dns-private', 'ok', 'ok', { n: answered.length })
}

// ---------------------------------------------------------------------------------------
// UPnP

export interface PortMapping {
  protocol: string
  externalPort: number
  internalHost: string
  internalPort: number
  description: string
  enabled: boolean
}

function unescapeXml(value: string): string {
  return value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
}

/** The text of an element in a UPnP document, namespace prefix or not. */
export function xmlValue(xml: string, tag: string): string | null {
  const match = new RegExp(`<(?:[\\w-]+:)?${tag}(?:\\s[^>]*)?>([^<]*)</(?:[\\w-]+:)?${tag}>`, 'i').exec(xml)
  return match ? unescapeXml(match[1].trim()).slice(0, 200) : null
}

/**
 * Where a router's device description says its internet connection is controlled: the
 * WAN connection service and its control address, which must be on the router itself.
 */
export function igdControl(description: string, location: string): { serviceType: string; controlUrl: string } | null {
  for (const [, service] of description.matchAll(/<service>([\s\S]*?)<\/service>/gi)) {
    const serviceType = xmlValue(service, 'serviceType')
    const path = xmlValue(service, 'controlURL')
    if (!serviceType || !path || !/:WAN(IP|PPP)Connection:\d/.test(serviceType)) continue
    try {
      const base = xmlValue(description, 'URLBase') || location
      const url = new URL(path, base)
      if (url.hostname !== new URL(location).hostname || !/^https?:$/.test(url.protocol)) continue
      return { serviceType, controlUrl: url.toString() }
    } catch {
      continue
    }
  }
  return null
}

export function soapRequest(serviceType: string, action: string, args: Record<string, string | number> = {}): { headers: Record<string, string>; body: string } {
  const fields = Object.entries(args)
    .map(([name, value]) => `<${name}>${value}</${name}>`)
    .join('')
  return {
    headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPAction: `"${serviceType}#${action}"` },
    body:
      '<?xml version="1.0"?>' +
      '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
      `<s:Body><u:${action} xmlns:u="${serviceType}">${fields}</u:${action}></s:Body></s:Envelope>`,
  }
}

/** One entry of the router's port mapping table, from the answer to GetGenericPortMappingEntry. */
export function parsePortMapping(xml: string): PortMapping | null {
  const externalPort = Number(xmlValue(xml, 'NewExternalPort'))
  const internalPort = Number(xmlValue(xml, 'NewInternalPort'))
  const internalHost = xmlValue(xml, 'NewInternalClient')
  if (!Number.isInteger(externalPort) || !Number.isInteger(internalPort) || externalPort <= 0 || !internalHost) return null
  return {
    protocol: (xmlValue(xml, 'NewProtocol') ?? '').toUpperCase() || 'TCP',
    externalPort,
    internalHost,
    internalPort,
    description: xmlValue(xml, 'NewPortMappingDescription') ?? '',
    enabled: xmlValue(xml, 'NewEnabled') !== '0',
  }
}

export function mappingLine(mapping: PortMapping): string {
  const what = mapping.description ? ` (${mapping.description})` : ''
  return `${mapping.protocol} ${mapping.externalPort} → ${mapping.internalHost}:${mapping.internalPort}${what}`
}

/** `found`: whether the router answered as a UPnP internet gateway. */
export function upnpCheck(found: boolean, model: string | null): AuditCheck {
  return found ? check('upnp', 'info', 'on', { model: model ?? '' }) : check('upnp', 'ok', 'off')
}

/** Ports the router forwards from the internet to devices inside, as far as UPnP tells. */
export function portMappingsCheck(mappings: readonly PortMapping[] | null): AuditCheck {
  if (mappings === null) return check('port-mappings', 'unknown', 'unknown')
  const open = mappings.filter((mapping) => mapping.enabled)
  if (open.length === 0) return check('port-mappings', 'ok', 'none')
  return check('port-mappings', 'warn', 'open', { n: open.length }, open.slice(0, 24).map(mappingLine))
}

/** How the router can be managed from inside the network. */
export function routerPortsCheck(open: readonly number[] | null): AuditCheck {
  if (open === null) return check('router-ports', 'unknown', 'unknown')
  const known = open.filter((port) => ROUTER_PORTS.some((entry) => entry.port === port))
  if (known.length === 0) return check('router-ports', 'ok', 'none')
  const lines = known.map((port) => `${port} · ${portName(port)}`)
  const plain = known.filter((port) => portRisk(port) === 'plain')
  if (plain.length > 0) return check('router-ports', 'warn', 'plain', { ports: plain.map(portName).join(', ') }, lines)
  return check('router-ports', 'info', 'open', { n: known.length }, lines)
}

/** What the router's own outside address says about address translation beyond it. */
export function natCheck(externalIp: string | null): AuditCheck {
  const kind = externalIp ? addressKind(externalIp) : null
  if (!externalIp || kind === null) return check('nat', 'unknown', 'unknown')
  if (kind === 'public') return check('nat', 'ok', 'public', { address: externalIp })
  if (kind === 'cgnat') return check('nat', 'warn', 'cgnat', { address: externalIp })
  return check('nat', 'warn', 'double', { address: externalIp })
}

const STATUSES: AuditStatus[] = ['ok', 'info', 'warn', 'bad', 'unknown']
const IDS: AuditCheckId[] = ['arp', 'gateway-mac', 'dns-redirect', 'dns-private', 'upnp', 'port-mappings', 'router-ports', 'nat']

/** An audit as it comes out of storage: only when it is one. */
export function storedAudit(stored: unknown): AuditResult | null {
  if (typeof stored !== 'object' || stored === null) return null
  const value = stored as Record<string, unknown>
  if (!Number.isFinite(value.t) || !Array.isArray(value.checks)) return null
  const checks = value.checks.filter((entry): entry is AuditCheck => {
    if (typeof entry !== 'object' || entry === null) return false
    const item = entry as Record<string, unknown>
    return (
      IDS.includes(item.id as AuditCheckId) &&
      STATUSES.includes(item.status as AuditStatus) &&
      typeof item.code === 'string' &&
      typeof item.params === 'object' &&
      item.params !== null &&
      Array.isArray(item.details) &&
      item.details.every((line) => typeof line === 'string')
    )
  })
  return { t: value.t as number, checks }
}
