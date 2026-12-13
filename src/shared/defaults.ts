// Default settings and the logic that keeps stored settings valid across versions.

import type { DeepPartial, NetworkColumn, Settings } from './types'

export const ALL_COLUMNS: NetworkColumn[] = [
  'signal',
  'snr',
  'channel',
  'band',
  'width',
  'security',
  'generation',
  'maxRate',
  'utilization',
  'vendor',
  'bssid',
  'lastSeen',
]

export const SCAN_INTERVALS = [10, 15, 30, 60, 120, 300]
export const RETAIN_OPTIONS = [120, 300, 900, 3600]
/** How often the app may look for the devices on the network by itself, in minutes; 0 is never. */
export const DEVICE_WATCH_OPTIONS = [0, 15, 30, 60]

export const DEFAULT_SETTINGS: Settings = {
  language: 'system',
  theme: 'system',
  accent: 'blue',
  density: 'comfortable',
  columns: ['signal', 'channel', 'band', 'width', 'security', 'generation', 'maxRate', 'utilization', 'vendor', 'lastSeen'],
  scanIntervalSec: 15,
  retainLostSec: 120,
  backgroundMode: 'slow',
  slowOnBattery: true,
  showTray: true,
  widget: true,
  deviceWatchMin: 0,
  notifications: {
    enabled: true,
    signalDrop: true,
    signalThreshold: -75,
    newNetwork: true,
    newDevice: true,
    ssidChange: true,
    threats: true,
  },
  favorites: [],
  report: {
    enabled: false,
    frequency: 'daily',
    time: '09:00',
    weekday: 1,
    formats: ['pdf'],
    folder: null,
    email: { enabled: false, to: '', from: '', host: '', port: 587, secure: false, user: '' },
    lastRunAt: null,
  },
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Deep-merges `patch` over `base`. Keys absent from `base` are dropped and values of the
 * wrong type are ignored, so stale or corrupted stored settings can never break the app.
 */
export function mergeSettings<T>(base: T, patch: DeepPartial<T> | unknown): T {
  if (!isPlainObject(base) || !isPlainObject(patch)) return base
  const result: Record<string, unknown> = { ...base }
  for (const key of Object.keys(base)) {
    const current = (base as Record<string, unknown>)[key]
    const next = patch[key]
    if (next === undefined) continue
    if (isPlainObject(current)) result[key] = mergeSettings(current, next)
    else if (Array.isArray(current)) result[key] = Array.isArray(next) ? next : current
    else if (current === null || next === null || typeof current === typeof next) result[key] = next
  }
  return result as T
}

function oneOf<T>(value: T, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value) ? value : fallback
}

/** Clamps enumerated and numeric settings to supported values. */
export function sanitizeSettings(settings: Settings): Settings {
  const d = DEFAULT_SETTINGS
  const columns = settings.columns.filter((c) => ALL_COLUMNS.includes(c))
  return {
    ...settings,
    language: oneOf(settings.language, ['system', 'en', 'ko'] as const, d.language),
    theme: oneOf(settings.theme, ['system', 'light', 'dark'] as const, d.theme),
    accent: oneOf(settings.accent, ['blue', 'purple', 'pink', 'orange', 'green', 'graphite'] as const, d.accent),
    density: oneOf(settings.density, ['comfortable', 'compact'] as const, d.density),
    columns: ALL_COLUMNS.filter((c) => columns.includes(c)),
    scanIntervalSec: oneOf(settings.scanIntervalSec, SCAN_INTERVALS, d.scanIntervalSec),
    retainLostSec: oneOf(settings.retainLostSec, RETAIN_OPTIONS, d.retainLostSec),
    backgroundMode: oneOf(settings.backgroundMode, ['pause', 'slow', 'normal'] as const, d.backgroundMode),
    deviceWatchMin: oneOf(settings.deviceWatchMin, DEVICE_WATCH_OPTIONS, d.deviceWatchMin),
    notifications: {
      ...settings.notifications,
      signalThreshold: Math.min(-50, Math.max(-90, Math.round(settings.notifications.signalThreshold))),
    },
    favorites: settings.favorites.filter((f) => f && typeof f.key === 'string'),
    report: {
      ...settings.report,
      frequency: oneOf(settings.report.frequency, ['hourly', 'daily', 'weekly'] as const, d.report.frequency),
      time: /^([01]\d|2[0-3]):[0-5]\d$/.test(settings.report.time) ? settings.report.time : d.report.time,
      weekday: Math.min(6, Math.max(0, Math.round(settings.report.weekday))),
      formats: (['pdf', 'csv', 'json'] as const).filter((f) => settings.report.formats.includes(f)),
      email: { ...settings.report.email, port: Math.min(65535, Math.max(1, Math.round(settings.report.email.port))) },
    },
  }
}

export function favoriteKey(network: { ssid: string | null; bssid: string | null; id: string }): string {
  return network.ssid ? `ssid:${network.ssid}` : `bssid:${network.bssid ?? network.id}`
}
