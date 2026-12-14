import { join } from 'node:path'
import { app, BrowserWindow, ipcMain, Menu, nativeImage, nativeTheme, shell, powerMonitor } from 'electron'
import { IPC } from '@shared/api'
import type { LinkSample, Page, ReportFormat } from '@shared/types'
import { AlertCenter } from './alerts'
import { DeviceScanner } from './devices'
import { HelperClient } from './helper'
import { exportReport, registerIpc, type Services } from './ipc'
import { buildMenu } from './menu'
import { resourcePath } from './paths'
import { NetworkAudit } from './audit'
import { Diagnostics } from './diagnostics'
import { QualityTester } from './quality'
import { ReportService } from './reports'
import { ScanService } from './scanner'
import { SettingsService } from './settings'
import { flushAllStores, openStores } from './store'
import { TrayController } from './tray'
import { WidgetFeed } from './widget'

// A development run gets its own identity. The name decides both the data folder and
// the Keychain entry that holds the storage key; sharing them with an installed copy
// would make macOS prompt for Keychain access every time the two builds alternate.
if (!app.isPackaged) {
  app.setName('AirScanner Dev')
  // An explicit --user-data-dir (a throwaway profile for testing) still wins.
  if (!app.commandLine.hasSwitch('user-data-dir')) {
    app.setPath('userData', join(app.getPath('appData'), 'AirScanner Dev'))
  }
}

let mainWindow: BrowserWindow | null = null
let quitting = false
/** Receives the window's visibility once the scanner exists to care about it. */
let onVisibility: (visible: boolean) => void = () => {}

function openWindow(): void {
  mainWindow = createWindow((visible) => onVisibility(visible))
}

function createWindow(onVisibility: (visible: boolean) => void): BrowserWindow {
  const window = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 1000,
    minHeight: 640,
    show: false,
    title: 'AirScanner',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 19 },
    // The sidebar lets the system material show through; the content area paints over it.
    vibrancy: 'sidebar',
    visualEffectState: 'followWindow',
    backgroundColor: '#00000000',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  const reportVisibility = () => onVisibility(window.isVisible() && !window.isMinimized())
  window.once('ready-to-show', () => window.show())
  for (const event of ['show', 'hide', 'minimize', 'restore'] as const) {
    window.on(event as 'show', reportVisibility)
  }
  // Closing the window keeps the app (and background monitoring) alive, as Mac apps do.
  window.on('close', (event) => {
    if (quitting) return
    event.preventDefault()
    window.hide()
  })
  window.on('closed', () => {
    mainWindow = null
  })

  // The page never needs to leave the app: block navigation and popups outright.
  const devUrl = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event, url) => {
    if (!devUrl || !url.startsWith(devUrl)) event.preventDefault()
  })

  if (devUrl) void window.loadURL(devUrl)
  else void window.loadFile(join(__dirname, '../renderer/index.html'))
  return window
}

function showWindow(): void {
  if (!mainWindow) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function main(): void {
  const settings = new SettingsService()
  const alerts = new AlertCenter(settings)
  const helper = new HelperClient()
  const scanner = new ScanService(helper, settings, alerts)
  const devices = new DeviceScanner({ alerts, settings, link: () => scanner.getState().link, onBattery: () => powerMonitor.isOnBatteryPower() })
  const quality = new QualityTester()
  const diagnostics = new Diagnostics()
  const audit = new NetworkAudit(() => scanner.getState().link)
  const reports = new ReportService(scanner, quality, settings, alerts)
  const widget = new WidgetFeed(scanner, settings)
  const services: Services = { scanner, settings, alerts, devices, quality, diagnostics, audit, reports, widget, window: () => mainWindow }

  const navigate = (page: Page) => {
    showWindow()
    mainWindow?.webContents.send(IPC.appNavigate, page)
  }
  const exportFromMenu = (format: ReportFormat) => {
    showWindow()
    exportReport(services, format)
      .then((path) => path && shell.showItemInFolder(path))
      .catch((error: unknown) => alerts.add('report-failed', 'low', { error: error instanceof Error ? error.message : String(error) }))
  }
  const togglePause = () => scanner.setPaused(!scanner.isPaused)

  const tray = new TrayController(settings, {
    open: showWindow,
    scanNow: () => void scanner.scan(),
    togglePause,
    quit: () => app.quit(),
  })

  const applySettings = () => {
    const current = settings.get()
    nativeTheme.themeSource = current.theme
    tray.setEnabled(current.showTray)
    Menu.setApplicationMenu(buildMenu(settings.t, { navigate, exportReport: exportFromMenu, scanNow: () => void scanner.scan(), togglePause }))
  }
  applySettings()
  settings.on('changed', applySettings)

  // The tray shows the live reading, refreshed only when it would look different.
  let liveRssi: number | null = null
  let shownRssi: number | null = null
  const refreshTray = () => tray.update(scanner.getState(), liveRssi, scanner.isPaused)
  scanner.on('state', () => {
    if (!scanner.getState().link?.connected) liveRssi = null
    refreshTray()
  })
  scanner.on('link-sample', (sample: LinkSample) => {
    liveRssi = sample.rssi
    if (shownRssi === null || Math.abs(sample.rssi - shownRssi) >= 2) {
      shownRssi = sample.rssi
      refreshTray()
    }
  })
  settings.on('changed', refreshTray)

  alerts.on('open', navigate)
  registerIpc(services)

  widget.start()

  onVisibility = (visible) => scanner.setVisible(visible)
  onVisibility(Boolean(mainWindow?.isVisible() && !mainWindow.isMinimized()))
  scanner.start()
  devices.watch()
  diagnostics.start()
  reports.start()

  // Pending writes are asynchronous, so hold the first quit until they are on disk.
  let flushed = false
  app.on('before-quit', (event) => {
    if (flushed) return
    event.preventDefault()
    reports.stop()
    widget.stop()
    devices.stop()
    diagnostics.stop()
    scanner.stop()
    void flushAllStores().finally(() => {
      flushed = true
      // Not from inside this event: a quit nested in a cancelled quit closes the windows
      // and is then cancelled itself, leaving the app running with nothing on screen.
      setImmediate(() => app.quit())
    })
  })
}

/**
 * Opens the window straight away and brings the services up behind it. Reading the
 * stores can wait on a macOS Keychain prompt; without a window the app would look as if
 * it had failed to launch while that prompt is up.
 */
function boot(): void {
  const ready = openStores().then(main)
  ready.catch(() => {}) // reported by the renderer, which awaits the same promise
  ipcMain.handle(IPC.appReady, () => ready)

  // A development run would otherwise show Electron's own icon in the Dock.
  if (!app.isPackaged) {
    const icon = nativeImage.createFromPath(resourcePath('icon.png'))
    if (!icon.isEmpty()) app.dock?.setIcon(icon)
  }

  openWindow()
  app.on('activate', () => {
    if (mainWindow) showWindow()
    else openWindow()
  })
  app.on('second-instance', showWindow)
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  // Stay alive with no windows: the tray, notifications and scheduled reports go on.
  app.on('window-all-closed', () => {})
  // Lets the window close for real instead of hiding (see createWindow).
  app.on('before-quit', () => {
    quitting = true
  })
  void app.whenReady().then(boot)
}
