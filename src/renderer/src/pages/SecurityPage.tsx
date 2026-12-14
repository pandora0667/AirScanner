import { useMemo, useState } from 'react'
import { fmt, relativeTime } from '@shared/i18n'
import type { SecurityFinding, WifiNetwork } from '@shared/types'
import { Icon, type IconName } from '../components/Icon'
import { Page } from '../components/Page'
import { AuditCard } from '../components/AuditCard'
import { Badge, Card, Empty, Status } from '../components/ui'
import { alertText, fmtNetwork, networkName, securityTone, severityTone } from '../format'
import { useNow, useT } from '../hooks'
import { useApp } from '../store'

const SEVERITY_ICON: Record<SecurityFinding['severity'], IconName> = { high: 'warning', medium: 'warning', low: 'info', info: 'info' }
const COLLAPSED = 6

function Finding({ finding, networks }: { finding: SecurityFinding; networks: Map<string, WifiNetwork> }) {
  const t = useT()
  const [open, setOpen] = useState(finding.severity === 'high')
  const text = t.security.finding[finding.kind]
  const affected = finding.networkIds.map((id) => networks.get(id)).filter((n): n is WifiNetwork => n !== undefined)
  const tone = severityTone(finding.severity)

  return (
    <div className={`finding ${open ? 'open' : ''}`}>
      <button className="finding-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className={`finding-icon ${tone}`}>
          <Icon name={SEVERITY_ICON[finding.severity]} size={16} />
        </span>
        <span className="finding-title">{fmtNetwork(text.title, finding.params, t)}</span>
        {finding.involvesConnected && <Badge tone="accent">{t.common.connected}</Badge>}
        <Badge tone={tone}>{t.security.severity[finding.severity]}</Badge>
        <Icon name="chevron" size={14} />
      </button>
      {open && (
        <div className="finding-body selectable">
          <p>{fmtNetwork(text.body, finding.params, t)}</p>
          <p>
            <strong>{t.security.whatToDo}: </strong>
            {fmtNetwork(text.action, finding.params, t)}
          </p>
          {finding.kind === 'unfamiliar-ap' && (
            <div className="button-row">
              <button className="btn" onClick={() => void window.api.scan.trustAccessPoint(String(finding.params.bssid))}>
                {t.security.confirmOwn}
              </button>
            </div>
          )}
          {affected.length > 0 && (
            <>
              <h4>{t.security.affected}</h4>
              <ul className="affected">
                {affected.map((network) => (
                  <li key={network.id}>
                    <span className="mono">{network.bssid}</span>
                    <span>
                      {t.detail.channel} {network.channel.number} · {network.rssi} dBm · {network.security.label}
                      {network.vendor && ` · ${network.vendor}`}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  )
}


export function SecurityPage() {
  const t = useT()
  const s = t.security
  const now = useNow(10_000)
  const scan = useApp((state) => state.scan)
  const alerts = useApp((state) => state.alerts)
  const [showAll, setShowAll] = useState(false)

  const networks = useMemo(() => new Map(scan.networks.map((n) => [n.id, n])), [scan.networks])
  const connected = scan.networks.find((n) => n.connected)
  const urgent = scan.findings.filter((f) => f.severity === 'high' || f.severity === 'medium')
  const authorized = scan.identified
  const shown = showAll ? scan.findings : scan.findings.slice(0, COLLAPSED)

  const summary =
    urgent.length > 0
      ? { tone: 'critical', icon: 'warning' as const, title: urgent.length === 1 ? s.summaryIssuesOne : fmt(s.summaryIssues, { n: urgent.length }), body: '' }
      : scan.findings.length > 0
        ? { tone: 'good', icon: 'shield' as const, title: s.summaryNotes, body: fmt(s.summaryNotesBody, { n: scan.findings.length }) }
        : { tone: 'good', icon: 'shield' as const, title: s.summaryClear, body: s.summaryClearBody }

  const level = connected?.security.level
  const connectionNote = !level ? '' : level === 'good' || level === 'strong' ? s.connectionGood : level === 'fair' ? s.connectionFair : s.connectionBad

  return (
    <Page title={s.title} subtitle={s.subtitle}>
      <div className="card-columns">
        <div className="stack">
          {authorized ? (
            <div className={`summary ${summary.tone}`}>
              <Icon name={summary.icon} size={28} />
              <div>
                <h2>{summary.title}</h2>
                {summary.body && <p className="muted">{summary.body}</p>}
              </div>
            </div>
          ) : (
            <div className="summary">
              <Icon name="lock" size={28} />
              <div>
                <p className="muted">{s.needsLocation}</p>
              </div>
            </div>
          )}

          <Card title={s.yourConnection}>
            {connected ? (
              <>
                <div className="connection-security">
                  <strong className="clip">{networkName(connected, t)}</strong>
                  <Status tone={securityTone(connected.security.level)}>
                    {connected.security.label} · {t.securityLevel[connected.security.level]}
                  </Status>
                </div>
                <p className="muted" style={{ marginTop: 6 }}>{connectionNote}</p>
                <dl className="kv" style={{ marginTop: 10 }}>
                  <dt>{t.detail.ciphers}</dt>
                  <dd>{connected.security.ciphers.join(', ') || t.common.notAvailable}</dd>
                  <dt>{t.detail.pmf}</dt>
                  <dd>
                    {connected.security.pmf === 'required'
                      ? t.detail.pmfRequired
                      : connected.security.pmf === 'capable'
                        ? t.detail.pmfCapable
                        : connected.security.pmf === 'none'
                          ? t.detail.pmfNone
                          : t.common.notAvailable}
                  </dd>
                  <dt>{t.detail.wps}</dt>
                  <dd>{connected.security.wps ? t.common.on : t.common.off}</dd>
                </dl>
              </>
            ) : (
              <p className="muted">{s.notConnected}</p>
            )}
          </Card>

          <AuditCard />
        </div>

        {(authorized || scan.findings.length > 0) && (
          <div className="stack">
            <Card title={`${s.findings}${scan.findings.length > 0 ? ` · ${scan.findings.length}` : ''}`} pad={false}>
              {scan.findings.length === 0 ? (
                <Empty icon="shield">
                  <p>{s.noFindings}</p>
                </Empty>
              ) : (
                <div className="findings">
                  {shown.map((finding) => (
                    <Finding key={finding.id} finding={finding} networks={networks} />
                  ))}
                  {scan.findings.length > COLLAPSED && (
                    <button className="btn ghost show-more" onClick={() => setShowAll(!showAll)}>
                      {showAll ? s.showLess : fmt(s.showAll, { n: scan.findings.length })}
                    </button>
                  )}
                </div>
              )}
            </Card>
          </div>
        )}

        <div className="stack">
          <Card
            title={s.activity}
            pad={false}
            action={
              alerts.length > 0 ? (
                <button
                  className="btn ghost"
                  onClick={() => {
                    void window.api.alerts.clear()
                    useApp.setState({ alerts: [] })
                  }}
                >
                  {s.clearActivity}
                </button>
              ) : undefined
            }
          >
            {alerts.length === 0 ? (
              <Empty icon="bell">
                <p>{s.activityEmpty}</p>
              </Empty>
            ) : (
              <ul className="activity">
                {alerts.slice(0, 50).map((alert) => (
                  <li key={alert.id}>
                    <i className={`dot ${severityTone(alert.severity) === 'neutral' ? '' : severityTone(alert.severity)}`} />
                    <span className="activity-text selectable">{alertText(alert, t)}</span>
                    <span className="faint num">{relativeTime(t, alert.t, now)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </Page>
  )
}
