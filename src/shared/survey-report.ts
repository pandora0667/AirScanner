// The printed form of a survey: the picture drawn in the window, with the measurements
// listed under it. Static markup for the PDF renderer; every value is escaped.

import { metricValue } from './heatmap'
import type { Survey } from './types'

export interface SurveyReportText {
  /** Under the title: what the picture shows. */
  caption: string
  position: string
  signal: string
  noise: string
  snr: string
  rate: string
  accessPoint: string
  time: string
  notAvailable: string
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** A file name made from what the user called the survey, safe on any file system. */
export function surveyFileName(name: string, extension: string): string {
  const base = name
    .replace(/[\p{Cc}\p{Cf}/\\:*?"<>|]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 80)
    .trim()
  return `${base || 'AirScanner survey'}.${extension}`
}

/** Whether `picture` is what the window hands over: a PNG as a data URL, of a size a picture can have. */
export function isPngDataUrl(picture: unknown, maxBytes: number): picture is string {
  return typeof picture === 'string' && picture.startsWith('data:image/png;base64,') && picture.length <= maxBytes * 1.4 && /^[A-Za-z0-9+/]+={0,2}$/.test(picture.slice(22))
}

export function renderSurveyHtml(survey: Survey, picture: string, text: SurveyReportText, locale: string): string {
  const e = escapeHtml
  const number = (value: number | null, unit: string) => (value === null ? e(text.notAvailable) : `${Math.round(value)} ${unit}`)
  const rows = survey.points
    .map(
      (point, index) => `<tr>
<td class="num">${index + 1}</td>
<td class="num">${Math.round(point.x * 100)}%, ${Math.round(point.y * 100)}%</td>
<td class="num">${number(point.rssi, 'dBm')}</td>
<td class="num">${number(point.noise, 'dBm')}</td>
<td class="num">${number(metricValue(point, 'snr'), 'dB')}</td>
<td class="num">${number(metricValue(point, 'rate'), 'Mbps')}</td>
<td class="mono">${e(point.bssid ?? text.notAvailable)}</td>
<td class="num">${e(new Date(point.t).toLocaleString(locale))}</td>
</tr>`,
    )
    .join('\n')
  return `<!doctype html>
<html lang="${e(locale)}"><head><meta charset="utf-8"><title>${e(survey.name)}</title>
<style>
@page { size: A4; margin: 14mm; }
body { font: 10pt -apple-system, "Helvetica Neue", "Apple SD Gothic Neo", sans-serif; color: #1d1d1f; margin: 0; }
h1 { font-size: 16pt; margin: 0 0 2pt; }
p { color: #6e6e73; margin: 0 0 10pt; }
img { width: 100%; height: auto; border: 0.5pt solid #d2d2d7; }
table { width: 100%; border-collapse: collapse; margin-top: 12pt; font-size: 8.5pt; }
th, td { text-align: left; padding: 3pt 5pt; border-bottom: 0.5pt solid #e5e5ea; }
th { color: #6e6e73; font-weight: 600; }
.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.mono { font-family: ui-monospace, Menlo, monospace; }
tr { break-inside: avoid; }
</style></head><body>
<h1>${e(survey.name)}</h1>
<p>${e(text.caption)}</p>
<img src="${e(picture)}" alt="">
<table><thead><tr><th class="num">#</th><th class="num">${e(text.position)}</th><th class="num">${e(text.signal)}</th><th class="num">${e(text.noise)}</th><th class="num">${e(text.snr)}</th><th class="num">${e(text.rate)}</th><th>${e(text.accessPoint)}</th><th class="num">${e(text.time)}</th></tr></thead>
<tbody>
${rows}
</tbody></table>
</body></html>`
}
