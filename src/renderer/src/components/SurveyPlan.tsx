// The survey canvas: floor plan (or grid), heatmap overlay, measured points and markers.

import { useEffect, useMemo, useRef, type DragEvent, type MouseEvent } from 'react'
import { scalePosition, type SurveyMetric } from '@shared/heatmap'
import type { Survey } from '@shared/types'
import { heatCssAt } from '../heat'
import { useSize, useT } from '../hooks'
import { layerOf, paintHeat } from '../surveyRender'

interface Props {
  survey: Survey
  /** What the heatmap and the marks are coloured by. */
  metric: SurveyMetric
  showHeat: boolean
  showPoints: boolean
  mode: 'measure' | 'router'
  /** Position being measured right now. */
  pending: { x: number; y: number } | null
  highlightId: string | null
  /** Suggested router position (0–1 coordinates), when there is one worth showing. */
  suggestion: { x: number; y: number } | null
  onPick: (x: number, y: number) => void
  onHighlight: (id: string | null) => void
  onDropImage: (file: File) => void
}

const PADDING = 16

export function SurveyPlan({ survey, metric, showHeat, showPoints, mode, pending, highlightId, suggestion, onPick, onHighlight, onDropImage }: Props) {
  const t = useT()
  const [ref, size] = useSize<HTMLDivElement>()
  const canvasRef = useRef<HTMLCanvasElement>(null)

  // Largest box of the plan's shape that fits the available space.
  const availableWidth = Math.max(0, size.width - PADDING * 2)
  const availableHeight = Math.max(0, size.height - PADDING * 2)
  const width = Math.floor(Math.min(availableWidth, availableHeight * survey.aspect))
  const height = Math.floor(width / survey.aspect)

  const { aspect } = survey
  // The measurements that have a value on this layer; the others are left out of it.
  const { samples, scale } = useMemo(() => layerOf(survey, metric), [survey, metric])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || width <= 0 || height <= 0) return
    const ratio = Math.min(2, window.devicePixelRatio || 1)
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(height * ratio)
    const context = canvas.getContext('2d')
    if (!context) return
    context.clearRect(0, 0, canvas.width, canvas.height)
    if (showHeat) paintHeat(context, samples, scale, aspect, 0, 0, canvas.width, canvas.height)
  }, [samples, scale, aspect, width, height, showHeat])

  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect()
    const x = (event.clientX - bounds.left) / bounds.width
    const y = (event.clientY - bounds.top) / bounds.height
    if (x >= 0 && x <= 1 && y >= 0 && y <= 1) onPick(x, y)
  }

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    const file = event.dataTransfer.files[0]
    if (file) onDropImage(file)
  }

  // Labels near an edge slide inward (and flip below the mark at the top) so the plan's
  // clip never cuts them.
  const labelX = (x: number) => Math.min(Math.max(x, 32), Math.max(32, width - 32))

  const values = samples.map((sample) => sample.value)
  const weakest = samples.length > 1 ? samples[values.indexOf(Math.min(...values))]?.point.id : null
  const strongest = samples.length > 1 ? samples[values.indexOf(Math.max(...values))]?.point.id : null

  return (
    <div className="plan-area" ref={ref} onDragOver={(event) => event.preventDefault()} onDrop={onDrop}>
      {width > 0 && (
        <div
          className={`plan ${survey.floorPlan ? '' : 'grid'} ${mode === 'router' ? 'placing' : ''}`}
          style={{ width, height }}
          onClick={onClick}
          role="application"
          aria-label={survey.name}
        >
          {survey.floorPlan && <img src={survey.floorPlan} alt="" draggable={false} />}
          <canvas ref={canvasRef} style={{ width, height }} />
          <svg width={width} height={height}>
            {showPoints &&
              samples.map(({ point, value }) => {
                const cx = point.x * width
                const cy = point.y * height
                const focused = point.id === highlightId
                const labelled = focused || point.id === weakest || point.id === strongest
                return (
                  <g
                    key={point.id}
                    onPointerEnter={() => onHighlight(point.id)}
                    onPointerLeave={() => onHighlight(null)}
                    onClick={(event) => event.stopPropagation()}
                  >
                    {/* Generous hit area around a small mark. */}
                    <circle cx={cx} cy={cy} r={14} fill="transparent" />
                    <circle cx={cx} cy={cy} r={focused ? 8 : 6} fill={heatCssAt(scalePosition(value, scale))} stroke="#fff" strokeWidth={2} />
                    <circle cx={cx} cy={cy} r={focused ? 9 : 7} fill="none" stroke="rgba(0,0,0,0.45)" strokeWidth={1} />
                    {labelled && (
                      <text x={labelX(cx)} y={cy < 26 ? cy + 22 : cy - 13} textAnchor="middle" className="plan-label">
                        {Math.round(value)} {scale.unit}
                      </text>
                    )}
                  </g>
                )
              })}

            {survey.router && (
              <g transform={`translate(${survey.router.x * width}, ${survey.router.y * height})`}>
                <rect x={-7} y={-7} width={14} height={14} rx={2} transform="rotate(45)" fill="#1d1d1f" stroke="#fff" strokeWidth={2} />
                <text x={labelX(survey.router.x * width) - survey.router.x * width} y={survey.router.y * height < 28 ? 26 : -15} textAnchor="middle" className="plan-label">
                  {t.survey.routerMark}
                </text>
              </g>
            )}

            {suggestion && (
              <g transform={`translate(${suggestion.x * width}, ${suggestion.y * height})`}>
                <circle r={13} fill="rgba(255,255,255,0.75)" stroke="var(--accent)" strokeWidth={2} />
                <circle r={5} fill="var(--accent)" />
                <text x={labelX(suggestion.x * width) - suggestion.x * width} y={suggestion.y * height < 32 ? 30 : -19} textAnchor="middle" className="plan-label">
                  {t.survey.suggestedMark}
                </text>
              </g>
            )}

            {pending && (
              <g transform={`translate(${pending.x * width}, ${pending.y * height})`}>
                <circle r={7} fill="var(--accent)" stroke="#fff" strokeWidth={2} />
                <circle r={7} fill="none" stroke="var(--accent)" strokeWidth={2} className="pulse" />
              </g>
            )}
          </svg>
        </div>
      )}
    </div>
  )
}
