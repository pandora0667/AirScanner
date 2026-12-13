// The widget feed's promises about what is on disk and when: nothing without a widget
// in use, nothing once the setting is off, the app has quit or data was cleared, and
// nothing found in the shared folder is trusted. Runs the real WidgetFeed against a
// temporary folder with a stand-in scanner and settings.

import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LinkInfo, ScanState, Settings, WifiNetwork } from '@shared/types'
import { openSealed } from './helpers'

vi.mock('electron', () => ({ app: { isPackaged: false } }))

const { WidgetFeed } = await import('../src/main/widget')
const { publicKeyOf } = await import('../src/main/widget-seal')

const widgetPrivateKey = createHash('sha256').update('widget feed test').digest()
const START = Date.parse('2026-12-06T00:00:00Z')

class FakeScanner extends EventEmitter {
  reads = 0
  state: ScanState = {
    helper: 'ready',
    authorization: 'authorized',
    identified: true,
    scanning: false,
    paused: null,
    effectiveIntervalSec: 15,
    lastScanAt: START - 5000,
    lastScanDurationMs: 80,
    scanCount: 1,
    error: null,
    link: {
      interfaceName: 'en0',
      power: true,
      connected: true,
      ssid: 'Home',
      bssid: 'aa:bb:cc:dd:ee:ff',
      rssi: -52,
      noise: -92,
      snr: 40,
      txRate: 866,
      txPower: 100,
      channel: { number: 36, band: '5', width: 80 } as LinkInfo['channel'],
      standard: '802.11ax',
      security: 'WPA3 Personal',
      countryCode: 'KR',
      hardwareAddress: null,
    },
    networks: [{ active: true, identified: true, connected: true }] as WifiNetwork[],
    findings: [],
    countryCode: 'KR',
    supportedChannels: { '2.4': [], '5': [], '6': [] },
  }

  get linkTimes() {
    return { readAt: Date.now() - 1000, changedAt: START - 600_000 }
  }

  getState(): ScanState {
    this.reads++
    return this.state
  }

  /** A change the feed hears about, as the real scanner announces every change. */
  change(patch: Partial<ScanState> = {}, link: Partial<LinkInfo> = {}): void {
    this.state = { ...this.state, ...patch, link: { ...this.state.link!, ...link } }
    this.emit('state', this.state)
  }
}

class FakeSettings extends EventEmitter {
  widget = true
  language = 'ko' as const

  get(): Settings {
    return { widget: this.widget } as Settings
  }

  set(widget: boolean): void {
    this.widget = widget
    this.emit('changed', this.get(), this.get())
  }
}

let root: string
let directory: string
let scanner: FakeScanner
let settings: FakeSettings
let feed: InstanceType<typeof WidgetFeed>

const keyFile = () => join(directory, 'key', 'public.key')
const sealedFile = () => join(directory, 'feed', 'wifi.sealed')
const mode = (path: string) => statSync(path).mode & 0o777

/** What the widget does first: publish its key into the folder the app prepared. */
function publishKey(): void {
  mkdirSync(join(directory, 'key'), { recursive: true })
  writeFileSync(keyFile(), publicKeyOf(widgetPrivateKey))
  // Dated by the test's clock, not the real one, which the key's age is measured against.
  utimesSync(keyFile(), new Date(), new Date())
}

function readSnapshot(): Record<string, unknown> | null {
  if (!existsSync(sealedFile())) return null
  return JSON.parse(openSealed(readFileSync(sealedFile()), widgetPrivateKey).toString()) as Record<string, unknown>
}

function create(available = true): InstanceType<typeof WidgetFeed> {
  feed = new WidgetFeed(scanner as never, settings as never, { directory, available })
  return feed
}

beforeEach(() => {
  vi.useFakeTimers({ now: START })
  root = mkdtempSync(join(tmpdir(), 'airscanner-feed-test-'))
  directory = join(root, 'AirScannerWidget')
  scanner = new FakeScanner()
  settings = new FakeSettings()
})

afterEach(() => {
  feed?.stop()
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true })
})

