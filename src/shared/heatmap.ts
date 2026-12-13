// Heatmap interpolation and router placement estimates for site surveys.
//
// Coordinates here are in "plan units": y runs 0–1 down the plan and x runs 0–aspect, so
// distances are isotropic regardless of the plan's shape.

export interface PlanPoint {
  x: number
  y: number
  rssi: number
}

/** Inverse-distance-weighted signal estimate at (x, y). */
export function interpolate(points: PlanPoint[], x: number, y: number, power = 2.5): number | null {
  if (points.length === 0) return null
  let weighted = 0
  let total = 0
  for (const point of points) {
    const distance = Math.hypot(point.x - x, point.y - y)
    if (distance < 1e-4) return point.rssi
    const weight = 1 / distance ** power
    weighted += weight * point.rssi
    total += weight
  }
  return weighted / total
}

/** Row-major grid of interpolated values covering the whole plan. */
export function interpolateGrid(points: PlanPoint[], columns: number, rows: number, aspect: number): Float32Array {
  const grid = new Float32Array(columns * rows)
  for (let row = 0; row < rows; row++) {
    const y = (row + 0.5) / rows
    for (let column = 0; column < columns; column++) {
      const x = ((column + 0.5) / columns) * aspect
      grid[row * columns + column] = interpolate(points, x, y) ?? NaN
    }
  }
  return grid
}

export interface SurveyStats {
  count: number
  min: number
  max: number
  avg: number
  /** Share of measured spots at -67 dBm or better: enough for calls and streaming. */
  goodShare: number
  /** Share of measured spots below -75 dBm. */
  weakShare: number
}

export const GOOD_SIGNAL = -67
export const WEAK_SIGNAL = -75

export function surveyStats(points: { rssi: number }[]): SurveyStats | null {
  if (points.length === 0) return null
  const values = points.map((p) => p.rssi)
  return {
    count: values.length,
    min: Math.min(...values),
    max: Math.max(...values),
    avg: values.reduce((a, b) => a + b, 0) / values.length,
    goodShare: values.filter((v) => v >= GOOD_SIGNAL).length / values.length,
    weakShare: values.filter((v) => v < WEAK_SIGNAL).length / values.length,
  }
}

// ---------------------------------------------------------------------------------------
// Router placement
//
// Signal is modelled with the log-distance path loss law, rssi = p0 - 10·n·log10(d).
// Fitting p0 and n to the survey captures how quickly signal fades in this particular
// space; the fitted model then predicts what each measured spot would receive if the
// router stood somewhere else. Walls are only reflected through the average exponent, so
// the result is a starting point to verify with a new survey, not a guarantee.

export interface PathLossModel {
  router: { x: number; y: number }
  p0: number
  exponent: number
  /** Root-mean-square error of the fit, dB. */
  rmse: number
  /** True when the router position was estimated rather than marked by the user. */
  routerEstimated: boolean
}

const MIN_DISTANCE = 0.03
const MIN_EXPONENT = 1.6
const MAX_EXPONENT = 6

function attenuation(point: { x: number; y: number }, router: { x: number; y: number }): number {
  return -10 * Math.log10(Math.max(MIN_DISTANCE, Math.hypot(point.x - router.x, point.y - router.y)))
}

function fitAt(points: PlanPoint[], router: { x: number; y: number }): { p0: number; exponent: number; sse: number } {
  const terms = points.map((p) => attenuation(p, router))
  const meanTerm = terms.reduce((a, b) => a + b, 0) / terms.length
  const meanRssi = points.reduce((a, p) => a + p.rssi, 0) / points.length
  let covariance = 0
  let variance = 0
  for (let i = 0; i < points.length; i++) {
    covariance += (terms[i] - meanTerm) * (points[i].rssi - meanRssi)
    variance += (terms[i] - meanTerm) ** 2
  }
  const slope = variance > 1e-9 ? covariance / variance : MIN_EXPONENT
  const exponent = Math.min(MAX_EXPONENT, Math.max(MIN_EXPONENT, slope))
  const p0 = meanRssi - exponent * meanTerm
  let sse = 0
  for (let i = 0; i < points.length; i++) sse += (points[i].rssi - (p0 + exponent * terms[i])) ** 2
  return { p0, exponent, sse }
}

