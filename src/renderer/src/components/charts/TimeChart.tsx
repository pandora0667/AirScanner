// Multi-series line chart over time, with a crosshair readout of every series.

import { useMemo, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { formatClock } from '../../format'
import { useLocale, useSize } from '../../hooks'
import { linear, textWidth, timeTicks } from './scale'

export interface TimeSeries {
  id: string
  label: string
  /** CSS colour, normally a series token. */
  color: string
  points: { t: number; v: number }[]
}

interface Props {
  series: TimeSeries[]
  from: number
  to: number
  height?: number
  /** Lets the chart grow taller with its width, up to this height, so a wide plot is not a ribbon. */
  maxHeight?: number
  unit: string
  /** Samples further apart than this are not joined: the network was out of sight. */
  gapMs: number
  /** Soft fill under the line. For single-series charts. */
  area?: boolean
  /** The scale starts at zero and grows with the data (times, counts) instead of framing a dBm range. */
  zeroBased?: boolean
  ariaLabel: string
}

const MARGIN = { top: 22, right: 14, bottom: 24, left: 38 }

function nearestIndex(points: { t: number }[], t: number): number {
  let low = 0
  let high = points.length - 1
  if (high < 0) return -1
  while (high - low > 1) {
    const mid = (low + high) >> 1
    if (points[mid].t < t) low = mid
    else high = mid
  }
  return Math.abs(points[low].t - t) <= Math.abs(points[high].t - t) ? low : high
}

function nearestTime(sorted: number[], t: number): number {
  let low = 0
  let high = sorted.length - 1
  while (high - low > 1) {
    const mid = (low + high) >> 1
    if (sorted[mid] < t) low = mid
    else high = mid
  }
  return Math.abs(sorted[low] - t) <= Math.abs(sorted[high] - t) ? sorted[low] : sorted[high]
}

export function TimeChart({ series, from, to, height: baseHeight = 240, maxHeight, unit, gapMs, area = false, zeroBased = false, ariaLabel }: Props) {
  const [ref, { width }] = useSize<HTMLDivElement>()
  const height = Math.round(Math.min(maxHeight ?? baseHeight, Math.max(baseHeight, width * 0.27)))
  const locale = useLocale()
  const [cursor, setCursor] = useState<number | null>(null)

  const visible = useMemo(
    () => series.map((s) => ({ ...s, points: s.points.filter((p) => p.t >= from && p.t <= to) })),
    [series, from, to],
  )

  // Y domain: the data's range, padded and snapped to 10s, never narrower than 30.
  const [yMin, yMax, yStep] = useMemo(() => {
    const values = visible.flatMap((s) => s.points.map((p) => p.v))
    if (zeroBased) {
      // About five steps of a round size, the top one at or above the largest value.
      const top = Math.max(20, ...values)
      const rough = top / 5
      const magnitude = 10 ** Math.floor(Math.log10(rough))
      const step = [1, 2, 5, 10].map((factor) => factor * magnitude).find((size) => size >= rough) ?? rough
      return [0, Math.ceil(top / step) * step, step]
    }
    if (values.length === 0) return [-90, -30, 10]
    let low = Math.floor((Math.min(...values) - 4) / 10) * 10
    let high = Math.ceil((Math.max(...values) + 4) / 10) * 10
    while (high - low < 30) {
      if (high < -20) high += 10
      if (high - low < 30) low -= 10
    }
    return [low, high, 10]
  }, [visible, zeroBased])

  const times = useMemo(() => [...new Set(visible.flatMap((s) => s.points.map((p) => p.t)))].sort((a, b) => a - b), [visible])

  const plotLeft = MARGIN.left
  const plotRight = Math.max(plotLeft + 10, width - MARGIN.right)
  const plotTop = MARGIN.top
  const plotBottom = height - MARGIN.bottom
  const x = linear(from, to, plotLeft, plotRight)
  const y = linear(yMin, yMax, plotBottom, plotTop)

  const yTicks: number[] = []
  for (let value = yMin; value <= yMax + yStep / 1000; value += yStep) yTicks.push(Math.round(value * 1000) / 1000)
  const xTicks = timeTicks(from, to, Math.max(2, Math.floor((plotRight - plotLeft) / 90)))
  const withSeconds = to - from <= 120_000

  const paths = visible.map((s) => {
    let line = ''
    const fills: string[] = []
    let runStart = -1
    const closeRun = (end: number) => {
      if (!area || runStart < 0 || end <= runStart) return
      const first = s.points[runStart]
      const last = s.points[end]
      const body = s.points.slice(runStart, end + 1).map((p) => `L${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join('')
      fills.push(`M${x(first.t).toFixed(1)},${plotBottom}${body}L${x(last.t).toFixed(1)},${plotBottom}Z`)
    }
    s.points.forEach((point, i) => {
      const joined = i > 0 && point.t - s.points[i - 1].t <= gapMs
      if (!joined) {
        closeRun(i - 1)
        runStart = i
      }
      line += `${joined ? 'L' : 'M'}${x(point.t).toFixed(1)},${y(point.v).toFixed(1)}`
    })
    closeRun(s.points.length - 1)
    return { line, fills }
  })

  // Lines are identified by the legend below the chart and by the tooltip. Labels at the
  // line ends were tried and dropped: series that end close together, or share a name,
  // cannot be labelled legibly, and reserving room for them left the plot short of its card.
  const ends = visible.map((s) => s.points[s.points.length - 1]).map((p) => (p ? { x: x(p.t), y: y(p.v) } : null))

  const readout =
    cursor === null
      ? []
      : visible.flatMap((s) => {
          const index = nearestIndex(s.points, cursor)
          if (index < 0 || Math.abs(s.points[index].t - cursor) > gapMs / 2) return []
          return [{ series: s, point: s.points[index] }]
        })

  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    if (times.length === 0) return
    const bounds = event.currentTarget.getBoundingClientRect()
    const t = from + ((event.clientX - bounds.left - plotLeft) / (plotRight - plotLeft)) * (to - from)
    setCursor(nearestTime(times, t))
  }

  const onKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    if (times.length === 0 || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
    event.preventDefault()
    const current = cursor === null ? times.length - 1 : times.indexOf(cursor)
    const next = Math.min(times.length - 1, Math.max(0, current + (event.key === 'ArrowRight' ? 1 : -1)))
    setCursor(times[next])
  }

  const cursorX = cursor === null ? 0 : x(cursor)
  const tipOnLeft = cursorX > (plotLeft + plotRight) / 2

  return (
    <div className="chart" ref={ref} style={{ height }}>
      {width > 0 && (
        <svg
          height={height}
          role="img"
          aria-label={ariaLabel}
          tabIndex={0}
          onPointerMove={onPointerMove}
          onPointerLeave={() => setCursor(null)}
          onFocus={() => times.length > 0 && setCursor(times[times.length - 1])}
          onBlur={() => setCursor(null)}
          onKeyDown={onKeyDown}
        >
          {yTicks.map((value) => (
            <g key={value}>
              <line className="grid-line" x1={plotLeft} x2={plotRight} y1={Math.round(y(value)) + 0.5} y2={Math.round(y(value)) + 0.5} />
              <text x={plotLeft - 8} y={y(value) + 4} textAnchor="end">
                {value}
              </text>
            </g>
          ))}
          <line className="axis-line" x1={plotLeft} x2={plotRight} y1={plotBottom + 0.5} y2={plotBottom + 0.5} />
          {xTicks.map((tick) => {
            // Keep a label near either end inside the chart instead of overhanging it.
            const label = formatClock(tick, locale, withSeconds)
            const half = textWidth(label) / 2
            return (
              <text key={tick} x={Math.min(width - half, Math.max(plotLeft + half, x(tick)))} y={height - 6} textAnchor="middle">
                {label}
              </text>
            )
          })}
          <text x={plotLeft - 8} y={plotTop - 12} textAnchor="end" style={{ fontSize: 10 }}>
            {unit}
          </text>

          {visible.map((s, i) =>
            paths[i].fills.map((d, j) => <path key={`${s.id}-fill-${j}`} d={d} fill={s.color} opacity={0.1} />),
          )}
          {visible.map((s, i) => (
            <path key={s.id} d={paths[i].line} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          ))}
          {visible.map((s, i) => {
            const end = ends[i]
            if (!end) return null
            return (
              <circle key={`${s.id}-end`} cx={end.x} cy={end.y} r={4} fill={s.color} stroke="var(--chart-surface)" strokeWidth={2} />
            )
          })}

          {cursor !== null && readout.length > 0 && (
            <g>
              <line className="crosshair" x1={cursorX} x2={cursorX} y1={plotTop} y2={plotBottom} />
              {readout.map(({ series: s, point }) => (
                <circle key={s.id} cx={x(point.t)} cy={y(point.v)} r={4} fill={s.color} stroke="var(--chart-surface)" strokeWidth={2} />
              ))}
            </g>
          )}
        </svg>
      )}

      {cursor !== null && readout.length > 0 && (
        <div
          className="chart-tip"
          style={tipOnLeft ? { right: width - cursorX + 12, top: plotTop - 8 } : { left: cursorX + 12, top: plotTop - 8 }}
        >
          <div className="tip-title">{formatClock(cursor, locale, true)}</div>
          {readout.map(({ series: s, point }) => (
            <div className="tip-row" key={s.id}>
              <i className="tip-key" style={{ background: s.color }} />
              <span className="tip-value">
                {Math.round(point.v)} {unit}
              </span>
              {visible.length > 1 && <span className="tip-name">{s.label}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
