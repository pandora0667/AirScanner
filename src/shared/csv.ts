// CSV export of the network list.

import type { LanDevice, WifiNetwork } from './types'

/** Connected first, then in-range networks, strongest first. */
export function byPresence(a: WifiNetwork, b: WifiNetwork): number {
  return Number(b.connected) - Number(a.connected) || Number(b.active) - Number(a.active) || b.rssi - a.rssi
}

export function csvCell(value: string | number | boolean | null): string {
  if (value === null) return ''
  const text = String(value)
  // Leading =, +, - or @ would be run as a formula by spreadsheet apps; SSIDs are
  // attacker-controlled text, so neutralize them.
  const safe = typeof value === 'string' && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

export function renderCsv(networks: WifiNetwork[]): string {
  const header = [
    'SSID', 'BSSID', 'Vendor', 'RSSI (dBm)', 'SNR (dB)', 'Channel', 'Band (GHz)', 'Width (MHz)', 'Security',
    'Encryption', 'Wi-Fi generation', 'Standard', 'Max rate (Mbps)', 'Streams', 'Channel load (%)', 'Clients',
    'Country', 'Hidden', 'Connected', 'In range', 'First seen', 'Last seen',
  ]
  const rows = [...networks].sort(byPresence).map((n) => [
    n.ssid, n.bssid, n.vendor, n.rssi, n.snr, n.channel.number, n.channel.band, n.channel.width, n.security.label,
    n.security.ciphers.join('+'), n.generation, n.standard, n.maxRateMbps, n.streams,
    n.utilization === null ? null : Math.round(n.utilization * 100), n.stationCount, n.countryCode, n.hidden,
    n.connected, n.active, new Date(n.firstSeen).toISOString(), new Date(n.lastSeen).toISOString(),
  ])
  // The BOM makes Excel read the file as UTF-8, which matters for non-Latin SSIDs.
  return `\uFEFF${[header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`
}

/** CSV of the devices found on the network, in the order given. */
export function renderDevicesCsv(devices: readonly LanDevice[]): string {
  const header = ['Name', 'Name given by the device', 'IP address', 'MAC address', 'Manufacturer', 'Private address', 'This Mac', 'Router', 'New', 'First seen']
  const rows = devices.map((device) => [
    device.label || device.hostname,
    device.hostname,
    device.ip,
    device.mac || null,
    device.vendor,
    device.localMac,
    device.isSelf,
    device.isGateway,
    device.isNew,
    new Date(device.firstSeen).toISOString(),
  ])
  // Names come from the devices themselves and from the user: both go through csvCell.
  return `\uFEFF${[header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`
}
