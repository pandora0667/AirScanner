import { describe, expect, it } from 'vitest'
import { qualityAdvice } from '@shared/advice'
import { byPresence, csvCell, renderCsv, renderDevicesCsv } from '@shared/csv'
import { DEFAULT_SETTINGS, favoriteKey, mergeSettings, sanitizeSettings } from '@shared/defaults'
import { fitPathLoss, interpolate, recommendPlacement, surveyStats, type PlanPoint, heatGrid, metricScale, metricValue, scalePosition, scaleTicks } from '@shared/heatmap'
import { fmt, getDictionary, relativeTime, resolveLanguage } from '@shared/i18n'
import { en } from '@shared/i18n/en'
import { ko } from '@shared/i18n/ko'
import {
  MAX_REMEMBERED_NAMES,
  MAX_DEVICE_LABELS,
  MAX_REMEMBERED_NETWORKS,
  cleanLabel,
  deviceTable,
  hostRange,
  hostnameFrom,
  neighborMac,
  neighborTable,
  onSameSubnet,
  parseArpTable,
  rememberNames,
  rememberNetwork,
  setLabel,
  validNeighbors,
} from '@shared/lan'
import { smtpTransport } from '@shared/mail'
import { summarizePings } from '@shared/ping'
import { isPngDataUrl, renderSurveyHtml, surveyFileName } from '@shared/survey-report'
import { nextRun } from '@shared/schedule'
import { normalizeMac, rssiBars, rssiPercent, rssiQuality } from '@shared/signal'
import type { QualityResult, Settings } from '@shared/types'
import { network } from './helpers'

describe('signal ratings', () => {
  it('rates signal strength', () => {
    expect([-45, -55, -65, -75, -85].map(rssiQuality)).toEqual(['excellent', 'good', 'fair', 'weak', 'poor'])
    expect([-50, -60, -70, -85, -95].map(rssiBars)).toEqual([4, 3, 2, 1, 0])
    expect([-100, -75, -50, -30].map(rssiPercent)).toEqual([0, 50, 100, 100])
    expect(normalizeMac('A:1b:C:0:ff:9')).toBe('0a:1b:0c:00:ff:09')
  })
})

describe('heatmap', () => {
  const router = { x: 0.3, y: 0.4 }
  // A room measured on a grid, signal falling off with distance from the router.
  const survey: PlanPoint[] = []
  for (const x of [0.1, 0.5, 0.9, 1.3]) {
    for (const y of [0.1, 0.5, 0.9]) {
      survey.push({ x, y, rssi: -40 - 30 * Math.log10(Math.max(0.03, Math.hypot(x - router.x, y - router.y))) })
    }
  }

  it('interpolates between measurements', () => {
    const points = [{ x: 0, y: 0, rssi: -40 }, { x: 1, y: 0, rssi: -80 }]
    expect(interpolate(points, 0, 0)).toBe(-40)
    expect(interpolate(points, 0.5, 0)).toBeCloseTo(-60, 5)
    expect(interpolate(points, 0.1, 0)!).toBeGreaterThan(-45)
    expect(interpolate([], 0, 0)).toBeNull()
  })

  it('summarizes coverage', () => {
    expect(surveyStats([])).toBeNull()
    expect(surveyStats([{ rssi: -50 }, { rssi: -60 }, { rssi: -70 }, { rssi: -80 }])).toEqual({ count: 4, min: -80, max: -50, avg: -65, goodShare: 0.5, weakShare: 0.25 })
  })

  it('recovers the router position and decay from measurements', () => {
    const model = fitPathLoss(survey, 1.4, null)!
    expect(model.routerEstimated).toBe(true)
    expect(Math.hypot(model.router.x - router.x, model.router.y - router.y)).toBeLessThan(0.08)
    expect(model.exponent).toBeCloseTo(3, 0)
    expect(model.rmse).toBeLessThan(2)

    const marked = fitPathLoss(survey, 1.4, router)!
    expect(marked.routerEstimated).toBe(false)
    expect(marked.exponent).toBeCloseTo(3, 1)
    expect(marked.rmse).toBeLessThan(0.5)
  })

  it('suggests a more central position for an off-center router', () => {
    const advice = recommendPlacement(survey, 1.4, router)!
    expect(advice.alreadyOptimal).toBe(false)
    expect(advice.gain).toBeGreaterThan(2)
    expect(advice.position.x).toBeGreaterThan(0.5)
    expect(advice.position.x).toBeLessThan(0.9)
    expect(advice.predicted.min).toBeGreaterThan(advice.current.min)
    expect(advice.lowConfidence).toBe(false)
  })

  it('leaves a central router where it is', () => {
    const center = { x: 0.7, y: 0.5 }
    const centered = survey.map((p) => ({ ...p, rssi: -40 - 30 * Math.log10(Math.max(0.03, Math.hypot(p.x - center.x, p.y - center.y))) }))
    expect(recommendPlacement(centered, 1.4, center)!.alreadyOptimal).toBe(true)
  })

  it('declines to advise from too little or too uniform data', () => {
    expect(recommendPlacement(survey.slice(0, 3), 1.4, null)).toBeNull()
    expect(recommendPlacement(survey.map((p) => ({ ...p, rssi: -60 })), 1.4, null)).toBeNull()
  })
})

