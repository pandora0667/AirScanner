import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { publicKeyOf, seal } from '../src/main/widget-seal'
import { openSealed as open } from './helpers'
import { buildWidgetSnapshot, widgetSnapshotIdentity } from '@shared/widget'
import type { LinkInfo, ScanState, SecurityFinding, WifiNetwork } from '@shared/types'

// ---------------------------------------------------------------------------------------
// Sealing

const recipientPrivate = createHash('sha256').update('airscanner widget test recipient').digest()
const senderPrivate = createHash('sha256').update('airscanner widget test sender').digest()
const nonce = Buffer.from('000102030405060708090a0b', 'hex')
const document =
  '{"v":2,"t":1796486400000,"lang":"ko","connected":true,"ssid":"카페 Wi-Fi","rssi":-48,"channel":5,"band":"6","txRate":2401,"linkAt":1796486399000,"networks":27,"issues":0}'
// The same bytes are opened by native/widget/Check.swift, so the two sides cannot drift apart.
const VECTOR =
  'QVNXMZbSscRNyReqYBRMNnZbDJckfQXtcOhBOeflYph+3rkQAAECAwQFBgcICQoLVQSKUkvHbaL5fCtf9id4eJQNeTTd8nnctQirUrKIX0zNUghs8EbfnbzN4HvGv2BYABxW9MPvrBJryixjwe9RkvnWFyXc+l7JQXu7WbbER5emgsP874NHyguWr9TppcCzRRsAkz7EplzGwgNRjczubXHZ/wN35keYgRP/00/ricApqrAqSTsIEd3XrSE7irGo0FALyHnPh4SJhht1x2WXs28KPf9JQ5RWjfqC7VSOkF1GzX03Fm4ijIXwCoA='

describe('widget snapshot sealing', () => {
  const recipient = publicKeyOf(recipientPrivate)

  it('produces the pinned bytes for fixed keys and nonce', () => {
    expect(recipient.toString('hex')).toBe('59333ad79017016e860a4d3e54e3d662dc5e6418efdc84a779b005999bdd0c2f')
    const sealed = seal(Buffer.from(document), recipient, { privateKey: senderPrivate, nonce })
    expect(sealed.toString('base64')).toBe(VECTOR)
  })

  it('can be opened only with the widget’s private key', () => {
    const sealed = seal(Buffer.from(document), recipient)
    expect(open(sealed, recipientPrivate).toString()).toBe(document)
    expect(() => open(sealed, senderPrivate)).toThrow()
  })

  it('uses a new sender key and nonce every time', () => {
    const first = seal(Buffer.from(document), recipient)
    const second = seal(Buffer.from(document), recipient)
    expect(first.subarray(0, 4).toString()).toBe('ASW1')
    expect(first.subarray(4, 36).equals(second.subarray(4, 36))).toBe(false)
    expect(first.subarray(36, 48).equals(second.subarray(36, 48))).toBe(false)
    expect(first.includes(Buffer.from('카페'))).toBe(false)
  })

  it('detects a changed file', () => {
    const sealed = seal(Buffer.from(document), recipient)
    sealed[60] ^= 1
    expect(() => open(sealed, recipientPrivate)).toThrow()
  })

  it('refuses a key of the wrong size', () => {
    expect(() => seal(Buffer.from(document), Buffer.alloc(31))).toThrow()
  })
})

// ---------------------------------------------------------------------------------------
// What goes into the snapshot

const NOW = 1_800_000_000_000

function link(overrides: Partial<LinkInfo> = {}): LinkInfo {
  return {
    interfaceName: 'en0',
    power: true,
    connected: true,
    ssid: 'Home',
    bssid: 'aa:bb:cc:dd:ee:ff',
    rssi: -52,
    noise: -92,
    snr: 40,
    txRate: 866,
    txPower: 100,
    channel: { number: 36, band: '5', width: 80 } as LinkInfo['channel'],
    standard: '802.11ax',
    security: 'WPA3 Personal',
    countryCode: 'KR',
    hardwareAddress: null,
    ...overrides,
  }
}

function state(overrides: Partial<ScanState> = {}): ScanState {
  return {
    helper: 'ready',
    authorization: 'authorized',
    identified: true,
    scanning: false,
    paused: null,
    effectiveIntervalSec: 15,
    lastScanAt: NOW - 10_000,
    lastScanDurationMs: 80,
    scanCount: 3,
    error: null,
    link: link(),
    networks: [{ active: true, identified: true, connected: true }, { active: true }, { active: false }] as WifiNetwork[],
    findings: [{ severity: 'high' }, { severity: 'low' }, { severity: 'medium' }, { severity: 'info' }] as SecurityFinding[],
    countryCode: 'KR',
    supportedChannels: { '2.4': [], '5': [], '6': [] },
    ...overrides,
  }
}

