// Manufacturer lookup from the first three octets of a MAC address.

import { readFileSync } from 'node:fs'
import { resourcePath } from './paths'

let registry: Record<string, string> | null = null

function load(): Record<string, string> {
  if (registry) return registry
  try {
    registry = JSON.parse(readFileSync(resourcePath('oui.json'), 'utf8')) as Record<string, string>
  } catch {
    registry = {} // Vendor names are a nicety; the app works without the registry.
  }
  return registry
}

/** `mac` must be colon-separated with two hex digits per octet. */
export function vendorOf(mac: string): string | null {
  const prefix = mac.replace(/:/g, '').slice(0, 6).toUpperCase()
  return prefix.length === 6 ? (load()[prefix] ?? null) : null
}
