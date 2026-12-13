import type { ReactNode } from 'react'
import { DEVICE_WATCH_OPTIONS, RETAIN_OPTIONS, SCAN_INTERVALS } from '@shared/defaults'
import { fmt } from '@shared/i18n'
import type { Accent, NotificationSettings } from '@shared/types'
import { Icon } from '../components/Icon'
import { Page } from '../components/Page'
import { Card, Segmented, Select, Status, Switch } from '../components/ui'
import { formatDuration } from '../format'
import { useT } from '../hooks'
import { useApp } from '../store'

const ACCENTS: { value: Accent; color: string }[] = [
  { value: 'blue', color: '#0a84ff' },
  { value: 'purple', color: '#a550d6' },
  { value: 'pink', color: '#e8457f' },
  { value: 'orange', color: '#e07a12' },
  { value: 'green', color: '#28a745' },
  { value: 'graphite', color: '#7c7c82' },
]

function Row({ label, hint, sub = false, children }: { label: string; hint?: string; sub?: boolean; children: ReactNode }) {
  return (
    <div className={`row ${sub ? 'sub' : ''}`}>
      <div className="row-label">
        {label}
        {hint && <small>{hint}</small>}
      </div>
      <div className="row-control">{children}</div>
    </div>
  )
}

export function SettingsPage() {
  const t = useT()
  const s = t.settings
  const settings = useApp((state) => state.settings)
  const info = useApp((state) => state.info)
  const identified = useApp((state) => state.scan.identified)
  const update = useApp((state) => state.updateSettings)
  const toast = useApp((state) => state.toast)

  const notify = (patch: Partial<NotificationSettings>) => void update({ notifications: patch })
  const n = settings.notifications

  const clearData = async () => {
    if (!window.confirm(s.clearConfirm)) return
    await window.api.app.clearData()
    await useApp.getState().refreshInfo()
    toast(s.cleared)
  }

  return (
    <Page title={s.title} subtitle={s.subtitle}>
      <div className="card-columns">
        <div className="stack">
          <Card title={s.general} pad={false}>
            <div className="rows">
              <Row label={s.language}>
                <Select
                  label={s.language}
                  value={settings.language}
                  onChange={(language) => void update({ language })}
                  options={[
                    { value: 'system', label: s.languageSystem },
                    { value: 'en', label: 'English' },
                    { value: 'ko', label: '한국어' },
                  ]}
                />
              </Row>
              <Row label={s.theme}>
                <Segmented
                  label={s.theme}
                  value={settings.theme}
                  onChange={(theme) => void update({ theme })}
                  options={[
                    { value: 'system', label: s.themeSystem },
                    { value: 'light', label: s.themeLight },
                    { value: 'dark', label: s.themeDark },
                  ]}
                />
              </Row>
              <Row label={s.accent}>
                <div className="swatches" role="radiogroup" aria-label={s.accent}>
                  {ACCENTS.map((accent) => (
                    <button
                      key={accent.value}
                      role="radio"
                      aria-checked={settings.accent === accent.value}
                      aria-label={s.accents[accent.value]}
                      title={s.accents[accent.value]}
                      className={settings.accent === accent.value ? 'on' : ''}
                      style={{ background: accent.color }}
                      onClick={() => void update({ accent: accent.value })}
                    />
                  ))}
                </div>
              </Row>
              <Row label={s.density}>
                <Segmented
                  label={s.density}
                  value={settings.density}
                  onChange={(density) => void update({ density })}
                  options={[
                    { value: 'comfortable', label: s.densityComfortable },
                    { value: 'compact', label: s.densityCompact },
                  ]}
                />
              </Row>
              <Row label={s.tray} hint={s.trayHint}>
                <Switch checked={settings.showTray} onChange={(showTray) => void update({ showTray })} label={s.tray} />
              </Row>
              {info?.widgetAvailable && (
                <Row label={s.widget} hint={s.widgetHint}>
                  <Switch checked={settings.widget} onChange={(widget) => void update({ widget })} label={s.widget} />
                </Row>
              )}
            </div>
          </Card>

          <Card title={s.scanning} pad={false}>
            <div className="rows">
              <Row label={s.interval} hint={s.intervalHint}>
                <Select
                  label={s.interval}
                  value={settings.scanIntervalSec}
                  onChange={(scanIntervalSec) => void update({ scanIntervalSec })}
                  options={SCAN_INTERVALS.map((value) => ({ value, label: formatDuration(t, value) }))}
                />
              </Row>
              <Row label={s.retain} hint={s.retainHint}>
                <Select
                  label={s.retain}
                  value={settings.retainLostSec}
                  onChange={(retainLostSec) => void update({ retainLostSec })}
                  options={RETAIN_OPTIONS.map((value) => ({ value, label: formatDuration(t, value) }))}
                />
              </Row>
              <Row label={s.background} hint={s.backgroundHint}>
                <Select
                  label={s.background}
                  value={settings.backgroundMode}
                  onChange={(backgroundMode) => void update({ backgroundMode })}
                  options={[
                    { value: 'pause', label: s.backgroundPause },
                    { value: 'slow', label: s.backgroundSlow },
                    { value: 'normal', label: s.backgroundNormal },
                  ]}
                />
              </Row>
              <Row label={s.battery}>
                <Switch checked={settings.slowOnBattery} onChange={(slowOnBattery) => void update({ slowOnBattery })} label={s.battery} />
              </Row>
            </div>
          </Card>
        </div>

        <div className="stack">
          <Card
            title={s.notifications}
            pad={false}
            action={
              <>
                <button
                  className="btn ghost"
                  onClick={() => void window.api.alerts.test().then((shown) => toast(shown ? s.testNotificationSent : s.testNotificationUnsupported, !shown))}
                >
                  {s.testNotification}
                </button>
                <button className="btn ghost" onClick={() => void window.api.app.openSystemPane('notifications')}>
                  {s.openNotificationSettings}
                </button>
              </>
            }
          >
            <div className="rows">
              <Row label={s.notifyEnable}>
                <Switch checked={n.enabled} onChange={(enabled) => notify({ enabled })} label={s.notifyEnable} />
              </Row>
              {n.enabled && (
                <>
                  <Row label={s.notifySignal} sub>
                    {n.signalDrop && (
                      <Select
                        label={s.notifyThreshold}
                        value={n.signalThreshold}
                        onChange={(signalThreshold) => notify({ signalThreshold })}
                        options={[-65, -70, -75, -80, -85].map((value) => ({ value, label: `${s.notifyThreshold} ${value} dBm` }))}
                      />
                    )}
                    <Switch checked={n.signalDrop} onChange={(signalDrop) => notify({ signalDrop })} label={s.notifySignal} />
                  </Row>
                  <Row label={s.notifyNew} sub>
                    <Switch checked={n.newNetwork} onChange={(newNetwork) => notify({ newNetwork })} label={s.notifyNew} />
                  </Row>
                  <Row label={s.notifyDevices} sub>
                    {n.newDevice && (
                      <span title={s.deviceWatchHint}>
                        <Select
                          label={s.deviceWatch}
                          value={settings.deviceWatchMin}
                          onChange={(deviceWatchMin) => void update({ deviceWatchMin })}
                          options={DEVICE_WATCH_OPTIONS.map((value) => ({ value, label: value === 0 ? s.deviceWatchOff : fmt(s.deviceWatchEvery, { n: value }) }))}
                        />
                      </span>
                    )}
                    <Switch checked={n.newDevice} onChange={(newDevice) => notify({ newDevice })} label={s.notifyDevices} />
                  </Row>
                  <Row label={s.notifySsid} sub>
                    <Switch checked={n.ssidChange} onChange={(ssidChange) => notify({ ssidChange })} label={s.notifySsid} />
                  </Row>
                  <Row label={s.notifyThreats} sub>
                    <Switch checked={n.threats} onChange={(threats) => notify({ threats })} label={s.notifyThreats} />
                  </Row>
                </>
              )}
            </div>
          </Card>

          <Card title={s.favorites} pad={false}>
            {settings.favorites.length === 0 ? (
              <p className="muted" style={{ padding: '4px 18px 16px' }}>
                {s.favoritesEmpty}
              </p>
            ) : (
              <div className="rows">
                {settings.favorites.map((favorite) => (
                  <div className="row" key={favorite.key}>
                    <div className="row-label">
                      <span className="name-cell">
                        <Icon name="star" size={14} filled />
                        <span className="selectable">{favorite.ssid ?? favorite.bssid ?? t.common.hiddenNetwork}</span>
                      </span>
                    </div>
                    <div className="row-control">
                      <button className="btn ghost" onClick={() => void update({ favorites: settings.favorites.filter((f) => f.key !== favorite.key) })}>
                        {t.common.remove}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>

        <div className="stack">
          <Card title={s.privacy} hint={s.privacyNote} pad={false}>
            <div className="rows">
              <Row label={s.locationStatus}>
                <Status tone={identified ? 'good' : 'warning'}>{identified ? s.locationGranted : s.locationMissing}</Status>
                {!identified && (
                  <button className="btn" onClick={() => void window.api.scan.authorize()}>
                    {t.permission.allow}
                  </button>
                )}
              </Row>
              <Row label={s.encryption}>
                <Status tone={info?.encryptionAvailable ? 'good' : 'warning'}>{info?.encryptionAvailable ? s.encrypted : s.notEncrypted}</Status>
              </Row>
              <Row label={s.dataFolder} hint={info?.dataPath}>
                <button className="btn danger" onClick={() => void clearData()}>
                  {s.clearData}
                </button>
              </Row>
            </div>
          </Card>

          <Card title={s.about}>
            <div className="about">
              <strong>AirScanner</strong>
              <span className="muted">{info ? fmt(s.version, { version: info.version }) : ''}</span>
              <span className="faint">{info ? fmt(s.runtime, { electron: info.electron, macos: info.macos, arch: info.arch }) : ''}</span>
            </div>
          </Card>
        </div>
      </div>
    </Page>
  )
}
