// The Wi-Fi client and its two channels: the module loaded into the app (stood in for
// here) and the helper app as a child process (a real child, a small script that speaks
// the helper's protocol).

import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({ root: '', packaged: false }))

vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return electron.packaged
    },
    getAppPath: () => electron.root,
  },
}))

type Helper = typeof import('../src/main/helper')

/** A fresh copy of the module under test: it remembers whether the native module loaded. */
async function load(): Promise<Helper> {
  vi.resetModules()
  return import('../src/main/helper')
}

/** Stands in for native/wifi: records what is written and lets the test speak as the module. */
function fakeModule() {
  const module = {
    listener: null as ((text: string) => void) | null,
    written: [] as Record<string, unknown>[],
    opened: 0,
    closed: 0,
    say(message: object | string) {
      module.listener?.(typeof message === 'string' ? message : JSON.stringify(message))
    },
    /** Answers the request most recently written. */
    answer(data: object) {
      module.say({ id: module.written.at(-1)!.id, ok: true, data })
    },
    refuse(code: string, message: string) {
      module.say({ id: module.written.at(-1)!.id, ok: false, error: { code, message } })
    },
  }
  vi.spyOn(process, 'dlopen').mockImplementation((target: object) => {
    Object.assign((target as { exports: object }).exports, {
      open: (listener: (text: string) => void) => {
        module.opened++
        module.listener = listener
      },
      write: (text: string) => module.written.push(JSON.parse(text)),
      close: () => {
        module.closed++
        module.listener = null
      },
    })
  })
  return module
}

beforeEach(() => {
  electron.root = mkdtempSync(join(tmpdir(), 'airscanner-helper-test-'))
  electron.packaged = false
  mkdirSync(join(electron.root, 'resources', 'native'), { recursive: true })
  writeFileSync(join(electron.root, 'resources', 'native', 'wifi.node'), 'stand-in')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  delete process.env.AIRSCANNER_WIFI
  // Electron's own: where a packaged app keeps what is shipped next to it.
  Object.assign(process, { resourcesPath: join(electron.root, 'Resources') })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  delete process.env.AIRSCANNER_WIFI
  Reflect.deleteProperty(process, 'resourcesPath')
  rmSync(electron.root, { recursive: true, force: true })
})

