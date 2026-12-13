// Spectrum view of one band: each network drawn across the frequencies it occupies,
// above a congestion bar for every 20 MHz channel on the same axis.

import { useMemo, useState, type PointerEvent } from 'react'
import { bandSegments, channelFrequency, isDfsChannel, type BandAnalysis } from '@shared/channels'
import { fmt } from '@shared/i18n'
import type { Band, WifiNetwork } from '@shared/types'
import { networkName } from '../../format'
import { useSize, useT } from '../../hooks'
import { frequencyScale, linear, textWidth, truncate } from './scale'

interface Props {
  band: Band
  networks: WifiNetwork[]
  ownIds: Set<string>
  analysis: BandAnalysis
  selectedId: string | null
  onSelect: (id: string | null) => void
}

const LEFT = 40
const RIGHT = 14
const SPECTRUM_TOP = 18
const BARS_HEIGHT = 84
const TAG_BAND = 20
const RSSI_MIN = -100
const RSSI_MAX = -25

type Hover = { kind: 'network'; id: string; x: number; y: number } | { kind: 'channel'; channel: number; x: number; y: number }

export function ChannelChart({ band, networks, ownIds, analysis, selectedId, onSelect }: Props) {
  const t = useT()
  const [ref, { width }] = useSize<HTMLDivElement>()
  const [hover, setHover] = useState<Hover | null>(null)

  const channels = analysis.channels
  const segments = useMemo(() => bandSegments(band, channels.map((c) => c.channel)), [band, channels])
  const frequency = frequencyScale(segments, LEFT, Math.max(LEFT + 50, width - RIGHT))
  const fx = frequency.scale

  // The spectrum's height follows the chart's width within bounds, so it neither fills the
  // minimum window nor turns into a strip on a wide one. Only 5 GHz needs the extra band
  // under the channel numbers for its DFS brackets.
  const spectrumHeight = Math.round(Math.min(280, Math.max(200, width * 0.25)))
  const axisBand = band === '5' ? 44 : 26
  const spectrumBottom = SPECTRUM_TOP + spectrumHeight
  const barsTop = spectrumBottom + axisBand
  const barsBottom = barsTop + BARS_HEIGHT
  const height = barsBottom + TAG_BAND
  const y = linear(RSSI_MIN, RSSI_MAX, spectrumBottom, SPECTRUM_TOP)

  // Weakest first so stronger networks sit on top; the user's own last of all.
  const ordered = useMemo(
    () => [...networks].sort((a, b) => Number(ownIds.has(a.id)) - Number(ownIds.has(b.id)) || a.rssi - b.rssi),
    [networks, ownIds],
  )

  const shapes = ordered.map((network) => {
    const x0 = fx(network.channel.lowMHz)
    const x1 = fx(network.channel.highMHz)
    const top = y(Math.min(RSSI_MAX, Math.max(RSSI_MIN + 4, network.rssi)))
    // Sloped shoulders, like a real transmit mask.
    const shoulder = Math.min(6, (x1 - x0) * 0.14)
    const d = `M${x0.toFixed(1)},${spectrumBottom}L${(x0 + shoulder).toFixed(1)},${top.toFixed(1)}L${(x1 - shoulder).toFixed(1)},${top.toFixed(1)}L${x1.toFixed(1)},${spectrumBottom}`
    return { network, x0, x1, top, d, own: ownIds.has(network.id) }
  })

  const focusId = hover?.kind === 'network' ? hover.id : selectedId

  // Name the networks that have room: the user's own first, then by strength.
  const labels = useMemo(() => {
    const placed: { id: string; x: number; y: number; text: string; x0: number; x1: number }[] = []
    const named = new Set<string>()
    // Order of precedence for a label: the user's networks, the one they are on, any
    // with a name, then the strongest.
    const mine = networks.find((n) => n.connected)?.ssid ?? null
    const rank = (n: WifiNetwork) => Number(ownIds.has(n.id)) * 4 + Number(mine !== null && n.ssid === mine) * 2 + Number(n.ssid !== null)
    const candidates = [...shapes].sort((a, b) => rank(b.network) - rank(a.network) || b.network.rssi - a.network.rssi)
    for (const shape of candidates) {
      const text = truncate(networkName(shape.network, t), 22)
      // Mesh nodes and multi-band routers repeat a name on one span; say it once.
      const repeat = `${text}:${shape.network.channel.lowMHz}:${shape.network.channel.highMHz}`
      if (named.has(repeat)) continue
      const half = textWidth(text) / 2 + 3
      const cx = Math.min(width - RIGHT - half, Math.max(LEFT + half, (shape.x0 + shape.x1) / 2))
      const cy = shape.top - 6
      if (cy < 10) continue
      const collides = placed.some((p) => Math.abs(p.y - cy) < 13 && cx - half < p.x1 && cx + half > p.x0)
      if (collides) continue
      named.add(repeat)
      placed.push({ id: shape.network.id, x: cx, y: cy, text, x0: cx - half, x1: cx + half })
    }
    return placed
  }, [shapes, networks, ownIds, t, width])

  // Congestion bars share the x axis; their own y scale has a floor so "clear" is visible.
  const maxScore = Math.max(2, ...channels.map((c) => c.score))
  const barY = linear(0, maxScore, barsBottom, barsTop)
  const slot = frequency.perMHz * (band === '2.4' ? 5 : 20)
  const barWidth = Math.max(3, Math.min(24, slot - 2))

  const dense = channels.length > 30
  const showLabel = (channel: number) => !dense || (channel - 1) % 16 === 0

  const pick = (event: PointerEvent<SVGSVGElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect()
    const px = event.clientX - bounds.left
    const py = event.clientY - bounds.top
    if (py >= barsTop - 6 && py <= barsBottom + TAG_BAND) {
      let nearest: { channel: number; distance: number } | null = null
      for (const c of channels) {
        const distance = Math.abs(fx(channelFrequency(band, c.channel)) - px)
        if (!nearest || distance < nearest.distance) nearest = { channel: c.channel, distance }
      }
      setHover(nearest && nearest.distance <= Math.max(12, slot) ? { kind: 'channel', channel: nearest.channel, x: px, y: barsTop } : null)
      return
    }
    if (py > spectrumBottom + 4) {
      setHover(null)
      return
    }
    // Among the shapes under the pointer, take the one whose top edge is closest.
    let best: { id: string; distance: number } | null = null
    for (const shape of shapes) {
      if (px < shape.x0 || px > shape.x1 || py < shape.top - 14) continue
      const distance = Math.abs(shape.top - py)
      if (!best || distance < best.distance) best = { id: shape.network.id, distance }
    }
    setHover(best ? { kind: 'network', id: best.id, x: px, y: py } : null)
  }

  const hovered = hover?.kind === 'network' ? networks.find((n) => n.id === hover.id) : undefined
  const hoveredChannel = hover?.kind === 'channel' ? channels.find((c) => c.channel === hover.channel) : undefined
  const tipLeft = hover && hover.x > width / 2

  const yTicks = [-90, -80, -70, -60, -50, -40, -30]
  const tagged = new Map<number, string>()
  if (analysis.best) tagged.set(analysis.best.channel, t.channels.recommended)
  if (analysis.current) tagged.set(analysis.current.channel, t.channels.you)

  return (
    <div className="chart" ref={ref} style={{ height }}>
      {width > 0 && (
        <svg
          height={height}
          role="img"
          aria-label={`${t.channels.spectrum} · ${fmt(t.common.band, { band })}`}
          onPointerMove={pick}
          onPointerLeave={() => setHover(null)}
          onClick={() => hover?.kind === 'network' && onSelect(hover.id === selectedId ? null : hover.id)}
        >
          {/* Spectrum */}
          {yTicks.map((value) => (
            <g key={value}>
              <line className="grid-line" x1={LEFT} x2={width - RIGHT} y1={Math.round(y(value)) + 0.5} y2={Math.round(y(value)) + 0.5} />
              <text x={LEFT - 8} y={y(value) + 4} textAnchor="end">
                {value}
              </text>
            </g>
          ))}
          <text x={LEFT - 8} y={SPECTRUM_TOP - 6} textAnchor="end" style={{ fontSize: 10 }}>
            dBm
          </text>

          {shapes.map((shape) => {
            const focused = shape.network.id === focusId
            const color = shape.own ? 'var(--series-1)' : focused ? 'var(--text)' : 'var(--muted-mark)'
            return (
              <path
                key={shape.network.id}
                d={shape.d}
                fill={color}
                fillOpacity={focused ? 0.16 : shape.own ? 0.14 : 0.07}
                stroke={color}
                strokeWidth={focused || shape.own ? 2 : 1.25}
                strokeLinejoin="round"
                opacity={shape.network.active ? 1 : 0.45}
              />
            )
          })}
          {/* Redraw the focused outline above its neighbours. */}
          {shapes
            .filter((shape) => shape.network.id === focusId)
            .map((shape) => (
              <path key="focus" d={shape.d} fill="none" stroke={shape.own ? 'var(--series-1)' : 'var(--text)'} strokeWidth={2} strokeLinejoin="round" />
            ))}

          {labels.map((label) => (
            <text
              key={label.id}
              x={label.x}
              y={label.y}
              textAnchor="middle"
              style={{
                fill: label.id === focusId || ownIds.has(label.id) ? 'var(--text)' : 'var(--text-2)',
                fontWeight: label.id === focusId || ownIds.has(label.id) ? 600 : 400,
                paintOrder: 'stroke',
                stroke: 'var(--chart-surface)',
                strokeWidth: 3,
              }}
            >
              {label.text}
            </text>
          ))}

          {/* Shared channel axis */}
          {frequency.ranges.map((range) => (
            <line key={range.lowMHz} className="axis-line" x1={range.x0} x2={range.x1} y1={spectrumBottom + 0.5} y2={spectrumBottom + 0.5} />
          ))}
          {channels.filter((c) => showLabel(c.channel)).map((c) => {
            const mine = analysis.current?.channel === c.channel
            return (
              <text
                key={c.channel}
                x={fx(channelFrequency(band, c.channel))}
                y={spectrumBottom + 16}
                textAnchor="middle"
                style={mine ? { fill: 'var(--text)', fontWeight: 700 } : undefined}
              >
                {c.channel}
              </text>
            )
          })}
          {band === '5' &&
            [
              [52, 64],
              [100, 144],
            ].map(([first, last]) => {
              const x0 = fx(channelFrequency('5', first) - 10)
              const x1 = fx(channelFrequency('5', last) + 10)
              if (!channels.some((c) => isDfsChannel('5', c.channel) && c.channel >= first && c.channel <= last)) return null
              return (
                <g key={first}>
                  <line className="axis-line" x1={x0 + 2} x2={x1 - 2} y1={spectrumBottom + 24.5} y2={spectrumBottom + 24.5} />
                  <text x={(x0 + x1) / 2} y={spectrumBottom + 37} textAnchor="middle" style={{ fontSize: 10 }}>
                    {t.channels.dfs}
                  </text>
                </g>
              )
            })}

          {/* Congestion */}
          {[0.6, 1.5].map((threshold) => (
            <g key={threshold}>
              <line className="grid-line" x1={LEFT} x2={width - RIGHT} y1={Math.round(barY(threshold)) + 0.5} y2={Math.round(barY(threshold)) + 0.5} />
              <text x={LEFT - 8} y={barY(threshold) + 4} textAnchor="end" style={{ fontSize: 10 }}>
                {threshold === 0.6 ? t.channels.level.moderate : t.channels.level.heavy}
              </text>
            </g>
          ))}
          <line className="axis-line" x1={LEFT} x2={width - RIGHT} y1={barsBottom + 0.5} y2={barsBottom + 0.5} />
          {channels.map((c) => {
            const cx = fx(channelFrequency(band, c.channel))
            const top = Math.min(barsBottom - 2, barY(Math.min(maxScore, c.score)))
            const h = barsBottom - top
            const r = Math.min(4, barWidth / 2, h)
            const x0 = cx - barWidth / 2
            const active = hover?.kind === 'channel' && hover.channel === c.channel
            return (
              <path
                key={c.channel}
                d={`M${x0},${barsBottom}V${top + r}Q${x0},${top} ${x0 + r},${top}H${x0 + barWidth - r}Q${x0 + barWidth},${top} ${x0 + barWidth},${top + r}V${barsBottom}Z`}
                fill="var(--series-1)"
                opacity={active ? 0.7 : 1}
              />
            )
          })}
          {[...tagged].map(([channel, text]) => {
            // A tag under the first or last channel stays inside the plot.
            const half = textWidth(text, 10.5) / 2
            const cx = Math.min(width - RIGHT - half, Math.max(LEFT + half, fx(channelFrequency(band, channel))))
            return (
              <text key={channel} x={cx} y={barsBottom + 14} textAnchor="middle" style={{ fill: 'var(--text)', fontWeight: 600, fontSize: 10.5 }}>
                {text}
              </text>
            )
          })}
        </svg>
      )}

      {hover && hovered && (
        <div className="chart-tip" style={tipLeft ? { right: width - hover.x + 14, top: Math.max(0, hover.y - 20) } : { left: hover.x + 14, top: Math.max(0, hover.y - 20) }}>
          <div className="tip-row">
            <span className="tip-value">{hovered.rssi} dBm</span>
            <span className="tip-name">{networkName(hovered, t)}</span>
          </div>
          <div className="tip-title" style={{ margin: '4px 0 0' }}>
            {t.detail.channel} {hovered.channel.number} · {hovered.channel.width} MHz · {hovered.security.label}
          </div>
        </div>
      )}
      {hover && hoveredChannel && (
        <div className="chart-tip" style={tipLeft ? { right: width - hover.x + 14, top: barsTop - 30 } : { left: hover.x + 14, top: barsTop - 30 }}>
          <div className="tip-row">
            <span className="tip-value">{t.channels.level[hoveredChannel.level]}</span>
            <span className="tip-name">
              {t.detail.channel} {hoveredChannel.channel}
            </span>
          </div>
          <div className="tip-title" style={{ margin: '4px 0 0' }}>
            {fmt(t.channels.networksInBand, { n: hoveredChannel.overlapping })}
            {hoveredChannel.strongest && ` · ${hoveredChannel.strongest.rssi} dBm`}
            {hoveredChannel.dfs && ` · ${t.channels.dfs}`}
          </div>
        </div>
      )}
    </div>
  )
}
