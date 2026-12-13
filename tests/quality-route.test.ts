// Which way a speed test goes out: asked of the system's routing table, for the test's
// own target. The `route` tool is a stand-in that answers as macOS does.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LinkInfo } from '@shared/types'

const system = vi.hoisted(() => ({
  /** destination → [gateway, interface]; a destination without an entry has no route */
  routes: {} as Record<string, [gateway: string, interfaceName: string]>,
  asked: [] as string[][],
}))

vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => '/nonexistent' } }))

vi.mock('../src/main/exec', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/main/exec')>()),
  run: async (command: string, args: string[]): Promise<string> => {
    if (command !== '/sbin/route') throw new Error(`unexpected command ${command}`)
    system.asked.push(args)
    const target = args[args.length - 1]
    const route = system.routes[target]
    // What `route -n get` prints, as read on macOS 27.
    if (!route) return ''
    return [
      `   route to: ${target}`,
      'destination: default',
      '       mask: default',
      `    gateway: ${route[0]}`,
      `  interface: ${route[1]}`,
      '      flags: <UP,GATEWAY,DONE,STATIC,PRCLONING,GLOBAL>',
      ' recvpipe  sendpipe  ssthresh  rtt,msec    rttvar  hopcount      mtu     expire',
      '       0         0         0         0         0         0      1500         0 ',
    ].join('\n')
  },
}))

vi.mock('../src/main/store', () => ({
  Store: class<T> {
    private value: T
    constructor(_name: string, defaults: () => T) {
      this.value = defaults()
    }
    get(): T {
      return this.value
    }
  },
}))

vi.mock('../src/main/neighbors', () => ({ readNeighbors: () => [] }))
vi.mock('../src/main/oui', () => ({ vendorOf: () => null }))

const { testRoute } = await import('../src/main/quality')
const { defaultRoute, routeTo } = await import('../src/main/netinfo')

const wifi = (interfaceName: string | null) => ({ interfaceName }) as LinkInfo

beforeEach(() => {
  system.routes = {}
  system.asked = []
})

describe('the way a speed test goes out', () => {
  it('is Wi-Fi when the route to the test\'s target is on the Wi-Fi interface, whatever that is called', async () => {
    system.routes = { '1.1.1.1': ['192.168.10.1', 'en1'] }
    expect(await testRoute(wifi('en1'))).toEqual({ interfaceName: 'en1', kind: 'wifi' })
    expect(system.asked).toEqual([['-n', 'get', '1.1.1.1']])
  })

  it('is another connection when a cable or a tethered phone carries it', async () => {
    system.routes = { '1.1.1.1': ['192.168.10.1', 'en0'] }
    expect(await testRoute(wifi('en1'))).toEqual({ interfaceName: 'en0', kind: 'other' })
  })

  it('is a VPN when a tunnel carries it, also one that leaves the default route alone', async () => {
    // The usual arrangement: the default route stays on Wi-Fi and two narrower routes,
    // which the system prefers, take everything into the tunnel.
    system.routes = { default: ['192.168.10.1', 'en1'], '1.1.1.1': ['10.8.0.1', 'utun4'] }
    expect(await defaultRoute()).toEqual({ gateway: '192.168.10.1', interfaceName: 'en1' })
    expect(await testRoute(wifi('en1'))).toEqual({ interfaceName: 'utun4', kind: 'vpn' })
    // A VPN is told by its interface, even with no Wi-Fi interface to compare with.
    expect(await testRoute(null)).toEqual({ interfaceName: 'utun4', kind: 'vpn' })
  })

  it('is not said when it cannot be told', async () => {
    // No route at all.
    expect(await testRoute(wifi('en1'))).toBeNull()
    // A route, but no Wi-Fi interface known: `en0` may or may not be it.
    system.routes = { '1.1.1.1': ['192.168.10.1', 'en0'] }
    expect(await testRoute(null)).toBeNull()
    expect(await testRoute(wifi(null))).toBeNull()
  })

  it('reads the next hop and the interface of a route, and neither when there is none', async () => {
    system.routes = { '203.0.113.7': ['192.168.10.1', 'en1'] }
    expect(await routeTo('203.0.113.7')).toEqual({ gateway: '192.168.10.1', interfaceName: 'en1' })
    expect(await routeTo('198.51.100.1')).toEqual({ gateway: null, interfaceName: null })
  })
})
