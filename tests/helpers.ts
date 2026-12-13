// Builders for test fixtures.

import { createDecipheriv, createPrivateKey, createPublicKey, diffieHellman, hkdfSync } from 'node:crypto'
import { makeChannel } from '@shared/channels'
import type { Band, ChannelWidth, SecurityInfo, WifiNetwork } from '@shared/types'

/** Encodes information elements: [id, bytes] pairs → the raw beacon body. */
export function elements(...items: [number, number[]][]): Uint8Array {
  return Uint8Array.from(items.flatMap(([id, body]) => [id, body.length, ...body]))
}

export function toBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
}

const RSN_OUI = [0x00, 0x0f, 0xac]

/** RSN element body: CCMP group, the given pairwise ciphers and AKMs, and capability bits. */
export function rsn(akms: number[], options: { pairwise?: number[]; capabilities?: number } = {}): [number, number[]] {
  const pairwise = options.pairwise ?? [4]
  const capabilities = options.capabilities ?? 0
  return [
    48,
    [
      1, 0,
      ...RSN_OUI, 4,
      pairwise.length, 0, ...pairwise.flatMap((c) => [...RSN_OUI, c]),
      akms.length, 0, ...akms.flatMap((a) => [...RSN_OUI, a]),
      capabilities & 0xff, capabilities >> 8,
    ],
  ]
}

/** Legacy WPA vendor element with TKIP and PSK. */
export const WPA1: [number, number[]] = [221, [0x00, 0x50, 0xf2, 1, 1, 0, 0x00, 0x50, 0xf2, 2, 1, 0, 0x00, 0x50, 0xf2, 2, 1, 0, 0x00, 0x50, 0xf2, 2]]
export const WPS: [number, number[]] = [221, [0x00, 0x50, 0xf2, 4, 0x10, 0x4a, 0x00, 0x01, 0x10]]

export const SECURITY: Record<'open' | 'wep' | 'wpa2' | 'wpa3', SecurityInfo> = {
  open: { label: 'Open', level: 'open', protocols: ['open'], enterprise: false, ciphers: [], pmf: 'none', wps: false },
  wep: { label: 'WEP', level: 'broken', protocols: ['wep'], enterprise: false, ciphers: ['WEP'], pmf: 'none', wps: false },
  wpa2: { label: 'WPA2 Personal', level: 'good', protocols: ['wpa2'], enterprise: false, ciphers: ['CCMP'], pmf: 'none', wps: false },
  wpa3: { label: 'WPA3 Personal', level: 'strong', protocols: ['wpa3'], enterprise: false, ciphers: ['CCMP'], pmf: 'required', wps: false },
}

let counter = 0

export function network(overrides: Partial<WifiNetwork> & { band?: Band; channelNumber?: number; width?: ChannelWidth } = {}): WifiNetwork {
  const { band = '2.4', channelNumber = 6, width = 20, ...rest } = overrides
  const index = ++counter
  const bssid = rest.bssid ?? `00:11:22:33:${Math.floor(index / 256).toString(16).padStart(2, '0')}:${(index % 256).toString(16).padStart(2, '0')}`
  return {
    id: bssid,
    ssid: `net-${index}`,
    hidden: false,
    bssid,
    identified: true,
    vendor: null,
    localMac: false,
    rssi: -60,
    snr: null,
    snrEstimated: false,
    channel: makeChannel(band, channelNumber, width),
    security: SECURITY.wpa2,
    generation: 'wifi6',
    standard: '802.11ax',
    maxRateMbps: null,
    streams: null,
    utilization: null,
    stationCount: null,
    beaconInterval: 100,
    countryCode: null,
    ibss: false,
    firstSeen: 0,
    lastSeen: 0,
    active: true,
    connected: false,
    ...rest,
  }
}

/**
 * Opens a sealed widget snapshot with the widget's private key: what native/widget/
 * WidgetFeed.swift does, written out again so tests can read what the app wrote.
 * Throws when the file was sealed to another key or has been altered.
 */
export function openSealed(sealed: Buffer, privateKey: Buffer): Buffer {
  const pkcs8 = Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), privateKey])
  const spki = (raw: Buffer) => Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), raw])
  const key = createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' })
  const recipient = createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(12)
  const sender = sealed.subarray(4, 36)
  const secret = diffieHellman({ privateKey: key, publicKey: createPublicKey({ key: spki(sender), format: 'der', type: 'spki' }) })
  const symmetric = Buffer.from(hkdfSync('sha256', secret, Buffer.concat([sender, recipient]), Buffer.from('AirScanner widget feed v1'), 32))
  const decipher = createDecipheriv('aes-256-gcm', symmetric, sealed.subarray(36, 48))
  decipher.setAAD(sealed.subarray(0, 4))
  decipher.setAuthTag(sealed.subarray(sealed.length - 16))
  return Buffer.concat([decipher.update(sealed.subarray(48, sealed.length - 16)), decipher.final()])
}