describe('widget feed: when a snapshot exists', () => {
  it('prepares private folders and writes nothing until a widget publishes its key', () => {
    create().start()
    expect(mode(directory)).toBe(0o700)
    expect(mode(join(directory, 'key'))).toBe(0o700)
    expect(mode(join(directory, 'feed'))).toBe(0o700)
    expect(readdirSync(join(directory, 'feed'))).toEqual([])
    scanner.change()
    vi.advanceTimersByTime(5 * 60_000)
    expect(readdirSync(join(directory, 'feed'))).toEqual([])
  })

  it('writes a private, sealed snapshot once the key is there, at the next change', () => {
    create().start()
    publishKey()
    scanner.change()
    expect(mode(sealedFile())).toBe(0o600)
    expect(readFileSync(sealedFile()).includes(Buffer.from('Home'))).toBe(false)
    expect(readSnapshot()).toMatchObject({ v: 2, connected: true, ssid: 'Home', channel: 36, band: '5', networks: 1, issues: 0, lang: 'ko', t: START })
    expect(readdirSync(join(directory, 'feed'))).toEqual(['wifi.sealed'])
  })

  it('finds the key on its own within a heartbeat', () => {
    create().start()
    publishKey()
    vi.advanceTimersByTime(60_000)
    expect(readSnapshot()).toMatchObject({ ssid: 'Home' })
  })

  it('does nothing at all where there is no widget', () => {
    create(false).start()
    publishKey()
    scanner.change()
    vi.advanceTimersByTime(120_000)
    expect(existsSync(sealedFile())).toBe(false)
    expect(scanner.listenerCount('state')).toBe(0)
  })

  it('removes the snapshot when the setting is turned off and keeps it away', () => {
    publishKey()
    create().start()
    expect(existsSync(sealedFile())).toBe(true)
    settings.set(false)
    expect(existsSync(sealedFile())).toBe(false)
    scanner.change({}, { ssid: 'Cafe' })
    vi.advanceTimersByTime(5 * 60_000)
    expect(existsSync(sealedFile())).toBe(false)
    settings.set(true)
    expect(readSnapshot()).toMatchObject({ ssid: 'Cafe' })
  })

  it('creates nothing when the setting is off from the start', () => {
    settings.widget = false
    create().start()
    expect(existsSync(directory)).toBe(false)
  })

  it('removes the snapshot on quit, and later scanner events cannot bring it back', () => {
    publishKey()
    create().start()
    scanner.change({}, { rssi: -60 })
    feed.stop()
    expect(existsSync(sealedFile())).toBe(false)
    scanner.change({}, { ssid: 'Cafe' })
    settings.set(true)
    vi.advanceTimersByTime(5 * 60_000)
    expect(existsSync(sealedFile())).toBe(false)
    expect(scanner.listenerCount('state') + settings.listenerCount('changed')).toBe(0)
  })

  it('removes the snapshot on Clear Data and writes a current one afterwards', () => {
    publishKey()
    create().start()
    feed.clear()
    expect(existsSync(sealedFile())).toBe(false)
    scanner.change({ networks: [], findings: [], lastScanAt: null, scanCount: 0 })
    expect(readSnapshot()).toMatchObject({ ssid: 'Home', networks: null, issues: null })
  })

  it('removes a snapshot left by an earlier run when there is no widget to write for', () => {
    mkdirSync(join(directory, 'feed'), { recursive: true })
    mkdirSync(join(directory, 'key'), { recursive: true })
    writeFileSync(sealedFile(), 'left behind by a crash')
    create().start()
    expect(existsSync(sealedFile())).toBe(false)
  })

  it('stops writing once the widget has not refreshed its key for three days', () => {
    publishKey()
    create().start()
    expect(existsSync(sealedFile())).toBe(true)
    const old = new Date(START - 4 * 24 * 3600_000)
    utimesSync(keyFile(), old, old)
    scanner.change()
    expect(existsSync(sealedFile())).toBe(false)
    // The widget comes back and rewrites its key.
    publishKey()
    scanner.change()
    expect(existsSync(sealedFile())).toBe(true)
  })
})

