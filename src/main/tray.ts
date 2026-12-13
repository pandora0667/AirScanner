// Menu bar item: signal strength at a glance plus quick actions.

import { Menu, nativeImage, Tray, type NativeImage } from 'electron'
import { fmt } from '@shared/i18n'
import { rssiBars, rssiQuality } from '@shared/signal'
import type { ScanState } from '@shared/types'
import type { SettingsService } from './settings'

const SIZE = 18
const SCALE = 2

/**
 * Draws the Wi-Fi fan as a template image: a dot and three arcs, of which the first
 * `bars - 1` arcs are solid and the rest faint. `bars` 0 dims everything.
 */
function drawIcon(bars: number): NativeImage {
  const pixels = SIZE * SCALE
  const buffer = Buffer.alloc(pixels * pixels * 4)
  const centerX = pixels / 2
  const centerY = pixels * 0.8
  const samples = 4
  // Radii in device pixels: [inner, outer] for the dot and each arc.
  const rings: [number, number][] = [
    [0, 3.4],
    [7, 10.2],
    [13.8, 17],
    [20.6, 23.8],
  ]

  for (let y = 0; y < pixels; y++) {
    for (let x = 0; x < pixels; x++) {
      let alpha = 0
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const dx = x + (sx + 0.5) / samples - centerX
          const dy = centerY - (y + (sy + 0.5) / samples)
          const radius = Math.hypot(dx, dy)
          const ring = rings.findIndex(([inner, outer]) => radius >= inner && radius <= outer)
          if (ring < 0) continue
          // Arcs open upward across a 96° fan; the dot is a full circle.
          if (ring > 0 && Math.abs(Math.atan2(dx, dy)) > (48 * Math.PI) / 180) continue
          alpha += ring < Math.max(1, bars) && bars > 0 ? 1 : 0.28
        }
      }
      const value = Math.round((alpha / (samples * samples)) * 255)
      const offset = (y * pixels + x) * 4
      buffer[offset + 3] = value // template images only use the alpha channel
    }
  }
  const image = nativeImage.createFromBitmap(buffer, { width: pixels, height: pixels, scaleFactor: SCALE })
  image.setTemplateImage(true)
  return image
}

export interface TrayActions {
  open(): void
  scanNow(): void
  togglePause(): void
  quit(): void
}

export class TrayController {
  private tray: Tray | null = null
  private readonly icons = new Map<number, NativeImage>()
  private state: ScanState | null = null
  private paused = false

  constructor(
    private readonly settings: SettingsService,
    private readonly actions: TrayActions,
  ) {}

  setEnabled(enabled: boolean): void {
    if (enabled && !this.tray) {
      this.tray = new Tray(this.icon(0))
      this.render()
    } else if (!enabled && this.tray) {
      this.tray.destroy()
      this.tray = null
    }
  }

  update(state: ScanState, liveRssi: number | null, paused: boolean): void {
    this.state = liveRssi !== null && state.link ? { ...state, link: { ...state.link, rssi: liveRssi } } : state
    this.paused = paused
    this.render()
  }

  private icon(bars: number): NativeImage {
    let image = this.icons.get(bars)
    if (!image) {
      image = drawIcon(bars)
      this.icons.set(bars, image)
    }
    return image
  }

  private render(): void {
    if (!this.tray) return
    const t = this.settings.t
    const link = this.state?.link
    const connected = Boolean(link?.connected && link.rssi !== null)
    // One bar minimum while connected, so "weak" never looks like "off".
    this.tray.setImage(this.icon(connected ? Math.max(1, rssiBars(link!.rssi!)) : 0))

    const info = (label: string) => ({ label, enabled: false })
    const lines: Electron.MenuItemConstructorOptions[] = []
    if (connected && link) {
      lines.push(info(link.ssid ?? t.common.connected))
      lines.push(info(fmt(t.tray.signal, { rssi: link.rssi!, quality: t.quality[rssiQuality(link.rssi!)] })))
      if (link.channel) {
        lines.push(info(fmt(t.tray.channel, { channel: link.channel.number, band: link.channel.band, width: link.channel.width })))
      }
      if (link.txRate !== null) lines.push(info(fmt(t.tray.rate, { rate: Math.round(link.txRate) })))
    } else {
      lines.push(info(t.tray.notConnected))
    }

    const networks = this.state?.networks.filter((n) => n.active).length ?? 0
    const issues = this.state?.findings.filter((f) => f.severity === 'high' || f.severity === 'medium').length ?? 0
    lines.push({ type: 'separator' }, info(fmt(t.tray.networks, { n: networks })))
    if (issues > 0) lines.push(info(fmt(t.tray.issues, { n: issues })))

    this.tray.setToolTip(connected && link ? `${link.ssid ?? 'Wi-Fi'} · ${link.rssi} dBm` : 'AirScanner')
    this.tray.setContextMenu(
      Menu.buildFromTemplate([
        ...lines,
        { type: 'separator' },
        { label: t.tray.open, click: () => this.actions.open() },
        { label: t.tray.scanNow, click: () => this.actions.scanNow() },
        { label: this.paused ? t.tray.resume : t.tray.pause, click: () => this.actions.togglePause() },
        { type: 'separator' },
        { label: t.tray.quit, click: () => this.actions.quit() },
      ]),
    )
  }
}
