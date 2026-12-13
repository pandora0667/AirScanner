import { describe, expect, it } from 'vitest'
import { analyzeBand, bandSegments, channelFrequency, channelSpan, defaultChannels, isDfsChannel, isPscChannel, makeChannel, ownNetworkIds, scoreSpan } from '@shared/channels'
import { network } from './helpers'

describe('channel geometry', () => {
  it('maps channels to center frequencies', () => {
    expect(channelFrequency('2.4', 1)).toBe(2412)
    expect(channelFrequency('2.4', 14)).toBe(2484)
    expect(channelFrequency('5', 36)).toBe(5180)
    expect(channelFrequency('6', 5)).toBe(5975)
  })

  it('finds the bonded block that contains a primary channel', () => {
    expect(channelSpan('5', 44, 80)).toEqual({ lowMHz: 5170, highMHz: 5250 })
    expect(channelSpan('5', 60, 160)).toEqual({ lowMHz: 5170, highMHz: 5330 })
    expect(channelSpan('5', 157, 80)).toEqual({ lowMHz: 5735, highMHz: 5815 })
    expect(channelSpan('5', 116, 40)).toEqual({ lowMHz: 5570, highMHz: 5610 })
    expect(channelSpan('6', 5, 160)).toEqual({ lowMHz: 5945, highMHz: 6105 })
    expect(channelSpan('6', 37, 80)).toEqual({ lowMHz: 6105, highMHz: 6185 })
  })

  it('places the 2.4 GHz secondary channel from the hint, or conventionally', () => {
    expect(channelSpan('2.4', 6, 40, { secondaryAbove: true })).toEqual({ lowMHz: 2427, highMHz: 2467 })
    expect(channelSpan('2.4', 6, 40, { secondaryAbove: false })).toEqual({ lowMHz: 2407, highMHz: 2447 })
    expect(channelSpan('2.4', 11, 40)).toEqual({ lowMHz: 2432, highMHz: 2472 })
  })

  it('uses a stated center frequency when it is consistent with the primary', () => {
    expect(channelSpan('6', 5, 320, { centerMHz: 6105 })).toEqual({ lowMHz: 5945, highMHz: 6265 })
    // A center that cannot contain the primary is ignored.
    expect(channelSpan('6', 5, 160, { centerMHz: 6905 })).toEqual({ lowMHz: 5945, highMHz: 6105 })
  })

  it('classifies DFS and PSC channels', () => {
    expect([36, 52, 100, 144, 149].map((c) => isDfsChannel('5', c))).toEqual([false, true, true, true, false])
    expect([1, 5, 21, 37, 233].map((c) => isPscChannel('6', c))).toEqual([false, true, true, true, false])
    expect(isDfsChannel('2.4', 6)).toBe(false)
  })

  it('limits 2.4 GHz to 11 channels in North America', () => {
    expect(defaultChannels('2.4', 'US')).toHaveLength(11)
    expect(defaultChannels('2.4', 'KR')).toHaveLength(13)
    expect(defaultChannels('2.4', null)).toHaveLength(13)
    expect(bandSegments('5', [])).toHaveLength(3)
  })
})

describe('congestion', () => {
  it('weighs partial overlap more heavily than sharing a channel', () => {
    const span = channelSpan('2.4', 6, 20)
    const coChannel = scoreSpan(span, [network({ channelNumber: 6, rssi: -50 })])
    const adjacent = scoreSpan(span, [network({ channelNumber: 5, rssi: -50 })])
    const clear = scoreSpan(span, [network({ channelNumber: 11, rssi: -50 })])
    expect(coChannel.partial).toBe(0)
    expect(adjacent.partial).toBe(1)
    expect(adjacent.score).toBeGreaterThan(coChannel.score)
    expect(clear).toMatchObject({ score: 0, overlapping: 0, level: 'clear', strongest: null })
  })

  it('counts a busy access point as worse than an idle one', () => {
    const span = channelSpan('5', 36, 20)
    const idle = scoreSpan(span, [network({ band: '5', channelNumber: 36, utilization: 0.05 })])
    const busy = scoreSpan(span, [network({ band: '5', channelNumber: 36, utilization: 0.9 })])
    expect(busy.score).toBeGreaterThan(idle.score)
  })
})

