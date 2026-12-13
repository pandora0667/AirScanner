import { join } from 'node:path'
import { app } from 'electron'

/** Path to a file shipped next to the app: `resources/` in development, Resources in a build. */
export function resourcePath(...parts: string[]): string {
  return app.isPackaged ? join(process.resourcesPath, ...parts) : join(app.getAppPath(), 'resources', ...parts)
}

export function helperExecutable(): string {
  return resourcePath('helper', 'AirScannerHelper.app', 'Contents', 'MacOS', 'AirScannerHelper')
}