describe('widget feed: how often it writes', () => {
  it('writes a change of network at once, and routine changes at most every 20 seconds', () => {
    publishKey()
    create().start()
    vi.advanceTimersByTime(1000)
    scanner.change({}, { rssi: -70 })
    expect(readSnapshot()).toMatchObject({ rssi: -52, t: START })
    scanner.change({}, { ssid: 'Cafe', rssi: -71 })
    expect(readSnapshot()).toMatchObject({ ssid: 'Cafe', rssi: -71, t: START + 1000 })
    scanner.change({}, { rssi: -72 })
    expect(readSnapshot()).toMatchObject({ rssi: -71 })
    vi.advanceTimersByTime(20_000)
    expect(readSnapshot()).toMatchObject({ rssi: -72, t: START + 21_000 })
  })

  it('refreshes the snapshot every minute even when nothing changes', () => {
    publishKey()
    create().start()
    vi.advanceTimersByTime(60_000)
    expect(readSnapshot()).toMatchObject({ t: START + 60_000 })
    vi.advanceTimersByTime(60_000)
    expect(readSnapshot()).toMatchObject({ t: START + 120_000 })
  })

  it('does not spin when the clock is set far back', () => {
    publishKey()
    create().start()
    vi.setSystemTime(START - 30 * 24 * 3600_000)
    scanner.reads = 0
    scanner.change({}, { rssi: -70 })
    vi.advanceTimersByTime(5000)
    expect(scanner.reads).toBeLessThan(5)
  })
})

