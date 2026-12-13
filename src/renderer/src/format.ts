import { fmt, type Dictionary } from '@shared/i18n'
import type { Quality } from '@shared/signal'
import type { AlertEvent, NotificationSettings, SecurityLevel, Severity, WifiNetwork } from '@shared/types'

export type Tone = 'good' | 'warning' | 'serious' | 'critical' | 'neutral'

export function qualityTone(quality: Quality): Tone {
  if (quality === 'excellent' || quality === 'good') return 'good'
  if (quality === 'fair') return 'warning'
  return quality === 'weak' ? 'serious' : 'critical'
}

export function securityTone(level: SecurityLevel): Tone {
  if (level === 'strong' || level === 'good') return 'good'
  if (level === 'fair') return 'warning'
  return level === 'weak' ? 'serious' : 'critical'
}

export function severityTone(severity: Severity): Tone {
  if (severity === 'high') return 'critical'
  if (severity === 'medium') return 'serious'
  return severity === 'low' ? 'warning' : 'neutral'
}

/** Display name: the SSID, or why there is none. */
export function networkName(network: Pick<WifiNetwork, 'ssid' | 'identified'>, t: Dictionary): string {
  return network.ssid ?? (network.identified ? t.common.hiddenNetwork : t.common.unnamedNetwork)
}

export function formatRate(mbps: number): string {
  if (mbps >= 1000) return `${(mbps / 1000).toFixed(1)} Gbps`
  return `${mbps >= 100 ? Math.round(mbps) : mbps.toFixed(1)} Mbps`
}

export function formatClock(timestamp: number, locale: string, seconds = false): string {
  // 24-hour clock: compact enough for chart axes in every language.
  return new Date(timestamp).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', second: seconds ? '2-digit' : undefined, hourCycle: 'h23' })
}

export function formatDateTime(timestamp: number, locale: string): string {
  return new Date(timestamp).toLocaleString(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`
}

export function formatDuration(t: Dictionary, seconds: number): string {
  if (seconds < 60) return fmt(t.settings.seconds, { n: seconds })
  if (seconds === 60) return t.settings.minute
  return seconds < 3600 ? fmt(t.settings.minutes, { n: Math.round(seconds / 60) }) : fmt(t.settings.hours, { n: Math.round(seconds / 3600) })
}

/** Fills a finding or alert template, naming hidden networks instead of leaving a blank. */
export function fmtNetwork(template: string, params: Record<string, string | number>, t: Dictionary): string {
  const patched = { ...params }
  for (const key of ['ssid', 'from', 'to', 'original', 'names']) {
    if (patched[key] === '') patched[key] = t.common.hiddenNetwork
  }
  return fmt(template, patched)
}

/** One line saying what an alert is about. */
export function alertText(alert: AlertEvent, t: Dictionary): string {
  if (alert.kind === 'threat' && alert.finding) return fmtNetwork(t.security.finding[alert.finding.kind].title, alert.finding.params, t)
  if (alert.kind === 'new-network' && Number(alert.params.count) > 1) return fmt(t.alerts['new-network-many'], alert.params)
  if (alert.kind === 'new-device' && Number(alert.params.count) > 1) return fmt(t.alerts['new-device-many'], alert.params)
  return fmtNetwork(t.alerts[alert.kind], alert.params, t)
}

/**
 * Whether an alert is also shown inside the window when it arrives. macOS may keep the
 * app's notifications back (not allowed, Focus, an unsigned build), and a warning that
 * only exists there is not seen. The same kinds as the notifications the user chose.
 */
export function alertShownInWindow(alert: AlertEvent, notifications: NotificationSettings): boolean {
  if (!notifications.enabled) return false
  switch (alert.kind) {
    case 'threat':
      return notifications.threats
    case 'signal-low':
      return notifications.signalDrop
    case 'ssid-changed':
      return notifications.ssidChange
    case 'report-failed':
      return true
    default:
      // New networks, recoveries and finished reports are in the activity list; they do not interrupt.
      return false
  }
}
