// Drawing a survey: the heatmap overlay on screen, and the whole picture (plan, overlay,
// marks, legend) for saving as an image.

import { heatGrid, metricScale, metricValue, scalePosition, scaleTicks, type MetricScale, type SurveyMetric } from '@shared/heatmap'
import type { Survey, SurveyPoint } from '@shared/types'
import { heatColorAt, heatCssAt } from './heat'

const HEAT_COLUMNS = 110

export interface Sample {
  point: SurveyPoint
  value: number
}

/** The measurements that have a value on this layer, and the layer's scale. */
export function layerOf(survey: Survey, metric: SurveyMetric): { samples: Sample[]; scale: MetricScale } {
  const samples: Sample[] = []
  for (const point of survey.points) {
    const value = metricValue(point, metric)
    if (value !== null) samples.push({ point, value })
  }
  return { samples, scale: metricScale(metric, samples.map((sample) => sample.value)) }
}

/** Paints the heatmap over the whole of `context`'s `width` by `height` area at (`left`, `top`). */
export function paintHeat(context: CanvasRenderingContext2D, samples: readonly Sample[], scale: MetricScale, aspect: number, left: number, top: number, width: number, height: number): void {
  const grid = heatGrid(samples.map(({ point, value }) => ({ x: point.x, y: point.y, value })), aspect, HEAT_COLUMNS)
  if (!grid) return
  const small = document.createElement('canvas')
  small.width = HEAT_COLUMNS
  small.height = grid.rows
  const smallContext = small.getContext('2d')
  if (!smallContext) return
  const image = smallContext.createImageData(HEAT_COLUMNS, grid.rows)
  for (let cell = 0; cell < grid.values.length; cell++) {
    const [r, g, b] = heatColorAt(scalePosition(grid.values[cell], scale))
    image.data[cell * 4] = r
    image.data[cell * 4 + 1] = g
    image.data[cell * 4 + 2] = b
    // Do not paint confident colour where nothing was measured nearby.
    image.data[cell * 4 + 3] = Math.round(178 * grid.trust[cell])
  }
  smallContext.putImageData(image, 0, 0)
  context.imageSmoothingEnabled = true
  context.imageSmoothingQuality = 'high'
  context.drawImage(small, left, top, width, height)
}

function loadImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('The floor plan image could not be read'))
    image.src = source
  })
}

export interface PictureText {
  /** The line under the plan: what the picture shows. */
  caption: string
  routerMark: string
  suggestedMark: string
}

const PLAN_WIDTH = 1600
const MARGIN = 40
const FOOTER = 130
const FONT = '-apple-system, "SF Pro Text", "Apple SD Gothic Neo", "Helvetica Neue", sans-serif'

/**
 * The survey as a picture, a PNG data URL: the plan (or a grid), the heatmap of one
 * layer, the measurements, the router and the suggested position, a caption and the
 * scale. Always on white, whatever the app's appearance, since it is for printing and
 * sending on.
 */
