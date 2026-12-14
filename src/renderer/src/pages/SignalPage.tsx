import { useMemo, useState } from 'react'
import { HISTORY_RECENT_MS, HISTORY_STEP_MS, MAX_TRACKED } from '@shared/history'
import { fmt } from '@shared/i18n'
import { stickyClient } from '@shared/roaming'
import { rssiQuality, snrQuality } from '@shared/signal'
import type { SignalSample } from '@shared/types'
import { Icon } from '../components/Icon'
import { Page } from '../components/Page'
import { TimeChart, type TimeSeries } from '../components/charts/TimeChart'
import { Badge, Card, Empty, Popover, Segmented, Status } from '../components/ui'
import { formatClock, formatDateTime, formatRate, networkName, qualityTone } from '../format'
import { useLocale, useNow, useT } from '../hooks'
import { useApp } from '../store'

const SERIES_COLORS = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)', 'var(--series-5)', 'var(--series-6)']
const LIVE_WINDOW_MS = 2 * 60 * 1000
type Range = 5 | 15 | 60 | 0

function stats(samples: SignalSample[]) {
  if (samples.length === 0) return null
  const values = samples.map((s) => s.rssi)
  const avg = values.reduce((a, b) => a + b, 0) / values.length
  const deviation = Math.sqrt(values.reduce((a, b) => a + (b - avg) ** 2, 0) / values.length)
  return { min: Math.min(...values), max: Math.max(...values), avg, deviation }
}

function LiveLink() {
  const t = useT()
  const now = useNow(1000)
  const link = useApp((state) => state.scan.link)
  const samples = useApp((state) => state.linkSamples)

  const series = useMemo<TimeSeries[]>(
    () => [{ id: 'link', label: link?.ssid ?? t.signal.live, color: 'var(--series-1)', points: samples.map((s) => ({ t: s.t, v: s.rssi })) }],
    [samples, link?.ssid, t],
  )

  if (!link?.connected) {
    return (
      <Card title={t.signal.live}>
        <Empty icon="wifi">
          <p>{t.signal.noLink}</p>
        </Empty>
      </Card>
    )
  }

  const latest = samples[samples.length - 1]
  const rssi = latest?.rssi ?? link.rssi
  const noise = latest?.noise ?? link.noise
  const txRate = latest?.txRate ?? link.txRate
  const snr = rssi !== null && noise !== null ? rssi - noise : null
  const dash = t.common.notAvailable

  return (
    <Card title={`${t.signal.live} · ${link.ssid ?? t.common.connected}`} action={<span className="hint">{t.signal.liveHint}</span>}>
      <div className="live">
        <div className="live-tiles">
          <div>
            <div className="tile-label">{t.signal.rssi}</div>
            <div className="tile-value">
              {rssi ?? dash}
              <small>dBm</small>
            </div>
            <div className="tile-note">{rssi !== null && <Status tone={qualityTone(rssiQuality(rssi))}>{t.quality[rssiQuality(rssi)]}</Status>}</div>
          </div>
          <div>
            <div className="tile-label">{t.signal.snr}</div>
            <div className="tile-value">
              {snr ?? dash}
              <small>dB</small>
            </div>
            <div className="tile-note">{snr !== null && <Status tone={qualityTone(snrQuality(snr))}>{t.quality[snrQuality(snr)]}</Status>}</div>
          </div>
          <div>
            <div className="tile-label">{t.signal.noise}</div>
            <div className="tile-value">
              {noise ?? dash}
              <small>dBm</small>
            </div>
          </div>
          <div>
            <div className="tile-label">{t.signal.txRate}</div>
            <div className="tile-value">{txRate !== null ? formatRate(txRate).replace(/ .*/, '') : dash}<small>{txRate !== null ? formatRate(txRate).replace(/.* /, '') : ''}</small></div>
          </div>
        </div>
        <div className="live-chart">
          <TimeChart series={series} from={now - LIVE_WINDOW_MS} to={now} height={170} unit="dBm" gapMs={6000} area ariaLabel={t.signal.live} />
        </div>
      </div>
    </Card>
  )
}