describe('heatmap layers', () => {
  const point = { rssi: -60, noise: -92 as number | null, txRate: 866 as number | null }

  it('gives a measurement its value on each layer, or none when it was not recorded', () => {
    expect(metricValue(point, 'rssi')).toBe(-60)
    expect(metricValue(point, 'snr')).toBe(32)
    expect(metricValue(point, 'rate')).toBe(866)
    expect(metricValue({ ...point, noise: null }, 'snr')).toBeNull()
    // The radio reports 0 for a noise or a rate it does not know.
    expect(metricValue({ ...point, noise: 0 }, 'snr')).toBeNull()
    expect(metricValue({ ...point, txRate: 0 }, 'rate')).toBeNull()
    expect(metricValue({ ...point, txRate: null }, 'rate')).toBeNull()
  })

  it('uses fixed scales where a level means the same everywhere, and a relative one for the link rate', () => {
    expect(metricScale('rssi')).toEqual({ min: -90, mid: -67, max: -40, unit: 'dBm' })
    expect(metricScale('snr')).toEqual({ min: 5, mid: 25, max: 45, unit: 'dB' })
    expect(metricScale('rate', [144, 866, 573])).toEqual({ min: 0, mid: 450, max: 900, unit: 'Mbps' })
    expect(metricScale('rate', [2882])).toMatchObject({ max: 3000 })
    expect(metricScale('rate', [54])).toMatchObject({ max: 100, mid: 50 })
    expect(metricScale('rate', [])).toMatchObject({ max: 100 })
  })

  it('places values on a scale with the just-good-enough level in the middle', () => {
    const scale = metricScale('rssi')
    expect(scalePosition(-90, scale)).toBe(0)
    expect(scalePosition(-67, scale)).toBe(0.5)
    expect(scalePosition(-40, scale)).toBe(1)
    expect(scalePosition(-78.5, scale)).toBeCloseTo(0.25, 5)
    expect(scalePosition(-53.5, scale)).toBeCloseTo(0.75, 5)
    // Off the ends is the end.
    expect(scalePosition(-120, scale)).toBe(0)
    expect(scalePosition(-10, scale)).toBe(1)
    expect(scaleTicks(scale)).toEqual([-90, -78, -67, -53, -40])
    expect(scaleTicks(metricScale('snr'))).toEqual([5, 15, 25, 35, 45])
  })

  it('estimates the value between measurements, and trusts it only near them', () => {
    const samples = [
      { x: 0.1, y: 0.1, value: -40 },
      { x: 0.3, y: 0.1, value: -50 },
      { x: 0.1, y: 0.3, value: -60 },
    ]
    const grid = heatGrid(samples, 1, 20)!
    expect(grid.rows).toBe(20)
    const at = (x: number, y: number) => Math.floor(y * 20) * 20 + Math.floor(x * 20)
    // At a measurement the estimate is that measurement; between two, between them.
    // (The cell's centre is a little off the measurement, so not exactly.)
    expect(Math.abs(grid.values[at(0.1, 0.1)] + 40)).toBeLessThan(1.5)
    expect(grid.values[at(0.2, 0.1)]).toBeGreaterThan(-50)
    expect(grid.values[at(0.2, 0.1)]).toBeLessThan(-40)
    expect(grid.trust[at(0.1, 0.1)]).toBe(1)
    // The far corner was never measured: nothing confident is painted there.
    expect(grid.trust[at(0.95, 0.95)]).toBe(0)
    expect([...grid.trust].every((value) => value >= 0 && value <= 1)).toBe(true)
    // A wide plan has fewer rows than columns; too few measurements make no map.
    expect(heatGrid(samples, 2, 40)!.rows).toBe(20)
    expect(heatGrid(samples.slice(0, 2), 1, 20)).toBeNull()
  })
})

describe('survey export', () => {
  const survey = {
    id: 's1',
    name: '<b>1층</b> & "거실"',
    createdAt: 0,
    updatedAt: 0,
    ssid: 'Home',
    floorPlan: null,
    aspect: 1.5,
    router: null,
    points: [
      { id: 'p1', x: 0.25, y: 0.5, rssi: -52.4, noise: -92, txRate: 866, bssid: '60:cf:84:fa:22:60', t: Date.parse('2026-12-07T01:02:03Z') },
      { id: 'p2', x: 1, y: 0, rssi: -71, noise: null, txRate: null, bssid: null, t: Date.parse('2026-12-07T01:03:00Z') },
    ],
  }
  const text = { caption: '신호 · 측정 2개 <script>', position: '위치', signal: '신호', noise: '잡음', snr: 'SNR', rate: '링크 속도', accessPoint: 'AP', time: '시각', notAvailable: '—' }
  const picture = `data:image/png;base64,${Buffer.from('not really a picture').toString('base64')}`

  it('names the file after the survey, with nothing a file system would choke on', () => {
    expect(surveyFileName('1층 거실', 'png')).toBe('1층 거실.png')
    expect(surveyFileName('a/b\\c:d*e?"f<g>h|i', 'pdf')).toBe('a b c d e f g h i.pdf')
    expect(surveyFileName('  ..hidden  ', 'png')).toBe('hidden.png')
    expect(surveyFileName('line\nbreak\u202e', 'png')).toBe('line break.png')
    expect(surveyFileName('///', 'pdf')).toBe('AirScanner survey.pdf')
    expect(surveyFileName('x'.repeat(200), 'png')).toHaveLength(84)
  })

  it('takes only a PNG data URL of a sensible size for a picture', () => {
    expect(isPngDataUrl(picture, 1024)).toBe(true)
    expect(isPngDataUrl(picture, 10)).toBe(false)
    for (const other of ['data:image/svg+xml;base64,AAAA', 'data:image/png;base64,<script>', 'data:image/png;base64,AA AA', 'file:///etc/passwd', 'https://example.com/x.png', '', null, 5, {}]) {
      expect(isPngDataUrl(other, 1024)).toBe(false)
    }
  })

  it('lists every measurement under the picture, with nothing of the user\'s text read as markup', () => {
    const html = renderSurveyHtml(survey, picture, text, 'ko-KR')
    expect(html).toContain('<h1>&lt;b&gt;1층&lt;/b&gt; &amp; &quot;거실&quot;</h1>')
    expect(html).toContain('<p>신호 · 측정 2개 &lt;script&gt;</p>')
    expect(html).not.toContain('<script')
    expect(html).toContain(`<img src="${picture}" alt="">`)
    // First measurement: every value; second: the ones the radio did not report are marked.
    expect(html).toContain('<td class="num">25%, 50%</td>')
    expect(html).toContain('<td class="num">-52 dBm</td>')
    expect(html).toContain('<td class="num">40 dB</td>')
    expect(html).toContain('<td class="num">866 Mbps</td>')
    expect(html).toContain('<td class="mono">60:cf:84:fa:22:60</td>')
    expect(html.match(/<tr>/g)).toHaveLength(3)
    expect(html.match(/<td class="num">—<\/td>/g)).toHaveLength(3)
    expect(html).toContain('<td class="mono">—</td>')
  })
})

