// Report generation (PDF, CSV, JSON), the schedule that runs it unattended, and email
// delivery through the user's own SMTP server.

import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { app, BrowserWindow } from 'electron'
import { createTransport } from 'nodemailer'
import type { RecentReport } from '@shared/api'
import { analyzeBand, type BandAnalysis } from '@shared/channels'
import { byPresence, renderCsv } from '@shared/csv'
import { fmt, localeTag, type Dictionary } from '@shared/i18n'
import { smtpTransport } from '@shared/mail'
import { nextRun } from '@shared/schedule'
import { rssiQuality } from '@shared/signal'
import {
  BANDS,
  type ConnectionDetails,
  type QualityResult,
  type ReportFormat,
  type ReportResult,
  type ScanState,
  type WifiNetwork,
} from '@shared/types'
import type { AlertCenter } from './alerts'
import { getConnectionDetails } from './netinfo'
import type { QualityTester } from './quality'
import type { ScanService } from './scanner'
import type { SettingsService } from './settings'
import { Store } from './store'

interface ReportData {
  generatedAt: number
  appVersion: string
  state: ScanState
  networks: WifiNetwork[]
  bands: BandAnalysis[]
  connection: ConnectionDetails
  quality: QualityResult | null
}

const MAX_RECENT = 30

