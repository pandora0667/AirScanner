import { describe, expect, it } from 'vitest'
import { buildLink, buildNetworks, type RawInterface, type RawNetwork, type RawScan, routeKind } from '@shared/network'
import { elements, rsn, toBase64 } from './helpers'

const iface = (overrides: Partial<RawInterface> = {}): RawInterface => ({
  name: 'en0',
  power: true,
  ssid: 'home',
  bssid: 'AA:BB:CC:DD:EE:01',
  rssi: -50,
  noise: -92,
  txRate: 1200,
  txPower: 100,
  channel: { number: 36, band: '5', width: 80 },
  phy: '11ax',
  security: 'wpa3-personal',
  countryCode: 'KR',
  hardwareAddress: 'a:b:c:d:e:f',
  connected: true,
  ...overrides,
})

const raw = (overrides: Partial<RawNetwork> = {}): RawNetwork => ({
  ssid: 'home',
  bssid: 'aa:bb:cc:dd:ee:01',
  rssi: -50,
  noise: 0,
  channel: { number: 36, band: '5', width: 80 },
  security: ['wpa2-personal'],
  phy: ['11ax'],
  beaconInterval: 100,
  countryCode: null,
  ibss: false,
  ie: null,
  ...overrides,
})

const scan = (networks: RawNetwork[], overrides: Partial<RawScan> = {}): RawScan => ({
  timestamp: 0,
  cached: false,
  authorization: 'authorized',
  interface: iface(),
  networks,
  ...overrides,
})

describe('buildLink', () => {
  it('normalizes the connected interface', () => {
    const link = buildLink(iface())
    expect(link).toMatchObject({ connected: true, bssid: 'aa:bb:cc:dd:ee:01', snr: 42, standard: '802.11ax', security: 'WPA3 Personal', hardwareAddress: '0a:0b:0c:0d:0e:0f' })
    expect(link.channel).toMatchObject({ number: 36, band: '5', width: 80, lowMHz: 5170, highMHz: 5250 })
  })

  it('reports nothing about a link that is down', () => {
    expect(buildLink(iface({ connected: false }))).toMatchObject({ connected: false, ssid: null, rssi: null, channel: null, txRate: null })
    expect(buildLink(iface({ power: false }))).toMatchObject({ power: false, connected: false })
  })
})

