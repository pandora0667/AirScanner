// The contract between the renderer and the main process. The preload script implements
// `AirScannerApi` on `window.api`; `IPC` names the underlying channels.

import type { AuditResult } from './audit'
import type { DnsResult, MonitorState, MonitorUpdate, TraceResult } from './diagnostics'
import type {
  AlertEvent,
  AppInfo,
  ConnectionDetails,
  DeepPartial,
  DeviceScanProgress,
  DeviceScanResult,
  LinkSample,
  Measurement,
  Page,
  PublicIpInfo,
  QualityProgress,
  QualityResult,
  ReportFormat,
  ReportResult,
  RouterInfo,
  ScanState,
  Settings,
  SignalHistory,
  Survey,
  SystemPane,
  TestRoute,
} from './types'

export const IPC = {
  scanGetState: 'scan:get-state',
  scanGetHistory: 'scan:get-history',
  scanSetTracked: 'scan:set-tracked',
  scanNow: 'scan:now',
  scanSetPaused: 'scan:set-paused',
  scanAuthorize: 'scan:authorize',
  scanTrustAccessPoint: 'scan:trust-access-point',
  scanState: 'scan:state',
  scanLinkSample: 'scan:link-sample',

  settingsGet: 'settings:get',
  settingsUpdate: 'settings:update',
  settingsChanged: 'settings:changed',

  alertsList: 'alerts:list',
  alertsClear: 'alerts:clear',
  alertsNew: 'alerts:new',
  alertsTest: 'alerts:test',

  connectionDetails: 'connection:details',
  connectionPublicIp: 'connection:public-ip',
  connectionRouter: 'connection:router',

  devicesScan: 'devices:scan',
  devicesProbe: 'devices:probe',
  devicesLast: 'devices:last',
  devicesSetLabel: 'devices:set-label',
  devicesExport: 'devices:export',
  devicesProgress: 'devices:progress',

  qualityRun: 'quality:run',
  qualityCancel: 'quality:cancel',
  qualityHistory: 'quality:history',
  qualityClear: 'quality:clear',
  qualityRoute: 'quality:route',
  qualityProgress: 'quality:progress',

  diagnosticsMonitor: 'diagnostics:monitor',
  diagnosticsSetMonitor: 'diagnostics:set-monitor',
  diagnosticsMonitorUpdate: 'diagnostics:monitor-update',
  diagnosticsTrace: 'diagnostics:trace',
  diagnosticsDns: 'diagnostics:dns',

  auditRun: 'audit:run',
  auditLast: 'audit:last',

  surveysList: 'surveys:list',
  surveysSave: 'surveys:save',
  surveysRemove: 'surveys:remove',
  surveysPickPlan: 'surveys:pick-plan',
  surveysMeasure: 'surveys:measure',
  surveysExport: 'surveys:export',

  reportsExport: 'reports:export',
  reportsRunScheduled: 'reports:run-scheduled',
  reportsRecent: 'reports:recent',
  reportsPickFolder: 'reports:pick-folder',
  reportsSetPassword: 'reports:set-password',
  reportsSendTest: 'reports:send-test',

  appReady: 'app:ready',
  appInfo: 'app:info',
  appOpenPane: 'app:open-pane',
  appOpenPrivacyPolicy: 'app:open-privacy-policy',
  appOpenRouter: 'app:open-router',
  appShowFile: 'app:show-file',
  appSendFeedback: 'app:send-feedback',
  appClearData: 'app:clear-data',
  appNavigate: 'app:navigate',
} as const

export type Unsubscribe = () => void

export interface RecentReport {
  path: string
  name: string
  t: number
  size: number
}

