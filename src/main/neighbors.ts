// The system's neighbour (ARP) table, read inside this process.
//
// macOS shows the hardware addresses of other devices to an app's own process but hides
// them from the tools the app starts: `arp -an` run by AirScanner comes back empty even
// with Local Network access granted, and `ifconfig` reports 02:00:00:00:00:00. A program
// started from a terminal is in the opposite position: its own process sees nothing and
// `arp` works. So both are asked (see devices.ts): this module is the in-process half, a
// small native addon built from native/neighbors.

import { existsSync } from 'node:fs'
import { validNeighbors, type Neighbor } from '@shared/lan'
import { resourcePath } from './paths'

interface NativeModule {
  neighbors?: () => unknown
}

/** undefined: not tried yet; null: not available. */
let native: NativeModule | null | undefined

function load(): NativeModule | null {
  if (native !== undefined) return native
  native = null
  const path = resourcePath('native', 'neighbors.node')
  try {
    if (existsSync(path)) {
      const loaded: { exports: NativeModule } = { exports: {} }
      process.dlopen(loaded, path)
      native = loaded.exports
    } else {
      console.warn(`[neighbors] ${path} is missing; run \`npm run build:native\``)
    }
  } catch (error) {
    // Built for another system, or not signed as this app requires. `arp` is still
    // asked, but in an app opened normally that means an empty device list, so say why.
    console.warn(`[neighbors] could not load ${path}:`, error)
  }
  return native
}

/** Every IPv4 neighbour this process is allowed to see. Empty when there is nothing to read. */
export function readNeighbors(): Neighbor[] {
  try {
    return validNeighbors(load()?.neighbors?.())
  } catch {
    return []
  }
}