// ---------------------------------------------------------------------------------------
// Rendering

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function renderHtml(data: ReportData, t: Dictionary, locale: string): string {
  const e = escapeHtml
  const dash = t.common.notAvailable
  const time = (value: number) => new Date(value).toLocaleString(locale)
  const name = (ssid: string | null) => ssid ?? t.common.hiddenNetwork
  const { link } = data.state
  const urgent = data.state.findings.filter((f) => f.severity === 'high' || f.severity === 'medium')

  const row = (label: string, value: unknown) => `<tr><th>${e(label)}</th><td>${e(value ?? dash)}</td></tr>`
  const c = data.connection

  const channelRows = data.bands
    .filter((band) => band.networkCount > 0)
    .map((band) => {
      const advice = !band.current
        ? t.report.noOwn
        : band.verdict === 'switch' && band.best
          ? fmt(t.report.switch, { channel: band.best.channel })
          : t.report.keep
      return `<tr><td>${e(fmt(t.common.band, { band: band.band }))}</td><td>${band.networkCount}</td><td>${e(band.current?.channel ?? dash)}</td><td>${e(band.best?.channel ?? dash)}</td><td>${e(advice)}</td></tr>`
    })
    .join('')

  const findingRows = data.state.findings
    .map((finding) => {
      const text = t.security.finding[finding.kind]
      const params = { ...finding.params, ssid: finding.params.ssid === '' ? t.common.hiddenNetwork : (finding.params.ssid ?? '') }
      return `<div class="finding ${finding.severity}"><div class="sev">${e(t.security.severity[finding.severity])}</div><div><strong>${e(fmt(text.title, params))}</strong><p>${e(fmt(text.body, params))}</p><p class="muted">${e(fmt(text.action, params))}</p></div></div>`
    })
    .join('')

  const q = data.quality
  const ms = (value: number | null | undefined) => (value == null ? dash : `${value.toFixed(1)} ms`)
  const mbps = (value: number | null) => (value === null ? dash : `${value.toFixed(1)} Mbps`)
  const speed = q
    ? `<table class="kv">${row(t.speed.when, time(q.t))}${row(t.speed.network, name(q.ssid))}${q.route && q.route.kind !== 'wifi' ? row(t.speed.route, fmt(q.route.kind === 'vpn' ? t.speed.routeVpn : t.speed.routeOther, { interface: q.route.interfaceName })) : ''}${row(t.speed.download, mbps(q.downloadMbps))}${row(t.speed.upload, mbps(q.uploadMbps))}${row(`${t.speed.latency} (${t.speed.router})`, ms(q.gateway?.avgMs))}${row(`${t.speed.latency} (${t.speed.internet})`, ms(q.internet?.avgMs))}${row(t.speed.jitter, ms(q.internet?.jitterMs))}${row(t.speed.loss, q.internet ? `${(q.internet.loss * 100).toFixed(1)}%` : dash)}</table>`
    : `<p class="muted">${e(t.report.noSpeed)}</p>`

  const networkRows = [...data.networks]
    .sort(byPresence)
    .map(
      (n) =>
        `<tr class="${n.active ? '' : 'stale'}"><td>${n.connected ? '● ' : ''}${e(n.ssid ?? (n.identified ? t.common.hiddenNetwork : t.common.unnamedNetwork))}</td><td class="mono">${e(n.bssid ?? dash)}</td><td class="num">${n.rssi}</td><td class="num">${n.channel.number}</td><td>${e(n.channel.band)}</td><td class="num">${n.channel.width}</td><td>${e(n.security.label)}</td><td class="nowrap">${e(t.generation[n.generation])}</td><td>${e(n.vendor ?? dash)}</td></tr>`,
    )
    .join('')

  const col = t.networks.col
  return `<!doctype html>
<html lang="${locale}"><head><meta charset="utf-8"><title>${e(t.report.title)}</title>
<style>
  @page { size: A4; margin: 16mm 14mm; }
  * { box-sizing: border-box; }
  body { font: 10.5pt/1.45 -apple-system, "Helvetica Neue", "Apple SD Gothic Neo", sans-serif; color: #1d1d1f; margin: 0; }
  h1 { font-size: 20pt; margin: 0 0 2pt; letter-spacing: -0.01em; }
  h2 { font-size: 12.5pt; margin: 20pt 0 6pt; padding-bottom: 3pt; border-bottom: 1px solid #d2d2d7; break-after: avoid; }
  p { margin: 2pt 0; }
  .muted { color: #6e6e73; }
  .tiles { display: flex; gap: 8pt; margin-top: 12pt; }
  .tile { flex: 1; border: 1px solid #d2d2d7; border-radius: 6pt; padding: 8pt 10pt; }
  .tile b { display: block; font-size: 15pt; font-weight: 600; }
  .tile span { font-size: 8.5pt; color: #6e6e73; }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; padding: 3.5pt 6pt; border-bottom: 1px solid #e8e8ed; vertical-align: top; }
  thead th { font-size: 8.5pt; color: #6e6e73; font-weight: 600; border-bottom: 1px solid #c7c7cc; white-space: nowrap; }
  table.kv th { width: 38%; font-weight: 400; color: #6e6e73; }
  table.list { font-size: 8.5pt; }
  table.list tr { break-inside: avoid; }
  .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .nowrap { white-space: nowrap; }
  .mono { font-family: ui-monospace, Menlo, monospace; font-size: 8pt; }
  .stale td { color: #a1a1a6; }
  .cols { display: flex; gap: 16pt; }
  .cols > div { flex: 1; }
  .finding { display: flex; gap: 8pt; padding: 6pt 0; border-bottom: 1px solid #e8e8ed; break-inside: avoid; }
  .sev { flex: none; width: 48pt; font-size: 8.5pt; font-weight: 600; }
  .finding.high .sev { color: #c9281c; } .finding.medium .sev { color: #b25000; }
  .finding.low .sev, .finding.info .sev { color: #6e6e73; }
  footer { margin-top: 14pt; font-size: 8.5pt; color: #8e8e93; break-before: avoid; }
</style></head><body>
<h1>${e(t.report.title)}</h1>
<p class="muted">${e(fmt(t.report.generated, { time: time(data.generatedAt) }))}</p>

<div class="tiles">
  <div class="tile"><b>${data.networks.filter((n) => n.active).length}</b><span>${e(t.report.networksNearby)}</span></div>
  <div class="tile"><b>${e(link?.connected ? name(link.ssid) : t.common.notConnected)}</b><span>${e(t.report.connectedTo)}</span></div>
  <div class="tile"><b>${link?.rssi != null ? `${link.rssi} dBm` : e(dash)}</b><span>${e(t.report.signal)}${link?.rssi != null ? ` · ${e(t.quality[rssiQuality(link.rssi)])}` : ''}</span></div>
  <div class="tile"><b>${urgent.length}</b><span>${e(t.report.securityIssues)}</span></div>
</div>

<h2>${e(t.report.connection)}</h2>
<div class="cols">
  <div><table class="kv">
    ${row(t.connection.ssid, link?.connected ? name(link.ssid) : null)}
    ${row(t.connection.bssid, link?.bssid)}
    ${row(t.connection.channel, link?.channel ? `${link.channel.number} · ${link.channel.band} GHz · ${link.channel.width} MHz` : null)}
    ${row(t.connection.standard, link?.standard)}
    ${row(t.connection.security, link?.security)}
    ${row(t.connection.snr, link?.snr != null ? `${link.snr} dB` : null)}
    ${row(t.connection.txRate, link?.txRate != null ? `${link.txRate} Mbps` : null)}
  </table></div>
  <div><table class="kv">
    ${row(t.connection.ipv4, c.ipv4)}
    ${row(t.connection.subnetMask, c.subnetMask)}
    ${row(t.connection.gateway, c.gateway)}
    ${row(t.connection.dns, c.dnsServers.join(', ') || null)}
    ${row(t.connection.dhcpServer, c.dhcp.server)}
    ${row(t.connection.macAddress, c.macAddress)}
    ${row(t.connection.routerVendor, c.gatewayVendor)}
  </table></div>
</div>

<h2>${e(t.report.channels)}</h2>
<table><thead><tr><th>${e(t.report.channelBand)}</th><th>${e(t.channels.tableNetworks)}</th><th>${e(t.report.channelCurrent)}</th><th>${e(t.report.channelBest)}</th><th>${e(t.report.channelAdvice)}</th></tr></thead><tbody>${channelRows}</tbody></table>

<h2>${e(t.report.security)}</h2>
${findingRows || `<p class="muted">${e(t.report.noFindings)}</p>`}

<h2>${e(t.report.speed)}</h2>
${speed}

<h2>${e(t.report.networks)}</h2>
<table class="list"><thead><tr><th>${e(col.name)}</th><th>${e(col.bssid)}</th><th class="num">dBm</th><th class="num">${e(col.channel)}</th><th>GHz</th><th class="num">MHz</th><th>${e(col.security)}</th><th>${e(col.generation)}</th><th>${e(col.vendor)}</th></tr></thead><tbody>${networkRows}</tbody></table>

<footer>${e(fmt(t.report.footer, { version: data.appVersion }))}</footer>
</body></html>`
}