export interface AirScannerApi {
  scan: {
    getState(): Promise<ScanState>
    getHistory(): Promise<SignalHistory>
    /** Tells which networks the user follows on the Signal chart (network id to colour slot), so their history is kept. */
    setTracked(tracked: Record<string, number>): Promise<void>
    scanNow(): Promise<void>
    setPaused(paused: boolean): Promise<void>
    /** Asks macOS for Location access. Opens System Settings if it was already denied. */
    authorize(): Promise<void>
    /** Confirms an access point (by BSSID) as one of the user's own. */
    trustAccessPoint(bssid: string): Promise<void>
    onState(listener: (state: ScanState) => void): Unsubscribe
    onLinkSample(listener: (sample: LinkSample) => void): Unsubscribe
  }
  settings: {
    get(): Promise<Settings>
    update(patch: DeepPartial<Settings>): Promise<Settings>
    onChanged(listener: (settings: Settings) => void): Unsubscribe
  }
  alerts: {
    list(): Promise<AlertEvent[]>
    clear(): Promise<void>
    /** Shows a macOS notification that says so. False when this Mac cannot show any. */
    test(): Promise<boolean>
    onNew(listener: (alert: AlertEvent) => void): Unsubscribe
  }
  connection: {
    getDetails(): Promise<ConnectionDetails>
    getPublicIp(): Promise<PublicIpInfo>
    getRouterInfo(): Promise<RouterInfo>
  }
  devices: {
    /** Names a device (by hardware address); an empty name removes it. Returns the last scan with the change. */
    setLabel(mac: string, label: string): Promise<DeviceScanResult | null>
    /** Saves the last scan as CSV where the user chooses. The path, or null when cancelled. */
    exportCsv(): Promise<string | null>
    scan(): Promise<DeviceScanResult>
    /** Asks the devices of the last scan which services they offer. The last scan with what was found, or null without one. */
    probeServices(): Promise<DeviceScanResult | null>
    getLast(): Promise<DeviceScanResult | null>
    onProgress(listener: (progress: DeviceScanProgress) => void): Unsubscribe
  }
  quality: {
    run(): Promise<QualityResult>
    cancel(): Promise<void>
    getHistory(): Promise<QualityResult[]>
    clearHistory(): Promise<void>
    /** What a test started now would go out through, when that can be told: Wi-Fi, a VPN, or another connection. */
    route(): Promise<TestRoute | null>
    onProgress(listener: (progress: QualityProgress) => void): Unsubscribe
  }
  audit: {
    /** Checks the network for signs of interception and for doors left open. Takes about ten seconds. */
    run(): Promise<AuditResult>
    last(): Promise<AuditResult | null>
  }
  diagnostics: {
    getMonitor(): Promise<MonitorState>
    /** Switches the connection monitor on or off. On, it pings the router and the internet every few seconds. */
    setMonitor(enabled: boolean): Promise<MonitorState>
    onMonitor(listener: (update: MonitorUpdate) => void): Unsubscribe
    /** Traces the way to the internet. Takes up to half a minute. */
    trace(): Promise<TraceResult>
    /** Compares the name server in use with public ones. */
    dnsBenchmark(): Promise<DnsResult[]>
  }
  surveys: {
    /**
     * Saves a survey where the user chooses: the picture drawn in the window as a PNG, or
     * as a PDF with the measurements listed under it. The path, or null when cancelled.
     */
    export(id: string, format: 'png' | 'pdf', picture: string, caption: string): Promise<string | null>
    list(): Promise<Survey[]>
    save(survey: Survey): Promise<void>
    remove(id: string): Promise<void>
    /** Shows an open dialog and returns the chosen image as a data URL. */
    pickFloorPlan(): Promise<{ dataUrl: string } | { error: 'too-large' | 'invalid' } | null>
    /** Samples the connected link for about three seconds. */
    measure(): Promise<Measurement | null>
  }
  reports: {
    /** Shows a save dialog and writes the report. Resolves to the path, or null if cancelled. */
    export(format: ReportFormat): Promise<string | null>
    runScheduled(): Promise<ReportResult>
    getRecent(): Promise<RecentReport[]>
    pickFolder(): Promise<string | null>
    setSmtpPassword(password: string): Promise<void>
    sendTestEmail(): Promise<void>
  }
  app: {
    /** Resolves once the main process has loaded its data and can answer everything else. */
    whenReady(): Promise<void>
    getInfo(): Promise<AppInfo>
    openSystemPane(pane: SystemPane): Promise<void>
    /** Opens the published privacy policy in the browser, when this copy has its address. */
    openPrivacyPolicy(): Promise<void>
    /** Opens the gateway's web interface in the default browser. */
    openRouterAdmin(): Promise<void>
    showFile(path: string): Promise<void>
    /** Opens a mail draft to the support address. Resolves false when none is configured. */
    sendFeedback(diagnostics: string): Promise<boolean>
    clearData(): Promise<void>
    onNavigate(listener: (page: Page) => void): Unsubscribe
  }
}