export const MIN_PLACEMENT_POINTS = 5

/** Fits the path loss model; estimates the router position when it is not given. */
export function fitPathLoss(
  points: PlanPoint[],
  aspect: number,
  router: { x: number; y: number } | null,
): PathLossModel | null {
  if (points.length < MIN_PLACEMENT_POINTS) return null
  const spread = Math.max(...points.map((p) => p.rssi)) - Math.min(...points.map((p) => p.rssi))
  if (spread < 3) return null // no gradient to fit

  if (router) {
    const fit = fitAt(points, router)
    return { router, p0: fit.p0, exponent: fit.exponent, rmse: Math.sqrt(fit.sse / points.length), routerEstimated: false }
  }

  // The router may sit outside the surveyed plan, so search a margin around it.
  let best: (ReturnType<typeof fitAt> & { router: { x: number; y: number } }) | null = null
  const steps = 48
  for (let i = 0; i <= steps; i++) {
    for (let j = 0; j <= steps; j++) {
      const candidate = { x: (-0.25 + (1.5 * i) / steps) * aspect, y: -0.25 + (1.5 * j) / steps }
      const fit = fitAt(points, candidate)
      if (!best || fit.sse < best.sse) best = { ...fit, router: candidate }
    }
  }
  if (!best) return null
  return { router: best.router, p0: best.p0, exponent: best.exponent, rmse: Math.sqrt(best.sse / points.length), routerEstimated: true }
}

export function predict(model: PathLossModel, router: { x: number; y: number }, point: { x: number; y: number }): number {
  return model.p0 + model.exponent * attenuation(point, router)
}

export interface PlacementAdvice {
  model: PathLossModel
  /** Suggested router position, in plan units. */
  position: { x: number; y: number }
  current: { min: number; avg: number }
  predicted: { min: number; avg: number }
  /** Predicted improvement at the weakest measured spot, dB. */
  gain: number
  /** The router is already about where the model would put it. */
  alreadyOptimal: boolean
  /** The fit is loose (heavy walls, few points), so treat the suggestion with caution. */
  lowConfidence: boolean
}

/**
 * Finds the position inside the plan that maximizes the weakest measured spot, using the
 * mean as tie-breaker. Coverage problems are almost always about the worst room.
 */
export function recommendPlacement(
  points: PlanPoint[],
  aspect: number,
  router: { x: number; y: number } | null,
): PlacementAdvice | null {
  const model = fitPathLoss(points, aspect, router)
  if (!model) return null

  const evaluate = (position: { x: number; y: number }) => {
    const values = points.map((p) => predict(model, position, p))
    return { min: Math.min(...values), avg: values.reduce((a, b) => a + b, 0) / values.length }
  }

  let position = { x: aspect / 2, y: 0.5 }
  let predicted = evaluate(position)
  const steps = 40
  for (let i = 0; i <= steps; i++) {
    for (let j = 0; j <= steps; j++) {
      const candidate = { x: (i / steps) * aspect, y: j / steps }
      const score = evaluate(candidate)
      if (score.min > predicted.min + 0.01 || (Math.abs(score.min - predicted.min) <= 0.01 && score.avg > predicted.avg)) {
        position = candidate
        predicted = score
      }
    }
  }

  const current = evaluate(model.router)
  const gain = predicted.min - current.min
  const moved = Math.hypot(position.x - model.router.x, position.y - model.router.y)
  return {
    model,
    position,
    current,
    predicted,
    gain,
    alreadyOptimal: gain < 2 || moved < 0.08,
    lowConfidence: model.rmse > 7,
  }
}

// ---------------------------------------------------------------------------------------
// Layers: what the heatmap shows

/** What a survey can be coloured by. Every measurement has the signal; the others when the radio reported them. */
export type SurveyMetric = 'rssi' | 'snr' | 'rate'

export const SURVEY_METRICS: SurveyMetric[] = ['rssi', 'snr', 'rate']

