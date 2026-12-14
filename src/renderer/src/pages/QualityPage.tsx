import { useEffect, useState } from 'react'
import { downloadQuality, jitterQuality, latencyQuality, loadedLatency, lossQuality, qualityAdvice, uploadQuality, type Advice, type BufferbloatGrade } from '@shared/advice'
import { fmt } from '@shared/i18n'
import type { Quality } from '@shared/signal'
import type { QualityProgress, QualityResult, QualityStage, TestRoute } from '@shared/types'
import { Icon, type IconName } from '../components/Icon'
import { Page } from '../components/Page'
import { Badge, Card, Empty, Status } from '../components/ui'
import { formatDateTime, qualityTone } from '../format'
import { useLocale, useT } from '../hooks'
import { useApp } from '../store'

const STAGES: QualityStage[] = ['gateway', 'internet', 'download', 'upload']
const ADVICE_ICON: Record<Advice['tone'], IconName> = { good: 'check', info: 'info', warn: 'warning', bad: 'warning' }
const ADVICE_TONE = { good: 'good', info: 'neutral', warn: 'warning', bad: 'critical' } as const
const BUSY_QUALITY: Record<BufferbloatGrade, Quality> = { A: 'excellent', B: 'good', C: 'fair', D: 'weak', F: 'poor' }
/** How often the way out is looked at while the page is open: a cable or a VPN can come and go. */
const ROUTE_CHECK_MS = 5000

function Tile({ label, value, unit, quality, note }: { label: string; value: string | null; unit: string; quality?: Quality | null; note?: string }) {
  const t = useT()
  return (
    <div className="tile">
      <div className="tile-label">{label}</div>
      <div className="tile-value">
        {value ?? t.common.notAvailable}
        {value !== null && <small>{unit}</small>}
      </div>
      <div className="tile-note">
        {quality && <Status tone={qualityTone(quality)}>{t.quality[quality]}</Status>}
        {note && <span>{note}</span>}
      </div>
    </div>
  )
}

