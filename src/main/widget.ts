// Feeds the desktop widget.
//
// The widget (native/widget) is a sandboxed extension: it reads signal and channel from
// the radio itself, but it cannot learn the network's name or anything AirScanner has
// worked out. So while the app runs it leaves a small snapshot for the widget, in a
// folder of its own that the widget's entitlements let it read:
//
//   ~/Library/Caches/AirScannerWidget/key/public.key    the widget's public key
//   ~/Library/Caches/AirScannerWidget/feed/wifi.sealed  the snapshot, encrypted to it
//
// The key file is also how the app knows a widget is in use: the widget rewrites it
// every few hours. Without a recent key nothing is written. The snapshot is removed
// when the setting is turned off, on Clear Data and when the app quits.
//
// The widget can write into key/, and other programs can write anywhere in the folder,
// so nothing found there is trusted: the folders must be real folders, the key a plain
// 32-byte file, and nothing here may block or throw into the app.

import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { buildWidgetSnapshot, widgetSnapshotIdentity, type WidgetSnapshot } from '@shared/widget'
import type { ScanService } from './scanner'
import type { SettingsService } from './settings'
import { KEY_BYTES, seal } from './widget-seal'

/** The widget takes a snapshot older than three minutes as a sign the app has stopped. */
const HEARTBEAT_MS = 60_000
/** Routine changes (signal drifting, scan counts) are written at most this often. */
const MIN_INTERVAL_MS = 20_000
/** The widget rewrites its key file every six hours while it is in use. */
const KEY_MAX_AGE_MS = 3 * 24 * 3600_000
/** The names this class gives its temporary files; nothing else is ever cleaned up. */
const TEMPORARY_NAME = /^wifi\.\d+\.[0-9a-f]{12}\.tmp$/

/** The parts of the scanner and the settings the feed uses. */
type FeedScanner = Pick<ScanService, 'on' | 'off' | 'getState' | 'linkTimes'>
type FeedSettings = Pick<SettingsService, 'on' | 'off' | 'get' | 'language'>

export interface WidgetFeedOptions {
  /** The folder shared with the widget. Tests pass a temporary one. */
  directory?: string
  /** Whether there is a widget to feed. Decided from the system when left out. */
  available?: boolean
}

function embeddedExtension(): string {
  return join(process.resourcesPath, '..', 'PlugIns', 'AirScannerWidget.appex')
}

/** The widget needs macOS 14 and only exists inside the packaged app. */
export function widgetAvailable(): boolean {
  if (process.platform !== 'darwin' || Number.parseInt(process.getSystemVersion(), 10) < 14) return false
  // A development run has no widget of its own; it feeds an installed copy's only on request.
  if (!app.isPackaged) return process.env.AIRSCANNER_WIDGET_FEED === '1'
  return existsSync(embeddedExtension())
}

export class WidgetFeed {
  /** False where there can be no widget: the feed then does nothing at all. */
  readonly available: boolean

  private readonly directory: string
  private readonly keyDirectory: string
  private readonly feedDirectory: string
  private readonly keyFile: string
  private readonly feedFile: string

  private running = false
  /** Whether a snapshot may be on disk. Unknown at start, so assume one is. */
  private written = true
  private lastWrite = 0
  private lastIdentity = ''
  private pending: NodeJS.Timeout | null = null
  private heartbeat: NodeJS.Timeout | null = null
  private readonly onState = (): void => this.update()
  private readonly onSettings = (): void => this.update(true)

  constructor(
    private readonly scanner: FeedScanner,
    private readonly settings: FeedSettings,
    options: WidgetFeedOptions = {},
  ) {
    this.available = options.available ?? widgetAvailable()
    this.directory = options.directory ?? join(homedir(), 'Library', 'Caches', 'AirScannerWidget')
    this.keyDirectory = join(this.directory, 'key')
    this.feedDirectory = join(this.directory, 'feed')
    this.keyFile = join(this.keyDirectory, 'public.key')
    this.feedFile = join(this.feedDirectory, 'wifi.sealed')
  }

  start(): void {
    if (!this.available || this.running) return
    this.running = true
    this.register()
    this.sweep()
    this.scanner.on('state', this.onState)
    this.settings.on('changed', this.onSettings)
    this.heartbeat = setInterval(() => this.update(true), HEARTBEAT_MS)
    this.update(true)
  }

  /** Stops feeding and takes the snapshot off disk: it only exists while the app runs. */
  stop(): void {
    if (!this.running) return
    // First, so that the scanner's last events while shutting down cannot write again.
    this.running = false
    this.scanner.off('state', this.onState)
    this.settings.off('changed', this.onSettings)
    if (this.heartbeat) clearInterval(this.heartbeat)
    if (this.pending) clearTimeout(this.pending)
    this.heartbeat = null
    this.pending = null
    this.remove()
  }

  /** Removes the snapshot now (Clear Data). A later write puts a current one back. */
  clear(): void {
    if (!this.available) return
    this.written = true
    this.remove()
    this.lastIdentity = ''
  }

