// Client for AirScanner's Wi-Fi access (CoreWLAN and Location Services). It speaks one
// protocol, a JSON message per line, over one of two channels:
//
// - In the packaged app, the module loaded into this process (native/wifi). The Location
//   Services permission is then AirScanner's own, and nothing else has to be started.
// - In a development run, the helper app (native/helper), started as a child: the
//   Electron a development run uses has no usage description to ask for the permission
//   with, so a bundle of its own holds it. The helper is restarted if it dies.

import { type ChildProcess, spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { app } from 'electron'
import type { Authorization } from '@shared/types'
import { helperExecutable, resourcePath } from './paths'

export class HelperError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

interface Pending {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

export type HelperStatus = 'starting' | 'ready' | 'unavailable'

interface HelperEvents {
  status: [HelperStatus]
  authorization: [Authorization]
  /** A CoreWLAN event: power, ssid, bssid, link or country. */
  wifi: [string]
}

/** What carries the messages to and from the Wi-Fi code. */
export interface WifiChannel {
  /**
   * Starts it. False when there is nothing to start. `onMessage` receives each message
   * as text; `onClosed` is called if the channel ends by itself.
   */
  open(onMessage: (text: string) => void, onClosed: () => void): boolean
  send(text: string): void
  close(): void
}

/** The helper app as a child process, a JSON message per line on its pipes. */
export class ProcessChannel implements WifiChannel {
  private child: ChildProcess | null = null

  constructor(private readonly executable: string = helperExecutable()) {}

  open(onMessage: (text: string) => void, onClosed: () => void): boolean {
    if (!existsSync(this.executable)) return false
    const child = spawn(this.executable, [], { stdio: ['pipe', 'pipe', 'ignore'] })
    this.child = child
    let buffer = ''
    child.stdout!.setEncoding('utf8')
    child.stdout!.on('data', (chunk: string) => {
      buffer += chunk
      let newline: number
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        if (line) onMessage(line)
      }
    })
    child.stdin!.on('error', () => {}) // EPIPE when the helper dies mid-write; `exit` handles it.
    const ended = (): void => {
      if (this.child !== child) return
      this.child = null
      onClosed()
    }
    child.on('error', ended)
    child.on('exit', ended)
    return true
  }

  send(text: string): void {
    this.child?.stdin?.write(`${text}\n`)
  }

  close(): void {
    const child = this.child
    this.child = null
    // Closing stdin makes the helper exit on its own; kill covers a hung one.
    child?.stdin?.end()
    child?.kill()
  }
}

interface WifiModule {
  open?: (listener: (text: string) => void) => void
  write?: (text: string) => void
  close?: () => void
}

/** undefined: not tried yet; null: not available. */
let wifiModule: Required<WifiModule> | null | undefined

function loadWifiModule(): Required<WifiModule> | null {
  if (wifiModule !== undefined) return wifiModule
  wifiModule = null
  const path = resourcePath('native', 'wifi.node')
  try {
    if (existsSync(path)) {
      const loaded: { exports: WifiModule } = { exports: {} }
      process.dlopen(loaded, path)
      const { open, write, close } = loaded.exports
      if (typeof open === 'function' && typeof write === 'function' && typeof close === 'function') wifiModule = { open, write, close }
      else console.warn(`[wifi] ${path} is not the Wi-Fi module`)
    } else {
      console.warn(`[wifi] ${path} is missing; run \`npm run build:wifi\``)
    }
  } catch (error) {
    // Built for another system, or not signed as this app requires.
    console.warn(`[wifi] could not load ${path}:`, error)
  }
  return wifiModule
}

/** The module in this process (native/wifi). It never ends by itself. */
export class ModuleChannel implements WifiChannel {
  private module: Required<WifiModule> | null = null

  open(onMessage: (text: string) => void): boolean {
    const module = loadWifiModule()
    if (!module) return false
    try {
      // The module calls this from the event loop; nothing may be thrown back into it.
      module.open((text) => {
        try {
          onMessage(text)
        } catch {
          // A message that cannot be handled is dropped; its request times out.
        }
      })
    } catch (error) {
      console.warn('[wifi] could not start the Wi-Fi module:', error)
      return false
    }
    this.module = module
    return true
  }

  send(text: string): void {
    this.module?.write(text)
  }

  close(): void {
    const module = this.module
    this.module = null
    try {
      module?.close()
    } catch {
      // Already closed.
    }
  }
}

/**
 * The channel this run uses: the module in the packaged app, the helper app in a
 * development run. AIRSCANNER_WIFI=module or =helper overrides it, for trying one where
 * the other is the rule.
 */
export function wifiChannel(): WifiChannel {
  const choice = process.env.AIRSCANNER_WIFI
  const module = choice === 'module' || (choice !== 'helper' && app.isPackaged)
  return module ? new ModuleChannel() : new ProcessChannel()
}

const MAX_RESTARTS = 3

export class HelperClient extends EventEmitter<HelperEvents> {
  status: HelperStatus = 'starting'
  authorization: Authorization = 'unknown'

  private open = false
  private pending = new Map<number, Pending>()
  private nextId = 1
  private restarts = 0
  private stopped = false
  private restartTimer: NodeJS.Timeout | null = null

  constructor(private readonly channel: WifiChannel = wifiChannel()) {
    super()
  }

  start(): void {
    this.stopped = false
    if (this.open) return
    let started = false
    try {
      started = this.channel.open(
        (text) => this.onText(text),
        () => this.onClosed(),
      )
    } catch {
      // Could not even be started: the same as not being there.
    }
    this.open = started
    if (!started) this.setStatus('unavailable')
  }

  stop(): void {
    this.stopped = true
    if (this.restartTimer) clearTimeout(this.restartTimer)
    this.restartTimer = null
    this.failAll(new HelperError('stopped', 'Helper stopped'))
    if (!this.open) return
    this.open = false
    this.channel.close()
  }

  request<T>(command: string, params: Record<string, unknown> = {}, timeoutMs = 45_000): Promise<T> {
    if (!this.open || this.status !== 'ready') {
      return Promise.reject(new HelperError('unavailable', 'Wi-Fi helper is not running'))
    }
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new HelperError('timeout', `Wi-Fi helper did not answer "${command}"`))
      }, timeoutMs)
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer })
      try {
        this.channel.send(JSON.stringify({ id, cmd: command, ...params }))
      } catch (error) {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(new HelperError('unavailable', error instanceof Error ? error.message : 'Wi-Fi helper is not running'))
      }
    })
  }

  private onText(text: string): void {
    let message: unknown
    try {
      message = JSON.parse(text)
    } catch {
      // A malformed message cannot be matched to a request; its caller will time out.
      return
    }
    if (typeof message === 'object' && message !== null) this.onMessage(message as Record<string, unknown>)
  }

  private onMessage(message: Record<string, unknown>): void {
    if (typeof message.event === 'string') {
      if (message.event === 'ready') {
        this.setAuthorization(message.authorization as Authorization)
        this.setStatus('ready')
      } else if (message.event === 'authorization') {
        this.setAuthorization(message.status as Authorization)
      } else if (message.event === 'wifi') {
        this.emit('wifi', String(message.type))
      }
      return
    }

    const pending = this.pending.get(message.id as number)
    if (!pending) return
    this.pending.delete(message.id as number)
    clearTimeout(pending.timer)
    if (message.ok) {
      const data = message.data as Record<string, unknown>
      if (typeof data?.authorization === 'string') this.setAuthorization(data.authorization as Authorization)
      pending.resolve(data)
    } else {
      const error = message.error as { code?: string; message?: string } | undefined
      pending.reject(new HelperError(error?.code ?? 'error', error?.message ?? 'Wi-Fi helper error'))
    }
  }

  /** The channel ended by itself: the helper app exited. */
  private onClosed(): void {
    if (!this.open) return
    this.open = false
    this.failAll(new HelperError('exited', 'Wi-Fi helper exited'))
    if (this.stopped) return

    if (this.restarts >= MAX_RESTARTS) {
      this.setStatus('unavailable')
      return
    }
    this.restarts++
    this.setStatus('starting')
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      this.start()
    }, 1000 * this.restarts)
  }

  private failAll(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
  }

  private setStatus(status: HelperStatus): void {
    if (this.status === status) return
    this.status = status
    this.emit('status', status)
  }

  private setAuthorization(authorization: Authorization): void {
    if (!authorization || this.authorization === authorization) return
    this.authorization = authorization
    this.emit('authorization', authorization)
  }

  /** Call after the helper has worked for a while, so one later crash is not held against it. */
  markHealthy(): void {
    this.restarts = 0
  }
}
