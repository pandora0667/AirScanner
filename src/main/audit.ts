// The network audit: looks at the network this Mac is on for signs of interception and
// for doors left open. Run only when the user asks. Everything it asks stays inside the
// network, except the name lookups, which go where every lookup of this Mac goes.

import { randomBytes } from 'node:crypto'
import { Resolver } from 'node:dns/promises'
import {
  arpCheck,
  dnsPrivateCheck,
  dnsRedirectCheck,
  gatewayMacCheck,
  igdControl,
  natCheck,
  parsePortMapping,
  portMappingsCheck,
  routerPortsCheck,
  soapRequest,
  storedAudit,
  upnpCheck,
  xmlValue,
  type AuditResult,
  type PortMapping,
} from '@shared/audit'
import { ROUTER_PORTS } from '@shared/services'
import type { LinkInfo } from '@shared/types'
import { defaultRoute, macOf, ssdpDiscover } from './netinfo'
import { readNeighbors } from './neighbors'
import { openPorts } from './probe'
import { Store } from './store'

interface AuditMemory {
  /** network → the router's hardware address when it was last looked at */
  gateways: Record<string, string>
  last: AuditResult | null
}

const MAX_NETWORKS = 32
const MAX_MAPPINGS = 64
/** Names that have always resolved to public addresses. */
const PUBLIC_NAMES = ['apple.com', 'cloudflare.com', 'wikipedia.org']

function repair(stored: unknown): AuditMemory {
  const value = (typeof stored === 'object' && stored !== null ? stored : {}) as Record<string, unknown>
  const gateways: Record<string, string> = {}
  if (typeof value.gateways === 'object' && value.gateways !== null) {
    for (const [key, mac] of Object.entries(value.gateways).slice(-MAX_NETWORKS)) if (typeof mac === 'string') gateways[key] = mac
  }
  return { gateways, last: storedAudit(value.last) }
}

/** The addresses a name resolves to: [] when it does not exist, null when the question got no answer. */
async function lookup(name: string): Promise<string[] | null> {
  const resolver = new Resolver({ timeout: 3000, tries: 1 })
  try {
    return await resolver.resolve4(name)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === 'ENOTFOUND' || code === 'ENODATA' ? [] : null
  }
}

/** What the router tells over UPnP: whether it is there, its outside address, and the ports it forwards. */
async function upnp(gateway: string): Promise<{ found: boolean; model: string | null; externalIp: string | null; mappings: PortMapping[] | null }> {
  const nothing = { found: false, model: null, externalIp: null, mappings: null }
  for (const { location } of await ssdpDiscover(gateway, 3000)) {
    try {
      if (new URL(location).hostname !== gateway) continue
      const response = await fetch(location, { signal: AbortSignal.timeout(4000) })
      if (!response.ok) continue
      const description = (await response.text()).slice(0, 200_000)
      const control = igdControl(description, location)
      if (!control) continue
      const call = async (action: string, args: Record<string, string | number> = {}): Promise<string | null> => {
        const request = soapRequest(control.serviceType, action, args)
        const answer = await fetch(control.controlUrl, { method: 'POST', ...request, signal: AbortSignal.timeout(4000) })
        return answer.ok ? (await answer.text()).slice(0, 20_000) : null
      }
      const address = await call('GetExternalIPAddress').catch(() => null)
      const mappings: PortMapping[] = []
      for (let index = 0; index < MAX_MAPPINGS; index++) {
        const entry = await call('GetGenericPortMappingEntry', { NewPortMappingIndex: index }).catch(() => null)
        const mapping = entry ? parsePortMapping(entry) : null
        // The router answers with an error past the end of its table.
        if (!mapping) break
        mappings.push(mapping)
      }
      return { found: true, model: xmlValue(description, 'modelName') ?? xmlValue(description, 'friendlyName'), externalIp: address ? xmlValue(address, 'NewExternalIPAddress') : null, mappings }
    } catch {
      // A router that answers the search but not the questions: try its next announcement.
    }
  }
  return nothing
}

export class NetworkAudit {
  private readonly store = new Store<AuditMemory>('audit', () => ({ gateways: {}, last: null }), repair)
  private running: Promise<AuditResult> | null = null
  /** Counts Clear Data, so that an audit under way then does not store what it finds. */
  private generation = 0

  constructor(private readonly link: () => LinkInfo | null) {}

  last(): AuditResult | null {
    return this.store.get().last
  }

  run(): Promise<AuditResult> {
    this.running ??= this.audit().finally(() => {
      this.running = null
    })
    return this.running
  }

  forget(): void {
    this.generation++
  }

  private async audit(): Promise<AuditResult> {
    const generation = this.generation
    const route = await defaultRoute()
    const gateway = route.gateway
    const missing = String(randomBytes(12).toString('hex'))

    const [mac, redirected, lookups, router, ports] = await Promise.all([
      gateway ? macOf(gateway, route.interfaceName) : null,
      // Two names that cannot exist: one answer would be chance, two are a habit.
      Promise.all([lookup(`${missing}.com`), lookup(`${missing}.example.org`)]),
      Promise.all(PUBLIC_NAMES.map(async (name) => ({ name, addresses: await lookup(name) }))),
      gateway ? upnp(gateway) : { found: false, model: null, externalIp: null, mappings: null },
      gateway ? openPorts(gateway, ROUTER_PORTS.map((entry) => entry.port)) : null,
    ])

    const memory = this.store.get()
    const key = `${this.link()?.ssid ?? ''}|${gateway ?? ''}`
    const made = redirected.every((answer) => answer === null) ? null : redirected.flatMap((answer) => answer ?? [])
    const result: AuditResult = {
      t: Date.now(),
      checks: [
        arpCheck(readNeighbors(), gateway),
        gatewayMacCheck(gateway ? (memory.gateways[key] ?? null) : null, mac),
        dnsRedirectCheck(made),
        dnsPrivateCheck(lookups),
        upnpCheck(router.found, router.model),
        portMappingsCheck(router.mappings),
        routerPortsCheck(ports),
        natCheck(router.externalIp),
      ],
    }
    if (generation !== this.generation) return result
    const gateways = { ...memory.gateways }
    if (gateway && mac) {
      delete gateways[key]
      gateways[key] = mac
    }
    this.store.set({ gateways: Object.fromEntries(Object.entries(gateways).slice(-MAX_NETWORKS)), last: result })
    return result
  }
}