describe('qualityAdvice', () => {
  const ping = (avgMs: number, loss = 0, jitterMs = 1) => ({ target: 'x', sent: 20, received: Math.round(20 * (1 - loss)), loss, minMs: avgMs, avgMs, maxMs: avgMs, jitterMs })
  const result = (overrides: Partial<QualityResult> = {}): QualityResult => ({
    id: '1',
    t: 0,
    ssid: 'home',
    bssid: null,
    rssi: -50,
    noise: -92,
    txRate: 866,
    channel: network({ band: '5', channelNumber: 36, width: 80 }).channel,
    gateway: ping(3),
    internet: ping(12),
    downloadMbps: 400,
    uploadMbps: 100,
    errors: {},
    ...overrides,
  })
  const keys = (r: QualityResult) => qualityAdvice(r).map((a) => a.key)

  it('reports a healthy connection as such', () => {
    expect(keys(result())).toEqual(['all-good'])
  })

  it('separates Wi-Fi problems from provider problems', () => {
    // Trouble on the Wi-Fi hop shows up beyond it too; only the root cause is reported.
    expect(keys(result({ gateway: ping(4, 0.1), internet: ping(15, 0.1) }))).toEqual(['wifi-unstable'])
    expect(keys(result({ gateway: ping(60, 0, 35), internet: ping(70, 0, 38) }))).toContain('wifi-unstable')
    // With no internet reading, the router's own figures are all there is.
    expect(keys(result({ gateway: ping(4, 0.1), internet: null, downloadMbps: null, uploadMbps: null }))).toEqual(['wifi-unstable'])
    expect(keys(result({ internet: ping(15, 0.05) }))).toEqual(['internet-loss'])
    expect(keys(result({ internet: ping(180) }))).toEqual(['high-latency'])
    expect(keys(result({ internet: ping(20, 0, 45) }))).toEqual(['high-jitter'])
  })

  it('does not blame Wi-Fi for a router that answers pings slowly', () => {
    // Real measurement: the router took longer to answer than a server on the internet,
    // which is impossible for the hop itself and typical of ICMP deprioritization.
    const advice = qualityAdvice(result({ gateway: ping(36.8, 0, 42.1), internet: ping(15.8, 0, 19.4) }))
    expect(advice.map((a) => a.key)).toEqual(['all-good', 'router-ping-slow'])
    expect(advice[1]).toMatchObject({ tone: 'info', params: { router: '36.8', internet: '15.8' } })
    // Loss at the router alone is likewise not evidence against the link.
    expect(keys(result({ gateway: ping(4, 0.1) }))).toEqual(['all-good'])
  })

  it('says when the test did not go out over Wi-Fi, and then blames Wi-Fi for nothing', () => {
    const wired = { interfaceName: 'en5', kind: 'other' } as const
    const advice = qualityAdvice(result({ route: wired }))
    expect(advice[0]).toEqual({ key: 'not-wifi', tone: 'warn', params: { interface: 'en5' } })
    // Not "all good" either: the figures are fine, but they are not the Wi-Fi network's.
    expect(advice.map((a) => a.key)).toEqual(['not-wifi'])
    // A weak signal, a noisy channel, a slow first hop, a narrow channel, a link far
    // faster than the download: none of it had a part in a test that went by cable.
    const troubled = result({ route: wired, rssi: -82, noise: -85, gateway: ping(60, 0.1, 40), internet: ping(70, 0.1, 40), downloadMbps: 20, channel: network({ band: '2.4', channelNumber: 6, width: 20 }).channel })
    expect(keys(troubled)).toEqual(['not-wifi', 'internet-loss', 'high-jitter', 'slow-download'])
    expect(keys({ ...troubled, route: undefined })).toEqual(expect.arrayContaining(['weak-signal', 'wifi-unstable', 'use-faster-band']))
  })

  it('says when the test went through a VPN, and then reads the speed as the VPN\'s too', () => {
    const vpn = { interfaceName: 'utun4', kind: 'vpn' } as const
    expect(qualityAdvice(result({ route: vpn }))).toEqual([{ key: 'via-vpn', tone: 'warn', params: { interface: 'utun4' } }])
    // The Wi-Fi link is still part of the way: what is wrong with it is still said.
    expect(keys(result({ route: vpn, rssi: -80 }))).toEqual(['via-vpn', 'weak-signal'])
    // But a download far below the link's rate points at the VPN as much as at the provider.
    expect(keys(result({ downloadMbps: 60 }))).toContain('isp-bottleneck')
    expect(keys(result({ route: vpn, downloadMbps: 60 }))).toEqual(['via-vpn'])
    // And the first hop may be the tunnel's: its figures are not held against Wi-Fi.
    expect(keys(result({ route: vpn, gateway: ping(60, 0.1, 40), internet: ping(70, 0.1, 40) }))).toEqual(['via-vpn', 'internet-loss', 'high-jitter'])
  })

  it('reads a test over Wi-Fi, and an older result that does not say, as before', () => {
    const overWifi = { interfaceName: 'en1', kind: 'wifi' } as const
    for (const overrides of [{}, { rssi: -80 }, { gateway: ping(4, 0.1), internet: ping(15, 0.1) }, { downloadMbps: 60 }, { gateway: ping(36.8, 0, 42.1), internet: ping(15.8, 0, 19.4) }]) {
      expect(qualityAdvice(result({ ...overrides, route: overWifi }))).toEqual(qualityAdvice(result(overrides)))
      expect(qualityAdvice(result({ ...overrides, route: null }))).toEqual(qualityAdvice(result(overrides)))
    }
  })

  it('explains weak signal and interference', () => {
    expect(keys(result({ rssi: -80 }))).toContain('weak-signal')
    expect(keys(result({ rssi: -70 }))).toContain('fair-signal')
    expect(keys(result({ rssi: -60, noise: -75 }))).toContain('low-snr')
  })

  it('tells a slow line from a slow link', () => {
    expect(keys(result({ downloadMbps: 90 }))).toEqual(['all-good', 'isp-bottleneck'])
    expect(keys(result({ downloadMbps: 8, txRate: 30 }))).toContain('slow-download')
    expect(keys(result({ uploadMbps: 2 }))).toContain('slow-upload')
    expect(keys(result({ channel: network({ band: '2.4' }).channel }))).toContain('use-faster-band')
    expect(keys(result({ channel: network({ band: '5', channelNumber: 36, width: 20 }).channel }))).toContain('narrow-channel')
  })
})

describe('settings', () => {
  it('merges patches deeply without disturbing siblings', () => {
    const next = mergeSettings(DEFAULT_SETTINGS, { notifications: { signalThreshold: -80 }, report: { email: { to: 'a@b.c' } } })
    expect(next.notifications).toEqual({ ...DEFAULT_SETTINGS.notifications, signalThreshold: -80 })
    expect(next.report.email).toEqual({ ...DEFAULT_SETTINGS.report.email, to: 'a@b.c' })
    expect(next.report.frequency).toBe('daily')
  })

  it('accepts null for nullable fields and replaces arrays whole', () => {
    const withFolder = mergeSettings(DEFAULT_SETTINGS, { report: { folder: '/tmp/reports', lastRunAt: 123 } })
    expect(withFolder.report).toMatchObject({ folder: '/tmp/reports', lastRunAt: 123 })
    expect(mergeSettings(withFolder, { report: { folder: null } }).report.folder).toBeNull()
    expect(mergeSettings(DEFAULT_SETTINGS, { columns: ['bssid'] }).columns).toEqual(['bssid'])
  })

  it('discards unknown keys and wrongly typed values from stored data', () => {
    const stored = { theme: 42, scanIntervalSec: '15', bogus: true, notifications: 'yes', favorites: 'none' }
    const merged = mergeSettings(DEFAULT_SETTINGS, stored)
    expect(merged).toEqual(DEFAULT_SETTINGS)
    expect(mergeSettings(DEFAULT_SETTINGS, null)).toEqual(DEFAULT_SETTINGS)
  })

  it('clamps values to what the app supports', () => {
    const wild = {
      ...DEFAULT_SETTINGS,
      language: 'fr',
      scanIntervalSec: 1,
      retainLostSec: 7,
      columns: ['bssid', 'nonsense', 'signal'],
      notifications: { ...DEFAULT_SETTINGS.notifications, signalThreshold: -200 },
      report: { ...DEFAULT_SETTINGS.report, time: '25:99', weekday: 9, formats: ['pdf', 'exe'], email: { ...DEFAULT_SETTINGS.report.email, port: 99999 } },
    } as unknown as Settings
    const clean = sanitizeSettings(wild)
    expect(clean).toMatchObject({ language: 'system', scanIntervalSec: 15, retainLostSec: 120, columns: ['signal', 'bssid'] })
    expect(clean.notifications.signalThreshold).toBe(-90)
    expect(clean.report).toMatchObject({ time: '09:00', weekday: 6, formats: ['pdf'] })
    expect(clean.report.email.port).toBe(65535)
  })

  it('keys favorites by name, or by address for hidden networks', () => {
    expect(favoriteKey({ ssid: 'home', bssid: 'aa', id: 'aa' })).toBe('ssid:home')
    expect(favoriteKey({ ssid: null, bssid: 'aa', id: 'aa' })).toBe('bssid:aa')
  })
})