describe('widget feed: nothing in the shared folder is trusted', () => {
  it.each([
    ['too short', () => writeFileSync(keyFile(), Buffer.alloc(31))],
    ['too long', () => writeFileSync(keyFile(), Buffer.concat([publicKeyOf(widgetPrivateKey), Buffer.from([0])]))],
    ['a folder', () => mkdirSync(keyFile())],
    [
      'a link to a real key',
      () => {
        writeFileSync(join(root, 'elsewhere.key'), publicKeyOf(widgetPrivateKey))
        symlinkSync(join(root, 'elsewhere.key'), keyFile())
      },
    ],
    // Opening a pipe for reading waits for a writer unless told not to: this must not hang.
    ['a named pipe', () => execFileSync('mkfifo', [keyFile()])],
    // Thirty-two bytes that are not a usable public key.
    ['all zeros', () => writeFileSync(keyFile(), Buffer.alloc(32))],
  ])('ignores a key file that is %s, and removes the snapshot', (name, plant) => {
    publishKey()
    create().start()
    expect(existsSync(sealedFile())).toBe(true)
    rmSync(keyFile())
    plant()
    // Reading a pipe the wrong way would wait for ever, and nothing could end the test.
    // So something writes to it after a while: if that was needed, the test fails. The
    // writer gives up after a second, so it is never left waiting for a reader itself.
    const mark = join(root, 'had-to-be-released')
    const release = name === 'a named pipe' ? spawn('/bin/sh', ['-c', 'sleep 3; touch "$1"; : > "$0" & sleep 1; kill $!', keyFile(), mark], { stdio: 'ignore' }) : null
    try {
      scanner.change({}, { ssid: 'Cafe' })
      expect(existsSync(mark)).toBe(false)
      expect(existsSync(sealedFile())).toBe(false)
    } finally {
      release?.kill('SIGKILL')
    }
  })

  it.each(['feed', 'key', '.'])('leaves a linked folder alone (%s)', (which) => {
    // Something replaced one of the folders with a link into the user's files.
    const target = join(root, 'documents')
    mkdirSync(join(target, 'feed'), { recursive: true })
    mkdirSync(join(target, 'key'), { recursive: true })
    for (const folder of [target, join(target, 'feed')]) {
      writeFileSync(join(folder, 'thesis-draft.tmp'), 'precious')
      writeFileSync(join(folder, 'wifi.sealed'), 'not ours')
      // Named like one of the feed's own temporary files, which it clears at start.
      writeFileSync(join(folder, 'wifi.4242.0123456789ab.tmp'), 'precious')
    }
    writeFileSync(join(target, 'key', 'public.key'), publicKeyOf(widgetPrivateKey))
    if (which === '.') {
      symlinkSync(target, directory)
    } else {
      mkdirSync(directory, { recursive: true })
      mkdirSync(join(directory, which === 'feed' ? 'key' : 'feed'))
      if (which === 'feed') writeFileSync(keyFile(), publicKeyOf(widgetPrivateKey))
      symlinkSync(join(target, which), join(directory, which))
    }

    create().start()
    scanner.change({}, { ssid: 'Cafe' })
    vi.advanceTimersByTime(60_000)
    // The key behind a linked key/ is not read, so nothing is written for it.
    if (which === 'key') expect(existsSync(sealedFile())).toBe(false)
    feed.clear()
    feed.stop()
    for (const folder of [target, join(target, 'feed')]) {
      expect(readFileSync(join(folder, 'thesis-draft.tmp'), 'utf8')).toBe('precious')
      expect(readFileSync(join(folder, 'wifi.sealed'), 'utf8')).toBe('not ours')
      expect(readFileSync(join(folder, 'wifi.4242.0123456789ab.tmp'), 'utf8')).toBe('precious')
    }
  })

  it('creates nothing beyond a link in place of the folder', () => {
    const target = join(root, 'documents')
    mkdirSync(target)
    symlinkSync(target, directory)
    create().start()
    scanner.change({}, { ssid: 'Cafe' })
    vi.advanceTimersByTime(60_000)
    expect(readdirSync(target)).toEqual([])
  })

  it('still removes the snapshot when the key folder has gone', () => {
    publishKey()
    create().start()
    expect(existsSync(sealedFile())).toBe(true)
    rmSync(join(directory, 'key'), { recursive: true })
    settings.set(false)
    expect(existsSync(sealedFile())).toBe(false)
  })

  it('removes the snapshot when the key folder is replaced by something else', () => {
    publishKey()
    create().start()
    expect(existsSync(sealedFile())).toBe(true)
    // Not a folder any more: the folders cannot be put back, and the snapshot still goes.
    rmSync(join(directory, 'key'), { recursive: true })
    writeFileSync(join(directory, 'key'), 'in the way')
    vi.advanceTimersByTime(60_000)
    expect(existsSync(sealedFile())).toBe(false)
  })

  it('clears its temporary files even before the key folder exists', () => {
    mkdirSync(join(directory, 'feed'), { recursive: true })
    writeFileSync(join(directory, 'feed', 'wifi.4242.0123456789ab.tmp'), 'left by a crash')
    settings.widget = false
    create().start()
    expect(readdirSync(join(directory, 'feed'))).toEqual([])
    expect(existsSync(join(directory, 'key'))).toBe(false)
  })

  it('clears only its own temporary files', () => {
    mkdirSync(join(directory, 'feed'), { recursive: true })
    mkdirSync(join(directory, 'key'), { recursive: true })
    writeFileSync(join(directory, 'feed', 'wifi.4242.0123456789ab.tmp'), 'left by a crash')
    writeFileSync(join(directory, 'feed', 'other.tmp'), 'someone else’s')
    create().start()
    expect(readdirSync(join(directory, 'feed'))).toEqual(['other.tmp'])
  })

  it('never throws into the app, whatever is in the way', () => {
    // A file where the folder should be: nothing can be created or written.
    writeFileSync(directory, 'in the way')
    create()
    expect(() => feed.start()).not.toThrow()
    expect(() => scanner.change({}, { ssid: 'Cafe' })).not.toThrow()
    expect(() => settings.set(false)).not.toThrow()
    expect(() => settings.set(true)).not.toThrow()
    expect(() => vi.advanceTimersByTime(120_000)).not.toThrow()
    expect(() => feed.clear()).not.toThrow()
    expect(() => feed.stop()).not.toThrow()
    expect(readFileSync(directory, 'utf8')).toBe('in the way')
  })

  it('carries on after the folder is deleted while running', () => {
    publishKey()
    create().start()
    rmSync(directory, { recursive: true })
    expect(() => scanner.change({}, { ssid: 'Cafe' })).not.toThrow()
    // The next heartbeat puts the folders back; the widget then publishes again.
    vi.advanceTimersByTime(60_000)
    expect(existsSync(join(directory, 'key'))).toBe(true)
    publishKey()
    scanner.change()
    expect(readSnapshot()).toMatchObject({ ssid: 'Cafe' })
  })
})
