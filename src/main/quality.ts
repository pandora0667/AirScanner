// Connection quality test: latency, jitter and loss with the system ping, then download
// and upload throughput against Cloudflare's speed test endpoints.

import { spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { request } from 'node:https'
import { summarizePings } from '@shared/ping'
import { routeKind } from '@shared/network'
import type { LinkInfo, PingStats, QualityProgress, QualityResult, QualityStage, TestRoute } from '@shared/types'
import { defaultRoute, routeTo } from './netinfo'
import { Store } from './store'

const INTERNET_TARGET = '1.1.1.1'
const SPEED_HOST = 'speed.cloudflare.com'
const PING_COUNT = 20
const TRANSFER_MS = 8000
/** Throughput during TCP ramp-up is not representative, so it is left out. */
const WARMUP_MS = 1500
const DOWNLOAD_STREAMS = 4
const UPLOAD_STREAMS = 3
const DOWNLOAD_BYTES = 50_000_000
const UPLOAD_BYTES = 25_000_000
const MAX_HISTORY = 100

class Cancelled extends Error {}

function ping(target: string, signal: AbortSignal, onProgress: (fraction: number) => void): Promise<PingStats> {
  return new Promise((resolve, reject) => {
    const child = spawn('/sbin/ping', ['-c', String(PING_COUNT), '-i', '0.2', '-W', '1000', target])
    const times: number[] = []
    let sent = PING_COUNT
    let buffer = ''
    let lines = 0

    const abort = () => child.kill()
    signal.addEventListener('abort', abort, { once: true })

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk
      let newline: number
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        const time = line.match(/time=([\d.]+) ms/)
        if (time) times.push(Number(time[1]))
        if (time || /timeout/i.test(line)) onProgress(Math.min(1, ++lines / PING_COUNT))
        const summary = line.match(/(\d+) packets transmitted/)
        if (summary) sent = Number(summary[1])
      }
    })
    child.on('error', reject)
    child.on('close', () => {
      signal.removeEventListener('abort', abort)
      if (signal.aborted) reject(new Cancelled())
      else resolve(summarizePings(target, sent, times))
    })
  })
}

/**
 * Pings `target` for as long as `task` runs and returns both results: the latency under
 * the load the task makes. The ping is ended with the task; what it measured until then
 * is what counts.
 */
async function pingWhile<T>(target: string, task: () => Promise<T>): Promise<[T, PingStats | null]> {
  const times: number[] = []
  let answers = 0
  let buffer = ''
  // Five a second for longer than any transfer lasts; it is stopped well before.
  const child = spawn('/sbin/ping', ['-n', '-c', '200', '-i', '0.2', '-W', '1000', target])
  child.on('error', () => {})
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk
    let newline: number
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      const time = line.match(/time=([\d.]+) ms/)
      if (time) times.push(Number(time[1]))
      if (time || /timeout/i.test(line)) answers++
    }
  })
  const closed = new Promise<void>((resolve) => child.on('close', () => resolve()))
  try {
    const value = await task()
    return [value, answers > 0 ? summarizePings(target, answers, times) : null]
  } finally {
    child.kill()
    await closed
  }
}

/** Tracks bytes moved after the warm-up and reports live throughput. */
class Meter {
  private readonly start = Date.now()
  private measured = 0
  private measuredFrom: number | null = null
  private windowBytes = 0
  private windowStart = Date.now()
  current = 0

  add(bytes: number): void {
    const now = Date.now()
    if (now - this.start >= WARMUP_MS) {
      this.measuredFrom ??= now
      this.measured += bytes
    }
    this.windowBytes += bytes
    if (now - this.windowStart >= 250) {
      this.current = (this.windowBytes * 8) / ((now - this.windowStart) / 1000) / 1e6
      this.windowBytes = 0
      this.windowStart = now
    }
  }

  get elapsedFraction(): number {
    return Math.min(1, (Date.now() - this.start) / TRANSFER_MS)
  }

  /** Mbps over the measured window, or null if the transfer never got past warm-up. */
  result(): number | null {
    if (this.measuredFrom === null) return null
    const seconds = (Date.now() - this.measuredFrom) / 1000
    return seconds > 0.2 ? (this.measured * 8) / seconds / 1e6 : null
  }
}

/** Runs `streams` copies of `worker` for the transfer window and returns the throughput. */
async function transfer(
  streams: number,
  signal: AbortSignal,
  onProgress: (fraction: number, mbps: number) => void,
  worker: (meter: Meter, signal: AbortSignal) => Promise<void>,
): Promise<number> {
  const meter = new Meter()
  const window = new AbortController()
  const stop = () => window.abort()
  signal.addEventListener('abort', stop, { once: true })
  const deadline = setTimeout(stop, TRANSFER_MS)
  const ticker = setInterval(() => onProgress(meter.elapsedFraction, meter.current), 200)

  let failure: unknown = null
  const loops = Array.from({ length: streams }, async () => {
    while (!window.signal.aborted) {
      try {
        await worker(meter, window.signal)
      } catch (error) {
        if (window.signal.aborted) return
        failure = error
        window.abort()
      }
    }
  })
  try {
    await Promise.all(loops)
  } finally {
    clearTimeout(deadline)
    clearInterval(ticker)
    signal.removeEventListener('abort', stop)
  }

  if (signal.aborted) throw new Cancelled()
  const mbps = meter.result()
  if (mbps === null) throw failure instanceof Error ? failure : new Error('No data transferred')
  return mbps
}