describe('i18n', () => {
  const shape = (value: unknown): unknown =>
    Array.isArray(value) ? value.map(shape) : typeof value === 'object' && value !== null ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shape(v)])) : typeof value

  const placeholders = (value: unknown, path = ''): [string, string][] =>
    typeof value === 'string'
      ? [[path, [...value.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',')]]
      : Object.entries(value as object).flatMap(([k, v]) => placeholders(v, `${path}.${k}`))

  it('has the same keys and list lengths in every language', () => {
    expect(shape(ko)).toEqual(shape(en))
  })

  it('uses the same placeholders in every language', () => {
    expect(placeholders(ko)).toEqual(placeholders(en))
  })

  it('formats and resolves', () => {
    expect(fmt('{a} and {b} and {missing}', { a: 1, b: 'two' })).toBe('1 and two and {missing}')
    expect(resolveLanguage('system', ['fr-FR', 'ko-KR', 'en-US'])).toBe('ko')
    expect(resolveLanguage('system', ['de'])).toBe('en')
    expect(resolveLanguage('en', ['ko-KR'])).toBe('en')
    const t = getDictionary('en')
    expect(relativeTime(t, 1000, 2000)).toBe('just now')
    expect(relativeTime(t, 0, 42_000)).toBe('42s ago')
    expect(relativeTime(t, 0, 3 * 3600_000)).toBe('3h ago')
  })
})