describe('Wi-Fi client over the module in this process', () => {
  it('is ready once the module says so, and reports the Location Services status it gives', async () => {
    const module = fakeModule()
    const { HelperClient, ModuleChannel } = await load()
    const client = new HelperClient(new ModuleChannel())
    const seen: string[] = []
    client.on('status', (status) => seen.push(`status:${status}`))
    client.on('authorization', (status) => seen.push(`authorization:${status}`))
    client.start()
    expect(client.status).toBe('starting')
    expect(module.opened).toBe(1)
    module.say({ event: 'ready', version: 2, authorization: 'not-determined' })
    expect(client.status).toBe('ready')
    module.say({ event: 'authorization', status: 'authorized' })
    module.say({ event: 'authorization', status: 'authorized' })
    expect(client.authorization).toBe('authorized')
    expect(seen).toEqual(['authorization:not-determined', 'status:ready', 'authorization:authorized'])
  })

  it('matches answers to requests, and turns refusals into errors with their code', async () => {
    const module = fakeModule()
    const { HelperClient, HelperError, ModuleChannel } = await load()
    const client = new HelperClient(new ModuleChannel())
    client.start()
    module.say({ event: 'ready', version: 2, authorization: 'authorized' })

    const first = client.request<{ name: string }>('interface')
    const second = client.request('scan', { cached: true })
    expect(module.written).toEqual([
      { id: 1, cmd: 'interface' },
      { id: 2, cmd: 'scan', cached: true },
    ])
    // Answered out of order.
    module.say({ id: 2, ok: false, error: { code: 'power-off', message: 'Wi-Fi is turned off' } })
    module.say({ id: 1, ok: true, data: { name: 'en0' } })
    await expect(first).resolves.toEqual({ name: 'en0' })
    const refusal = await second.catch((error: unknown) => error)
    expect(refusal).toBeInstanceOf(HelperError)
    expect(refusal).toMatchObject({ code: 'power-off', message: 'Wi-Fi is turned off' })

    // An answer carries the current Location Services status along.
    const scan = client.request('scan')
    module.answer({ authorization: 'denied', networks: [] })
    await scan
    expect(client.authorization).toBe('denied')
  })

  it('passes Wi-Fi events on', async () => {
    const module = fakeModule()
    const { HelperClient, ModuleChannel } = await load()
    const client = new HelperClient(new ModuleChannel())
    const events: string[] = []
    client.on('wifi', (type) => events.push(type))
    client.start()
    module.say({ event: 'ready', version: 2, authorization: 'authorized' })
    module.say({ event: 'wifi', type: 'ssid' })
    module.say({ event: 'wifi', type: 'power' })
    expect(events).toEqual(['ssid', 'power'])
  })

  it('refuses requests before it is ready, and gives up on one that is never answered', async () => {
    vi.useFakeTimers()
    const module = fakeModule()
    const { HelperClient, ModuleChannel } = await load()
    const client = new HelperClient(new ModuleChannel())
    await expect(client.request('scan')).rejects.toMatchObject({ code: 'unavailable' })
    client.start()
    await expect(client.request('scan')).rejects.toMatchObject({ code: 'unavailable' })
    module.say({ event: 'ready', version: 2, authorization: 'authorized' })

    const silent = client.request('scan', {}, 5000).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(5000)
    expect(await silent).toMatchObject({ code: 'timeout' })
    // The answer arriving after all is ignored, and the next request is matched correctly.
    module.say({ id: 1, ok: true, data: { late: true } })
    const next = client.request('interface')
    module.answer({ name: 'en0' })
    await expect(next).resolves.toEqual({ name: 'en0' })
  })

  it('survives messages it cannot use, and a listener that throws', async () => {
    const module = fakeModule()
    const { HelperClient, ModuleChannel } = await load()
    const client = new HelperClient(new ModuleChannel())
    client.start()
    for (const junk of ['not json', 'null', '7', '[]', '{"id":99,"ok":true,"data":{}}', '{"event":"unheard-of"}']) {
      expect(() => module.say(junk)).not.toThrow()
    }
    client.on('wifi', () => {
      throw new Error('a careless listener')
    })
    module.say({ event: 'ready', version: 2, authorization: 'authorized' })
    // Nothing is thrown back into the native module, which calls from the event loop.
    expect(() => module.say({ event: 'wifi', type: 'link' })).not.toThrow()
    expect(client.status).toBe('ready')
  })

  it('fails what is under way when stopped, closes the module, and can be started again', async () => {
    const module = fakeModule()
    const { HelperClient, ModuleChannel } = await load()
    const client = new HelperClient(new ModuleChannel())
    client.start()
    client.start()
    expect(module.opened).toBe(1)
    module.say({ event: 'ready', version: 2, authorization: 'authorized' })
    const scan = client.request('scan').catch((error: unknown) => error)
    client.stop()
    expect(await scan).toMatchObject({ code: 'stopped' })
    expect(module.closed).toBe(1)
    await expect(client.request('scan')).rejects.toMatchObject({ code: 'unavailable' })
    client.stop()
    expect(module.closed).toBe(1)

    client.start()
    expect(module.opened).toBe(2)
    module.say({ event: 'ready', version: 2, authorization: 'authorized' })
    const again = client.request('interface')
    module.answer({ name: 'en0' })
    await expect(again).resolves.toEqual({ name: 'en0' })
  })

  it.each([
    ['is missing', () => rmSync(join(electron.root, 'resources', 'native', 'wifi.node'))],
    [
      'cannot be loaded',
      () =>
        vi.spyOn(process, 'dlopen').mockImplementation(() => {
          throw new Error('incompatible architecture')
        }),
    ],
    ['is some other module', () => vi.spyOn(process, 'dlopen').mockImplementation(() => {})],
    [
      'cannot be started',
      () =>
        vi.spyOn(process, 'dlopen').mockImplementation((target: object) => {
          Object.assign((target as { exports: object }).exports, {
            open: () => {
              throw new Error('no Wi-Fi here')
            },
            write: () => {},
            close: () => {},
          })
        }),
    ],
  ])('is unavailable, saying why once, when the module %s', async (_name, arrange) => {
    arrange()
    const { HelperClient, ModuleChannel } = await load()
    const client = new HelperClient(new ModuleChannel())
    client.start()
    expect(client.status).toBe('unavailable')
    await expect(client.request('scan')).rejects.toMatchObject({ code: 'unavailable' })
    expect(console.warn).toHaveBeenCalledTimes(1)
    expect(() => client.stop()).not.toThrow()
  })
})

