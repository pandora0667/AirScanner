// IPC handlers: the main-process side of `AirScannerApi` (src/shared/api.ts).

import { writeFile } from 'node:fs/promises'
import { readFileSync, statSync } from 'node:fs'
import { extname } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { IPC } from '@shared/api'
import { renderDevicesCsv } from '@shared/csv'
import { localeTag } from '@shared/i18n'
import { isPngDataUrl, renderSurveyHtml, surveyFileName } from '@shared/survey-report'
import type { AppInfo, DeepPartial, ReportFormat, Settings, Survey, SystemPane } from '@shared/types'
import type { AlertCenter } from './alerts'
import { MAX_FLOOR_PLAN_BYTES, MAX_SURVEY_PICTURE_BYTES, PRIVACY_POLICY_URL, SUPPORT_EMAIL } from './config'
import type { DeviceScanner } from './devices'
import { defaultRoute, getConnectionDetails, getPublicIp, getRouterInfo } from './netinfo'
import type { NetworkAudit } from './audit'
import type { Diagnostics } from './diagnostics'
import { type QualityTester, testRoute } from './quality'
import type { ReportService } from './reports'
import { renderPdf } from './reports'
import type { ScanService } from './scanner'
import type { SettingsService } from './settings'
import { dataPath, encryptionAvailable, resetAllStores, Store } from './store'
import type { WidgetFeed } from './widget'

export interface Services {
  scanner: ScanService
  settings: SettingsService
  alerts: AlertCenter
  devices: DeviceScanner
  quality: QualityTester
  diagnostics: Diagnostics
  audit: NetworkAudit
  reports: ReportService
  widget: WidgetFeed
  window: () => BrowserWindow | null
}

const PANES: Record<SystemPane, string> = {
  location: 'x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices',
  localNetwork: 'x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork',
  network: 'x-apple.systempreferences:com.apple.Network-Settings.extension',
  wifi: 'x-apple.systempreferences:com.apple.wifi-settings-extension',
  notifications: 'x-apple.systempreferences:com.apple.Notifications-Settings.extension',
}

const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
}

const REPORT_FILTERS: Record<ReportFormat, Electron.FileFilter> = {
  pdf: { name: 'PDF', extensions: ['pdf'] },
  csv: { name: 'CSV', extensions: ['csv'] },
  json: { name: 'JSON', extensions: ['json'] },
}

function isSurvey(value: unknown): value is Survey {
  const survey = value as Survey
  return (
    typeof survey === 'object' &&
    survey !== null &&
    typeof survey.id === 'string' &&
    typeof survey.name === 'string' &&
    Array.isArray(survey.points) &&
    (survey.floorPlan === null || (typeof survey.floorPlan === 'string' && survey.floorPlan.startsWith('data:image/')))
  )
}

export async function exportReport(services: Services, format: ReportFormat): Promise<string | null> {
  const window = services.window()
  const options: Electron.SaveDialogOptions = {
    defaultPath: services.reports.suggestedName(format),
    filters: [REPORT_FILTERS[format]],
  }
  const { canceled, filePath } = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options)
  if (canceled || !filePath) return null
  await services.reports.exportTo(filePath, format)
  return filePath
}