/** Renders static markup to a PDF: no scripts, no preload, no network. */
export async function renderPdf(html: string): Promise<Buffer> {
  const directory = await mkdtemp(join(tmpdir(), 'airscanner-report-'))
  const file = join(directory, 'report.html')
  await writeFile(file, html, 'utf8')
  // The report is static markup: no scripts, no preload, no network.
  const window = new BrowserWindow({
    show: false,
    width: 900,
    height: 1200,
    webPreferences: { javascript: false, sandbox: true, contextIsolation: true },
  })
  try {
    await window.loadFile(file)
    return await window.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true })
  } finally {
    window.destroy()
    await rm(directory, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------------------
// Schedule

function timestamp(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

export class ReportService {
  private readonly recent = new Store<string[]>('recent-reports', () => [])
  private readonly secrets = new Store<{ smtpPassword: string }>('secrets', () => ({ smtpPassword: '' }))
  private timer: NodeJS.Timeout | null = null
  /** Scheduled runs are counted from here: the last run, or when the schedule last changed. */
  private anchor = Date.now()
  private runningScheduled: Promise<ReportResult> | null = null

  constructor(
    private readonly scanner: ScanService,
    private readonly quality: QualityTester,
    private readonly settings: SettingsService,
    private readonly alerts: AlertCenter,
  ) {
    // A report missed while the app was closed runs once at the next launch.
    this.anchor = settings.get().report.lastRunAt ?? Date.now()
    settings.on('changed', (next, previous) => {
      const a = next.report
      const b = previous.report
      if (a.enabled !== b.enabled || a.frequency !== b.frequency || a.time !== b.time || a.weekday !== b.weekday) {
        this.anchor = Date.now()
      }
    })
  }

  start(): void {
    this.timer = setInterval(() => this.tick(), 30_000)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
  }

  get smtpPasswordSet(): boolean {
    return this.secrets.get().smtpPassword.length > 0
  }

  setSmtpPassword(password: string): void {
    this.secrets.set({ smtpPassword: password })
  }

  defaultFolder(): string {
    return join(app.getPath('documents'), 'AirScanner Reports')
  }

  suggestedName(format: ReportFormat): string {
    return `AirScanner-${timestamp(new Date())}.${format}`
  }

  nextScheduledRun(): number | null {
    const schedule = this.settings.get().report
    return schedule.enabled ? nextRun(schedule, this.anchor) : null
  }

  getRecent(): RecentReport[] {
    const reports: RecentReport[] = []
    for (const path of this.recent.get()) {
      try {
        const stats = statSync(path)
        reports.push({ path, name: basename(path), t: stats.mtimeMs, size: stats.size })
      } catch {
        // Moved or deleted since; leave it out.
      }
    }
    return reports
  }

  /** Whether `path` is a report this app wrote, so it is safe to reveal in Finder. */
  isKnownReport(path: string): boolean {
    return this.recent.get().includes(path)
  }

  private async collect(): Promise<ReportData> {
    const state = this.scanner.getState()
    return {
      generatedAt: Date.now(),
      appVersion: app.getVersion(),
      state,
      networks: state.networks,
      bands: BANDS.map((band) => analyzeBand(band, state.networks, state.supportedChannels[band])),
      connection: await getConnectionDetails(state.link),
      quality: this.quality.latest(),
    }
  }

  private async render(format: ReportFormat, data: ReportData): Promise<Buffer> {
    if (format === 'csv') return Buffer.from(renderCsv(data.networks), 'utf8')
    if (format === 'json') {
      const { state, ...rest } = data
      const { networks: _networks, ...summary } = state
      return Buffer.from(JSON.stringify({ ...rest, ...summary }, null, 2), 'utf8')
    }
    return renderPdf(renderHtml(data, this.settings.t, localeTag(this.settings.language)))
  }

  async exportTo(path: string, format: ReportFormat): Promise<void> {
    writeFileSync(path, await this.render(format, await this.collect()))
    this.remember([path])
  }

  private remember(paths: string[]): void {
    this.recent.update((recent) => [...paths, ...recent.filter((p) => !paths.includes(p))].slice(0, MAX_RECENT))
  }

  private tick(): void {
    const schedule = this.settings.get().report
    if (!schedule.enabled || this.runningScheduled) return
    if (Date.now() >= nextRun(schedule, this.anchor)) {
      void this.runScheduled().catch(() => {}) // failures are surfaced as alerts
    }
  }

  /** Generates the scheduled report set now and emails it when configured. */
  runScheduled(): Promise<ReportResult> {
    this.runningScheduled ??= this.generateScheduled().finally(() => {
      this.runningScheduled = null
    })
    return this.runningScheduled
  }

  private async generateScheduled(): Promise<ReportResult> {
    const schedule = this.settings.get().report
    const t = this.settings.t
    this.anchor = Date.now()
    this.settings.update({ report: { lastRunAt: this.anchor } })

    try {
      // Background scanning may be paused; a report should describe the present.
      const last = this.scanner.getState().lastScanAt
      if (last === null || Date.now() - last > 60_000) await this.scanner.scan()

      const folder = schedule.folder ?? this.defaultFolder()
      mkdirSync(folder, { recursive: true })
      const data = await this.collect()
      const formats = schedule.formats.length > 0 ? schedule.formats : (['pdf'] as ReportFormat[])
      const stamp = timestamp(new Date(data.generatedAt))
      const files: string[] = []
      for (const format of formats) {
        const path = join(folder, `AirScanner-${stamp}.${format}`)
        writeFileSync(path, await this.render(format, data))
        files.push(path)
      }
      this.remember(files)

      let emailed = false
      let emailError: string | null = null
      if (schedule.email.enabled) {
        try {
          const when = new Date(data.generatedAt).toLocaleString(localeTag(this.settings.language))
          await this.send(fmt(t.report.emailSubject, { time: when }), t.report.emailBody, files)
          emailed = true
        } catch (error) {
          emailError = error instanceof Error ? error.message : String(error)
        }
      }

      this.alerts.add('report-generated', 'info', { count: files.length, folder })
      if (emailError) this.alerts.add('report-failed', 'low', { error: emailError })
      return { files, emailed, emailError }
    } catch (error) {
      this.alerts.add('report-failed', 'low', { error: error instanceof Error ? error.message : String(error) })
      throw error
    }
  }

  async sendTestEmail(): Promise<void> {
    const t = this.settings.t
    await this.send(t.report.testSubject, t.report.testBody, [])
  }

  private async send(subject: string, text: string, attachments: string[]): Promise<void> {
    const { email } = this.settings.get().report
    if (!email.to || !email.from || !email.host) throw new Error('Email settings are incomplete')
    const password = this.secrets.get().smtpPassword
    const transport = createTransport(smtpTransport(email, password))
    try {
      await transport.sendMail({
        from: email.from,
        to: email.to,
        subject,
        text,
        attachments: attachments.filter((path) => existsSync(path)).map((path) => ({ filename: basename(path), path })),
      })
    } finally {
      transport.close()
    }
  }
}
