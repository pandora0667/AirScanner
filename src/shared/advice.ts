// Turns a quality test result into concrete suggestions.

import type { PingStats, QualityResult } from './types'
import type { Quality } from './signal'

export type AdviceKey =
  | 'weak-signal'
  | 'fair-signal'
  | 'low-snr'
  | 'use-faster-band'
  | 'wifi-unstable'
  | 'router-ping-slow'
  | 'internet-loss'
  | 'high-latency'
  | 'high-jitter'
  | 'isp-bottleneck'
  | 'slow-download'
  | 'slow-upload'
  | 'narrow-channel'
  | 'not-wifi'
  | 'bufferbloat'
  | 'via-vpn'
  | 'all-good'

export interface Advice {
  key: AdviceKey
  tone: 'good' | 'info' | 'warn' | 'bad'
  params: Record<string, string | number>
}

export function latencyQuality(ms: number): Quality {
  if (ms < 20) return 'excellent'
  if (ms < 50) return 'good'
  if (ms < 100) return 'fair'
  if (ms < 200) return 'weak'
  return 'poor'
}

export function jitterQuality(ms: number): Quality {
  if (ms < 5) return 'excellent'
  if (ms < 15) return 'good'
  if (ms < 30) return 'fair'
  if (ms < 60) return 'weak'
  return 'poor'
}

export function lossQuality(loss: number): Quality {
  if (loss <= 0) return 'excellent'
  if (loss < 0.01) return 'good'
  if (loss < 0.025) return 'fair'
  if (loss < 0.05) return 'weak'
  return 'poor'
}

export function downloadQuality(mbps: number): Quality {
  if (mbps >= 200) return 'excellent'
  if (mbps >= 50) return 'good'
  if (mbps >= 25) return 'fair'
  if (mbps >= 10) return 'weak'
  return 'poor'
}

export function uploadQuality(mbps: number): Quality {
  if (mbps >= 50) return 'excellent'
  if (mbps >= 20) return 'good'
  if (mbps >= 10) return 'fair'
  if (mbps >= 3) return 'weak'
  return 'poor'
}

interface Hop {
  loss: number
  jitter: number
  latency: number
}

/**
 * Best estimate of the Wi-Fi hop itself. Traffic to the internet crosses that hop too,
 * so it can be no worse than the internet path; and because many routers answer pings
 * to themselves slowly, the router's own figures are only an upper bound.
 */
function firstHop(gateway: PingStats | null, internet: PingStats | null): Hop | null {
  if (!gateway || gateway.received === 0) return null
  const own = { loss: gateway.loss, jitter: gateway.jitterMs ?? 0, latency: gateway.avgMs ?? 0 }
  if (!internet || internet.received === 0) return own
  return {
    loss: Math.min(own.loss, internet.loss),
    jitter: Math.min(own.jitter, internet.jitterMs ?? own.jitter),
    latency: Math.min(own.latency, internet.avgMs ?? own.latency),
  }
}

export type BufferbloatGrade = 'A' | 'B' | 'C' | 'D' | 'F'

/**
 * How much the latency to the internet grows while the line is busy: the worse of the
 * download and the upload, against the idle figure. Null when it was not measured.
 */
export function loadedLatency(result: Pick<QualityResult, 'internet' | 'loaded'>): { loadedMs: number; increaseMs: number; grade: BufferbloatGrade } | null {
  const idle = result.internet?.avgMs ?? null
  const busy = [result.loaded?.download?.avgMs, result.loaded?.upload?.avgMs].filter((value): value is number => value != null)
  if (idle === null || busy.length === 0) return null
  const loadedMs = Math.max(...busy)
  const increaseMs = Math.max(0, loadedMs - idle)
  const grade: BufferbloatGrade = increaseMs < 5 ? 'A' : increaseMs < 30 ? 'B' : increaseMs < 60 ? 'C' : increaseMs < 200 ? 'D' : 'F'
  return { loadedMs, increaseMs, grade }
}

