// The real store against a temporary folder, with Electron's Keychain encryption stood
// in for: what is on disk after a save, after a start that cannot read a file, and
// after Clear Data, which must leave nothing behind.

import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const keychain = vi.hoisted(() => ({ folder: '', refuses: false }))

vi.mock('electron', () => ({
  app: { getPath: () => keychain.folder },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    // Not encryption: enough to tell that what is on disk is not the plain text.
    encryptStringAsync: async (text: string) => Buffer.from(text, 'utf8').reverse(),
    decryptStringAsync: async (body: Buffer) => {
      if (keychain.refuses) throw new Error('Keychain access was refused')
      return { result: Buffer.from(body).reverse().toString('utf8') }
    },
  },
}))

type Stores = typeof import('../src/main/store')

/** Starts the app's stores afresh, as a new launch does. */
async function launch(): Promise<Stores> {
  vi.resetModules()
  const stores = await import('../src/main/store')
  await stores.openStores()
  return stores
}

const files = () => readdirSync(join(keychain.folder, 'data')).sort()
const defaults = () => ({ names: {} as Record<string, string> })

beforeEach(() => {
  keychain.folder = mkdtempSync(join(tmpdir(), 'airscanner-store-test-'))
  keychain.refuses = false
})

afterEach(() => {
  rmSync(keychain.folder, { recursive: true, force: true })
})

describe('store', () => {
  it('saves encrypted and reads it back on the next launch', async () => {
    const first = await launch()
    new first.Store('devices', defaults).set({ names: { 'aa:bb:cc:00:00:01': 'Kims-iPhone' } })
    await first.flushAllStores()
    expect(files()).toEqual(['devices.dat'])
    expect(readFileSync(join(keychain.folder, 'data', 'devices.dat')).includes(Buffer.from('Kims-iPhone'))).toBe(false)

    const second = await launch()
    expect(new second.Store('devices', defaults).get()).toEqual({ names: { 'aa:bb:cc:00:00:01': 'Kims-iPhone' } })
  })

  it('hands what was stored to the repair function, and only then', async () => {
    const first = await launch()
    const repair = vi.fn((stored: unknown) => ({ ...(stored as object), names: {} }))
    expect(new first.Store('devices', defaults, repair).get()).toEqual(defaults())
    expect(repair).not.toHaveBeenCalled()
    new first.Store('settings', () => ({ old: true })).set({ old: true })
    await first.flushAllStores()

    const second = await launch()
    expect(new second.Store('settings', () => ({ old: false, names: {} }), repair).get()).toEqual({ old: true, names: {} })
    expect(repair).toHaveBeenCalledExactlyOnceWith({ old: true })
  })

  it('removes everything on Clear Data, the copy set aside from an unreadable start included', async () => {
    const first = await launch()
    new first.Store('devices', defaults).set({ names: { 'aa:bb:cc:00:00:01': 'Kims-iPhone' } })
    await first.flushAllStores()

    // A launch where the Keychain is refused: the store starts empty and the file it
    // could not read is set aside, so that saving does not destroy the only copy.
    keychain.refuses = true
    const second = await launch()
    const store = new second.Store('devices', defaults)
    expect(store.get()).toEqual(defaults())
    expect(files()).toEqual(['devices.dat', 'devices.dat.bak'])
    // A crash in the middle of a save leaves this behind.
    writeFileSync(join(keychain.folder, 'data', 'devices.dat.tmp'), 'half-written')

    store.set({ names: { 'aa:bb:cc:00:00:02': 'another' } })
    await second.resetAllStores()
    expect(store.get()).toEqual(defaults())
    expect(files()).toEqual([])
    // Nothing comes back by itself afterwards.
    await second.flushAllStores()
    expect(existsSync(join(keychain.folder, 'data', 'devices.dat'))).toBe(false)
  })
})
