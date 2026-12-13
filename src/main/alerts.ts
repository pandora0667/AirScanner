// Activity log plus the macOS notifications raised from it.

import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { Notification } from 'electron'
import { fmt } from '@shared/i18n'
import type { AlertEvent, AlertKind, Page, SecurityFinding, Severity } from '@shared/types'
import type { SettingsService } from './settings'
import { Store } from './store'

const MAX_ALERTS = 200

export class AlertCenter extends EventEmitter<{ alert: [AlertEvent]; open: [Page] }> {
  private readonly store = new Store<AlertEvent[]>('alerts', () => [])

  constructor(private readonly settings: SettingsService) {
    super()
  }

  list(): AlertEvent[] {
    return this.store.get()
  }

  clear(): void {
    this.store.set([])
  }

  add(kind: AlertKind, severity: Severity, params: Record<string, string | number>, finding?: SecurityFinding): void {
    const alert: AlertEvent = { id: randomUUID(), t: Date.now(), kind, severity, params, finding }
    this.store.update((alerts) => [alert, ...alerts].slice(0, MAX_ALERTS))
    this.emit('alert', alert)
    this.notify(alert)
  }

  /**
   * Shows a notification that only says notifications work, whatever the settings: it is
   * how the user finds out whether macOS lets AirScanner's notifications through.
   */
  test(): boolean {
    if (!Notification.isSupported()) return false
    const t = this.settings.t
    const notification = new Notification({ title: t.notify.testTitle, body: t.notify.testBody, silent: true })
    notification.on('click', () => this.emit('open', 'settings'))
    notification.show()
    return true
  }

  private notify(alert: AlertEvent): void {
    const { notifications } = this.settings.get()
    if (!notifications.enabled || !Notification.isSupported()) return
    const t = this.settings.t
    const hidden = (name: string | number) => (name === '' ? t.common.hiddenNetwork : name)

    let content: { title: string; body: string; page: Page } | null = null
    switch (alert.kind) {
      case 'signal-low':
        if (notifications.signalDrop) {
          content = {
            title: t.notify.signalLowTitle,
            body: fmt(t.notify.signalLowBody, { ...alert.params, ssid: hidden(alert.params.ssid) }),
            page: 'signal',
          }
        }
        break
      case 'new-network':
        if (notifications.newNetwork) {
          const count = Number(alert.params.count)
          content = {
            title: count > 1 ? fmt(t.notify.newNetworksTitle, { count }) : t.notify.newNetworkTitle,
            body: String(alert.params.names) || t.common.hiddenNetwork,
            page: 'networks',
          }
        }
        break
      case 'new-device':
        if (notifications.newDevice) {
          const count = Number(alert.params.count)
          content = { title: count > 1 ? fmt(t.notify.newDevicesTitle, { count }) : t.notify.newDeviceTitle, body: String(alert.params.names), page: 'devices' }
        }
        break
      case 'ssid-changed':
        if (notifications.ssidChange) {
          content = { title: t.notify.ssidChangedTitle, body: fmt(t.notify.ssidChangedBody, alert.params), page: 'networks' }
        }
        break
      case 'threat':
        if (notifications.threats && alert.finding) {
          const text = t.security.finding[alert.finding.kind]
          const params = { ...alert.finding.params, ssid: hidden(alert.finding.params.ssid ?? '') }
          content = { title: t.notify.threatTitle, body: fmt(text.title, params), page: 'security' }
        }
        break
      case 'report-generated':
        content = { title: t.notify.reportTitle, body: fmt(t.notify.reportBody, alert.params), page: 'reports' }
        break
      case 'report-failed':
        content = { title: t.notify.reportFailedTitle, body: String(alert.params.error), page: 'reports' }
        break
      case 'signal-recovered':
        break // Logged only: good news does not need to interrupt.
    }
    if (!content) return

    const { page } = content
    const notification = new Notification({ title: content.title, body: content.body, silent: alert.severity !== 'high' })
    notification.on('click', () => this.emit('open', page))
    notification.show()
  }
}