describe('local network helpers', () => {
  it('lists the hosts of a subnet', () => {
    const { subnet, hosts, truncated } = hostRange('192.168.10.130', 24)
    expect(subnet).toBe('192.168.10.0/24')
    expect(hosts).toHaveLength(254)
    expect(hosts[0]).toBe('192.168.10.1')
    expect(hosts[253]).toBe('192.168.10.254')
    expect(truncated).toBe(false)
    expect(hostRange('10.0.0.5', 30).hosts).toEqual(['10.0.0.5', '10.0.0.6'])
  })

  it('narrows a very large subnet to the local /24', () => {
    const { subnet, hosts, truncated } = hostRange('10.20.30.40', 8)
    expect(subnet).toBe('10.20.30.0/24')
    expect(hosts).toHaveLength(254)
    expect(truncated).toBe(true)
    expect(hostRange('172.16.5.9', 22)).toMatchObject({ subnet: '172.16.4.0/22', truncated: false })
  })

  it('probes the router too when it lies outside the part of a large network that is scanned', () => {
    const { hosts, subnet, truncated } = hostRange('10.20.30.40', 16, '10.20.0.1')
    expect({ subnet, truncated, count: hosts.length, last: hosts[254] }).toEqual({ subnet: '10.20.30.0/24', truncated: true, count: 255, last: '10.20.0.1' })
    // Not twice when it is in the range already, and not a router on some other network.
    expect(hostRange('192.168.10.130', 24, '192.168.10.1').hosts).toHaveLength(254)
    expect(hostRange('10.20.30.40', 16, '10.21.0.1').hosts).toHaveLength(254)
    expect(hostRange('10.20.30.40', 16, 'fe80::1').hosts).toHaveLength(254)
    expect(hostRange('10.20.30.40', 16, null).hosts).toHaveLength(254)
    // This Mac is not probed even when it is its own gateway (a point-to-point link).
    expect(hostRange('10.0.0.5', 30, '10.0.0.5').hosts).toEqual(['10.0.0.5', '10.0.0.6'])
  })

  it('tells whether two addresses are on the same network', () => {
    expect(onSameSubnet('192.168.10.1', '192.168.10.130', 24)).toBe(true)
    expect(onSameSubnet('192.168.11.1', '192.168.10.130', 24)).toBe(false)
    expect(onSameSubnet('192.168.11.1', '192.168.10.130', 23)).toBe(true)
    expect(onSameSubnet('10.200.0.1', '10.4.7.20', 8)).toBe(true)
    expect(onSameSubnet('1.1.1.1', '192.168.10.130', 24)).toBe(false)
    expect(onSameSubnet('1.1.1.1', '192.168.10.130', 0)).toBe(true)
    expect(onSameSubnet('192.168.10.130', '192.168.10.130', 32)).toBe(true)
    expect(onSameSubnet('192.168.10.131', '192.168.10.130', 32)).toBe(false)
    // Anything that is not a plain IPv4 address is on no network of ours.
    for (const other of ['2606:4700:4700::1111', 'fe80::1%en1', 'router.lan', '', '192.168.10', '192.168.10.999']) {
      expect(onSameSubnet(other, '192.168.10.130', 24)).toBe(false)
    }
    expect(onSameSubnet('192.168.10.1', '192.168.10.130', 33)).toBe(false)
  })

  it('parses the ARP table for one interface', () => {
    const output = [
      '? (192.168.10.1) at 0:11:22:f:f9:70 on en1 ifscope [ethernet]',
      '? (192.168.10.44) at (incomplete) on en1 ifscope [ethernet]',
      '? (192.168.10.80) at aa:bb:cc:dd:ee:ff on en0 ifscope [ethernet]',
      '? (192.168.10.255) at ff:ff:ff:ff:ff:ff on en1 ifscope [ethernet]',
      '? (224.0.0.251) at 1:0:5e:0:0:fb on en1 ifscope permanent [ethernet]',
      'mac.local (192.168.10.65) at 3c:5a:37:13:7e:9b on en1 ifscope [ethernet]',
    ].join('\n')
    expect([...parseArpTable(output, 'en1')]).toEqual([
      ['192.168.10.1', '00:11:22:0f:f9:70'],
      ['192.168.10.65', '3c:5a:37:13:7e:9b'],
    ])
  })

  it('ignores hidden and broadcast addresses in the ARP table', () => {
    const output = [
      '? (192.168.10.1) at 2:0:0:0:0:0 on en1 ifscope [ethernet]', // what macOS shows when it hides an address
      '? (192.168.10.255) at ff:ff:ff:ff:ff:ff on en1 ifscope [ethernet]',
      '? (192.168.10.9) at (incomplete) on en1 ifscope [ethernet]',
      '? (192.168.10.7) at a4:83:e7:1:2:3 on en1 ifscope [ethernet]',
    ].join('\n')
    expect([...parseArpTable(output, 'en1')]).toEqual([['192.168.10.7', 'a4:83:e7:01:02:03']])
  })

  it('builds the same table from neighbours read directly from the system', () => {
    const neighbors = [
      { ip: '192.168.10.1', mac: '00:11:22:0f:f9:70', interface: 'en1' },
      { ip: '192.168.10.65', mac: '3C:5A:37:13:7E:9B', interface: 'en1' },
      { ip: '192.168.10.20', mac: 'aa:bb:cc:dd:ee:ff', interface: 'en0' }, // another interface
      { ip: '192.168.10.255', mac: 'ff:ff:ff:ff:ff:ff', interface: 'en1' }, // broadcast
      { ip: '224.0.0.251', mac: '01:00:5e:00:00:fb', interface: 'en1' }, // multicast
      { ip: '192.168.10.30', mac: '02:00:00:00:00:00', interface: 'en1' }, // hidden by macOS
      { ip: 'fe80::1', mac: '00:11:22:33:44:55', interface: 'en1' }, // not IPv4
      { ip: '192.168.10.31', mac: 'not-a-mac', interface: 'en1' },
    ]
    expect([...neighborTable(neighbors, 'en1')]).toEqual([
      ['192.168.10.1', '00:11:22:0f:f9:70'],
      ['192.168.10.65', '3c:5a:37:13:7e:9b'],
    ])
    expect(neighborTable(neighbors, 'en9').size).toBe(0)
    expect(neighborTable([], 'en1').size).toBe(0)
  })

  describe('the device table', () => {
    const hosts = hostRange('192.168.10.130', 24).hosts
    const ROUTER = '00:11:22:0f:f9:70'
    const PRIVATE = '5e:aa:bb:63:be:3f' // the address this Mac uses on the network
    const HARDWARE = 'd0:11:e5:89:0c:d3'
    const scan = { arp: '', neighbors: [], interfaceName: 'en1', hosts, self: '192.168.10.130', selfMac: HARDWARE, gateway: '192.168.10.1', answered: 3 }
    const seenByApp = [
      { ip: '192.168.10.1', mac: ROUTER, interface: 'en1' },
      { ip: '192.168.10.50', mac: 'c0:6c:0c:2a:fb:d2', interface: 'en1' },
      { ip: '192.168.10.130', mac: PRIVATE, interface: 'en1' }, // the table has a row for this Mac too
      { ip: '192.168.10.255', mac: 'ff:ff:ff:ff:ff:ff', interface: 'en1' },
      { ip: '192.168.10.60', mac: 'aa:bb:cc:dd:ee:ff', interface: 'en0' },
      { ip: '10.0.0.7', mac: 'aa:bb:cc:dd:ee:01', interface: 'en1' }, // not in the range that was probed
    ]
    const seenByArp = [
      '? (192.168.10.1) at 0:11:22:f:f9:70 on en1 ifscope [ethernet]',
      '? (192.168.10.50) at c0:6c:c:2a:fb:d2 on en1 ifscope [ethernet]',
      '? (192.168.10.130) at 5e:aa:bb:63:be:3f on en1 ifscope permanent [ethernet]',
      '? (192.168.10.255) at ff:ff:ff:ff:ff:ff on en1 ifscope [ethernet]',
      '? (192.168.10.60) at aa:bb:cc:dd:ee:ff on en0 ifscope [ethernet]',
    ].join('\n')
    const expected = [
      ['192.168.10.1', ROUTER],
      ['192.168.10.50', 'c0:6c:0c:2a:fb:d2'],
      ['192.168.10.130', PRIVATE],
    ]

    it('is the app\'s own view when the app was opened normally, where arp comes back empty', () => {
      expect(deviceTable({ ...scan, neighbors: seenByApp })).toEqual({ entries: expected, blocked: false, complete: true })
    })

    it('is what arp shows when the app was started from a terminal, where its own view is empty', () => {
      expect(deviceTable({ ...scan, arp: seenByArp })).toEqual({ entries: expected, blocked: false, complete: true })
    })

    it('lists this Mac once, with the address it uses on the network', () => {
      const { entries } = deviceTable({ ...scan, neighbors: seenByApp })
      expect(entries.filter(([ip]) => ip === '192.168.10.130')).toEqual([['192.168.10.130', PRIVATE]])
      expect(new Set(entries.map(([ip]) => ip)).size).toBe(entries.length)
      // Without a row of its own in the table: the address the system reports, or none.
      const others = seenByApp.filter((neighbor) => neighbor.ip !== '192.168.10.130')
      expect(deviceTable({ ...scan, neighbors: others }).entries.at(-1)).toEqual(['192.168.10.130', HARDWARE])
      expect(deviceTable({ ...scan, neighbors: others, selfMac: null }).entries.at(-1)).toEqual(['192.168.10.130', ''])
    })

    it('prefers the app\'s own view where the two disagree, and fills in from arp what it lacks', () => {
      const { entries } = deviceTable({
        ...scan,
        arp: ['? (192.168.10.50) at 0:0:0:0:0:50 on en1 ifscope [ethernet]', '? (192.168.10.70) at 0:0:0:0:0:70 on en1 ifscope [ethernet]'].join('\n'),
        neighbors: seenByApp,
      })
      expect(Object.fromEntries(entries)).toMatchObject({ '192.168.10.50': 'c0:6c:0c:2a:fb:d2', '192.168.10.70': '00:00:00:00:00:70' })
      // An address macOS hides from one view does not displace the real one from the other.
      const hidden = deviceTable({ ...scan, arp: seenByArp, neighbors: [{ ip: '192.168.10.50', mac: '02:00:00:00:00:00', interface: 'en1' }] })
      expect(Object.fromEntries(hidden.entries)['192.168.10.50']).toBe('c0:6c:0c:2a:fb:d2')
    })

    it('says macOS is hiding the devices when the router is in neither view', () => {
      expect(deviceTable(scan)).toEqual({ entries: [['192.168.10.130', HARDWARE]], blocked: true, complete: false })
      const withoutRouter = seenByApp.filter((neighbor) => neighbor.ip !== '192.168.10.1')
      expect(deviceTable({ ...scan, neighbors: withoutRouter }).blocked).toBe(true)
      // A router on another interface's network is not this network's router.
      expect(deviceTable({ ...scan, neighbors: [{ ip: '192.168.10.1', mac: ROUTER, interface: 'en0' }] }).blocked).toBe(true)
      // No router to look for, or one outside the part of a large subnet that was probed.
      expect(deviceTable({ ...scan, gateway: null }).blocked).toBe(false)
      expect(deviceTable({ ...scan, gateway: '192.168.9.1' }).blocked).toBe(false)
    })

    it('is a full look at the network only when the sweep demonstrably went out', () => {
      // The system's own traffic keeps the router in the table, sweep or no sweep.
      expect(deviceTable({ ...scan, neighbors: seenByApp, answered: 0 })).toMatchObject({ blocked: false, complete: false })
      expect(deviceTable({ ...scan, neighbors: seenByApp, answered: 1 })).toMatchObject({ blocked: false, complete: true })
      expect(deviceTable({ ...scan, answered: 5 })).toMatchObject({ blocked: true, complete: false })
    })
  })

  it('finds one neighbour\'s address, on the interface asked about first', () => {
    const neighbors = [
      { ip: '192.168.0.1', mac: 'aa:aa:aa:00:00:01', interface: 'en0' }, // the Ethernet network's router
      { ip: '192.168.0.1', mac: 'BB:BB:BB:00:00:01', interface: 'en1' }, // the Wi-Fi network's, same address
      { ip: '192.168.0.9', mac: 'cc:cc:cc:00:00:09', interface: 'en0' },
      { ip: '192.168.0.7', mac: '02:00:00:00:00:00', interface: 'en1' },
      { ip: '192.168.0.7', mac: 'dd:dd:dd:00:00:07', interface: 'en0' },
      { ip: '192.168.0.255', mac: 'ff:ff:ff:ff:ff:ff', interface: 'en1' },
    ]
    expect(neighborMac(neighbors, '192.168.0.1', 'en1')).toBe('bb:bb:bb:00:00:01')
    expect(neighborMac(neighbors, '192.168.0.1', 'en0')).toBe('aa:aa:aa:00:00:01')
    expect(neighborMac(neighbors, '192.168.0.1', null)).toBe('aa:aa:aa:00:00:01')
    // Known only on the other interface (the same router, reached over Ethernet): better than nothing.
    expect(neighborMac(neighbors, '192.168.0.9', 'en1')).toBe('cc:cc:cc:00:00:09')
    // A hidden address is no answer, whichever interface it is on.
    expect(neighborMac(neighbors, '192.168.0.7', 'en1')).toBe('dd:dd:dd:00:00:07')
    expect(neighborMac(neighbors, '192.168.0.255', 'en1')).toBeNull()
    expect(neighborMac(neighbors, '192.168.0.2', 'en1')).toBeNull()
    expect(neighborMac([], '192.168.0.1', 'en1')).toBeNull()
  })

  it('keeps only well-formed entries of what the native module returns', () => {
    const entry = { ip: '192.168.10.1', mac: '00:11:22:0f:f9:70', interface: 'en1' }
    expect(validNeighbors([entry, null, 'text', 7, { ip: '192.168.10.2' }, { ...entry, mac: 5 }, { ...entry, interface: undefined }, [entry]])).toEqual([entry])
    expect(validNeighbors(undefined)).toEqual([])
    expect(validNeighbors({ length: 1, 0: entry })).toEqual([])
  })

  it('takes a host name from a lookup, and never a tool\'s complaint', () => {
    expect(hostnameFrom('office-nas.local.')).toBe('office-nas')
    expect(hostnameFrom('printer.lan')).toBe('printer')
    expect(hostnameFrom('office_nas.home')).toBe('office_nas')
    expect(hostnameFrom('host.example.com.\n')).toBe('host.example.com')
    expect(hostnameFrom('xn--9t4b11yi5a.local.')).toBe('xn--9t4b11yi5a')
    expect(hostnameFrom('Aqara-Hub-M3-ED43.local.\nother.local.')).toBe('Aqara-Hub-M3-ED43')
    // What dig prints, on its standard output, when nothing answers or the answer is broken.
    expect(hostnameFrom(';; connection timed out; no servers could be reached')).toBeNull()
    expect(hostnameFrom(';; communications error to 224.0.0.251#5353: timed out\n')).toBeNull()
    expect(hostnameFrom(';; Got bad packet: bad label type\n63 bytes\n00 00 84 00 00 00 00 01\n')).toBeNull()
    // A warning first, the answer after it.
    expect(hostnameFrom(';; Warning: something\niPad-2.local.\n')).toBe('iPad-2')
    expect(hostnameFrom('\n192.168.10.7\nprinter.local.\n')).toBe('printer')
    expect(hostnameFrom('192.168.10.7')).toBeNull()
    expect(hostnameFrom('two words.local.')).toBeNull()
    expect(hostnameFrom(`${'a'.repeat(254)}`)).toBeNull()
    expect(hostnameFrom('')).toBeNull()
    expect(hostnameFrom(undefined)).toBeNull()
  })

  it('reads names the way DNS tools escape them', () => {
    // dig and Node's resolver print anything beyond plain ASCII as \DDD bytes of UTF-8 and
    // other signs with a backslash before them. dig writes a space as \032; Node's resolver
    // leaves it, and the scan escapes it before asking here (see tests/devices.test.ts).
    expect(hostnameFrom(String.raw`\236\132\156\236\158\172-\235\167\165.local.`)).toBe('서재-맥')
    expect(hostnameFrom(String.raw`caf\195\169.local`)).toBe('café')
    expect(hostnameFrom(String.raw`Living\032Room.local.`)).toBe('Living Room')
    expect(hostnameFrom(String.raw`TV\(2\).local.`)).toBe('TV(2)')
    expect(hostnameFrom(String.raw`v1\.2-box.local.`)).toBe('v1.2-box')
    expect(hostnameFrom("Kim's-iPhone.local")).toBe("Kim's-iPhone")
    // Escaped or not, still only names: no control characters, no broken text, no prose.
    expect(hostnameFrom(String.raw`evil\010name.local.`)).toBeNull()
    expect(hostnameFrom(String.raw`\255\254.local.`)).toBeNull()
    expect(hostnameFrom(String.raw`\059\059\032connection\032timed\032out.local.`)).toBeNull()
    expect(hostnameFrom(String.raw`\032padded.local.`)).toBeNull()
    expect(hostnameFrom(String.raw`<script>.local.`)).toBeNull()
  })

  describe('remembered names', () => {
    const A = 'aa:aa:aa:00:00:01'
    const B = 'bb:bb:bb:00:00:02'
    const C = 'cc:cc:cc:00:00:03'

    it('gives a silent device the name it gave before, and a speaking one the name it gives now', () => {
      const result = rememberNames({ [A]: 'old-a', [B]: 'kept-b' }, [['10.0.0.1', A], ['10.0.0.2', B], ['10.0.0.3', C]], ['new-a', null, null])
      expect(result.names).toEqual(['new-a', 'kept-b', null])
      expect(result.remembered).toEqual({ [A]: 'new-a', [B]: 'kept-b' })
    })

    it('keeps the names of devices that are away', () => {
      expect(rememberNames({ [A]: 'a', [B]: 'b' }, [['10.0.0.3', C]], ['c']).remembered).toEqual({ [A]: 'a', [B]: 'b', [C]: 'c' })
      expect(rememberNames({ [A]: 'a' }, [], []).remembered).toEqual({ [A]: 'a' })
    })

    it('neither names nor remembers a device without a hardware address', () => {
      const result = rememberNames({ '': 'nobody', [A]: 'a' }, [['10.0.0.9', ''], ['10.0.0.8', '']], [null, 'spoke'])
      expect(result.names).toEqual([null, 'spoke'])
      expect(result.remembered[A]).toBe('a')
      expect(Object.values(result.remembered)).not.toContain('spoke')
    })

    it('ignores what is not a name in what was stored', () => {
      const stored = { [A]: 7, [B]: '', [C]: 'c', extra: null } as Record<string, unknown>
      const result = rememberNames(stored, [['10.0.0.1', A], ['10.0.0.2', B], ['10.0.0.3', C]], [null, null, null])
      expect(result.names).toEqual([null, null, 'c'])
      expect(result.remembered).toEqual({ [C]: 'c' })
    })

    it('does not pass a name between rows that share a hardware address', () => {
      // Three addresses behind one hardware address, one of them answering.
      const rows: [string, string][] = [['10.0.0.60', A], ['10.0.0.61', A], ['10.0.0.62', A], ['10.0.0.7', B]]
      const first = rememberNames({}, rows, [null, 'phone', null, 'b'])
      expect(first.names).toEqual([null, 'phone', null, 'b'])
      expect(first.remembered).toEqual({ [B]: 'b' })
      // Nor is a name remembered from before handed to them, or lost.
      const later = rememberNames({ [A]: 'extender', [B]: 'b' }, rows, [null, null, null, null])
      expect(later.names).toEqual([null, null, null, 'b'])
      expect(later.remembered).toEqual({ [A]: 'extender', [B]: 'b' })
    })

    it('keeps its order through storing and loading, so the oldest still goes first', () => {
      const mac = (index: number) => `02:00:00:${[index >> 16, index >> 8, index].map((byte) => (byte & 0xff).toString(16).padStart(2, '0')).join(':')}`
      const full = Object.fromEntries(Array.from({ length: MAX_REMEMBERED_NAMES }, (_, index) => [mac(index), `device-${index}`]))
      // The oldest answers again, with its name: that makes it the newest.
      const heard = rememberNames(full, [['10.0.0.1', mac(0)]], ['device-0']).remembered
      const stored = JSON.parse(JSON.stringify(heard)) as Record<string, string>
      const next = rememberNames(stored, [['10.0.0.2', A]], ['a']).remembered
      expect(Object.keys(next)).toHaveLength(MAX_REMEMBERED_NAMES)
      expect(next[mac(0)]).toBe('device-0')
      expect(next[mac(1)]).toBeUndefined()
      expect(next[A]).toBe('a')
    })

    it('remembers a limited number of networks, the most recently scanned ones', () => {
      let networks: Record<string, number> = {}
      for (let index = 0; index < MAX_REMEMBERED_NETWORKS + 3; index++) networks = rememberNetwork(networks, `network-${index}`, index)
      expect(Object.keys(networks)).toHaveLength(MAX_REMEMBERED_NETWORKS)
      expect(networks['network-0']).toBeUndefined()
      expect(networks['network-2']).toBeUndefined()
      expect(networks['network-3']).toBe(3)
      // Scanning an old one again makes it the newest, so it outlives the others.
      networks = rememberNetwork(networks, 'network-3', 33)
      expect(Object.keys(networks).at(-1)).toBe('network-3')
      networks = rememberNetwork(networks, 'another', 0)
      expect(networks['network-3']).toBe(33)
      expect(networks['network-4']).toBeUndefined()
      expect(Object.keys(networks)).toHaveLength(MAX_REMEMBERED_NETWORKS)
    })

    it('lets go of the names not heard or used for longest once there are too many', () => {
      const mac = (index: number) => `02:00:00:${[index >> 16, index >> 8, index].map((byte) => (byte & 0xff).toString(16).padStart(2, '0')).join(':')}`
      const many = Object.fromEntries(Array.from({ length: MAX_REMEMBERED_NAMES }, (_, index) => [mac(index), `device-${index}`]))
      // The oldest one is on the network and silent: being used keeps it. Two new ones arrive.
      const result = rememberNames(many, [['10.0.0.1', mac(0)], ['10.0.0.2', A], ['10.0.0.3', B]], [null, 'a', 'b'])
      expect(result.names).toEqual(['device-0', 'a', 'b'])
      expect(Object.keys(result.remembered)).toHaveLength(MAX_REMEMBERED_NAMES)
      expect(result.remembered).toMatchObject({ [mac(0)]: 'device-0', [A]: 'a', [B]: 'b' })
      // The two that go are the next oldest.
      expect(result.remembered[mac(1)]).toBeUndefined()
      expect(result.remembered[mac(2)]).toBeUndefined()
      expect(result.remembered[mac(3)]).toBe('device-3')
    })
  })

  describe('names the user gives', () => {
    const A = 'aa:aa:aa:00:00:01'
    const B = 'bb:bb:bb:00:00:02'

    it('are kept as one clean line of a sensible length', () => {
      expect(cleanLabel('  거실   TV \n')).toBe('거실 TV')
      expect(cleanLabel('a\u0000b\tc\u200bd\u202ee')).toBe('a b c d e')
      expect(cleanLabel('x'.repeat(100))).toHaveLength(64)
      expect(cleanLabel(`${'x'.repeat(63)}   tail`)).toBe('x'.repeat(63))
      for (const nothing of ['', '   ', '\u200b\u202e', 7, null, undefined, {}]) expect(cleanLabel(nothing)).toBe('')
    })

    it('are set, changed and removed by hardware address', () => {
      const one = setLabel({}, A, ' Printer ')!
      expect(one).toEqual({ [A]: 'Printer' })
      const two = setLabel(one, B, 'NAS')!
      expect(setLabel(two, A, 'Office printer')).toEqual({ [B]: 'NAS', [A]: 'Office printer' })
      expect(setLabel(two, A, '  ')).toEqual({ [B]: 'NAS' })
      // Not an address: nothing changes, and the caller is told so.
      for (const mac of ['', 'printer', A.toUpperCase(), 'aa:aa:aa:00:00', null, 5]) expect(setLabel(two, mac, 'x')).toBeNull()
      // Whatever was stored that is not a name is dropped on the way.
      expect(setLabel({ [A]: 'ok', [B]: 3, extra: '' } as Record<string, unknown>, 'cc:cc:cc:00:00:03', 'new')).toEqual({ [A]: 'ok', 'cc:cc:cc:00:00:03': 'new' })
    })

    it('are limited in number, the ones set longest ago going first', () => {
      const mac = (index: number) => `02:00:00:${[index >> 16, index >> 8, index].map((byte) => (byte & 0xff).toString(16).padStart(2, '0')).join(':')}`
      let labels: Record<string, string> = {}
      for (let index = 0; index < MAX_DEVICE_LABELS; index++) labels = { ...labels, [mac(index)]: `device ${index}` }
      // Renaming the oldest makes it the newest; one more then pushes out the next oldest.
      labels = setLabel(labels, mac(0), 'renamed')!
      labels = setLabel(labels, A, 'one more')!
      expect(Object.keys(labels)).toHaveLength(MAX_DEVICE_LABELS)
      expect(labels[mac(0)]).toBe('renamed')
      expect(labels[mac(1)]).toBeUndefined()
      expect(labels[mac(2)]).toBe('device 2')
    })
  })

  it('writes the device list as CSV, with the user\'s names first and nothing a spreadsheet would run', () => {
    const device = { ip: '192.168.10.50', mac: 'c0:6c:0c:2a:fb:d2', hostname: 'iPhone', vendor: 'Apple', localMac: false, isSelf: false, isGateway: false, isNew: true, firstSeen: Date.parse('2026-12-07T01:02:03Z') }
    const csv = renderDevicesCsv([
      { ...device, label: 'Kim, phone' },
      { ...device, ip: '192.168.10.1', mac: '', hostname: '=HYPERLINK("http://x")', vendor: null, isGateway: true, isNew: false, label: null },
    ])
    expect(csv.startsWith('\uFEFF')).toBe(true)
    const lines = csv.slice(1).trimEnd().split('\r\n')
    expect(lines[0]).toBe('Name,Name given by the device,IP address,MAC address,Manufacturer,Private address,This Mac,Router,New,First seen')
    expect(lines[1]).toBe('"Kim, phone",iPhone,192.168.10.50,c0:6c:0c:2a:fb:d2,Apple,false,false,false,true,2026-12-07T01:02:03.000Z')
    expect(lines[2]).toBe(`"'=HYPERLINK(""http://x"")","'=HYPERLINK(""http://x"")",192.168.10.1,,,false,false,true,false,2026-12-07T01:02:03.000Z`)
  })

  it('summarizes ping round trips', () => {
    expect(summarizePings('gw', 4, [10, 14, 10, 12])).toEqual({ target: 'gw', sent: 4, received: 4, loss: 0, minMs: 10, avgMs: 11.5, maxMs: 14, jitterMs: 10 / 3 })
    expect(summarizePings('gw', 4, [10])).toMatchObject({ loss: 0.75, jitterMs: null })
    expect(summarizePings('gw', 4, [])).toMatchObject({ received: 0, loss: 1, avgMs: null })
  })
})

