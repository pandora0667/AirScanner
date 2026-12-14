// Exposes the typed API to the sandboxed renderer. Nothing else from Node or Electron
// is reachable from the page.

import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { IPC, type AirScannerApi, type Unsubscribe } from '@shared/api'

function subscribe<T>(channel: string, listener: (payload: T) => void): Unsubscribe {
  const handler = (_event: IpcRendererEvent, payload: T) => listener(payload)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

const api: AirScannerApi = {
  scan: {
    getState: () => ipcRenderer.invoke(IPC.scanGetState),
    getHistory: () => ipcRenderer.invoke(IPC.scanGetHistory),
    setTracked: (tracked) => ipcRenderer.invoke(IPC.scanSetTracked, tracked),
    scanNow: () => ipcRenderer.invoke(IPC.scanNow),
    setPaused: (paused) => ipcRenderer.invoke(IPC.scanSetPaused, paused),
    authorize: () => ipcRenderer.invoke(IPC.scanAuthorize),
    trustAccessPoint: (bssid) => ipcRenderer.invoke(IPC.scanTrustAccessPoint, bssid),
    onState: (listener) => subscribe(IPC.scanState, listener),
    onLinkSample: (listener) => subscribe(IPC.scanLinkSample, listener),
  },
  settings: {
    get: () => ipcRenderer.invoke(IPC.settingsGet),
    update: (patch) => ipcRenderer.invoke(IPC.settingsUpdate, patch),
    onChanged: (listener) => subscribe(IPC.settingsChanged, listener),
  },
  alerts: {
    list: () => ipcRenderer.invoke(IPC.alertsList),
    clear: () => ipcRenderer.invoke(IPC.alertsClear),
    test: () => ipcRenderer.invoke(IPC.alertsTest),
    onNew: (listener) => subscribe(IPC.alertsNew, listener),
  },
  connection: {
    getDetails: () => ipcRenderer.invoke(IPC.connectionDetails),
    getPublicIp: () => ipcRenderer.invoke(IPC.connectionPublicIp),
    getRouterInfo: () => ipcRenderer.invoke(IPC.connectionRouter),
  },
  devices: {
    scan: () => ipcRenderer.invoke(IPC.devicesScan),
    probeServices: () => ipcRenderer.invoke(IPC.devicesProbe),
    getLast: () => ipcRenderer.invoke(IPC.devicesLast),
    setLabel: (mac, label) => ipcRenderer.invoke(IPC.devicesSetLabel, mac, label),
    exportCsv: () => ipcRenderer.invoke(IPC.devicesExport),
    onProgress: (listener) => subscribe(IPC.devicesProgress, listener),
  },
  quality: {
    run: () => ipcRenderer.invoke(IPC.qualityRun),
    cancel: () => ipcRenderer.invoke(IPC.qualityCancel),
    getHistory: () => ipcRenderer.invoke(IPC.qualityHistory),
    clearHistory: () => ipcRenderer.invoke(IPC.qualityClear),
    route: () => ipcRenderer.invoke(IPC.qualityRoute),
    onProgress: (listener) => subscribe(IPC.qualityProgress, listener),
  },
  audit: {
    run: () => ipcRenderer.invoke(IPC.auditRun),
    last: () => ipcRenderer.invoke(IPC.auditLast),
  },
  diagnostics: {
    getMonitor: () => ipcRenderer.invoke(IPC.diagnosticsMonitor),
    setMonitor: (enabled) => ipcRenderer.invoke(IPC.diagnosticsSetMonitor, enabled),
    onMonitor: (listener) => subscribe(IPC.diagnosticsMonitorUpdate, listener),
    trace: () => ipcRenderer.invoke(IPC.diagnosticsTrace),
    dnsBenchmark: () => ipcRenderer.invoke(IPC.diagnosticsDns),
  },
  surveys: {
    list: () => ipcRenderer.invoke(IPC.surveysList),
    save: (survey) => ipcRenderer.invoke(IPC.surveysSave, survey),
    remove: (id) => ipcRenderer.invoke(IPC.surveysRemove, id),
    pickFloorPlan: () => ipcRenderer.invoke(IPC.surveysPickPlan),
    measure: () => ipcRenderer.invoke(IPC.surveysMeasure),
    export: (id, format, picture, caption) => ipcRenderer.invoke(IPC.surveysExport, id, format, picture, caption),
  },
  reports: {
    export: (format) => ipcRenderer.invoke(IPC.reportsExport, format),
    runScheduled: () => ipcRenderer.invoke(IPC.reportsRunScheduled),
    getRecent: () => ipcRenderer.invoke(IPC.reportsRecent),
    pickFolder: () => ipcRenderer.invoke(IPC.reportsPickFolder),
    setSmtpPassword: (password) => ipcRenderer.invoke(IPC.reportsSetPassword, password),
    sendTestEmail: () => ipcRenderer.invoke(IPC.reportsSendTest),
  },
  app: {
    whenReady: () => ipcRenderer.invoke(IPC.appReady),
    getInfo: () => ipcRenderer.invoke(IPC.appInfo),
    openSystemPane: (pane) => ipcRenderer.invoke(IPC.appOpenPane, pane),
    openPrivacyPolicy: () => ipcRenderer.invoke(IPC.appOpenPrivacyPolicy),
    openRouterAdmin: () => ipcRenderer.invoke(IPC.appOpenRouter),
    showFile: (path) => ipcRenderer.invoke(IPC.appShowFile, path),
    sendFeedback: (diagnostics) => ipcRenderer.invoke(IPC.appSendFeedback, diagnostics),
    clearData: () => ipcRenderer.invoke(IPC.appClearData),
    onNavigate: (listener) => subscribe(IPC.appNavigate, listener),
  },
}

contextBridge.exposeInMainWorld('api', api)