function Roaming() {
  const t = useT()
  const locale = useLocale()
  const s = t.signal
  const link = useApp((state) => state.scan.link)
  const networks = useApp((state) => state.scan.networks)
  const roams = useApp((state) => state.scan.roams) ?? []
  const sticky = useMemo(() => stickyClient(link, networks), [link, networks])
  const dash = t.common.notAvailable

  // An access point is told by its channel, which is what tells the nodes of a mesh apart at a glance.
  const point = (p: { bssid: string | null; channel: number | null }) => (
    <span className="roam-point">
      <span className="mono">{p.bssid ?? dash}</span>
      {p.channel !== null && <span className="faint">{fmt(s.roamChannel, { n: p.channel })}</span>}
    </span>
  )

  return (
    <Card title={s.roams} action={<span className="hint">{s.roamsHint}</span>} pad={roams.length === 0 || sticky !== null}>
      {sticky && link?.rssi != null && (
        <div className="note warning">
          <Icon name="warning" size={14} />
          <span>
            <strong>{s.stickyTitle}</strong>{' '}
            {fmt(s.stickyBody, { rssi: link.rssi, channel: sticky.better.channel.number, better: sticky.better.rssi, gain: sticky.gainDb })}
          </span>
        </div>
      )}
      {roams.length === 0 ? (
        <p className="hint">{s.roamsEmpty}</p>
      ) : (
        <div className="scroll-table">
          <table className="data plain">
            <thead>
              <tr>
                <th>{s.roamWhen}</th>
                <th>{s.roamWhat}</th>
                <th>{s.roamPath}</th>
                <th className="right">{s.roamSignal}</th>
                <th className="right">{s.roamGap}</th>
              </tr>
            </thead>
            <tbody>
              {roams.slice(0, 30).map((event) => (
                <tr key={`${event.t}-${event.to.bssid}`}>
                  <td className="num">{formatDateTime(event.t, locale)}</td>
                  <td>
                    <Badge tone={event.kind === 'roam' ? 'accent' : 'warning'}>{s.roamKind[event.kind]}</Badge>
                  </td>
                  <td>
                    {event.kind === 'roam' ? (
                      <span className="roam-path">
                        {point(event.from)} <span className="faint">→</span> {point(event.to)}
                      </span>
                    ) : (
                      point(event.to)
                    )}
                  </td>
                  <td className="right num">
                    {event.from.rssi ?? dash} → {event.to.rssi ?? dash} dBm
                  </td>
                  <td className="right num">{event.gapMs > 0 ? fmt(s.roamSeconds, { n: Math.max(1, Math.round(event.gapMs / 1000)) }) : s.roamNoGap}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}

export function SignalPage() {
  const t = useT()
  const locale = useLocale()
  const now = useNow(5000)
  const networks = useApp((state) => state.scan.networks)
  const history = useApp((state) => state.history)
  const tracked = useApp((state) => state.tracked)
  const kept = useApp((state) => state.kept)
  const toggleTracked = useApp((state) => state.toggleTracked)
  const interval = useApp((state) => state.scan.effectiveIntervalSec)
  const [range, setRange] = useState<Range>(15)
  const [asTable, setAsTable] = useState(false)

  const trackedIds = Object.keys(tracked).sort((a, b) => tracked[a] - tracked[b])
  const byId = useMemo(() => new Map(networks.map((n) => [n.id, n])), [networks])

  const earliest = Math.min(now, ...trackedIds.map((id) => history[id]?.[0]?.t ?? now))
  const from = range === 0 ? earliest : now - range * 60_000

  // Every followed network is listed, in range or not: one that is out of range still
  // holds one of the places, and its row is where the place is given back.
  const followed = trackedIds.map((id) => {
    const network = byId.get(id)
    const known = kept[id]
    const name = network ? networkName(network, t) : known ? (known.ssid ?? t.common.hiddenNetwork) : t.common.unnamedNetwork
    const channel = network ? network.channel.number : (known?.channel ?? null)
    const band = network ? network.channel.band : (known?.band ?? null)
    return { id, name, channel, band, listed: network !== undefined, inRange: network?.active === true }
  })
  const series = followed.map((network) => {
    const samples = (history[network.id] ?? []).filter((s) => s.t >= from)
    // A mesh or multi-band router repeats its name; tell those lines apart by channel.
    const shared = followed.some((other) => other.id !== network.id && other.name === network.name)
    const label = shared && network.channel !== null ? `${network.name} · ${t.detail.channel} ${network.channel}` : network.name
    return { ...network, samples, color: SERIES_COLORS[tracked[network.id]], label }
  })

  const chartSeries: TimeSeries[] = series.map((s) => ({ id: s.id, label: s.label, color: s.color, points: s.samples.map((p) => ({ t: p.t, v: p.rssi })) }))
  const candidates = networks.filter((n) => n.identified).sort((a, b) => Number(b.connected) - Number(a.connected) || b.rssi - a.rssi)
  const unlisted = followed.filter((network) => !network.listed)
  const full = trackedIds.length >= MAX_TRACKED
  // Readings older than an hour are kept one a minute; a line through them must not be
  // broken at every one.
  const scanGapMs = Math.max(45_000, interval * 3000)
  const gapMs = now - from > HISTORY_RECENT_MS ? Math.max(scanGapMs, HISTORY_STEP_MS * 2.5) : scanGapMs

  // Table twin of the chart: one row per scan, newest first.
  const tableTimes = [...new Set(series.flatMap((s) => s.samples.map((p) => p.t)))].sort((a, b) => b - a).slice(0, 80)

  return (
    <Page title={t.signal.title} subtitle={t.signal.subtitle}>
      <div className="stack">
        <LiveLink />
        <Roaming />

        <Card
          title={t.signal.tracked}
          action={
            <>
              <Segmented
                label={t.signal.range}
                value={range}
                onChange={setRange}
                options={[
                  { value: 5, label: t.signal.range5 },
                  { value: 15, label: t.signal.range15 },
                  { value: 60, label: t.signal.range60 },
                  { value: 0, label: t.signal.rangeAll },
                ]}
              />
              <button className="btn icon" title={asTable ? t.signal.chart : t.signal.table} aria-label={asTable ? t.signal.chart : t.signal.table} onClick={() => setAsTable(!asTable)}>
                <Icon name={asTable ? 'chart' : 'table'} size={14} />
              </button>
              <Popover
                button={(toggle, open) => (
                  <button className={`btn ${open ? 'active' : ''}`} onClick={toggle}>
                    <Icon name="plus" size={14} />
                    {t.signal.pick}
                  </button>
                )}
              >
                <div className="picker">
                  <p className="hint">{fmt(t.signal.pickHint, { n: MAX_TRACKED })}</p>
                  {candidates.map((network) => {
                    const checked = network.id in tracked
                    return (
                      <label key={network.id} className={!checked && full ? 'disabled' : ''}>
                        <input type="checkbox" checked={checked} disabled={!checked && full} onChange={() => toggleTracked(network.id)} />
                        <span className="picker-name">{networkName(network, t)}</span>
                        <span className="faint num">
                          {network.channel.number} · {network.rssi}
                        </span>
                      </label>
                    )
                  })}
                  {unlisted.map((network) => (
                    <label key={network.id}>
                      <input type="checkbox" checked onChange={() => toggleTracked(network.id)} />
                      <span className="picker-name">{network.name}</span>
                      <span className="faint">{t.networks.stale}</span>
                    </label>
                  ))}
                </div>
              </Popover>
            </>
          }
        >
          {series.length === 0 ? (
            <Empty icon="activity">
              <p>{t.signal.empty}</p>
            </Empty>
          ) : (
            <>
              {asTable ? (
                <div className="scroll-table">
                  <table className="data plain">
                    <thead>
                      <tr>
                        <th>{t.signal.time}</th>
                        {series.map((s) => (
                          <th key={s.id} className="right">
                            {s.label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {tableTimes.map((time) => (
                        <tr key={time}>
                          <td className="num">{formatClock(time, locale, true)}</td>
                          {series.map((s) => {
                            const sample = s.samples.find((p) => p.t === time)
                            return (
                              <td key={s.id} className="right num">
                                {sample ? `${sample.rssi} dBm` : <span className="faint">{t.common.notAvailable}</span>}
                              </td>
                            )
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <TimeChart
                  series={chartSeries}
                  from={from}
                  to={now}
                  height={280}
                  maxHeight={420}
                  unit="dBm"
                  gapMs={gapMs}
                  ariaLabel={t.signal.tracked}
                />
              )}

              <table className="data plain legend-table">
                <thead>
                  <tr>
                    <th>{t.networks.col.name}</th>
                    <th className="right">{t.signal.min}</th>
                    <th className="right">{t.signal.avg}</th>
                    <th className="right">{t.signal.max}</th>
                    <th>{t.signal.stability}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {series.map((s) => {
                    const summary = stats(s.samples)
                    const stability = !summary ? null : summary.deviation < 3 ? 'stable' : summary.deviation < 6 ? 'variable' : 'unstable'
                    return (
                      <tr key={s.id} className={s.inRange ? undefined : 'away'}>
                        <td>
                          <span className="legend-item">
                            <i className="legend-key" style={{ background: s.color }} />
                            <span className="clip">{s.name}</span>
                            {s.channel !== null && s.band !== null && (
                              <span className="faint num">
                                {t.detail.channel} {s.channel} · {fmt(t.common.band, { band: s.band })}
                              </span>
                            )}
                            {!s.inRange && <Badge>{t.networks.stale}</Badge>}
                          </span>
                        </td>
                        <td className="right num">{summary ? `${summary.min} dBm` : t.common.notAvailable}</td>
                        <td className="right num">{summary ? `${Math.round(summary.avg)} dBm` : t.common.notAvailable}</td>
                        <td className="right num">{summary ? `${summary.max} dBm` : t.common.notAvailable}</td>
                        <td title={summary ? fmt(t.signal.stabilityHint, { n: summary.deviation.toFixed(1) }) : undefined}>
                          {stability && (
                            <Status tone={stability === 'stable' ? 'good' : stability === 'variable' ? 'warning' : 'critical'}>{t.signal[stability]}</Status>
                          )}
                        </td>
                        <td className="right">
                          <button className="btn ghost icon small" aria-label={t.common.remove} title={t.common.remove} onClick={() => toggleTracked(s.id)}>
                            <Icon name="x" size={13} />
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </>
          )}
        </Card>
      </div>
    </Page>
  )
}