export async function renderSurveyPicture(survey: Survey, metric: SurveyMetric, suggestion: { x: number; y: number } | null, text: PictureText): Promise<string> {
  const { samples, scale } = layerOf(survey, metric)
  const width = PLAN_WIDTH
  const height = Math.round(width / survey.aspect)
  const canvas = document.createElement('canvas')
  canvas.width = width + MARGIN * 2
  canvas.height = height + MARGIN + FOOTER
  const context = canvas.getContext('2d')
  if (!context) throw new Error('The picture could not be drawn')
  const left = MARGIN
  const top = MARGIN

  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  if (survey.floorPlan) {
    context.drawImage(await loadImage(survey.floorPlan), left, top, width, height)
  } else {
    context.strokeStyle = '#e4e4e7'
    context.lineWidth = 1
    const cell = width / 20
    for (let x = 0; x <= width + 0.5; x += cell) line(context, left + x, top, left + x, top + height)
    for (let y = 0; y <= height + 0.5; y += cell) line(context, left, top + y, left + width, top + y)
  }
  paintHeat(context, samples, scale, survey.aspect, left, top, width, height)
  context.strokeStyle = '#c7c7cc'
  context.lineWidth = 2
  context.strokeRect(left, top, width, height)

  context.textAlign = 'center'
  context.textBaseline = 'middle'
  const values = samples.map((sample) => sample.value)
  const lowest = Math.min(...values)
  const highest = Math.max(...values)
  for (const { point, value } of samples) {
    const x = left + point.x * width
    const y = top + point.y * height
    disc(context, x, y, 13, 'rgba(0,0,0,0.45)')
    disc(context, x, y, 12, '#ffffff')
    disc(context, x, y, 9, heatCssAt(scalePosition(value, scale)))
    // Every value on a small survey; on a crowded one only the two ends, like on screen.
    if (samples.length <= 24 || value === lowest || value === highest) {
      label(context, `${Math.round(value)} ${scale.unit}`, x, point.y * height < 44 ? y + 32 : y - 28, left, width)
    }
  }
  if (survey.router) {
    const x = left + survey.router.x * width
    const y = top + survey.router.y * height
    context.save()
    context.translate(x, y)
    context.rotate(Math.PI / 4)
    context.fillStyle = '#1d1d1f'
    context.strokeStyle = '#ffffff'
    context.lineWidth = 4
    context.fillRect(-13, -13, 26, 26)
    context.strokeRect(-13, -13, 26, 26)
    context.restore()
    label(context, text.routerMark, x, survey.router.y * height < 52 ? y + 42 : y - 36, left, width)
  }
  if (suggestion) {
    const x = left + suggestion.x * width
    const y = top + suggestion.y * height
    disc(context, x, y, 24, 'rgba(255,255,255,0.8)')
    context.strokeStyle = '#0a66d8'
    context.lineWidth = 4
    context.beginPath()
    context.arc(x, y, 24, 0, Math.PI * 2)
    context.stroke()
    disc(context, x, y, 9, '#0a66d8')
    label(context, text.suggestedMark, x, suggestion.y * height < 60 ? y + 48 : y - 44, left, width)
  }

  // Caption and scale.
  const base = top + height + 38
  context.textAlign = 'left'
  context.fillStyle = '#1d1d1f'
  context.font = `600 30px ${FONT}`
  context.fillText(fit(context, survey.name, width * 0.5), left, base)
  context.fillStyle = '#6e6e73'
  context.font = `24px ${FONT}`
  context.fillText(fit(context, text.caption, width * 0.5), left, base + 40)

  const barWidth = Math.min(620, width * 0.42)
  const barLeft = left + width - barWidth
  const gradient = context.createLinearGradient(barLeft, 0, barLeft + barWidth, 0)
  for (const position of [0, 0.25, 0.5, 0.75, 1]) gradient.addColorStop(position, heatCssAt(position))
  context.fillStyle = gradient
  context.fillRect(barLeft, base - 14, barWidth, 22)
  context.fillStyle = '#6e6e73'
  context.font = `22px ${FONT}`
  context.textAlign = 'center'
  scaleTicks(scale).forEach((tick, index) => context.fillText(String(tick), barLeft + (barWidth * index) / 4, base + 36))
  context.textAlign = 'right'
  context.fillText(scale.unit, barLeft - 14, base - 3)

  return canvas.toDataURL('image/png')
}

function line(context: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number): void {
  context.beginPath()
  context.moveTo(x1, y1)
  context.lineTo(x2, y2)
  context.stroke()
}

function disc(context: CanvasRenderingContext2D, x: number, y: number, radius: number, fill: string): void {
  context.beginPath()
  context.arc(x, y, radius, 0, Math.PI * 2)
  context.fillStyle = fill
  context.fill()
}

/** A label on a white plate, kept inside the plan's width. */
function label(context: CanvasRenderingContext2D, text: string, x: number, y: number, left: number, width: number): void {
  context.font = `600 22px ${FONT}`
  const half = context.measureText(text).width / 2 + 10
  const centre = Math.min(Math.max(x, left + half), left + width - half)
  context.fillStyle = 'rgba(255,255,255,0.92)'
  context.beginPath()
  context.roundRect(centre - half, y - 16, half * 2, 32, 8)
  context.fill()
  context.fillStyle = '#1d1d1f'
  context.fillText(text, centre, y + 1)
}

/** Shortens `text` with an ellipsis until it fits `width`. */
function fit(context: CanvasRenderingContext2D, text: string, width: number): string {
  if (context.measureText(text).width <= width) return text
  let shortened = text
  while (shortened.length > 1 && context.measureText(`${shortened}…`).width > width) shortened = shortened.slice(0, -1)
  return `${shortened}…`
}
