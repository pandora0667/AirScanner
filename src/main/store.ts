// Small JSON stores under the app's data folder, encrypted at rest with Electron's
// safeStorage (the key lives in the macOS Keychain).
//
// Decryption is asynchronous, so every store is read once by `openStores()` before any
// service is constructed; from then on reads are synchronous and writes are batched.

import { existsSync, mkdirSync } from 'node:fs'
import { copyFile, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, safeStorage } from 'electron'

/** Every store the app uses. A store must be listed here to be loaded at startup. */
const STORE_NAMES = [
  'settings',
  'alerts',
  'known-networks',
  'devices',
  'quality-history',
  'signal-history',
  'roaming',
  'connection-monitor',
  'audit',
  'recent-reports',
  'secrets',
  'surveys',
] as const

export type StoreName = (typeof STORE_NAMES)[number]

const ENCRYPTED = Buffer.from('ASE1')
const PLAIN = Buffer.from('ASP1')

const loaded = new Map<StoreName, unknown>()
const stores = new Set<Store<unknown>>()
let encryption = false
let opened = false

function dataDir(): string {
  const dir = join(app.getPath('userData'), 'data')
  mkdirSync(dir, { recursive: true })
  return dir
}

function fileFor(name: StoreName): string {
  return join(dataDir(), `${name}.dat`)
}

/** Reads and decrypts every store. Call once, after the app is ready. */
export async function openStores(): Promise<void> {
  encryption = await safeStorage.isAsyncEncryptionAvailable()
  await Promise.all(
    STORE_NAMES.map(async (name) => {
      const file = fileFor(name)
      if (!existsSync(file)) return
      try {
        const raw = await readFile(file)
        const body = raw.subarray(4)
        const json = raw.subarray(0, 4).equals(ENCRYPTED) ? (await safeStorage.decryptStringAsync(body)).result : body.toString('utf8')
        loaded.set(name, JSON.parse(json))
      } catch {
        // Unreadable: corrupted, or Keychain access was refused. That store starts fresh,
        // but the next save would overwrite the only copy, so set the original aside.
        await copyFile(file, `${file}.bak`).catch(() => {})
      }
    }),
  )
  opened = true
}

export function encryptionAvailable(): boolean {
  return encryption
}

export function dataPath(): string {
  return dataDir()
}

export class Store<T> {
  private value: T
  private timer: NodeJS.Timeout | null = null
  /** Serializes writes so an older snapshot can never land after a newer one. */
  private writing: Promise<void> = Promise.resolve()
  private readonly file: string

  constructor(
    name: StoreName,
    private readonly defaults: () => T,
    /** Repairs a loaded value, e.g. after a schema change. */
    migrate: (stored: unknown) => T = (stored) => stored as T,
  ) {
    if (!opened) throw new Error('openStores() must finish before a Store is created')
    this.file = fileFor(name)
    this.value = loaded.has(name) ? migrate(loaded.get(name)) : defaults()
    stores.add(this as Store<unknown>)
  }

  get(): T {
    return this.value
  }

  set(value: T): void {
    this.value = value
    // Writes are batched: scans update some stores every few seconds.
    this.timer ??= setTimeout(() => void this.flush(), 1500)
  }

  update(change: (value: T) => T): void {
    this.set(change(this.value))
  }

  /** Drops the stored data and returns to defaults. */
  reset(): Promise<void> {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.value = this.defaults()
    // The copy set aside when the file could not be read holds the same kind of data.
    this.writing = this.writing
      .then(() => Promise.all([this.file, `${this.file}.bak`, `${this.file}.tmp`].map((file) => rm(file, { force: true }))))
      .then(() => {})
      .catch(() => {})
    return this.writing
  }

  /** Writes pending changes. Resolves when they are on disk. */
  flush(): Promise<void> {
    if (!this.timer) return this.writing
    clearTimeout(this.timer)
    this.timer = null
    const json = JSON.stringify(this.value)
    this.writing = this.writing
      .then(async () => {
        const body = encryption
          ? Buffer.concat([ENCRYPTED, await safeStorage.encryptStringAsync(json)])
          : Buffer.concat([PLAIN, Buffer.from(json, 'utf8')])
        // Write-then-rename so a crash mid-write cannot leave a truncated file.
        const temporary = `${this.file}.tmp`
        await writeFile(temporary, body, { mode: 0o600 })
        await rename(temporary, this.file)
      })
      .catch(() => {
        // A failed write (disk full, permissions) leaves the previous file intact.
      })
    return this.writing
  }
}

export async function flushAllStores(): Promise<void> {
  await Promise.all([...stores].map((store) => store.flush()))
}

export async function resetAllStores(): Promise<void> {
  await Promise.all([...stores].map((store) => store.reset()))
}
