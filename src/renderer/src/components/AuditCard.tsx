// The network audit on the Security page: run on request, with the last result kept.

import { useEffect, useState } from 'react'
import type { AuditCheck, AuditResult, AuditStatus } from '@shared/audit'
import { fmt, relativeTime } from '@shared/i18n'
import { useNow, useT } from '../hooks'
import { useApp } from '../store'
import { Icon, type IconName } from './Icon'
import { Card, Status } from './ui'

const TONE: Record<AuditStatus, 'good' | 'neutral' | 'warning' | 'critical'> = { ok: 'good', info: 'neutral', warn: 'warning', bad: 'critical', unknown: 'neutral' }
const ICON: Record<AuditStatus, IconName> = { ok: 'check', info: 'info', warn: 'warning', bad: 'warning', unknown: 'info' }
/** What needs attention first. */
const ORDER: AuditStatus[] = ['bad', 'warn', 'info', 'unknown', 'ok']

export function AuditCard() {
  const t = useT()
  const a = t.audit
  const now = useNow(30_000)
  const toast = useApp((state) => state.toast)
  const [result, setResult] = useState<AuditResult | null>(null)
  const [running, setRunning] = useState(false)

  useEffect(() => {
    void window.api.audit.last().then(setResult)
  }, [])

  const run = async () => {
    setRunning(true)
    try {
      setResult(await window.api.audit.run())
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), true)
    } finally {
      setRunning(false)
    }
  }

  const text = (check: AuditCheck): { title: string; body: string } => {
    const outcomes = a.check[check.id] as Record<string, { title: string; body: string }>
    const found = outcomes[check.code]
    return found ? { title: fmt(found.title, check.params), body: fmt(found.body, check.params) } : { title: check.id, body: '' }
  }
  const checks = result ? [...result.checks].sort((x, y) => ORDER.indexOf(x.status) - ORDER.indexOf(y.status)) : []

  return (
    <Card
      title={a.title}
      pad={checks.length === 0}
      action={
        <button className="btn" disabled={running} onClick={() => void run()}>
          {running ? <i className="spinner" /> : <Icon name="shield" size={14} />}
          {running ? a.running : result ? a.again : a.run}
        </button>
      }
    >
      {checks.length === 0 ? (
        <p className="hint">
          {a.hint} {a.never}
        </p>
      ) : (
        <>
          <p className="hint card-hint">
            {a.hint} {fmt(a.lastRun, { when: relativeTime(t, result!.t, now) })}
          </p>
          <ul className="audit">
            {checks.map((check) => {
              const { title, body } = text(check)
              return (
                <li key={check.id}>
                  <span className={`finding-icon ${TONE[check.status]}`}>
                    <Icon name={ICON[check.status]} size={16} />
                  </span>
                  <div className="audit-text">
                    <div className="audit-head">
                      <strong>{title}</strong>
                      <Status tone={TONE[check.status]}>{a.status[check.status]}</Status>
                    </div>
                    {body && <p className="muted selectable">{body}</p>}
                    {check.details.length > 0 && (
                      <ul className="audit-details mono selectable">
                        {check.details.map((line) => (
                          <li key={line}>{line}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        </>
      )}
    </Card>
  )
}