/** A measurement's value on a layer: dBm, dB or Mbps. Null when it was not recorded. */
export function metricValue(point: { rssi: number; noise: number | null; txRate: number | null }, metric: SurveyMetric): number | null {
  if (metric === 'rssi') return point.rssi
  if (metric === 'snr') return point.noise !== null && point.noise < 0 ? point.rssi - point.noise : null
  return point.txRate !== null && point.txRate > 0 ? point.txRate : null
}

export interface MetricScale {
  /** The weak end, the level that is just good enough, and the strong end. */
  min: number
  mid: number
  max: number
  unit: 'dBm' | 'dB' | 'Mbps'
}

/**
 * The colour scale of a layer. Signal and signal-to-noise have levels that mean the same
 * everywhere (-67 dBm and 25 dB are where calls and video start to suffer). A link rate
 * does not, so it is shown relative to the best one measured.
 */
export function metricScale(metric: SurveyMetric, values: readonly number[] = []): MetricScale {
  if (metric === 'rssi') return { min: -90, mid: -67, max: -40, unit: 'dBm' }
  if (metric === 'snr') return { min: 5, mid: 25, max: 45, unit: 'dB' }
  const best = Math.max(0, ...values)
  // Rounded up to a round number, so the scale's labels read well.
  const step = best > 1000 ? 500 : best > 200 ? 100 : 50
  const max = Math.max(100, Math.ceil(best / step) * step)
  return { min: 0, mid: max / 2, max, unit: 'Mbps' }
}

/** Where a value lies on its scale: 0 at the weak end, 0.5 at the middle level, 1 at the strong end. */
export function scalePosition(value: number, scale: MetricScale): number {
  const clamped = Math.min(scale.max, Math.max(scale.min, value))
  return clamped <= scale.mid ? (0.5 * (clamped - scale.min)) / (scale.mid - scale.min) : 0.5 + (0.5 * (clamped - scale.mid)) / (scale.max - scale.mid)
}

/** Five labels for a scale's legend, weak to strong. */
export function scaleTicks(scale: MetricScale): number[] {
  return [scale.min, (scale.min + scale.mid) / 2, scale.mid, (scale.mid + scale.max) / 2, scale.max].map((value) => Math.round(value))
}

/** How far past the typical spacing between measurements the overlay stays solid. */
const FADE_REACH = 1.3
/** Plan-unit distance over which it then fades to nothing. */
const FADE_LENGTH = 0.3

/**
 * The heatmap's colour grid: for each cell the interpolated value, and how much the
 * estimate can be trusted there (1 near measurements, fading to 0 far from any). Colour
 * is only trustworthy near measurements; "near" scales with how densely the space was
 * sampled, so the gaps inside a coarse survey stay filled. Null with fewer than three
 * measurements.
 */
export function heatGrid(samples: readonly { x: number; y: number; value: number }[], aspect: number, columns: number): { rows: number; values: Float64Array; trust: Float64Array } | null {
  if (samples.length < 3) return null
  const rows = Math.max(8, Math.round(columns / aspect))
  const spacings = samples.map((a) => Math.min(...samples.filter((b) => b !== a).map((b) => Math.hypot((a.x - b.x) * aspect, a.y - b.y)))).sort((a, b) => a - b)
  const fadeStart = Math.max(0.18, spacings[Math.floor(spacings.length / 2)] * FADE_REACH)
  const values = new Float64Array(columns * rows)
  const trust = new Float64Array(columns * rows)
  for (let row = 0; row < rows; row++) {
    const y = (row + 0.5) / rows
    for (let column = 0; column < columns; column++) {
      const x = ((column + 0.5) / columns) * aspect
      let weighted = 0
      let total = 0
      let nearest = Infinity
      for (const sample of samples) {
        const distance = Math.hypot(sample.x * aspect - x, sample.y - y)
        nearest = Math.min(nearest, distance)
        const weight = 1 / Math.max(distance, 0.005) ** 2.5
        weighted += weight * sample.value
        total += weight
      }
      values[row * columns + column] = weighted / total
      trust[row * columns + column] = Math.min(1, Math.max(0, 1 - (nearest - fadeStart) / FADE_LENGTH))
    }
  }
  return { rows, values, trust }
}

