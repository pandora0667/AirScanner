// Connection diagnostics: a monitor that keeps asking the router and the internet how
// they are, a path trace, and a comparison of name servers. All of it uses the system's
// own tools. The monitor only runs once the user has switched it on; the trace and the
// comparison only when asked for.

import { EventEmitter } from 'node:events'
import {
  DNS_TEST_NAMES,
  MONITOR_INTERVAL_MS,
  median,
  parseDigTime,
  parsePingTime,
  resolversToTest,
  storedMonitor,
  traceResult,
  trackOutages,
  type DnsResult,
  type MonitorSample,
  type MonitorState,
  type MonitorUpdate,
  type TraceResult,
} from '@shared/diagnostics'
import { appendSample } from '@shared/history'
import { run } from './exec'
import { defaultRoute, dnsServers } from './netinfo'
import { Store } from './store'

/** What the internet is asked: Cloudflare's resolver, which answers pings from anywhere. */
const INTERNET_TARGET = '1.1.1.1'
/** How often the monitor's readings are written to disk. */
const SAVE_MS = 60_000
/** How long the router's address is trusted before the route is looked up again. */
const ROUTE_MS = 60_000

async function pingOnce(target: string): Promise<number | null> {
  return parsePingTime(await run('/sbin/ping', ['-n', '-c', '1', '-W', '1500', target], 4000))
}

export class Diagnostics extends EventEmitter<{ monitor: [MonitorUpdate] }> {
  private readonly store = new Store<MonitorState>('connection-monitor', () => ({ enabled: false, samples: [], outages: [] }), storedMonitor)
  private state: MonitorState = { enabled: false, samples: [], outages: [] }
  private timer: NodeJS.Timeout | null = null
  private saveTimer: NodeJS.Timeout | null = null
  private busy = false
  private gateway: { address: string | null; at: number } | null = null
  private tracing: Promise<TraceResult> | null = null
  private comparing: Promise<DnsResult[]> | null = null

  start(): void {
    this.state = this.store.get()
    if (this.state.enabled) this.arm()
  }

  stop(): void {
    this.disarm()
    this.store.set(this.state)
  }

  getMonitor(): MonitorState {
    return this.state
  }

  setMonitor(enabled: boolean): MonitorState {
    if (enabled === this.state.enabled) return this.state
    this.state = { ...this.state, enabled }
    this.store.set(this.state)
    if (enabled) this.arm()
    else this.disarm()
    return this.state
  }

  /** Clears what the monitor has recorded, and switches it off: Clear Data. */
  forget(): void {
    this.disarm()
    this.state = { enabled: false, samples: [], outages: [] }
  }

  private arm(): void {
    this.disarm()
    void this.tick()
    this.timer = setInterval(() => void this.tick(), MONITOR_INTERVAL_MS)
    this.saveTimer = setInterval(() => this.store.set(this.state), SAVE_MS)
  }

  private disarm(): void {
    if (this.timer) clearInterval(this.timer)
    if (this.saveTimer) clearInterval(this.saveTimer)
    this.timer = null
    this.saveTimer = null
  }

  private async tick(): Promise<void> {
    // A round that is still waiting for its answers is not doubled.
    if (this.busy) return
    this.busy = true
    try {
      const now = Date.now()
      if (!this.gateway || now - this.gateway.at > ROUTE_MS) this.gateway = { address: (await defaultRoute()).gateway, at: now }
      // No route at all: Wi-Fi is off or not connected. That is not an outage to record.
      if (!this.gateway.address) return
      const [gateway, internet] = await Promise.all([pingOnce(this.gateway.address), pingOnce(INTERNET_TARGET)])
      // A router that does not answer may no longer be the router: look again next time.
      if (gateway === null) this.gateway = null
      if (!this.state.enabled) return
      const sample: MonitorSample = { t: now, gateway, internet }
      const samples = appendSample(this.state.samples, sample)
      const outages = trackOutages(this.state.outages, samples)
      this.state = { ...this.state, samples, outages }
      this.emit('monitor', { sample, outages })
    } finally {
      this.busy = false
    }
  }

  /** The way to the internet, a router at a time. Takes up to half a minute. */
  trace(): Promise<TraceResult> {
    this.tracing ??= run('/usr/sbin/traceroute', ['-n', '-q', '3', '-w', '2', '-m', '20', INTERNET_TARGET], 90_000)
      .then((output) => traceResult(INTERNET_TARGET, output))
      .finally(() => {
        this.tracing = null
      })
    return this.tracing
  }

  /** How quickly the name server in use answers, next to three public ones. */
  dnsBenchmark(): Promise<DnsResult[]> {
    this.comparing ??= this.compareResolvers().finally(() => {
      this.comparing = null
    })
    return this.comparing
  }

  private async compareResolvers(): Promise<DnsResult[]> {
    const current = (await dnsServers())[0] ?? null
    return Promise.all(
      resolversToTest(current).map(async ({ server, label }) => {
        const times: number[] = []
        let failures = 0
        // One after the other, so that the queries to one server do not slow each other down.
        for (const name of DNS_TEST_NAMES) {
          const time = parseDigTime(await run('/usr/bin/dig', [`@${server}`, name, 'A', '+tries=1', '+time=2'], 5000))
          if (time === null) failures++
          else times.push(time)
        }
        return { server, label, medianMs: median(times), failures, queries: DNS_TEST_NAMES.length }
      }),
    )
  }
}
