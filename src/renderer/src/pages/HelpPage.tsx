import { fmt } from '@shared/i18n'
import { Icon } from '../components/Icon'
import { Page } from '../components/Page'
import { Card, Disclosure } from '../components/ui'
import { useT } from '../hooks'
import { useApp } from '../store'

export function HelpPage() {
  const t = useT()
  const h = t.help
  const info = useApp((state) => state.info)
  const settings = useApp((state) => state.settings)
  const scan = useApp((state) => state.scan)
  const toast = useApp((state) => state.toast)

  // Versions and settings only: nothing that identifies a network or device.
  const diagnosticLines = [
    `AirScanner ${info?.version ?? '?'} · Electron ${info?.electron ?? '?'} · macOS ${info?.macos ?? '?'} · ${info?.arch ?? '?'}`,
    `Language: ${settings.language} · Theme: ${settings.theme}`,
    `Scanner: ${scan.helper} · Location: ${scan.authorization}`,
    `Interval: ${scan.effectiveIntervalSec}s · Paused: ${scan.paused ?? 'no'}`,
    `Networks: ${scan.networks.length} · Last scan: ${scan.lastScanDurationMs ?? '?'} ms · Error: ${scan.error?.code ?? 'none'}`,
    `Encryption: ${info?.encryptionAvailable ? 'on' : 'off'}`,
  ]
  const diagnostics = diagnosticLines.join('\n')

  const copy = async () => {
    await navigator.clipboard.writeText(diagnostics)
    toast(t.common.copied)
  }

  return (
    <Page title={h.title} subtitle={h.subtitle}>
      <div className="card-columns">
        <div className="stack">
          <Card title={h.start}>
            <ol className="steps">
              {h.startSteps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
          </Card>

          <Card title={h.faq}>
            {/* The widget only exists in the installed app, on macOS 14 or later. */}
            {(info?.widgetAvailable ? [...h.faqs, h.widgetFaq] : h.faqs).map((item) => (
              <Disclosure key={item.q} title={item.q}>
                <p>{item.a}</p>
              </Disclosure>
            ))}
          </Card>
        </div>

        <div className="stack">
          <Card title={h.glossary}>
            <dl className="glossary selectable">
              {h.terms.map((item) => (
                <span key={item.term} style={{ display: 'contents' }}>
                  <dt>{item.term}</dt>
                  <dd>{item.def}</dd>
                </span>
              ))}
            </dl>
          </Card>
        </div>

        <div className="stack">
          <Card title={h.support}>
            <p className="muted">{h.supportBody}</p>
            <pre className="diagnostics selectable">
              {diagnosticLines.map((line) => (
                <span key={line}>{line}</span>
              ))}
            </pre>
            <div className="button-row">
              {info?.supportAvailable && (
                <button className="btn primary" onClick={() => void window.api.app.sendFeedback(diagnostics)}>
                  <Icon name="mail" size={14} />
                  {h.sendFeedback}
                </button>
              )}
              <button className="btn" onClick={() => void copy()}>
                {h.copyDiagnostics}
              </button>
            </div>
          </Card>

          <Card title={h.privacy}>
            <p className="muted">{h.privacyIntro}</p>
            <ul className="plain-list muted">
              {h.privacyItems.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
            {info?.privacyPolicyAvailable && (
              <div className="button-row">
                <button className="btn" onClick={() => void window.api.app.openPrivacyPolicy()}>
                  {h.privacyPolicy}
                </button>
              </div>
            )}
          </Card>

          <Card title={h.updates}>
            <p className="muted">{fmt(h.updatesBody, { version: info?.version ?? '' })}</p>
          </Card>
        </div>
      </div>
    </Page>
  )
}
