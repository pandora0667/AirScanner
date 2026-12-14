import { useEffect, useMemo, useState } from 'react'
import { addressKind, summarizeMonitor, type DnsResult, type MonitorState, type Outage, type TraceResult } from '@shared/diagnostics'
import { HISTORY_RECENT_MS, HISTORY_STEP_MS, appendSample } from '@shared/history'
import { fmt } from '@shared/i18n'
import { Icon } from '../components/Icon'
import { Page } from '../components/Page'
import { TimeChart, type TimeSeries } from '../components/charts/TimeChart'
import { Badge, Card, Empty, Segmented, Status, Switch } from '../components/ui'
import { formatDateTime } from '../format'
import { useLocale, useNow, useT } from '../hooks'
import { useApp } from '../store'

type Range = 15 | 60 | 1440

const EMPTY: MonitorState = { enabled: false, samples: [], outages: [] }
const ms = (value: number | null) => (value === null ? null : value >= 100 ? value.toFixed(0) : value.toFixed(1))

function duration(t: ReturnType<typeof useT>, from: number, to: number): string {
  const seconds = Math.max(1, Math.round((to - from) / 1000))
  if (seconds < 90) return fmt(t.diagnostics.seconds, { n: seconds })
  if (seconds < 5400) return fmt(t.diagnostics.minutes, { n: Math.round(seconds / 60) })
  return fmt(t.diagnostics.hours, { n: (seconds / 3600).toFixed(1) })
}