function build(overrides: Partial<ScanState> = {}, times: { linkReadAt?: number; linkChangedAt?: number; now?: number } = {}) {
  return buildWidgetSnapshot({
    state: state(overrides),
    language: 'ko',
    now: times.now ?? NOW,
    linkReadAt: times.linkReadAt ?? NOW - 1000,
    linkChangedAt: times.linkChangedAt ?? NOW - 600_000,
  })
}

describe('widget snapshot contents', () => {
  it('describes the link and counts what needs attention', () => {
    expect(build()).toEqual({
      v: 2,
      t: NOW,
      lang: 'ko',
      connected: true,
      ssid: 'Home',
      rssi: -52,
      channel: 36,
      band: '5',
      txRate: 866,
      linkAt: NOW - 1000,
      networks: 2,
      issues: 2,
      paused: false,
    })
  })

  it('says nothing about the link while the helper is not answering', () => {
    for (const helper of ['starting', 'unavailable'] as const) {
      const snapshot = build({ helper })
      expect(snapshot).toMatchObject({ connected: false, ssid: null, rssi: null, channel: null, linkAt: null, issues: null })
    }
    expect(build({}, { linkReadAt: 0 })).toMatchObject({ connected: false, ssid: null, linkAt: null })
  })

  it('passes on when the link was read, so a stalled reading shows as old', () => {
    expect(build({}, { linkReadAt: NOW - 3_600_000 }).linkAt).toBe(NOW - 3_600_000)
  })

  it('gives no counts before the first scan', () => {
    expect(build({ lastScanAt: null, scanCount: 0, networks: [], findings: [] })).toMatchObject({ ssid: 'Home', networks: null, issues: null })
  })

  it('gives no counts once the last scan is old', () => {
    expect(build({ lastScanAt: NOW - 6 * 60_000 })).toMatchObject({ networks: null, issues: null })
    // A long scan interval stretches what counts as recent.
    expect(build({ lastScanAt: NOW - 6 * 60_000, effectiveIntervalSec: 300 })).toMatchObject({ networks: 2, issues: 2 })
  })

  it('gives no verdict for a network joined after the last scan', () => {
    expect(build({}, { linkChangedAt: NOW - 5000 })).toMatchObject({ ssid: 'Home', networks: 2, issues: null })
    expect(build({}, { linkChangedAt: NOW - 10_000 })).toMatchObject({ issues: 2 })
  })

  it('gives no verdict unless the scan saw the access point the Mac is on', () => {
    // Roamed to an access point the last scan did not see: the analysis has nothing
    // flagged as connected, so its findings say nothing about this connection.
    const unseen = [{ active: true, identified: true, connected: false }, { active: true }] as WifiNetwork[]
    expect(build({ networks: unseen, findings: [] })).toMatchObject({ ssid: 'Home', networks: 2, issues: null })
    // The entry it was on has gone out of range.
    const lapsed = [{ active: false, identified: true, connected: true }, { active: true }] as WifiNetwork[]
    expect(build({ networks: lapsed })).toMatchObject({ issues: null })
  })

  it('says when scanning is paused', () => {
    expect(build({ paused: 'user' }).paused).toBe(true)
    expect(build({ paused: 'background' }).paused).toBe(true)
    expect(build({ paused: null }).paused).toBe(false)
  })

  it('gives no verdict when disconnected or when names are withheld', () => {
    expect(build({ link: link({ connected: false, ssid: null }) })).toMatchObject({ connected: false, ssid: null, networks: 2, issues: null })
    expect(build({ identified: false, link: link({ ssid: null }) })).toMatchObject({ connected: true, ssid: null, issues: null })
  })

  it('writes whole numbers for the fields the widget reads as integers', () => {
    expect(build({ link: link({ rssi: -52.4 }) }).rssi).toBe(-52)
  })

  it('treats a change of network, verdict or first counts as worth writing at once', () => {
    const base = widgetSnapshotIdentity(build())
    expect(widgetSnapshotIdentity(build({ link: link({ rssi: -70, txRate: 400 }) }))).toBe(base)
    expect(widgetSnapshotIdentity(build({ link: link({ ssid: 'Cafe' }) }))).not.toBe(base)
    // The widget matches the snapshot to the radio by channel and band, each on its own.
    expect(widgetSnapshotIdentity(build({ link: link({ channel: { number: 40, band: '5', width: 80 } as LinkInfo['channel'] }) }))).not.toBe(base)
    expect(widgetSnapshotIdentity(build({ link: link({ channel: { number: 36, band: '6', width: 80 } as LinkInfo['channel'] }) }))).not.toBe(base)
    expect(widgetSnapshotIdentity(build({ findings: [] }))).not.toBe(base)
    expect(widgetSnapshotIdentity(build({ lastScanAt: null }))).not.toBe(base)
    expect(widgetSnapshotIdentity(build({ paused: 'user' }))).not.toBe(base)
  })
})
