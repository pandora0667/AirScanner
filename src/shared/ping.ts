import type { PingStats } from './types'

/** Derives the summary statistics from individual round-trip times. */
export function summarizePings(target: string, sent: number, times: number[]): PingStats {
  const received = times.length
  let jitter: number | null = null
  if (received >= 2) {
    let total = 0
    for (let i = 1; i < received; i++) total += Math.abs(times[i] - times[i - 1])
    jitter = total / (received - 1)
  }
  return {
    target,
    sent,
    received,
    loss: sent > 0 ? (sent - received) / sent : 0,
    minMs: received ? Math.min(...times) : null,
    avgMs: received ? times.reduce((a, b) => a + b, 0) / received : null,
    maxMs: received ? Math.max(...times) : null,
    jitterMs: jitter,
  }
}