function Monitor() {
  const t = useT()
  const d = t.diagnostics
  const locale = useLocale()
  const now = useNow(5000)
  const toast = useApp((state) => state.toast)
  const [monitor, setMonitor] = useState<MonitorState>(EMPTY)
  const [range, setRange] = useState<Range>(15)

  useEffect(() => {
    void window.api.diagnostics.getMonitor().then(setMonitor)
    return window.api.diagnostics.onMonitor(({ sample, outages }) =>
      setMonitor((current) => ({ ...current, samples: appendSample(current.samples, sample), outages })),
    )
  }, [])

  const toggle = async (enabled: boolean) => {
    try {
      setMonitor(await window.api.diagnostics.setMonitor(enabled))
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), true)
    }
  }

  const from = now - range * 60_000
  const summary = useMemo(() => summarizeMonitor(monitor.samples, from), [monitor.samples, from])
  const series = useMemo<TimeSeries[]>(() => {
    const points = (key: 'gateway' | 'internet') =>
      monitor.samples.filter((sample) => sample[key] !== null).map((sample) => ({ t: sample.t, v: sample[key] as number }))
    return [
      { id: 'internet', label: d.internet, color: 'var(--series-1)', points: points('internet') },
      { id: 'gateway', label: d.router, color: 'var(--series-2)', points: points('gateway') },
    ]
  }, [monitor.samples, d])
  // Older readings are kept one a minute; a missing answer shows as a break in the line.
  const gapMs = now - from > HISTORY_RECENT_MS ? HISTORY_STEP_MS * 2.5 : 12_000
  const loss = (value: number) => `${(value * 100).toFixed(value > 0 && value < 0.1 ? 1 : 0)}%`
  const dash = t.common.notAvailable
  const open = monitor.outages.find((outage) => outage.to === null)

  return (
    <Card
      title={d.monitor}
      action={
        <>
          <Segmented
            label={t.signal.range}
            value={range}
            onChange={setRange}
            options={[
              { value: 15, label: t.signal.range15 },
              { value: 60, label: t.signal.range60 },
              { value: 1440, label: d.range24h },
            ]}
          />
          <Switch checked={monitor.enabled} onChange={(checked) => void toggle(checked)} label={d.monitor} />
        </>
      }
    >
      <p className="hint">{d.monitorHint}</p>
      {open && (
        <div className="note warning">
          <Icon name="warning" size={14} />
          <span>{open.cause === 'local' ? d.downLocal : d.downUpstream}</span>
        </div>
      )}
      {monitor.samples.length === 0 ? (
        <Empty icon="activity">
          <p>{monitor.enabled ? d.monitorWaiting : d.monitorOff}</p>
        </Empty>
      ) : (
        <>
          <div className="tiles diag-tiles">
            <div className="tile">
              <div className="tile-label">{d.internet}</div>
              <div className="tile-value">
                {ms(summary.internetAvgMs) ?? dash}
                {summary.internetAvgMs !== null && <small>ms</small>}
              </div>
              <div className="tile-note">{summary.count > 0 && <span>{fmt(d.lossOf, { loss: loss(summary.internetLoss) })}</span>}</div>
            </div>
            <div className="tile">
              <div className="tile-label">{d.router}</div>
              <div className="tile-value">
                {ms(summary.gatewayAvgMs) ?? dash}
                {summary.gatewayAvgMs !== null && <small>ms</small>}
              </div>
              <div className="tile-note">{summary.count > 0 && <span>{fmt(d.lossOf, { loss: loss(summary.gatewayLoss) })}</span>}</div>
            </div>
          </div>
          <TimeChart series={series} from={from} to={now} height={220} maxHeight={320} unit="ms" gapMs={gapMs} zeroBased ariaLabel={d.monitor} />
          <div className="chart-legend">
            {series.map((line) => (
              <span key={line.id} className="legend-item">
                <i className="legend-key" style={{ background: line.color }} />
                {line.label}
              </span>
            ))}
          </div>
        </>
      )}

      <h3 className="diag-subhead">{d.outages}</h3>
      {monitor.outages.length === 0 ? (
        <p className="hint">{d.outagesEmpty}</p>
      ) : (
        <div className="scroll-table">
          <table className="data plain">
            <thead>
              <tr>
                <th>{d.outageWhen}</th>
                <th className="right">{d.outageLength}</th>
                <th>{d.outageCause}</th>
              </tr>
            </thead>
            <tbody>
              {monitor.outages.slice(0, 30).map((outage: Outage) => (
                <tr key={outage.from}>
                  <td className="num">{formatDateTime(outage.from, locale)}</td>
                  <td className="right num">{outage.to === null ? d.ongoing : duration(t, outage.from, outage.to)}</td>
                  <td>
                    <Status tone={outage.cause === 'local' ? 'warning' : 'serious'}>{outage.cause === 'local' ? d.causeLocal : d.causeUpstream}</Status>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}

function Trace() {
  const t = useT()
  const d = t.diagnostics
  const toast = useApp((state) => state.toast)
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<TraceResult | null>(null)

  const start = async () => {
    setRunning(true)
    try {
      setResult(await window.api.diagnostics.trace())
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), true)
    } finally {
      setRunning(false)
    }
  }

  const kindLabel = { private: d.kindPrivate, cgnat: d.kindCgnat, public: d.kindPublic, 'link-local': d.kindPrivate, loopback: d.kindPrivate }
  const average = (times: number[]) => (times.length ? times.reduce((a, b) => a + b, 0) / times.length : null)

  return (
    <Card
      title={d.trace}
      action={
        <button className="btn" disabled={running} onClick={() => void start()}>
          <Icon name="activity" size={14} />
          {running ? d.tracing : result ? d.traceAgain : d.traceStart}
        </button>
      }
      pad={!result || result.hops.length === 0}
    >
      {!result ? (
        <p className="hint">{d.traceHint}</p>
      ) : result.hops.length === 0 ? (
        <p className="hint">{d.traceNothing}</p>
      ) : (
        <>
          <div className="card-pad diag-verdict">
            {result.nat.cgnat ? (
              <Status tone="warning">{d.natCgnat}</Status>
            ) : result.nat.doubleNat ? (
              <Status tone="warning">{fmt(d.natDouble, { n: result.nat.privateHops })}</Status>
            ) : (
              <Status tone="good">{d.natSingle}</Status>
            )}
            {!result.reached && <span className="hint">{d.traceNotReached}</span>}
          </div>
          <div className="scroll-table">
            <table className="data plain">
              <thead>
                <tr>
                  <th className="right">{d.hop}</th>
                  <th>{d.hopAddress}</th>
                  <th className="right">{d.hopTime}</th>
                  <th className="right">{d.hopLoss}</th>
                </tr>
              </thead>
              <tbody>
                {result.hops.map((hop) => {
                  const kind = hop.addresses[0] ? addressKind(hop.addresses[0]) : null
                  const time = average(hop.times)
                  const probes = hop.times.length + hop.lost
                  return (
                    <tr key={hop.hop}>
                      <td className="right num">{hop.hop}</td>
                      <td>
                        {hop.addresses.length === 0 ? (
                          <span className="faint">{d.hopSilent}</span>
                        ) : (
                          <span className="roam-point">
                            <span className="mono">{hop.addresses.join(', ')}</span>
                            {kind && kind !== 'public' && <Badge tone={kind === 'cgnat' ? 'warning' : 'neutral'}>{kindLabel[kind]}</Badge>}
                          </span>
                        )}
                      </td>
                      <td className="right num">{time === null ? <span className="faint">{t.common.notAvailable}</span> : `${ms(time)} ms`}</td>
                      <td className="right num">{probes > 0 && hop.lost > 0 ? `${Math.round((hop.lost / probes) * 100)}%` : <span className="faint">0%</span>}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Card>
  )
}

function NameServers() {
  const t = useT()
  const d = t.diagnostics
  const toast = useApp((state) => state.toast)
  const [running, setRunning] = useState(false)
  const [results, setResults] = useState<DnsResult[] | null>(null)

  const start = async () => {
    setRunning(true)
    try {
      setResults(await window.api.diagnostics.dnsBenchmark())
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), true)
    } finally {
      setRunning(false)
    }
  }

  const fastest = results?.filter((r) => r.medianMs !== null).sort((a, b) => (a.medianMs as number) - (b.medianMs as number))[0] ?? null
  const current = results?.find((r) => r.label === 'current') ?? null
  const slower = current?.medianMs != null && fastest?.medianMs != null && fastest !== current && current.medianMs - fastest.medianMs >= 20

  return (
    <Card
      title={d.dns}
      action={
        <button className="btn" disabled={running} onClick={() => void start()}>
          <Icon name="activity" size={14} />
          {running ? d.dnsRunning : results ? d.dnsAgain : d.dnsStart}
        </button>
      }
      pad={!results}
    >
      {!results ? (
        <p className="hint">{d.dnsHint}</p>
      ) : (
        <>
          {slower && fastest && current && (
            <div className="card-pad diag-verdict">
              <Status tone="warning">{fmt(d.dnsSlower, { name: d.resolver[fastest.label], current: ms(current.medianMs) ?? '', fastest: ms(fastest.medianMs) ?? '' })}</Status>
            </div>
          )}
          <div className="scroll-table">
            <table className="data plain">
              <thead>
                <tr>
                  <th>{d.dnsServer}</th>
                  <th className="right">{d.dnsTime}</th>
                  <th className="right">{d.dnsFailed}</th>
                </tr>
              </thead>
              <tbody>
                {results.map((r) => (
                  <tr key={r.server}>
                    <td>
                      <span className="roam-point">
                        {d.resolver[r.label]}
                        <span className="mono faint">{r.server}</span>
                        {r === fastest && <Badge tone="accent">{d.dnsFastest}</Badge>}
                      </span>
                    </td>
                    <td className="right num">{r.medianMs === null ? <span className="faint">{t.common.notAvailable}</span> : `${ms(r.medianMs)} ms`}</td>
                    <td className="right num">{r.failures > 0 ? `${r.failures}/${r.queries}` : <span className="faint">0</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Card>
  )
}

export function DiagnosticsPage() {
  const t = useT()
  return (
    <Page title={t.diagnostics.title} subtitle={t.diagnostics.subtitle}>
      <div className="stack">
        <Monitor />
        <Trace />
        <NameServers />
      </div>
    </Page>
  )
}