describe('report email', () => {
  const email = { enabled: true, to: 'me@example.com', from: 'airscanner@example.com', host: 'smtp.example.com', port: 587, secure: false, user: 'me' }

  it('never sends before the connection is encrypted', () => {
    // Port 587: the upgrade to TLS is required, not just taken when the server offers it.
    expect(smtpTransport(email, 'secret')).toMatchObject({ host: 'smtp.example.com', port: 587, secure: false, requireTLS: true, auth: { user: 'me', pass: 'secret' } })
    // Port 465: encrypted from the first byte, so there is nothing to upgrade.
    expect(smtpTransport({ ...email, port: 465, secure: true }, 'secret')).toMatchObject({ secure: true, requireTLS: false })
  })

  it('lets a mail server on this Mac itself go without, since nothing crosses a network', () => {
    for (const host of ['localhost', '127.0.0.1', '::1', ' LOCALHOST ']) expect(smtpTransport({ ...email, host, port: 25 }, null).requireTLS).toBe(false)
    for (const host of ['192.168.10.3', 'localhost.example.com', 'mail.local', '127.0.0.1.example.com']) expect(smtpTransport({ ...email, host }, null).requireTLS).toBe(true)
  })

  it('signs in only when a user name is set', () => {
    expect(smtpTransport({ ...email, user: '' }, 'secret').auth).toBeUndefined()
    expect(smtpTransport(email, null).auth).toEqual({ user: 'me', pass: '' })
  })
})

