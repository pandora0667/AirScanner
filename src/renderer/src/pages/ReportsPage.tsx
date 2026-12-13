import { useCallback, useEffect, useState } from 'react'
import type { RecentReport } from '@shared/api'
import { fmt } from '@shared/i18n'
import type { ReportFormat, ReportSchedule } from '@shared/types'
import { Icon, type IconName } from '../components/Icon'
import { Page } from '../components/Page'
import { Card, Empty, Select, Switch } from '../components/ui'
import { formatBytes, formatDateTime } from '../format'
import { useLocale, useT } from '../hooks'
import { useApp } from '../store'

const FORMATS: { format: ReportFormat; icon: IconName }[] = [
  { format: 'pdf', icon: 'doc' },
  { format: 'csv', icon: 'table' },
  { format: 'json', icon: 'columns' },
]

const errorText = (error: unknown) => (error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(error))

export function ReportsPage() {
  const t = useT()
  const r = t.reports
  const locale = useLocale()
  const schedule = useApp((state) => state.settings.report)
  const info = useApp((state) => state.info)
  const updateSettings = useApp((state) => state.updateSettings)
  const refreshInfo = useApp((state) => state.refreshInfo)
  const toast = useApp((state) => state.toast)

  const [recent, setRecent] = useState<RecentReport[]>([])
  const [busy, setBusy] = useState<'export' | 'run' | 'test' | null>(null)
  const [password, setPassword] = useState('')

  const loadRecent = useCallback(() => void window.api.reports.getRecent().then(setRecent), [])
  useEffect(loadRecent, [loadRecent])

  const set = (patch: Partial<ReportSchedule>) => void updateSettings({ report: patch })
  const setEmail = (patch: Partial<ReportSchedule['email']>) => void updateSettings({ report: { email: patch } })
  const email = schedule.email

  const exportNow = async (format: ReportFormat) => {
    setBusy('export')
    try {
      const path = await window.api.reports.export(format)
      if (path) toast(fmt(r.exported, { path }))
      loadRecent()
    } catch (error) {
      toast(fmt(r.exportFailed, { error: errorText(error) }), true)
    } finally {
      setBusy(null)
    }
  }

  const runNow = async () => {
    setBusy('run')
    try {
      const result = await window.api.reports.runScheduled()
      toast(fmt(r.runDone, { count: result.files.length }))
      if (result.emailed) toast(fmt(r.emailed, { to: email.to }))
      if (result.emailError) toast(fmt(r.emailFailed, { error: result.emailError }), true)
      loadRecent()
      void refreshInfo()
    } catch (error) {
      toast(fmt(r.exportFailed, { error: errorText(error) }), true)
    } finally {
      setBusy(null)
    }
  }

  const sendTest = async () => {
    if (!email.to || !email.from || !email.host) return toast(r.emailIncomplete, true)
    setBusy('test')
    try {
      await window.api.reports.sendTestEmail()
      toast(fmt(r.testSent, { to: email.to }))
    } catch (error) {
      toast(fmt(r.testFailed, { error: errorText(error) }), true)
    } finally {
      setBusy(null)
    }
  }

  const savePassword = async () => {
    await window.api.reports.setSmtpPassword(password)
    setPassword('')
    await refreshInfo()
    toast(r.smtpPasswordSet)
  }

  const toggleFormat = (format: ReportFormat, on: boolean) => {
    const next = on ? [...schedule.formats, format] : schedule.formats.filter((f) => f !== format)
    if (next.length > 0) set({ formats: next })
  }

  return (
    <Page title={r.title} subtitle={r.subtitle}>
      <div className="card-columns">
        <div className="stack">
          <Card title={r.exportNow} hint={r.exportHint}>
            <div className="export-options">
              {FORMATS.map(({ format, icon }) => (
                <button key={format} className="export-option" disabled={busy !== null} onClick={() => void exportNow(format)}>
                  <Icon name={icon} size={22} />
                  <strong>{r[format]}</strong>
                  <span className="hint">{r[`${format}Hint`]}</span>
                </button>
              ))}
            </div>
          </Card>

          <Card title={r.recent} pad={false} className="trailing">
            {recent.length === 0 ? (
              <Empty icon="doc">
                <p>{r.recentEmpty}</p>
              </Empty>
            ) : (
              <ul className="file-list">
                {recent.map((file) => (
                  <li key={file.path}>
                    <Icon name="doc" size={16} />
                    <span className="clip wide selectable" title={file.path}>
                      {file.name}
                    </span>
                    <span className="faint num">
                      {formatBytes(file.size)} · {formatDateTime(file.t, locale)}
                    </span>
                    <button className="btn ghost" onClick={() => void window.api.app.showFile(file.path)}>
                      <Icon name="folder" size={14} />
                      {t.common.showInFinder}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="stack">
          <Card title={r.schedule} hint={r.scheduleHint} pad={false}>
            <div className="rows">
              <div className="row">
                <div className="row-label">{r.enable}</div>
                <div className="row-control">
                  <Switch checked={schedule.enabled} onChange={(enabled) => set({ enabled })} label={r.enable} />
                </div>
              </div>
              <div className="row">
                <div className="row-label">{r.frequency}</div>
                <div className="row-control">
                  <Select
                    label={r.frequency}
                    value={schedule.frequency}
                    onChange={(frequency) => set({ frequency })}
                    options={[
                      { value: 'hourly', label: r.hourly },
                      { value: 'daily', label: r.daily },
                      { value: 'weekly', label: r.weekly },
                    ]}
                  />
                  {schedule.frequency === 'weekly' && (
                    <Select label={r.weekday} value={schedule.weekday} onChange={(weekday) => set({ weekday })} options={r.weekdays.map((label, value) => ({ value, label }))} />
                  )}
                  {schedule.frequency !== 'hourly' && (
                    <input className="input" type="time" aria-label={r.time} value={schedule.time} onChange={(event) => event.target.value && set({ time: event.target.value })} />
                  )}
                </div>
              </div>
              <div className="row">
                <div className="row-label">{r.formats}</div>
                <div className="row-control">
                  {FORMATS.map(({ format }) => (
                    <label key={format} className="check">
                      <input type="checkbox" checked={schedule.formats.includes(format)} onChange={(event) => toggleFormat(format, event.target.checked)} />
                      {format.toUpperCase()}
                    </label>
                  ))}
                </div>
              </div>
              <div className="row">
                <div className="row-label">
                  {r.folder}
                  <small className="selectable">{schedule.folder ?? info?.defaultReportFolder ?? r.defaultFolder}</small>
                </div>
                <div className="row-control">
                  {schedule.folder && (
                    <button className="btn ghost" onClick={() => void updateSettings({ report: { folder: null } })}>
                      {r.resetFolder}
                    </button>
                  )}
                  <button
                    className="btn"
                    onClick={() =>
                      void window.api.reports.pickFolder().then((folder) => {
                        if (folder) set({ folder })
                      })
                    }
                  >
                    {r.chooseFolder}
                  </button>
                </div>
              </div>
              <div className="row">
                <div className="row-label">
                  <small>
                    {fmt(r.lastRun, { time: schedule.lastRunAt ? formatDateTime(schedule.lastRunAt, locale) : r.never })}
                    {schedule.enabled && info?.nextReportAt ? ` · ${fmt(r.nextRun, { time: formatDateTime(info.nextReportAt, locale) })}` : ''}
                  </small>
                </div>
                <div className="row-control">
                  <button className="btn" disabled={busy !== null} onClick={() => void runNow()}>
                    {busy === 'run' && <i className="spinner" />}
                    {busy === 'run' ? r.running : r.runNow}
                  </button>
                </div>
              </div>
            </div>
          </Card>
        </div>

        <div className="stack">
          <Card title={r.email} hint={r.emailHint} pad={false}>
            <div className="rows">
              <div className="row">
                <div className="row-label">{r.emailEnable}</div>
                <div className="row-control">
                  <Switch checked={email.enabled} onChange={(enabled) => setEmail({ enabled })} label={r.emailEnable} />
                </div>
              </div>
              {email.enabled && (
                <>
                  <div className="row">
                    <div className="row-label">{r.emailTo}</div>
                    <div className="row-control">
                      <input className="input wide" type="email" aria-label={r.emailTo} placeholder="you@example.com" defaultValue={email.to} onBlur={(event) => setEmail({ to: event.target.value.trim() })} />
                    </div>
                  </div>
                  <div className="row">
                    <div className="row-label">{r.emailFrom}</div>
                    <div className="row-control">
                      <input className="input wide" type="email" aria-label={r.emailFrom} placeholder="airscanner@example.com" defaultValue={email.from} onBlur={(event) => setEmail({ from: event.target.value.trim() })} />
                    </div>
                  </div>
                  <div className="row">
                    <div className="row-label">{r.smtpHost}</div>
                    <div className="row-control">
                      <input className="input wide" aria-label={r.smtpHost} placeholder="smtp.example.com" defaultValue={email.host} onBlur={(event) => setEmail({ host: event.target.value.trim() })} />
                      <input
                        className="input port"
                        type="number"
                        min={1}
                        max={65535}
                        aria-label={r.smtpPort}
                        defaultValue={email.port}
                        onBlur={(event) => setEmail({ port: Number(event.target.value) || 587 })}
                      />
                    </div>
                  </div>
                  <div className="row">
                    <div className="row-label">
                      {r.smtpSecure}
                      <small>{r.smtpTlsHint}</small>
                    </div>
                    <div className="row-control">
                      <Switch checked={email.secure} onChange={(secure) => setEmail({ secure })} label={r.smtpSecure} />
                    </div>
                  </div>
                  <div className="row">
                    <div className="row-label">{r.smtpUser}</div>
                    <div className="row-control">
                      <input className="input wide" aria-label={r.smtpUser} autoComplete="off" defaultValue={email.user} onBlur={(event) => setEmail({ user: event.target.value.trim() })} />
                    </div>
                  </div>
                  <div className="row">
                    <div className="row-label">{r.smtpPassword}</div>
                    <div className="row-control">
                      <input
                        className="input wide"
                        type="password"
                        aria-label={r.smtpPassword}
                        autoComplete="new-password"
                        placeholder={info?.smtpPasswordSet ? r.smtpPasswordSet : ''}
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                      />
                      <button className="btn" disabled={!password} onClick={() => void savePassword()}>
                        {r.smtpPasswordSave}
                      </button>
                    </div>
                  </div>
                  <div className="row">
                    <div className="row-label" />
                    <div className="row-control">
                      <button className="btn" disabled={busy !== null} onClick={() => void sendTest()}>
                        {busy === 'test' ? <i className="spinner" /> : <Icon name="mail" size={14} />}
                        {busy === 'test' ? r.sending : r.sendTest}
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          </Card>
        </div>
      </div>
    </Page>
  )
}