async function downloadOnce(meter: Meter, signal: AbortSignal): Promise<void> {
  const response = await fetch(`https://${SPEED_HOST}/__down?bytes=${DOWNLOAD_BYTES}`, { signal, cache: 'no-store' })
  if (!response.ok || !response.body) throw new Error(`Server answered ${response.status}`)
  for await (const chunk of response.body) meter.add((chunk as Uint8Array).byteLength)
}

const UPLOAD_CHUNK = randomBytes(64 * 1024)

function uploadOnce(meter: Meter, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = request({
      host: SPEED_HOST,
      path: '/__up',
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': UPLOAD_BYTES },
    })
    const abort = () => req.destroy()
    signal.addEventListener('abort', abort, { once: true })
    const settle = (error?: Error) => {
      signal.removeEventListener('abort', abort)
      if (error && !signal.aborted) reject(error)
      else resolve()
    }

    let queued = 0
    const pump = () => {
      while (queued < UPLOAD_BYTES) {
        const size = Math.min(UPLOAD_CHUNK.length, UPLOAD_BYTES - queued)
        queued += size
        // The callback fires once the chunk is handed to the socket, which is what
        // paces the count to the real send rate.
        const more = req.write(UPLOAD_CHUNK.subarray(0, size), () => meter.add(size))
        if (!more) {
          req.once('drain', pump)
          return
        }
      }
      req.end()
    }

    req.on('response', (response) => {
      response.resume()
      response.on('end', () => settle(response.statusCode === 200 ? undefined : new Error(`Server answered ${response.statusCode}`)))
    })
    req.on('error', (error) => settle(error))
    req.on('close', () => settle())
    pump()
  })
}

/**
 * What a test would measure right now: the interface its traffic leaves through, when
 * that is not simply the Wi-Fi network (a cable plugged in, a VPN switched on). The route
 * to the test's own target is asked for, not the default route: a VPN often leaves that
 * one alone and takes the traffic with two narrower routes.
 */
export async function testRoute(link: LinkInfo | null): Promise<TestRoute | null> {
  const { interfaceName } = await routeTo(INTERNET_TARGET)
  const kind = routeKind(interfaceName, link?.interfaceName ?? null)
  return interfaceName && kind ? { interfaceName, kind } : null
}

export class QualityTester extends EventEmitter<{ progress: [QualityProgress] }> {
  private readonly history = new Store<QualityResult[]>('quality-history', () => [])
  private controller: AbortController | null = null
  private running: Promise<QualityResult> | null = null

  getHistory(): QualityResult[] {
    return this.history.get()
  }

  clearHistory(): void {
    this.history.set([])
  }

  latest(): QualityResult | null {
    return this.history.get()[0] ?? null
  }

  cancel(): void {
    this.controller?.abort()
  }

  run(link: LinkInfo | null): Promise<QualityResult> {
    this.running ??= this.execute(link).finally(() => {
      this.running = null
      this.controller = null
    })
    return this.running
  }

  private async execute(link: LinkInfo | null): Promise<QualityResult> {
    const controller = new AbortController()
    this.controller = controller
    const { signal } = controller

    const result: QualityResult = {
      id: randomUUID(),
      t: Date.now(),
      route: null,
      ssid: link?.ssid ?? null,
      bssid: link?.bssid ?? null,
      rssi: link?.rssi ?? null,
      noise: link?.noise ?? null,
      txRate: link?.txRate ?? null,
      channel: link?.channel ?? null,
      gateway: null,
      internet: null,
      downloadMbps: null,
      uploadMbps: null,
      errors: {},
    }
    const report = (stage: QualityStage | 'done', progress: number, currentMbps?: number) =>
      this.emit('progress', { stage, progress, currentMbps, partial: { ...result } })

    // A failed stage is recorded and the test moves on; only cancelling stops it.
    const stage = async (name: QualityStage, task: () => Promise<void>) => {
      report(name, 0)
      try {
        await task()
      } catch (error) {
        if (error instanceof Cancelled || signal.aborted) throw new Cancelled('cancelled')
        result.errors[name] = error instanceof Error ? error.message : String(error)
      }
      report(name, 1)
    }

    const [{ gateway }, route] = await Promise.all([defaultRoute(), testRoute(link)])
    result.route = route
    await stage('gateway', async () => {
      if (!gateway) throw new Error('No router found')
      result.gateway = await ping(gateway, signal, (fraction) => report('gateway', fraction))
      if (result.gateway.received === 0) throw new Error('The router did not answer')
    })
    await stage('internet', async () => {
      result.internet = await ping(INTERNET_TARGET, signal, (fraction) => report('internet', fraction))
      if (result.internet.received === 0) throw new Error('No answer from the internet')
    })
    const loaded: NonNullable<QualityResult['loaded']> = { download: null, upload: null }
    await stage('download', async () => {
      const [mbps, latency] = await pingWhile(INTERNET_TARGET, () => transfer(DOWNLOAD_STREAMS, signal, (f, rate) => report('download', f, rate), downloadOnce))
      result.downloadMbps = mbps
      loaded.download = latency
    })
    await stage('upload', async () => {
      const [mbps, latency] = await pingWhile(INTERNET_TARGET, () => transfer(UPLOAD_STREAMS, signal, (f, rate) => report('upload', f, rate), uploadOnce))
      result.uploadMbps = mbps
      loaded.upload = latency
    })
    result.loaded = loaded

    this.history.update((history) => [result, ...history].slice(0, MAX_HISTORY))
    report('done', 1)
    return result
  }
}