describe('buildNetworks', () => {
  const noVendor = () => null

  it('marks the connected network and gives it the measured SNR', () => {
    const s = scan([raw(), raw({ ssid: 'other', bssid: 'aa:bb:cc:dd:ee:02', rssi: -70 })])
    const networks = buildNetworks(s, buildLink(s.interface), noVendor)
    const [mine, other] = networks
    expect(mine).toMatchObject({ connected: true, snr: 42, snrEstimated: false })
    // Same band, so the link's noise floor gives an estimate.
    expect(other).toMatchObject({ connected: false, snr: 22, snrEstimated: true })
  })

  it('leaves SNR unknown for other bands', () => {
    const s = scan([raw({ bssid: '00:00:00:00:00:09', channel: { number: 6, band: '2.4', width: 20 } })])
    expect(buildNetworks(s, buildLink(s.interface), noVendor)[0].snr).toBeNull()
  })

  it('keeps the strongest sighting of a duplicated BSSID', () => {
    const s = scan([raw({ rssi: -80 }), raw({ rssi: -55 }), raw({ rssi: -70 })])
    const networks = buildNetworks(s, buildLink(s.interface), noVendor)
    expect(networks).toHaveLength(1)
    expect(networks[0].rssi).toBe(-55)
  })

  it('flags hidden networks and private addresses, and looks up vendors', () => {
    const s = scan([raw({ ssid: null, bssid: '00:11:22:00:00:01' }), raw({ ssid: '', bssid: 'B2:11:22:00:00:02' })])
    const networks = buildNetworks(s, buildLink(s.interface), (mac) => (mac.startsWith('00:11:22') ? 'Acme' : 'never'))
    expect(networks[0]).toMatchObject({ ssid: null, hidden: true, vendor: 'Acme', localMac: false })
    expect(networks[1]).toMatchObject({ ssid: null, hidden: true, vendor: null, localMac: true })
  })

  it('uses beacon data for security, load and the real Wi-Fi 7 width', () => {
    const ie = elements(
      rsn([8], { capabilities: 0xc0 }),
      [11, [3, 0, 51, 0, 0]],
      [255, [35, 0, 0, 0, 0, 0, 0, 0x0c, ...new Array(10).fill(0), 0xfa, 0xff, 0xfa, 0xff, 0xfa, 0xff, 0xfa, 0xff]],
      [255, [108, 0, 0, 0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0x22, 0x22, 0x22, 0x22, 0x22, 0x22, 0x22, 0x22, 0x22]],
      [255, [106, 0x01, 0, 0, 0, 0, 4, 15, 31]],
    )
    const s = scan([raw({ bssid: '00:00:00:00:00:07', channel: { number: 5, band: '6', width: 160 }, security: [], ie: toBase64(ie) })])
    const [network] = buildNetworks(s, buildLink(s.interface), noVendor)
    expect(network.channel).toMatchObject({ width: 320, lowMHz: 5945, highMHz: 6265 })
    expect(network).toMatchObject({ generation: 'wifi7', standard: '802.11be', maxRateMbps: 5764.8, streams: 2, stationCount: 3 })
    expect(network.security).toMatchObject({ label: 'WPA3 Personal', level: 'strong' })
    expect(network.utilization).toBeCloseTo(0.2, 2)
  })

  it('works without Location access: placeholder ids, no names, best-effort connected', () => {
    const anonymous = { ssid: null, bssid: null }
    const s = scan(
      [raw({ ...anonymous, rssi: -51 }), raw({ ...anonymous, rssi: -75 }), raw({ ...anonymous, rssi: -60, channel: { number: 6, band: '2.4', width: 20 } })],
      { authorization: 'denied', interface: iface({ ssid: null, bssid: null }) },
    )
    const networks = buildNetworks(s, buildLink(s.interface), noVendor)
    expect(networks.map((n) => n.id)).toEqual(['anon:5:36:0', 'anon:2.4:6:0', 'anon:5:36:1'])
    expect(networks.every((n) => !n.identified && !n.hidden && n.ssid === null)).toBe(true)
    // The network on the link's channel with matching signal is taken to be the connected one.
    expect(networks.filter((n) => n.connected).map((n) => n.rssi)).toEqual([-51])
  })

  it('trusts the data over the reported authorization status', () => {
    // Seen in practice: a freshly signed helper still reports "not determined" while
    // macOS already hands it names and addresses.
    const s = scan([raw(), raw({ ssid: null, bssid: 'aa:bb:cc:dd:ee:02' })], { authorization: 'not-determined' })
    const networks = buildNetworks(s, buildLink(s.interface), noVendor)
    expect(networks.map((n) => n.identified)).toEqual([true, true])
    expect(networks.map((n) => n.hidden)).toEqual([false, true])
  })

  it('names the Wi-Fi generation from the PHY modes when there is no beacon', () => {
    const s = scan([
      raw({ bssid: '00:00:00:00:00:01', phy: ['11ac'] }),
      raw({ bssid: '00:00:00:00:00:02', phy: ['11b', '11g', '11n'], channel: { number: 1, band: '2.4', width: 20 } }),
      raw({ bssid: '00:00:00:00:00:03', phy: ['11b'], channel: { number: 1, band: '2.4', width: 20 } }),
      raw({ bssid: '00:00:00:00:00:04', phy: ['11ax'], channel: { number: 5, band: '6', width: 80 } }),
    ])
    const byBssid = new Map(buildNetworks(s, buildLink(s.interface), noVendor).map((n) => [n.bssid, n]))
    expect(byBssid.get('00:00:00:00:00:01')?.generation).toBe('wifi5')
    expect(byBssid.get('00:00:00:00:00:02')?.generation).toBe('wifi4')
    expect(byBssid.get('00:00:00:00:00:03')).toMatchObject({ generation: 'legacy', standard: '802.11b' })
    expect(byBssid.get('00:00:00:00:00:04')?.generation).toBe('wifi6e')
  })
})

describe('routeKind', () => {
  it('tells Wi-Fi by the name of the Wi-Fi interface, not by a usual one', () => {
    expect(routeKind('en1', 'en1')).toBe('wifi')
    expect(routeKind('en0', 'en1')).toBe('other')
    expect(routeKind('en0', 'en0')).toBe('wifi')
    expect(routeKind('bridge100', 'en0')).toBe('other')
  })

  it('tells a VPN by its interface', () => {
    for (const name of ['utun0', 'utun12', 'ipsec0', 'ppp0', 'tun0', 'tap1', 'wg0', 'gpd0']) expect(routeKind(name, 'en0')).toBe('vpn')
    // Not everything that starts alike is a tunnel.
    for (const name of ['utunnel', 'tunnel0', 'en0', 'ppp', 'xutun1']) expect(routeKind(name, 'en9')).toBe('other')
  })

  it('says nothing where it cannot tell', () => {
    expect(routeKind(null, 'en0')).toBeNull()
    expect(routeKind('', 'en0')).toBeNull()
    expect(routeKind('en0', null)).toBeNull()
    expect(routeKind('utun3', null)).toBe('vpn')
  })
})
