// Ratings for signal strength and signal-to-noise ratio.

export type Quality = 'excellent' | 'good' | 'fair' | 'weak' | 'poor'

export function rssiQuality(rssi: number): Quality {
  if (rssi >= -50) return 'excellent'
  if (rssi >= -60) return 'good'
  if (rssi >= -70) return 'fair'
  if (rssi >= -80) return 'weak'
  return 'poor'
}

export function snrQuality(snr: number): Quality {
  if (snr >= 40) return 'excellent'
  if (snr >= 25) return 'good'
  if (snr >= 15) return 'fair'
  if (snr >= 10) return 'weak'
  return 'poor'
}

/** Maps -100…-50 dBm onto 0…100 %. */
export function rssiPercent(rssi: number): number {
  return Math.round(Math.min(100, Math.max(0, 2 * (rssi + 100))))
}

/** Number of bars (0–4) for a signal icon. */
export function rssiBars(rssi: number): number {
  if (rssi >= -55) return 4
  if (rssi >= -67) return 3
  if (rssi >= -78) return 2
  if (rssi >= -88) return 1
  return 0
}

/** Pads and lowercases a MAC address ("a:1b:c:..." → "0a:1b:0c:..."). */
export function normalizeMac(mac: string): string {
  return mac
    .trim()
    .toLowerCase()
    .split(/[:-]/)
    .map((octet) => octet.padStart(2, '0'))
    .join(':')
}