describe('which channel a run uses', () => {
  it('is the module in the packaged app and the helper app in a development run', async () => {
    const { wifiChannel, ModuleChannel, ProcessChannel } = await load()
    electron.packaged = true
    expect(wifiChannel()).toBeInstanceOf(ModuleChannel)
    electron.packaged = false
    expect(wifiChannel()).toBeInstanceOf(ProcessChannel)
  })

  it('can be told otherwise', async () => {
    const { wifiChannel, ModuleChannel, ProcessChannel } = await load()
    process.env.AIRSCANNER_WIFI = 'module'
    expect(wifiChannel()).toBeInstanceOf(ModuleChannel)
    electron.packaged = true
    process.env.AIRSCANNER_WIFI = 'helper'
    expect(wifiChannel()).toBeInstanceOf(ProcessChannel)
    process.env.AIRSCANNER_WIFI = 'something else'
    expect(wifiChannel()).toBeInstanceOf(ModuleChannel)
  })
})

describe('Wi-Fi client over the helper app', () => {
  /** A stand-in helper: announces itself, answers requests, and exits when told to or when stdin closes. */
  function helperScript(): string {
    const path = join(electron.root, 'helper')
    writeFileSync(
      path,
      `#!${process.execPath}
const fs = require('fs')
const say = (message) => process.stdout.write(JSON.stringify(message) + '\\n')
fs.appendFileSync(${JSON.stringify(join(electron.root, 'starts'))}, 'x')
say({ event: 'ready', version: 1, authorization: 'authorized' })
let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let newline
  while ((newline = buffer.indexOf('\\n')) >= 0) {
    const request = JSON.parse(buffer.slice(0, newline))
    buffer = buffer.slice(newline + 1)
    if (request.cmd === 'crash') process.exit(1)
    // Two answers in one write, and one split across two: the client must find the lines.
    if (request.cmd === 'burst') {
      const line = JSON.stringify({ id: request.id, ok: true, data: { name: 'en0' } }) + '\\n'
      process.stdout.write(JSON.stringify({ event: 'wifi', type: 'link' }) + '\\n' + line.slice(0, 9))
      setTimeout(() => process.stdout.write(line.slice(9)), 20)
    } else say({ id: request.id, ok: true, data: { echo: request.cmd } })
  }
})
process.stdin.on('end', () => process.exit(0))
`,
    )
    chmodSync(path, 0o755)
    return path
  }

  const until = async (condition: () => boolean, ms = 8000): Promise<void> => {
    const deadline = Date.now() + ms
    while (!condition()) {
      if (Date.now() > deadline) throw new Error('timed out waiting')
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }

  it('starts it, finds its messages line by line, and closes it when stopped', async () => {
    const { HelperClient, ProcessChannel } = await load()
    const client = new HelperClient(new ProcessChannel(helperScript()))
    const events: string[] = []
    client.on('wifi', (type) => events.push(type))
    client.start()
    await until(() => client.status === 'ready')
    expect(client.authorization).toBe('authorized')
    await expect(client.request('interface')).resolves.toEqual({ echo: 'interface' })
    await expect(client.request('burst')).resolves.toEqual({ name: 'en0' })
    expect(events).toEqual(['link'])
    client.stop()
    await expect(client.request('interface')).rejects.toMatchObject({ code: 'unavailable' })
  })

  it('starts the helper again when it dies, failing what was under way', async () => {
    const { HelperClient, ProcessChannel } = await load()
    const client = new HelperClient(new ProcessChannel(helperScript()))
    const statuses: string[] = []
    client.on('status', (status) => statuses.push(status))
    client.start()
    await until(() => client.status === 'ready')
    await expect(client.request('crash')).rejects.toMatchObject({ code: 'exited' })
    expect(client.status).toBe('starting')
    await until(() => client.status === 'ready')
    expect(statuses).toEqual(['ready', 'starting', 'ready'])
    await expect(client.request('interface')).resolves.toEqual({ echo: 'interface' })
    client.stop()
  })

  it('is unavailable when there is no helper app to start', async () => {
    const { HelperClient, ProcessChannel } = await load()
    const client = new HelperClient(new ProcessChannel(join(electron.root, 'no-such-helper')))
    client.start()
    expect(client.status).toBe('unavailable')
  })
})
