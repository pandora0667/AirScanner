// Connection diagnostics: telling a problem on this side of the router from one beyond
// it. The pure parts are here: what the system's tools print, how readings become
// outages, and what an address says about where a hop is.

/** One round of the connection monitor: how long the router and the internet took to answer, in ms; null when they did not. */
export interface MonitorSample {
  t: number
  gateway: number | null
  internet: number | null
}

/** A stretch without an answer from the internet. `to` is null while it lasts. */
export interface Outage {
  from: number
  to: number | null
  /** local: the router did not answer either. upstream: it did, so the fault lies beyond it. */
  cause: 'local' | 'upstream'
}

export interface MonitorState {
  enabled: boolean
  samples: MonitorSample[]
  outages: Outage[]
}

/** What the monitor sends as it goes. */
export interface MonitorUpdate {
  sample: MonitorSample
  outages: Outage[]
}

export const MONITOR_INTERVAL_MS = 5000
/** This many rounds in a row without the internet make an outage; fewer is a lost packet. */
export const OUTAGE_AFTER = 3
export const MAX_OUTAGES = 200

/** The round-trip time in what `ping -c 1` printed, or null when nothing answered. */
export function parsePingTime(output: string): number | null {
  const match = /time[=<]([\d.]+) ?ms/.exec(output)
  return match ? Number(match[1]) : null
}

/**
 * The outages (newest first) after one more reading. `samples` are the readings so far,
 * oldest first, the new one last.
 */
export function trackOutages(outages: readonly Outage[], samples: readonly MonitorSample[]): Outage[] {
  const sample = samples[samples.length - 1]
  if (!sample) return [...outages]
  const open = outages[0]?.to === null ? outages[0] : null

  if (sample.internet !== null) {
    return open ? [{ ...open, to: sample.t }, ...outages.slice(1)] : [...outages]
  }

  // The run of readings without the internet that ends here.
  let start = samples.length - 1
  while (start > 0 && samples[start - 1].internet === null) start--
  const run = samples.slice(start)
  // Told by the router: if it mostly did not answer either, the trouble is on this side.
  const cause: Outage['cause'] = run.filter((reading) => reading.gateway === null).length * 2 >= run.length ? 'local' : 'upstream'
  if (open) return [{ ...open, cause }, ...outages.slice(1)]
  if (run.length < OUTAGE_AFTER) return [...outages]
  return [{ from: run[0].t, to: null, cause }, ...outages].slice(0, MAX_OUTAGES)
}

export interface MonitorSummary {
  count: number
  gatewayAvgMs: number | null
  internetAvgMs: number | null
  /** Share of rounds without an answer, 0–1. */
  gatewayLoss: number
  internetLoss: number
}

/** Averages and loss over the readings from `from` on. */
export function summarizeMonitor(samples: readonly MonitorSample[], from: number): MonitorSummary {
  const window = samples.filter((sample) => sample.t >= from)
  const average = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null)
  const answered = (key: 'gateway' | 'internet') => window.map((sample) => sample[key]).filter((value): value is number => value !== null)
  const gateway = answered('gateway')
  const internet = answered('internet')
  return {
    count: window.length,
    gatewayAvgMs: average(gateway),
    internetAvgMs: average(internet),
    gatewayLoss: window.length ? 1 - gateway.length / window.length : 0,
    internetLoss: window.length ? 1 - internet.length / window.length : 0,
  }
}

function isSample(value: unknown): value is MonitorSample {
  if (typeof value !== 'object' || value === null) return false
  const sample = value as Record<string, unknown>
  const time = (field: unknown) => field === null || (typeof field === 'number' && Number.isFinite(field) && field >= 0)
  return Number.isFinite(sample.t) && time(sample.gateway) && time(sample.internet)
}

function isOutage(value: unknown): value is Outage {
  if (typeof value !== 'object' || value === null) return false
  const outage = value as Record<string, unknown>
  return Number.isFinite(outage.from) && (outage.to === null || Number.isFinite(outage.to)) && (outage.cause === 'local' || outage.cause === 'upstream')
}

/** The monitor's state as it comes out of storage, with anything that is not what it should be left out. */
export function storedMonitor(stored: unknown): MonitorState {
  const value = (typeof stored === 'object' && stored !== null ? stored : {}) as Record<string, unknown>
  const samples = Array.isArray(value.samples) ? value.samples.filter(isSample).sort((a, b) => a.t - b.t) : []
  const outages = Array.isArray(value.outages) ? value.outages.filter(isOutage).sort((a, b) => b.from - a.from).slice(0, MAX_OUTAGES) : []
  return { enabled: value.enabled === true, samples, outages }
}

// ---------------------------------------------------------------------------------------
// Addresses

