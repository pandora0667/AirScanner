// Heatmap colour scale: a diverging blue ↔ red ramp with a neutral midpoint at -67 dBm,
// the level below which calls and streaming start to suffer. Blue/red stays readable
// with colour-vision deficiencies, unlike the traditional green/red.

type Rgb = [number, number, number]

export const HEAT_MIN = -90
export const HEAT_MID = -67
export const HEAT_MAX = -40

const STOPS: [number, Rgb][] = [
  [HEAT_MIN, [168, 32, 31]],
  [(HEAT_MIN + HEAT_MID) / 2, [236, 70, 71]],
  [HEAT_MID, [226, 226, 226]],
  [(HEAT_MID + HEAT_MAX) / 2, [74, 156, 240]],
  [HEAT_MAX, [23, 87, 172]],
]

export function heatColor(rssi: number): Rgb {
  const value = Math.min(HEAT_MAX, Math.max(HEAT_MIN, rssi))
  for (let i = 1; i < STOPS.length; i++) {
    const [v1, c1] = STOPS[i]
    if (value > v1) continue
    const [v0, c0] = STOPS[i - 1]
    const k = (value - v0) / (v1 - v0)
    return [0, 1, 2].map((j) => Math.round(c0[j] + (c1[j] - c0[j]) * k)) as Rgb
  }
  return STOPS[STOPS.length - 1][1]
}

export function heatCss(rssi: number): string {
  const [r, g, b] = heatColor(rssi)
  return `rgb(${r}, ${g}, ${b})`
}

/** CSS gradient for the scale legend, weak (left) to strong (right). */
export const HEAT_GRADIENT = `linear-gradient(to right, ${STOPS.map(
  ([value, [r, g, b]]) => `rgb(${r}, ${g}, ${b}) ${(((value - HEAT_MIN) / (HEAT_MAX - HEAT_MIN)) * 100).toFixed(1)}%`,
).join(', ')})`

export const HEAT_TICKS = STOPS.map(([value]) => Math.round(value))

/** The colour at a position on any layer's scale: 0 weak, 0.5 the middle level, 1 strong. */
export function heatColorAt(position: number): Rgb {
  const clamped = Math.min(1, Math.max(0, position))
  return heatColor(clamped <= 0.5 ? HEAT_MIN + (HEAT_MID - HEAT_MIN) * (clamped / 0.5) : HEAT_MID + (HEAT_MAX - HEAT_MID) * ((clamped - 0.5) / 0.5))
}

export function heatCssAt(position: number): string {
  const [r, g, b] = heatColorAt(position)
  return `rgb(${r}, ${g}, ${b})`
}

/** The legend's gradient for any layer: the stops sit at the same positions as the scale's five labels. */
export const HEAT_GRADIENT_EVEN = `linear-gradient(to right, ${[0, 0.25, 0.5, 0.75, 1].map((position) => `${heatCssAt(position)} ${position * 100}%`).join(', ')})`