  snapshot(now = Date.now()): WidgetSnapshot {
    const { readAt, changedAt } = this.scanner.linkTimes
    return buildWidgetSnapshot({
      state: this.scanner.getState(),
      language: this.settings.language,
      now,
      linkReadAt: readAt,
      linkChangedAt: changedAt,
    })
  }

  /**
   * Makes sure macOS knows about the widget extension. Launching from Finder registers
   * it already; this covers copies run from elsewhere. Harmless if it fails.
   */
  private register(): void {
    if (!app.isPackaged) return
    const extension = embeddedExtension()
    // A quarantined copy runs from a temporary mount that will not be there later.
    if (extension.includes('/AppTranslocation/') || !existsSync(extension)) return
    try {
      execFile('/usr/bin/pluginkit', ['-a', extension], () => {})
    } catch {
      // Could not even start it (out of processes or descriptors); registration can wait.
    }
  }

  /** Writes now if `force`d or the network changed; otherwise no more often than the minimum interval. */
  private update(force = false): void {
    if (!this.running) return
    try {
      this.write(force)
    } catch {
      // The widget is optional: nothing here may disturb scanning, settings or startup.
    }
  }

  private write(force: boolean): void {
    if (!this.settings.get().widget) {
      this.remove()
      return
    }
    // The widget can only publish its key once the folder exists.
    if (force) {
      try {
        this.prepare()
      } catch {
        // Something that is not a folder is in the way. Carry on: without the folders
        // there is no key to write for, and what was written before still has to go.
      }
    }
    const key = this.foldersAreOurs() ? this.readKey() : null
    if (!key) {
      // No widget is in use, so there is no one to write for.
      this.remove()
      return
    }

    const snapshot = this.snapshot()
    const identity = widgetSnapshotIdentity(snapshot)
    // Never longer than the interval itself, whatever the clock has done since the last write.
    const wait = Math.min(MIN_INTERVAL_MS, this.lastWrite + MIN_INTERVAL_MS - Date.now())
    if (!force && identity === this.lastIdentity && wait > 0) {
      this.pending ??= setTimeout(() => {
        this.pending = null
        this.update()
      }, wait)
      return
    }
    this.lastIdentity = identity
    this.lastWrite = Date.now()

    let sealed: Buffer
    try {
      sealed = seal(Buffer.from(JSON.stringify(snapshot)), key)
    } catch {
      // 32 bytes that are not a usable key: the same as having none.
      this.remove()
      return
    }
    // Write-then-rename: the widget must never read half a file. The name is new each
    // time and must not exist yet, so nothing already at that path is written through.
    const temporary = join(this.feedDirectory, `wifi.${process.pid}.${randomBytes(6).toString('hex')}.tmp`)
    try {
      writeFileSync(temporary, sealed, { mode: 0o600, flag: 'wx' })
      renameSync(temporary, this.feedFile)
      this.written = true
    } finally {
      rmSync(temporary, { force: true })
    }
  }

  /**
   * True when the folders are real folders. A link in their place would send what this
   * class reads, writes and deletes somewhere else, so then it leaves them alone.
   * Writing needs all three; removing only concerns the two the snapshot lies in.
   */
  private foldersAreOurs(folders = [this.directory, this.keyDirectory, this.feedDirectory]): boolean {
    try {
      return folders.every((directory) => lstatSync(directory).isDirectory())
    } catch {
      return false
    }
  }

  private prepare(): void {
    for (const directory of [this.directory, this.keyDirectory, this.feedDirectory]) {
      mkdirSync(directory, { recursive: true, mode: 0o700 })
      // A link leads somewhere else: nothing is created beyond it.
      if (!lstatSync(directory).isDirectory()) return
    }
  }

  /** The widget's public key, or null when no widget has asked for a snapshot lately. */
  private readKey(): Buffer | null {
    let descriptor: number
    try {
      // Not through a link, and without waiting: opening a named pipe would otherwise
      // block the whole app until something wrote to it.
      descriptor = openSync(this.keyFile, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    } catch {
      return null
    }
    try {
      const info = fstatSync(descriptor)
      if (!info.isFile() || info.size !== KEY_BYTES || Date.now() - info.mtimeMs > KEY_MAX_AGE_MS) return null
      const key = Buffer.alloc(KEY_BYTES)
      return readSync(descriptor, key, 0, KEY_BYTES, 0) === KEY_BYTES ? key : null
    } finally {
      closeSync(descriptor)
    }
  }

  private remove(): void {
    this.lastIdentity = ''
    if (!this.written || !this.foldersAreOurs([this.directory, this.feedDirectory])) return
    try {
      rmSync(this.feedFile, { force: true })
      this.written = false
    } catch {
      // Still there: the next update tries again.
    }
  }

  /** Clears temporary files of its own that a crash may have left behind. */
  private sweep(): void {
    if (!this.foldersAreOurs([this.directory, this.feedDirectory])) return
    try {
      for (const name of readdirSync(this.feedDirectory)) {
        if (TEMPORARY_NAME.test(name)) rmSync(join(this.feedDirectory, name), { force: true })
      }
    } catch {
      // Not readable: nothing to clear.
    }
  }
}