export function qualityAdvice(result: QualityResult): Advice[] {
  const advice: Advice[] = []
  const round = (value: number) => Math.round(value)
  const { rssi, noise, txRate, channel, gateway, internet, downloadMbps, uploadMbps } = result
  const snr = rssi !== null && noise !== null ? rssi - noise : null

  // What the figures can be read as depends on the way the test went out. Through
  // another connection, the Wi-Fi network had no part in them; through a VPN it had, but
  // what lies behind the first hop, and the speed, are the VPN's as much as its own.
  const route = result.route?.kind ?? null
  const overWifi = route !== 'other'
  const wifiAlone = route === null || route === 'wifi'
  if (route === 'other') advice.push({ key: 'not-wifi', tone: 'warn', params: { interface: result.route!.interfaceName } })
  if (route === 'vpn') advice.push({ key: 'via-vpn', tone: 'warn', params: { interface: result.route!.interfaceName } })

  if (overWifi) {
    if (rssi !== null && rssi < -75) advice.push({ key: 'weak-signal', tone: 'bad', params: { rssi } })
    else if (rssi !== null && rssi < -67) advice.push({ key: 'fair-signal', tone: 'warn', params: { rssi } })

    // Plenty of signal but little margin above the noise floor points at interference.
    if (snr !== null && snr < 20 && rssi !== null && rssi >= -75) advice.push({ key: 'low-snr', tone: 'warn', params: { snr } })
  }

  // The first hop misbehaving is a Wi-Fi problem, whatever lies beyond it.
  const hop = wifiAlone ? firstHop(gateway, internet) : null
  const wifiUnstable = hop !== null && (hop.loss > 0.02 || hop.jitter > 20 || hop.latency > 40)
  if (wifiUnstable) {
    advice.push({
      key: 'wifi-unstable',
      tone: 'bad',
      params: { loss: (hop.loss * 100).toFixed(1), jitter: hop.jitter.toFixed(1), latency: hop.latency.toFixed(1) },
    })
  }

  if (internet && !wifiUnstable) {
    if (internet.loss > 0.02) advice.push({ key: 'internet-loss', tone: 'warn', params: { loss: (internet.loss * 100).toFixed(1) } })
    if ((internet.avgMs ?? 0) > 100) advice.push({ key: 'high-latency', tone: 'warn', params: { latency: round(internet.avgMs ?? 0) } })
    if ((internet.jitterMs ?? 0) > 30) advice.push({ key: 'high-jitter', tone: 'warn', params: { jitter: round(internet.jitterMs ?? 0) } })
  }

  if (overWifi) {
    if (channel?.band === '2.4') advice.push({ key: 'use-faster-band', tone: 'info', params: {} })
    else if (channel && channel.width === 20) advice.push({ key: 'narrow-channel', tone: 'info', params: { band: channel.band } })
  }

  if (downloadMbps !== null) {
    // Real throughput tops out around half of the PHY rate. If the internet delivers far
    // less than that while the link is healthy, the limit is upstream of the Wi-Fi.
    const linkCapacity = wifiAlone && txRate !== null ? txRate * 0.5 : null
    if (linkCapacity !== null && !wifiUnstable && rssi !== null && rssi >= -67 && downloadMbps < linkCapacity * 0.4) {
      advice.push({ key: 'isp-bottleneck', tone: 'info', params: { download: round(downloadMbps), link: round(txRate!) } })
    } else if (downloadMbps < 25) {
      advice.push({ key: 'slow-download', tone: 'warn', params: { download: downloadMbps.toFixed(1) } })
    }
  }
  if (uploadMbps !== null && uploadMbps < 5) advice.push({ key: 'slow-upload', tone: 'warn', params: { upload: uploadMbps.toFixed(1) } })

  // A queue that fills up under load is the router's or the provider's, whatever the Wi-Fi does.
  const busy = loadedLatency(result)
  if (busy && busy.increaseMs >= 60) {
    advice.push({ key: 'bufferbloat', tone: busy.increaseMs >= 200 ? 'bad' : 'warn', params: { increase: round(busy.increaseMs), loaded: round(busy.loadedMs), grade: busy.grade } })
  }

  // Explain the one figure that looks alarming but is not.
  const routerMs = gateway?.avgMs ?? null
  const internetMs = internet?.avgMs ?? null
  if (wifiAlone && !wifiUnstable && routerMs !== null && internetMs !== null && routerMs > 20 && routerMs > internetMs * 1.5) {
    advice.push({ key: 'router-ping-slow', tone: 'info', params: { router: routerMs.toFixed(1), internet: internetMs.toFixed(1) } })
  }

  if (!advice.some((a) => a.tone === 'bad' || a.tone === 'warn')) advice.unshift({ key: 'all-good', tone: 'good', params: {} })
  return advice
}
