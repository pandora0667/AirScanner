import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { MIN_PLACEMENT_POINTS, SURVEY_METRICS, recommendPlacement, scaleTicks, surveyStats, type SurveyMetric } from '@shared/heatmap'
import { fmt } from '@shared/i18n'
import { rssiQuality } from '@shared/signal'
import type { Survey } from '@shared/types'
import { Icon } from '../components/Icon'
import { Page } from '../components/Page'
import { SurveyPlan } from '../components/SurveyPlan'
import { Badge, Card, Disclosure, Empty, Segmented, Select } from '../components/ui'
import { formatClock } from '../format'
import { HEAT_GRADIENT_EVEN, heatCss } from '../heat'
import { useLocale, useT } from '../hooks'
import { useApp } from '../store'
import { layerOf, renderSurveyPicture } from '../surveyRender'

const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const DEFAULT_ASPECT = 1.5

function imageAspect(dataUrl: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image.naturalWidth / Math.max(1, image.naturalHeight))
    image.onerror = () => reject(new Error('invalid image'))
    image.src = dataUrl
  })
}

function readFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

export function SurveyPage() {
  const t = useT()
  const s = t.survey
  const locale = useLocale()
  const link = useApp((state) => state.scan.link)
  const toast = useApp((state) => state.toast)

  const [surveys, setSurveys] = useState<Survey[] | null>(null)
  const [currentId, setCurrentId] = useState<string | null>(null)
  const [mode, setMode] = useState<'measure' | 'router'>('measure')
  const [showHeat, setShowHeat] = useState(true)
  const [showPoints, setShowPoints] = useState(true)
  const [metric, setMetric] = useState<SurveyMetric>('rssi')
  const [exporting, setExporting] = useState(false)
  const [pending, setPending] = useState<{ x: number; y: number } | null>(null)
  const [highlight, setHighlight] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)

  useEffect(() => {
    void window.api.surveys.list().then((list) => {
      setSurveys(list)
      const latest = [...list].sort((a, b) => b.updatedAt - a.updatedAt)[0]
      setCurrentId(latest?.id ?? null)
    })
  }, [])

  const survey = surveys?.find((item) => item.id === currentId) ?? null
  const surveysRef = useRef(surveys)
  surveysRef.current = surveys

  const save = useCallback((next: Survey) => {
    const stamped = { ...next, updatedAt: Date.now() }
    setSurveys((list) => (list?.some((item) => item.id === stamped.id) ? list.map((item) => (item.id === stamped.id ? stamped : item)) : [...(list ?? []), stamped]))
    window.api.surveys.save(stamped).catch((error: unknown) => useApp.getState().toast(error instanceof Error ? error.message : String(error), true))
  }, [])

  const create = () => {
    const now = Date.now()
    const created: Survey = {
      id: crypto.randomUUID(),
      name: fmt(s.defaultName, { n: (surveys?.length ?? 0) + 1 }),
      createdAt: now,
      updatedAt: now,
      ssid: link?.connected ? link.ssid : null,
      floorPlan: null,
      aspect: DEFAULT_ASPECT,
      router: null,
      points: [],
    }
    save(created)
    setCurrentId(created.id)
    setMode('measure')
  }

  const remove = (target: Survey) => {
    if (!window.confirm(fmt(s.deleteConfirm, { name: target.name }))) return
    const rest = (surveys ?? []).filter((item) => item.id !== target.id)
    setSurveys(rest)
    setCurrentId(rest[rest.length - 1]?.id ?? null)
    void window.api.surveys.remove(target.id)
  }

  const applyPlan = async (target: Survey, dataUrl: string) => {
    try {
      save({ ...target, floorPlan: dataUrl, aspect: await imageAspect(dataUrl) })
    } catch {
      toast(s.imageInvalid, true)
    }
  }

  const onDropImage = async (file: File) => {
    if (!survey) return
    if (!file.type.startsWith('image/')) return toast(s.imageInvalid, true)
    if (file.size > MAX_IMAGE_BYTES) return toast(s.imageTooLarge, true)
    await applyPlan(survey, await readFile(file))
  }

  const choosePlan = async () => {
    if (!survey) return
    const picked = await window.api.surveys.pickFloorPlan()
    if (!picked) return
    if ('error' in picked) return toast(picked.error === 'too-large' ? s.imageTooLarge : s.imageInvalid, true)
    await applyPlan(survey, picked.dataUrl)
  }

  const onPick = async (x: number, y: number) => {
    if (!survey || pending) return
    if (mode === 'router') {
      save({ ...survey, router: { x, y } })
      setMode('measure')
      return
    }
    setPending({ x, y })
    try {
      const measurement = await window.api.surveys.measure()
      if (!measurement) {
        toast(s.measureFailed, true)
        return
      }
      // Re-read the survey: the three-second measurement may have outlived other edits.
      const latest = surveysRef.current?.find((item) => item.id === survey.id)
      if (!latest) return
      save({
        ...latest,
        ssid: latest.ssid ?? measurement.ssid,
        points: [
          ...latest.points,
          { id: crypto.randomUUID(), x, y, rssi: measurement.rssi, noise: measurement.noise, txRate: measurement.txRate, bssid: measurement.bssid, t: Date.now() },
        ],
      })
    } finally {
      setPending(null)
    }
  }

  const advice = useMemo(() => {
    if (!survey) return null
    const planPoints = survey.points.map((p) => ({ x: p.x * survey.aspect, y: p.y, rssi: p.rssi }))
    const router = survey.router ? { x: survey.router.x * survey.aspect, y: survey.router.y } : null
    return recommendPlacement(planPoints, survey.aspect, router)
  }, [survey])

  const stats = survey ? surveyStats(survey.points) : null
  const suggestion = survey && advice && !advice.alreadyOptimal ? { x: advice.position.x / survey.aspect, y: advice.position.y } : null

  // Comparison across surveys: the best one keeps its weakest spot strongest.
  const comparison = (surveys ?? [])
    .map((item) => ({ survey: item, stats: surveyStats(item.points) }))
    .filter((row): row is { survey: Survey; stats: NonNullable<ReturnType<typeof surveyStats>> } => row.stats !== null)
  const best = comparison.length > 1 ? [...comparison].sort((a, b) => b.stats.min - a.stats.min || b.stats.avg - a.stats.avg)[0].survey.id : null

  const layerName = (value: SurveyMetric) => (value === 'rssi' ? s.layerRssi : value === 'snr' ? s.layerSnr : s.layerRate)

  const exportAs = async (format: 'png' | 'pdf') => {
    if (!survey) return
    setExporting(true)
    try {
      const caption = fmt(s.caption, { layer: layerName(metric), count: survey.points.length, date: new Date(survey.updatedAt).toLocaleDateString(locale) })
      const picture = await renderSurveyPicture(survey, metric, suggestion, { caption, routerMark: s.routerMark, suggestedMark: s.suggestedMark })
      if (await window.api.surveys.export(survey.id, format, picture, caption)) toast(s.exported)
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), true)
    } finally {
      setExporting(false)
    }
  }

  if (surveys === null) return <Page title={s.title} subtitle={s.subtitle}>{null}</Page>

  if (!survey) {
    return (
      <Page title={s.title} subtitle={s.subtitle}>
        <Empty icon="map" title={s.emptyTitle}>
          <p>{s.emptyBody}</p>
          <button className="btn primary large" style={{ marginTop: 8 }} onClick={create}>
            {s.create}
          </button>
          {!link?.connected && <p className="hint">{s.needConnection}</p>}
        </Empty>
      </Page>
    )
  }

  const layer = layerOf(survey, metric)
  const legend = metric === 'rssi' ? s.legend : fmt(s.legendOf, { layer: layerName(metric), unit: layer.scale.unit })

  const wrongNetwork = link?.connected && survey.ssid && link.ssid && link.ssid !== survey.ssid

  return (
    <Page
      title={s.title}
      subtitle={s.subtitle}
      flush
      actions={
        <>
          {renaming === null ? (
            <Select label={s.compareName} value={survey.id} onChange={setCurrentId} options={surveys.map((item) => ({ value: item.id, label: item.name }))} />
          ) : (
            <form
              onSubmit={(event) => {
                event.preventDefault()
                if (renaming.trim()) save({ ...survey, name: renaming.trim().slice(0, 60) })
                setRenaming(null)
              }}
            >
              <input
                className="input rename-input"
                autoFocus
                aria-label={s.namePrompt}
                value={renaming}
                onChange={(event) => setRenaming(event.target.value)}
                onBlur={() => setRenaming(null)}
                onKeyDown={(event) => event.key === 'Escape' && setRenaming(null)}
              />
            </form>
          )}
          <button className="btn icon" title={t.common.rename} aria-label={t.common.rename} onClick={() => setRenaming(survey.name)}>
            <Icon name="pencil" size={14} />
          </button>
          <button className="btn icon" title={t.common.delete} aria-label={t.common.delete} onClick={() => remove(survey)}>
            <Icon name="trash" size={14} />
          </button>
          <button className="btn primary" onClick={create}>
            <Icon name="plus" size={14} />
            {s.newSurvey}
          </button>
        </>
      }
    >
      <div className="survey">
        <div className="survey-col">
          {stats && (
            <div className="survey-stats card">
              <div>
                <span className="tile-label">{s.statAvg}</span>
                <strong className="num">{Math.round(stats.avg)} dBm</strong>
              </div>
              <div>
                <span className="tile-label">{s.statMin}</span>
                <strong className="num">{Math.round(stats.min)} dBm</strong>
              </div>
              <div>
                <span className="tile-label">{s.statMax}</span>
                <strong className="num">{Math.round(stats.max)} dBm</strong>
              </div>
              <div title={s.statGoodHint}>
                <span className="tile-label">{s.statGood}</span>
                <strong className="num">{Math.round(stats.goodShare * 100)}%</strong>
              </div>
            </div>
          )}
          <div className="survey-main card">
            <div className="survey-bar">
              <Segmented
                value={mode}
                onChange={setMode}
                options={[
                  { value: 'measure', label: s.modeMeasure },
                  { value: 'router', label: s.modeRouter },
                ]}
              />
              <span className="hint survey-status">
                {pending ? (
                  <>
                    <i className="spinner" /> {s.measuring}
                  </>
                ) : mode === 'router' ? (
                  s.modeRouterHint
                ) : (
                  s.step2
                )}
              </span>
              <Select label={s.layer} value={metric} onChange={setMetric} options={SURVEY_METRICS.map((value) => ({ value, label: layerName(value) }))} />
              <label className="check">
                <input type="checkbox" checked={showHeat} onChange={(event) => setShowHeat(event.target.checked)} />
                {s.showHeatmap}
              </label>
              <label className="check">
                <input type="checkbox" checked={showPoints} onChange={(event) => setShowPoints(event.target.checked)} />
                {s.showPoints}
              </label>
            </div>

            <SurveyPlan
              survey={survey}
              metric={metric}
              showHeat={showHeat}
              showPoints={showPoints}
              mode={mode}
              pending={pending}
              highlightId={highlight}
              suggestion={suggestion}
              onPick={(x, y) => void onPick(x, y)}
              onHighlight={setHighlight}
              onDropImage={(file) => void onDropImage(file)}
            />

            <div className="survey-bar bottom">
              <div className="heat-legend" aria-label={legend}>
                <span className="hint">{legend}</span>
                <div className="heat-scale">
                  <div className="heat-bar" style={{ background: HEAT_GRADIENT_EVEN }} />
                  {scaleTicks(layer.scale).map((tick, index) => (
                    <span key={index} className="num" style={{ left: `${index * 25}%` }}>
                      {tick}
                    </span>
                  ))}
                </div>
                {layer.samples.length < 3 && survey.points.length >= 3 && <span className="hint">{fmt(s.layerEmpty, { layer: layerName(metric) })}</span>}
              </div>
              <div className="survey-plan-actions">
                {survey.points.length > 0 && (
                  <>
                    <button className="btn" disabled={exporting} onClick={() => void exportAs('png')}>
                      <Icon name="download" size={14} />
                      {s.exportImage}
                    </button>
                    <button className="btn" disabled={exporting} onClick={() => void exportAs('pdf')}>
                      {s.exportPdf}
                    </button>
                  </>
                )}
                {!survey.floorPlan && survey.points.length === 0 && <span className="hint">{s.dropHint}</span>}
                <button className="btn" onClick={() => void choosePlan()}>
                  {survey.floorPlan ? s.replacePlan : s.chooseImage}
                </button>
                {survey.floorPlan && (
                  <button className="btn" onClick={() => save({ ...survey, floorPlan: null })}>
                    {s.removePlan}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>

        <div className="survey-side">
          {wrongNetwork && (
            <div className="note warning">
              <Icon name="warning" size={14} />
              {fmt(s.differentNetwork, { now: link.ssid!, ssid: survey.ssid! })}
            </div>
          )}

          {!stats && (
            <Card title={s.steps}>
              <ol className="steps">
                <li>{s.step1}</li>
                <li>{s.step2}</li>
                <li>{s.step3}</li>
                <li>{s.step4}</li>
              </ol>
            </Card>
          )}

          <Card title={s.placement} action={survey.ssid ? <Badge>{survey.ssid}</Badge> : undefined}>
            {!advice ? (
              <p className="muted">{fmt(s.placementNeed, { n: MIN_PLACEMENT_POINTS })}</p>
            ) : advice.alreadyOptimal ? (
              <p>{s.placementOptimal}</p>
            ) : (
              <>
                <p>
                  <strong>{s.placementSuggest}</strong>
                </p>
                <p className="muted">
                  {fmt(s.placementGain, { from: Math.round(advice.current.min), to: Math.round(advice.predicted.min), gain: Math.round(advice.gain) })}
                </p>
              </>
            )}
            {advice && (
              <ul className="notes">
                {advice.model.routerEstimated && <li>{s.placementEstimated}</li>}
                {advice.lowConfidence && <li>{s.placementLowConfidence}</li>}
                <li>{s.placementCaveat}</li>
              </ul>
            )}
            {survey.router && (
              <button className="btn" style={{ marginTop: 10 }} onClick={() => save({ ...survey, router: null })}>
                {s.clearRouter}
              </button>
            )}
            <Disclosure title={s.tips}>
              <ul className="notes plain">
                <li>{s.tip1}</li>
                <li>{s.tip2}</li>
                <li>{s.tip3}</li>
                <li>{s.tip4}</li>
              </ul>
            </Disclosure>
          </Card>

          {survey.points.length > 0 && (
            <Card
              title={fmt(s.points, { n: survey.points.length })}
              action={
                <>
                  <button className="btn ghost" onClick={() => save({ ...survey, points: survey.points.slice(0, -1) })}>
                    {s.undo}
                  </button>
                  <button
                    className="btn ghost danger"
                    onClick={() => {
                      if (window.confirm(`${s.clearPoints}?`)) save({ ...survey, points: [] })
                    }}
                  >
                    {s.clearPoints}
                  </button>
                </>
              }
              pad={false}
            >
              <ul className="point-list">
                {[...survey.points].reverse().map((point) => (
                  <li
                    key={point.id}
                    className={point.id === highlight ? 'on' : ''}
                    onPointerEnter={() => setHighlight(point.id)}
                    onPointerLeave={() => setHighlight(null)}
                  >
                    <i className="swatch" style={{ background: heatCss(point.rssi) }} />
                    <strong className="num">{Math.round(point.rssi)} dBm</strong>
                    <span className="faint num">{formatClock(point.t, locale)}</span>
                    <span className="faint">{t.quality[rssiQuality(point.rssi)]}</span>
                    <div style={{ flex: 1 }} />
                    <button
                      className="btn ghost icon small"
                      aria-label={s.removePoint}
                      title={s.removePoint}
                      onClick={() => save({ ...survey, points: survey.points.filter((p) => p.id !== point.id) })}
                    >
                      <Icon name="x" size={13} />
                    </button>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          {comparison.length > 1 && (
            <Card title={s.compare} hint={s.compareHint}>
              <table className="data plain">
                <thead>
                  <tr>
                    <th>{s.compareName}</th>
                    <th className="right">{s.statMin}</th>
                    <th className="right">{s.statAvg}</th>
                    <th className="right">{s.statGood}</th>
                  </tr>
                </thead>
                <tbody>
                  {comparison.map((row) => (
                    <tr key={row.survey.id} className="clickable" onClick={() => setCurrentId(row.survey.id)}>
                      <td>
                        <span className="rank-channel">
                          <span className="clip" style={{ fontWeight: row.survey.id === survey.id ? 600 : 400 }}>{row.survey.name}</span>
                          {row.survey.id === best && <Badge tone="good">{s.best}</Badge>}
                        </span>
                      </td>
                      <td className="right num">{Math.round(row.stats.min)}</td>
                      <td className="right num">{Math.round(row.stats.avg)}</td>
                      <td className="right num">{Math.round(row.stats.goodShare * 100)}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}
        </div>
      </div>
    </Page>
  )
}
