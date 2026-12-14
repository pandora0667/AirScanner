import { Menu, type MenuItemConstructorOptions } from 'electron'
import type { Dictionary } from '@shared/i18n'
import type { Page, ReportFormat } from '@shared/types'

export interface MenuActions {
  navigate(page: Page): void
  exportReport(format: ReportFormat): void
  scanNow(): void
  togglePause(): void
}

export function buildMenu(t: Dictionary, actions: MenuActions): Menu {
  const m = t.menu
  const template: MenuItemConstructorOptions[] = [
    {
      label: 'AirScanner',
      submenu: [
        { label: m.about, role: 'about' },
        { type: 'separator' },
        { label: m.settings, accelerator: 'Cmd+,', click: () => actions.navigate('settings') },
        { type: 'separator' },
        { label: m.hide, role: 'hide' },
        { label: m.hideOthers, role: 'hideOthers' },
        { label: m.showAll, role: 'unhide' },
        { type: 'separator' },
        { label: m.quit, role: 'quit' },
      ],
    },
    {
      label: m.file,
      submenu: [
        { label: m.exportPdf, accelerator: 'Cmd+E', click: () => actions.exportReport('pdf') },
        { label: m.exportCsv, accelerator: 'Cmd+Shift+E', click: () => actions.exportReport('csv') },
        { type: 'separator' },
        { label: m.closeWindow, role: 'close' },
      ],
    },
    {
      label: m.edit,
      submenu: [
        { label: m.undo, role: 'undo' },
        { label: m.redo, role: 'redo' },
        { type: 'separator' },
        { label: m.cut, role: 'cut' },
        { label: m.copy, role: 'copy' },
        { label: m.paste, role: 'paste' },
        { label: m.selectAll, role: 'selectAll' },
      ],
    },
    {
      label: m.view,
      submenu: [
        { label: t.nav.networks, accelerator: 'Cmd+1', click: () => actions.navigate('networks') },
        { label: t.nav.signal, accelerator: 'Cmd+2', click: () => actions.navigate('signal') },
        { label: t.nav.channels, accelerator: 'Cmd+3', click: () => actions.navigate('channels') },
        { label: t.nav.security, accelerator: 'Cmd+4', click: () => actions.navigate('security') },
        { label: t.nav.survey, accelerator: 'Cmd+5', click: () => actions.navigate('survey') },
        { label: t.nav.quality, accelerator: 'Cmd+6', click: () => actions.navigate('quality') },
        { label: t.nav.diagnostics, click: () => actions.navigate('diagnostics') },
        { label: t.nav.connection, accelerator: 'Cmd+7', click: () => actions.navigate('connection') },
        { label: t.nav.devices, accelerator: 'Cmd+8', click: () => actions.navigate('devices') },
        { label: t.nav.reports, accelerator: 'Cmd+9', click: () => actions.navigate('reports') },
        { type: 'separator' },
        { label: m.scanNow, accelerator: 'Cmd+R', click: () => actions.scanNow() },
        { label: m.toggleScanning, accelerator: 'Cmd+Shift+P', click: () => actions.togglePause() },
        { type: 'separator' },
        { label: m.fullScreen, role: 'togglefullscreen' },
      ],
    },
    {
      label: m.window,
      role: 'window',
      submenu: [
        { label: m.minimize, role: 'minimize' },
        { label: m.zoom, role: 'zoom' },
      ],
    },
    {
      label: m.help,
      role: 'help',
      submenu: [{ label: m.helpCenter, click: () => actions.navigate('help') }],
    },
  ]
  return Menu.buildFromTemplate(template)
}