export function registerIpc(services: Services): void {
  const { scanner, settings, alerts, devices, quality, diagnostics, audit, reports, widget } = services
  const surveys = new Store<Survey[]>('surveys', () => [])

  const send = (channel: string, payload: unknown) => {
    const window = services.window()
    if (window && !window.isDestroyed()) window.webContents.send(channel, payload)
  }

  scanner.on('state', (state) => send(IPC.scanState, state))
  scanner.on('link-sample', (sample) => send(IPC.scanLinkSample, sample))
  settings.on('changed', (next) => send(IPC.settingsChanged, next))
  alerts.on('alert', (alert) => send(IPC.alertsNew, alert))
  devices.on('progress', (progress) => send(IPC.devicesProgress, progress))
  quality.on('progress', (progress) => send(IPC.qualityProgress, progress))
  diagnostics.on('monitor', (update) => send(IPC.diagnosticsMonitorUpdate, update))

  ipcMain.handle(IPC.scanGetState, () => scanner.getState())
  ipcMain.handle(IPC.scanGetHistory, () => scanner.getHistory())
  ipcMain.handle(IPC.scanSetTracked, (_event, tracked: unknown) => scanner.setTracked(tracked))
  ipcMain.handle(IPC.scanNow, () => scanner.scan())
  ipcMain.handle(IPC.scanSetPaused, (_event, paused: unknown) => scanner.setPaused(paused === true))
  ipcMain.handle(IPC.scanTrustAccessPoint, (_event, bssid: unknown) => scanner.trustAccessPoint(bssid))
  ipcMain.handle(IPC.scanAuthorize, async () => {
    const { authorization } = scanner.getState()
    // macOS shows its prompt only once; afterwards the choice lives in System Settings.
    if (authorization === 'not-determined' || authorization === 'unknown') await scanner.requestAuthorization()
    else await shell.openExternal(PANES.location)
  })

  ipcMain.handle(IPC.settingsGet, () => settings.get())
  ipcMain.handle(IPC.settingsUpdate, (_event, patch: DeepPartial<Settings>) => settings.update(patch))

  ipcMain.handle(IPC.alertsList, () => alerts.list())
  ipcMain.handle(IPC.alertsClear, () => alerts.clear())
  ipcMain.handle(IPC.alertsTest, () => alerts.test())

  ipcMain.handle(IPC.connectionDetails, () => getConnectionDetails(scanner.getState().link))
  ipcMain.handle(IPC.connectionPublicIp, () => getPublicIp())
  ipcMain.handle(IPC.connectionRouter, async () => {
    const details = await getConnectionDetails(scanner.getState().link)
    return getRouterInfo(details.gateway)
  })

  ipcMain.handle(IPC.devicesScan, () => devices.scan(scanner.getState().link))
  ipcMain.handle(IPC.devicesProbe, () => devices.probeServices())
  ipcMain.handle(IPC.devicesLast, () => devices.getLast())
  ipcMain.handle(IPC.devicesSetLabel, (_event, mac: unknown, label: unknown) => devices.setLabel(mac, label))
  ipcMain.handle(IPC.devicesExport, async () => {
    const last = devices.getLast()
    if (!last) return null
    const window = services.window()
    const options: Electron.SaveDialogOptions = {
      defaultPath: `AirScanner devices ${new Date(last.t).toISOString().slice(0, 10)}.csv`,
      filters: [REPORT_FILTERS.csv],
    }
    const { canceled, filePath } = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options)
    if (canceled || !filePath) return null
    await writeFile(filePath, renderDevicesCsv(last.devices), { mode: 0o600 })
    return filePath
  })

  ipcMain.handle(IPC.qualityRun, async () => {
    const release = scanner.hold()
    try {
      await scanner.idle()
      return await quality.run(scanner.getState().link)
    } finally {
      release()
    }
  })
  ipcMain.handle(IPC.qualityCancel, () => quality.cancel())
  ipcMain.handle(IPC.qualityHistory, () => quality.getHistory())
  ipcMain.handle(IPC.qualityClear, () => quality.clearHistory())
  ipcMain.handle(IPC.qualityRoute, () => testRoute(scanner.getState().link))

  ipcMain.handle(IPC.diagnosticsMonitor, () => diagnostics.getMonitor())
  ipcMain.handle(IPC.diagnosticsSetMonitor, (_event, enabled: unknown) => diagnostics.setMonitor(enabled === true))
  ipcMain.handle(IPC.diagnosticsTrace, () => diagnostics.trace())
  ipcMain.handle(IPC.diagnosticsDns, () => diagnostics.dnsBenchmark())

  ipcMain.handle(IPC.auditRun, () => audit.run())
  ipcMain.handle(IPC.auditLast, () => audit.last())

  ipcMain.handle(IPC.surveysList, () => surveys.get())
  ipcMain.handle(IPC.surveysSave, (_event, survey: unknown) => {
    if (!isSurvey(survey)) throw new Error('Invalid survey')
    if (survey.floorPlan && survey.floorPlan.length > MAX_FLOOR_PLAN_BYTES * 1.4) throw new Error('Floor plan too large')
    surveys.update((list) => (list.some((s) => s.id === survey.id) ? list.map((s) => (s.id === survey.id ? survey : s)) : [...list, survey]))
  })
  ipcMain.handle(IPC.surveysRemove, (_event, id: unknown) => {
    surveys.update((list) => list.filter((s) => s.id !== id))
  })
  ipcMain.handle(IPC.surveysPickPlan, async () => {
    const window = services.window()
    const options: Electron.OpenDialogOptions = {
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: Object.keys(IMAGE_TYPES).map((e) => e.slice(1)) }],
    }
    const { canceled, filePaths } = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
    if (canceled || !filePaths[0]) return null
    const type = IMAGE_TYPES[extname(filePaths[0]).toLowerCase()]
    if (!type) return { error: 'invalid' as const }
    if (statSync(filePaths[0]).size > MAX_FLOOR_PLAN_BYTES) return { error: 'too-large' as const }
    return { dataUrl: `data:${type};base64,${readFileSync(filePaths[0]).toString('base64')}` }
  })
  ipcMain.handle(IPC.surveysMeasure, () => scanner.measure())
  ipcMain.handle(IPC.surveysExport, async (_event, id: unknown, format: unknown, picture: unknown, caption: unknown) => {
    const survey = surveys.get().find((item) => item.id === id)
    if (!survey || (format !== 'png' && format !== 'pdf')) throw new Error('Nothing to export')
    if (!isPngDataUrl(picture, MAX_SURVEY_PICTURE_BYTES)) throw new Error('Invalid picture')
    const window = services.window()
    const options: Electron.SaveDialogOptions = {
      defaultPath: surveyFileName(survey.name, format),
      filters: [format === 'png' ? { name: 'PNG', extensions: ['png'] } : REPORT_FILTERS.pdf],
    }
    const { canceled, filePath } = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options)
    if (canceled || !filePath) return null
    if (format === 'png') {
      await writeFile(filePath, Buffer.from(picture.slice(picture.indexOf(',') + 1), 'base64'))
    } else {
      const t = settings.t
      const text = {
        caption: typeof caption === 'string' ? caption.slice(0, 200) : '',
        position: t.survey.pdfPosition,
        signal: t.survey.layerRssi,
        noise: t.survey.pdfNoise,
        snr: t.survey.layerSnr,
        rate: t.survey.layerRate,
        accessPoint: t.survey.pdfAccessPoint,
        time: t.survey.pdfTime,
        notAvailable: t.common.notAvailable,
      }
      await writeFile(filePath, await renderPdf(renderSurveyHtml(survey, picture, text, localeTag(settings.language))))
    }
    return filePath
  })

  ipcMain.handle(IPC.reportsExport, (_event, format: ReportFormat) => {
    if (!(format in REPORT_FILTERS)) throw new Error('Unknown format')
    return exportReport(services, format)
  })
  ipcMain.handle(IPC.reportsRunScheduled, () => reports.runScheduled())
  ipcMain.handle(IPC.reportsRecent, () => reports.getRecent())
  ipcMain.handle(IPC.reportsPickFolder, async () => {
    const window = services.window()
    const options: Electron.OpenDialogOptions = { properties: ['openDirectory', 'createDirectory'] }
    const { canceled, filePaths } = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
    return canceled ? null : (filePaths[0] ?? null)
  })
  ipcMain.handle(IPC.reportsSetPassword, (_event, password: unknown) => {
    reports.setSmtpPassword(typeof password === 'string' ? password : '')
  })
  ipcMain.handle(IPC.reportsSendTest, () => reports.sendTestEmail())

  ipcMain.handle(IPC.appInfo, (): AppInfo => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    macos: process.getSystemVersion(),
    arch: process.arch,
    language: settings.language,
    encryptionAvailable: encryptionAvailable(),
    dataPath: dataPath(),
    smtpPasswordSet: reports.smtpPasswordSet,
    supportAvailable: SUPPORT_EMAIL.length > 0,
    privacyPolicyAvailable: /^https:\/\//.test(PRIVACY_POLICY_URL),
    widgetAvailable: widget.available,
    nextReportAt: reports.nextScheduledRun(),
    defaultReportFolder: reports.defaultFolder(),
  }))
  ipcMain.handle(IPC.appOpenPrivacyPolicy, async () => {
    // Only ever the address built into this copy of the app.
    if (/^https:\/\//.test(PRIVACY_POLICY_URL)) await shell.openExternal(PRIVACY_POLICY_URL)
  })
  ipcMain.handle(IPC.appOpenPane, (_event, pane: SystemPane) => {
    if (pane in PANES) return shell.openExternal(PANES[pane])
  })
  ipcMain.handle(IPC.appOpenRouter, async () => {
    const { gateway } = await defaultRoute()
    // Only ever a plain IPv4 literal from the routing table.
    if (gateway && /^\d{1,3}(\.\d{1,3}){3}$/.test(gateway)) await shell.openExternal(`http://${gateway}`)
  })
  ipcMain.handle(IPC.appShowFile, (_event, path: unknown) => {
    if (typeof path === 'string' && reports.isKnownReport(path)) shell.showItemInFolder(path)
  })
  ipcMain.handle(IPC.appSendFeedback, async (_event, diagnostics: unknown) => {
    if (!SUPPORT_EMAIL) return false
    const body = `\n\n---\n${typeof diagnostics === 'string' ? diagnostics.slice(0, 4000) : ''}`
    await shell.openExternal(`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent('AirScanner feedback')}&body=${encodeURIComponent(body)}`)
    return true
  })
  ipcMain.handle(IPC.appClearData, async () => {
    const previous = settings.get()
    // Settings go back to their defaults at once, the files a moment later. A widget
    // feed the user had switched off must not come back on by itself, not even for that
    // moment, so it is switched off again before anything else can run.
    const reset = resetAllStores()
    // A device scan still running must not store what it finds after this. Nor may the
    // scan loop write the signal history it still holds back into the emptied store,
    // which its timer could do while the files are being removed.
    devices.forget()
    scanner.forget()
    diagnostics.forget()
    audit.forget()
    if (!previous.widget) settings.update({ widget: false })
    await reset
    // The widget's copy is data too.
    widget.clear()
    settings.notifyReset(previous)
    void scanner.scan()
  })
}