describe('ownNetworkIds', () => {
  it('groups the connected network with its other bands, mesh nodes and co-radio networks', () => {
    const connected = network({ ssid: 'home', bssid: '60:aa:bb:cc:dd:6d', band: '6', channelNumber: 5, width: 160, connected: true })
    const backhaul = network({ ssid: null, bssid: '62:aa:bb:cc:dd:6c', band: '6', channelNumber: 5, width: 160 })
    const meshNode = network({ ssid: 'home', bssid: '30:11:22:33:44:ca', band: '6', channelNumber: 5, width: 160 })
    const meshBackhaul = network({ ssid: null, bssid: '32:11:22:33:44:c9', band: '6', channelNumber: 5, width: 160 })
    const otherBand = network({ ssid: 'home', bssid: 'd2:aa:bb:cc:dd:69', band: '5', channelNumber: 157, width: 80 })
    const iot = network({ ssid: 'home-iot', bssid: 'd6:aa:bb:cc:dd:6a', band: '5', channelNumber: 157, width: 80 })
    const neighbour = network({ ssid: 'cafe', bssid: '00:99:88:77:66:55', band: '6', channelNumber: 5, width: 160 })
    const sameMiddleOtherChannel = network({ ssid: 'x', bssid: '02:aa:bb:cc:dd:01', band: '5', channelNumber: 36 })

    const own = ownNetworkIds([connected, backhaul, meshNode, meshBackhaul, otherBand, iot, neighbour, sameMiddleOtherChannel])
    expect([...own].sort()).toEqual([connected, backhaul, meshNode, meshBackhaul, otherBand, iot].map((n) => n.id).sort())
  })

  it('is empty when nothing is connected', () => {
    expect(ownNetworkIds([network(), network()]).size).toBe(0)
  })
})

describe('analyzeBand', () => {
  const channels24 = defaultChannels('2.4', 'KR')

  it('recommends moving off a crowded channel', () => {
    const networks = [
      network({ ssid: 'home', channelNumber: 6, rssi: -45, connected: true }),
      network({ channelNumber: 6, rssi: -50 }),
      network({ channelNumber: 6, rssi: -55 }),
      network({ channelNumber: 7, rssi: -52 }),
      network({ channelNumber: 1, rssi: -85 }),
    ]
    const analysis = analyzeBand('2.4', networks, channels24)
    expect(analysis.current?.channel).toBe(6)
    expect(analysis.best?.channel).toBe(11)
    expect(analysis.verdict).toBe('switch')
    expect(analysis.options.map((o) => o.channel).sort((a, b) => a - b)).toEqual([1, 6, 11])
  })

  it('keeps a channel that is already among the clearest', () => {
    const networks = [
      network({ ssid: 'home', channelNumber: 1, rssi: -45, connected: true }),
      network({ channelNumber: 6, rssi: -50 }),
      network({ channelNumber: 11, rssi: -80 }),
    ]
    expect(analyzeBand('2.4', networks, channels24).verdict).toBe('keep')
  })

  it("does not count the user's own radios as interference", () => {
    const networks = [
      network({ ssid: 'home', bssid: '60:aa:bb:cc:dd:6d', band: '6', channelNumber: 5, width: 160, rssi: -45, connected: true }),
      network({ ssid: null, bssid: '62:aa:bb:cc:dd:6c', band: '6', channelNumber: 5, width: 160, rssi: -45 }),
      network({ ssid: 'home', bssid: '30:11:22:33:44:ca', band: '6', channelNumber: 5, width: 160, rssi: -60 }),
    ]
    const analysis = analyzeBand('6', networks, defaultChannels('6', null))
    expect(analysis.current?.score).toBe(0)
    expect(analysis.verdict).toBe('keep')
    expect(analysis.channels.every((c) => c.score === 0)).toBe(true)
  })

  it('offers one candidate per bonded block and prefers PSC and non-DFS channels', () => {
    const six = analyzeBand('6', [], defaultChannels('6', null))
    expect(six.width).toBe(160)
    expect(six.options.every((o) => isPscChannel('6', o.channel))).toBe(true)
    expect(six.verdict).toBeNull()

    const five = analyzeBand('5', [], defaultChannels('5', null))
    expect(five.width).toBe(80)
    // With nothing on air every block scores zero, so a non-DFS block must come first.
    expect(five.best?.dfs).toBe(false)
    expect(five.options.map((o) => o.channel)).toContain(36)
    // 165 is a lone 20 MHz channel: it cannot anchor an 80 MHz block.
    expect(five.options.map((o) => o.channel)).not.toContain(165)
  })

  it('evaluates candidates at the width the user’s access point uses', () => {
    const own = network({ ssid: 'home', band: '5', channelNumber: 36, width: 40, connected: true })
    const analysis = analyzeBand('5', [own], defaultChannels('5', null))
    expect(analysis.width).toBe(40)
    expect(analysis.current).toMatchObject({ lowMHz: 5170, highMHz: 5210 })
  })

  it('names the user’s own primary channel when their block is the best one', () => {
    // 157 sits in the 149–161 block; advising "149" for the same block would be noise.
    const own = network({ ssid: 'home', band: '5', channelNumber: 157, width: 80, connected: true })
    const busy = network({ band: '5', channelNumber: 36, width: 80, rssi: -45 })
    const analysis = analyzeBand('5', [own, busy], defaultChannels('5', null))
    expect(analysis.verdict).toBe('keep')
    expect(analysis.best?.channel).toBe(157)
    expect(analysis.options.filter((o) => o.channel === 149)).toEqual([])
  })

  it('ignores networks that are out of range', () => {
    const gone = network({ channelNumber: 6, rssi: -40, active: false })
    expect(analyzeBand('2.4', [gone], channels24).networkCount).toBe(0)
    expect(makeChannel('2.4', 6, 20)).toMatchObject({ lowMHz: 2427, highMHz: 2447 })
  })
})