export function QualityPage() {
  const t = useT()
  const q = t.speed
  const locale = useLocale()
  const connected = useApp((state) => Boolean(state.scan.link?.connected))
  const toast = useApp((state) => state.toast)

  const [history, setHistory] = useState<QualityResult[]>([])
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState<QualityProgress | null>(null)
  const [result, setResult] = useState<QualityResult | null>(null)
  const [route, setRoute] = useState<TestRoute | null>(null)

  // Said before the test rather than only after it: a test takes half a minute and a
  // few hundred megabytes, which is a lot to spend on measuring the wrong connection.
  useEffect(() => {
    let current = true
    const check = () => {
      if (document.visibilityState !== 'visible') return
      void window.api.quality.route().then(
        (found) => current && setRoute(found),
        () => current && setRoute(null),
      )
    }
    check()
    const timer = setInterval(check, ROUTE_CHECK_MS)
    return () => {
      current = false
      clearInterval(timer)
    }
  }, [connected])

  useEffect(() => {
    void window.api.quality.getHistory().then((list) => {
      setHistory(list)
      setResult((current) => current ?? list[0] ?? null)
    })
    return window.api.quality.onProgress(setProgress)
  }, [])

  const start = async () => {
    setRunning(true)
    setProgress(null)
    try {
      const finished = await window.api.quality.run()
      setResult(finished)
      setHistory(await window.api.quality.getHistory())
    } catch (error) {
      // Cancelling rejects too; only report real failures.
      const message = error instanceof Error ? error.message : String(error)
      if (!/cancel/i.test(message)) toast(message, true)
    } finally {
      setRunning(false)
      setProgress(null)
    }
  }

  // While running, show the measurements as they come in.
  const shown: Partial<QualityResult> | null = running ? (progress?.partial ?? {}) : result
  const stage = progress?.stage
  const live = (kind: 'download' | 'upload') => (running && stage === kind && progress?.currentMbps ? progress.currentMbps : null)
  const download = live('download') ?? shown?.downloadMbps ?? null
  const upload = live('upload') ?? shown?.uploadMbps ?? null
  const internet = shown?.internet ?? null
  const gateway = shown?.gateway ?? null
  const mbps = (value: number | null) => (value === null ? null : value >= 100 ? String(Math.round(value)) : value.toFixed(1))
  const ms = (value: number | null | undefined) => (value == null ? null : value.toFixed(value >= 100 ? 0 : 1))
  const stageIndex = stage && stage !== 'done' ? STAGES.indexOf(stage) : -1
  const overall = stageIndex < 0 ? 0 : (stageIndex + (progress?.progress ?? 0)) / STAGES.length

  const busy = !running && result ? loadedLatency(result) : null
  const advice = !running && result ? qualityAdvice(result) : []
  const failures = !running && result ? (Object.entries(result.errors) as [QualityStage, string][]) : []

  return (
    <Page title={q.title} subtitle={q.subtitle}>
      <div className="stack">
        <div className="card speed-start">
          <div className="speed-start-text">
            {running ? (
              <>
                <strong>{stage && stage !== 'done' ? q.stage[stage] : q.running}</strong>
                <div className="progress" role="progressbar" aria-valuenow={Math.round(overall * 100)} aria-valuemin={0} aria-valuemax={100}>
                  <i style={{ width: `${overall * 100}%` }} />
                </div>
              </>
            ) : (
              <p className="muted">{connected ? q.disclosure : q.notConnected}</p>
            )}
          </div>
          {running ? (
            <button className="btn large" onClick={() => void window.api.quality.cancel()}>
              {q.cancel}
            </button>
          ) : (
            <button className="btn primary large" disabled={!connected} onClick={() => void start()}>
              <Icon name="gauge" size={16} />
              {result ? q.again : q.start}
            </button>
          )}
        </div>

        {!running && connected && route && route.kind !== 'wifi' && (
          <div className="note warning">
            <Icon name="warning" size={14} />
            <span>{fmt(route.kind === 'vpn' ? q.routeNoticeVpn : q.routeNoticeOther, { interface: route.interfaceName })}</span>
          </div>
        )}

        <div className="tiles">
          <Tile label={q.download} value={mbps(download)} unit="Mbps" quality={!running && download !== null ? downloadQuality(download) : null} />
          <Tile label={q.upload} value={mbps(upload)} unit="Mbps" quality={!running && upload !== null ? uploadQuality(upload) : null} />
          <Tile
            label={`${q.latency} · ${q.internet}`}
            value={ms(internet?.avgMs)}
            unit="ms"
            quality={internet?.avgMs != null ? latencyQuality(internet.avgMs) : null}
          />
          <Tile
            label={`${q.latency} · ${q.router}`}
            value={ms(gateway?.avgMs)}
            unit="ms"
            quality={gateway?.avgMs != null ? latencyQuality(gateway.avgMs) : null}
          />
          <Tile label={q.jitter} value={ms(internet?.jitterMs)} unit="ms" quality={internet?.jitterMs != null ? jitterQuality(internet.jitterMs) : null} />
          <Tile
            label={q.loaded}
            value={busy ? ms(busy.loadedMs) : null}
            unit="ms"
            quality={busy ? BUSY_QUALITY[busy.grade] : null}
            note={busy ? fmt(q.loadedIncrease, { n: Math.round(busy.increaseMs), grade: busy.grade }) : undefined}
          />
          <Tile
            label={q.loss}
            value={internet ? (internet.loss * 100).toFixed(1) : null}
            unit="%"
            quality={internet ? lossQuality(internet.loss) : null}
          />
        </div>

        {failures.length > 0 && (
          <div className="note warning">
            <Icon name="warning" size={14} />
            <span>{failures.map(([name, error]) => fmt(q.stageFailed, { stage: q.stage[name], error })).join(' · ')}</span>
          </div>
        )}

        {advice.length > 0 && (
          <Card title={q.advice} pad={false}>
            <ul className="advice">
              {advice.map((item) => {
                const text = q.adviceText[item.key]
                return (
                  <li key={item.key}>
                    <span className={`finding-icon ${ADVICE_TONE[item.tone]}`}>
                      <Icon name={ADVICE_ICON[item.tone]} size={16} />
                    </span>
                    <div>
                      <strong>{fmt(text.title, item.params)}</strong>
                      <p className="muted">{fmt(text.body, item.params)}</p>
                    </div>
                  </li>
                )
              })}
            </ul>
          </Card>
        )}

        <Card
          title={q.history}
          pad={false}
          action={
            history.length > 0 ? (
              <button
                className="btn ghost"
                onClick={() => {
                  void window.api.quality.clearHistory()
                  setHistory([])
                  setResult(null)
                }}
              >
                {q.clearHistory}
              </button>
            ) : undefined
          }
        >
          {history.length === 0 ? (
            <Empty icon="gauge">
              <p>{q.historyEmpty}</p>
            </Empty>
          ) : (
            <div className="rows">
              <table className="data plain">
                <thead>
                  <tr>
                    <th>{q.when}</th>
                    <th>{q.network}</th>
                    <th className="right">{t.signal.rssi}</th>
                    <th className="right">{q.download}</th>
                    <th className="right">{q.upload}</th>
                    <th className="right">{q.latency}</th>
                    <th className="right">{q.jitter}</th>
                    <th className="right">{q.loss}</th>
                  </tr>
                </thead>
                <tbody>
                  {history.slice(0, 25).map((entry) => {
                    const dash = <span className="faint">{t.common.notAvailable}</span>
                    return (
                      <tr key={entry.id} className={`clickable ${entry.id === result?.id ? 'selected' : ''}`} onClick={() => setResult(entry)}>
                        <td className="num">{formatDateTime(entry.t, locale)}</td>
                        <td>
                          <span className="clip">{entry.ssid ?? t.common.notAvailable}</span>
                          {entry.route && entry.route.kind !== 'wifi' && (
                            <>
                              {' '}
                              <span title={fmt(entry.route.kind === 'vpn' ? q.routeVpn : q.routeOther, { interface: entry.route.interfaceName })}>
                                <Badge tone="warning">{entry.route.kind === 'vpn' ? q.routeTagVpn : q.routeTagOther}</Badge>
                              </span>
                            </>
                          )}
                        </td>
                        <td className="right num">{entry.rssi !== null ? `${entry.rssi} dBm` : dash}</td>
                        <td className="right num">{entry.downloadMbps !== null ? `${mbps(entry.downloadMbps)} Mbps` : dash}</td>
                        <td className="right num">{entry.uploadMbps !== null ? `${mbps(entry.uploadMbps)} Mbps` : dash}</td>
                        <td className="right num">{entry.internet?.avgMs != null ? `${ms(entry.internet.avgMs)} ms` : dash}</td>
                        <td className="right num">{entry.internet?.jitterMs != null ? `${ms(entry.internet.jitterMs)} ms` : dash}</td>
                        <td className="right num">{entry.internet ? `${(entry.internet.loss * 100).toFixed(1)}%` : dash}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </Page>
  )
}
