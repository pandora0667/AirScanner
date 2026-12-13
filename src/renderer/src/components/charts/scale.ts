// Scales and tick helpers shared by the charts.

const TIME_STEPS = [5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600].map((s) => s * 1000)

/** Round time ticks (multiples of a friendly step) covering [from, to]. */
export function timeTicks(from: number, to: number, maxTicks: number): number[] {
  const range = Math.max(1, to - from)
  const step = TIME_STEPS.find((s) => range / s <= maxTicks) ?? TIME_STEPS[TIME_STEPS.length - 1]
  // Align to local wall-clock boundaries so labels read 10:15, 10:20, …
  const offset = new Date(from).getTimezoneOffset() * 60_000
  const ticks: number[] = []
  for (let t = Math.ceil((from - offset) / step) * step + offset; t <= to; t += step) ticks.push(t)
  return ticks
}

export function linear(d0: number, d1: number, r0: number, r1: number): (value: number) => number {
  const span = d1 - d0 || 1
  return (value) => r0 + ((value - d0) / span) * (r1 - r0)
}

export interface FrequencySegment {
  lowMHz: number
  highMHz: number
}

const SEGMENT_GAP = 16

/** Maps frequency to x across one or more disjoint ranges drawn side by side. */
export function frequencyScale(segments: FrequencySegment[], x0: number, x1: number) {
  const total = segments.reduce((sum, s) => sum + (s.highMHz - s.lowMHz), 0)
  const perMHz = (x1 - x0 - SEGMENT_GAP * (segments.length - 1)) / total
  const starts: number[] = []
  let cursor = x0
  for (const segment of segments) {
    starts.push(cursor)
    cursor += (segment.highMHz - segment.lowMHz) * perMHz + SEGMENT_GAP
  }
  const scale = (mhz: number): number => {
    for (let i = 0; i < segments.length; i++) {
      const { lowMHz, highMHz } = segments[i]
      if (mhz <= highMHz || i === segments.length - 1) {
        return starts[i] + (Math.min(highMHz, Math.max(lowMHz, mhz)) - lowMHz) * perMHz
      }
    }
    return x0
  }
  return {
    scale,
    perMHz,
    ranges: segments.map((s, i) => ({ x0: starts[i], x1: starts[i] + (s.highMHz - s.lowMHz) * perMHz, ...s })),
  }
}

/** Rough rendered width of an 11px label; CJK glyphs are about twice as wide as Latin. */
export function textWidth(text: string, size = 11): number {
  let width = 0
  for (const char of text) width += char.codePointAt(0)! > 0x2e80 ? size : size * 0.56
  return width
}

export function truncate(text: string, maxChars: number): string {
  const chars = [...text]
  return chars.length > maxChars ? `${chars.slice(0, maxChars - 1).join('')}…` : text
}