describe('reports', () => {
  it('finds the next scheduled run', () => {
    const at = (text: string) => new Date(text).getTime()
    const friday = at('2026-12-04T10:30:00') // a Friday
    expect(nextRun({ frequency: 'hourly', time: '09:00', weekday: 1 }, friday)).toBe(at('2026-12-04T11:00:00'))
    expect(nextRun({ frequency: 'daily', time: '09:00', weekday: 1 }, friday)).toBe(at('2026-12-05T09:00:00'))
    expect(nextRun({ frequency: 'daily', time: '18:15', weekday: 1 }, friday)).toBe(at('2026-12-04T18:15:00'))
    expect(nextRun({ frequency: 'weekly', time: '09:00', weekday: 1 }, friday)).toBe(at('2026-12-07T09:00:00'))
    expect(nextRun({ frequency: 'weekly', time: '09:00', weekday: 5 }, friday)).toBe(at('2026-12-11T09:00:00'))
    expect(nextRun({ frequency: 'weekly', time: '12:00', weekday: 5 }, friday)).toBe(at('2026-12-04T12:00:00'))
    // Exactly on the scheduled instant counts as already run.
    expect(nextRun({ frequency: 'daily', time: '10:30', weekday: 1 }, friday)).toBe(at('2026-12-05T10:30:00'))
  })

  it('escapes CSV cells and defuses spreadsheet formulas', () => {
    expect(csvCell('plain')).toBe('plain')
    expect(csvCell('a,b')).toBe('"a,b"')
    expect(csvCell('say "hi"')).toBe('"say ""hi"""')
    expect(csvCell('=HYPERLINK("http://x")')).toBe('"\'=HYPERLINK(""http://x"")"')
    expect(csvCell('+1')).toBe("'+1")
    expect(csvCell(-55)).toBe('-55') // a real negative number stays a number
    expect(csvCell(null)).toBe('')
  })

  it('writes one row per network, connected first', () => {
    const a = network({ ssid: 'weak', rssi: -80 })
    const b = network({ ssid: 'mine', rssi: -60, connected: true })
    const c = network({ ssid: '한글, 이름', rssi: -40, active: false })
    expect([a, b, c].sort(byPresence).map((n) => n.ssid)).toEqual(['mine', 'weak', '한글, 이름'])

    const lines = renderCsv([a, b, c]).split('\r\n')
    expect(lines[0].startsWith('\uFEFFSSID,BSSID,')).toBe(true)
    expect(lines).toHaveLength(5) // header, three rows, trailing newline
    expect(lines[1].startsWith('mine,')).toBe(true)
    expect(lines[3].startsWith('"한글, 이름",')).toBe(true)
    expect(lines.slice(0, 4).every((line) => line.split(',').length >= 22)).toBe(true)
  })
})