export type AddressKind = 'private' | 'cgnat' | 'link-local' | 'loopback' | 'public'

/** Where an IPv4 address belongs: a private network, a provider's shared range, or the internet. */
export function addressKind(ip: string): AddressKind | null {
  const parts = ip.split('.').map(Number)
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null
  const [a, b] = parts
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return 'private'
  if (a === 100 && b >= 64 && b <= 127) return 'cgnat'
  if (a === 169 && b === 254) return 'link-local'
  if (a === 127) return 'loopback'
  return 'public'
}

// ---------------------------------------------------------------------------------------
// Path

export interface TraceHop {
  hop: number
  /** The routers that answered at this distance; several when the path is balanced over more than one. */
  addresses: string[]
  /** Round-trip times of the probes that were answered, in ms. */
  times: number[]
  /** Probes that got no answer. */
  lost: number
}

export interface NatVerdict {
  /** Routers with private addresses before the first public one. One is this network's own. */
  privateHops: number
  /** More than one of them: a router behind a router. */
  doubleNat: boolean
  /** The provider shares one public address among customers (100.64.0.0/10 on the way). */
  cgnat: boolean
}

export interface TraceResult {
  target: string
  hops: TraceHop[]
  /** Whether the last hop is the target itself. */
  reached: boolean
  nat: NatVerdict
}

/** What `traceroute -n` printed, a hop at a time. */
export function parseTraceroute(output: string): TraceHop[] {
  const hops: TraceHop[] = []
  for (const line of output.split('\n')) {
    const numbered = /^\s*(\d+)\s+(.*)$/.exec(line)
    // A line without a number goes on with the hop above: another router at the same distance.
    const rest = numbered ? numbered[2] : /^\s{2,}\S/.test(line) ? line.trim() : null
    if (rest === null) continue
    let hop = hops[hops.length - 1]
    if (numbered) {
      hop = { hop: Number(numbered[1]), addresses: [], times: [], lost: 0 }
      hops.push(hop)
    }
    if (!hop) continue
    const tokens = rest.split(/\s+/)
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]
      if (token === '*') hop.lost++
      else if (addressKind(token) !== null) {
        if (!hop.addresses.includes(token)) hop.addresses.push(token)
      } else if (/^[\d.]+$/.test(token) && tokens[i + 1] === 'ms') {
        hop.times.push(Number(token))
        i++
      }
    }
  }
  return hops
}

/** What the path says about address translation on the way out. */
export function natVerdict(hops: readonly TraceHop[]): NatVerdict {
  let privateHops = 0
  let cgnat = false
  for (const hop of hops) {
    const kinds = hop.addresses.map(addressKind)
    if (kinds.includes('public')) break
    if (kinds.includes('cgnat')) cgnat = true
    else if (kinds.includes('private')) privateHops++
  }
  return { privateHops, doubleNat: privateHops >= 2, cgnat }
}

export function traceResult(target: string, output: string): TraceResult {
  const hops = parseTraceroute(output)
  return { target, hops, reached: hops[hops.length - 1]?.addresses.includes(target) ?? false, nat: natVerdict(hops) }
}

// ---------------------------------------------------------------------------------------
// Name servers

export type ResolverLabel = 'current' | 'cloudflare' | 'google' | 'quad9'

export interface DnsResult {
  server: string
  label: ResolverLabel
  /** Median time to answer, in ms; null when nothing was answered. */
  medianMs: number | null
  failures: number
  queries: number
}

export const PUBLIC_RESOLVERS: { server: string; label: Exclude<ResolverLabel, 'current'> }[] = [
  { server: '1.1.1.1', label: 'cloudflare' },
  { server: '8.8.8.8', label: 'google' },
  { server: '9.9.9.9', label: 'quad9' },
]

/** Names every resolver is asked for: popular ones, so that the answer is likely to be in its cache. */
export const DNS_TEST_NAMES = ['apple.com', 'google.com', 'naver.com', 'github.com', 'wikipedia.org']

/** What `dig` reported: how long the answer took, or null when there was no usable answer. */
export function parseDigTime(output: string): number | null {
  if (!/status: NOERROR/.test(output)) return null
  const match = /Query time: (\d+) msec/.exec(output)
  return match ? Number(match[1]) : null
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

/** The resolvers to compare: the one in use first, then the public ones it is not. */
export function resolversToTest(current: string | null): { server: string; label: ResolverLabel }[] {
  const list: { server: string; label: ResolverLabel }[] = []
  const known = PUBLIC_RESOLVERS.find((resolver) => resolver.server === current)
  if (current && addressKind(current) !== null && !known) list.push({ server: current, label: 'current' })
  return [...list, ...PUBLIC_RESOLVERS]
}
