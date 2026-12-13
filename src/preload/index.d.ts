import type { AirScannerApi } from '@shared/api'

declare global {
  interface Window {
    api: AirScannerApi
  }
}

export {}
