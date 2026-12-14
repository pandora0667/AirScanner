import { describe, expect, it } from 'vitest'
import { decodeBase64, estimateMaxRate, parseInformationElements } from '@shared/ie'
import { elements, rsn, toBase64, WPA1, WPS } from './helpers'

// HT capabilities: 40 MHz + short GI on both widths, two spatial streams.
const HT: [number, number[]] = [45, [0x62, 0x00, 0x03, 0xff, 0xff, 0x00, 0x00, ...new Array(19).fill(0)]]
// VHT capabilities: short GI at 80 MHz, MCS 0–9 on two streams (Tx map 0xfffa).
const VHT: [number, number[]] = [191, [0x20, 0, 0, 0, 0xfa, 0xff, 0, 0, 0xfa, 0xff, 0, 0]]
// HE capabilities: 40/80 and 160 MHz, MCS 0–11 on two streams at both widths.
const HE: [number, number[]] = [255, [35, 0, 0, 0, 0, 0, 0, 0x0c, ...new Array(10).fill(0), 0xfa, 0xff, 0xfa, 0xff, 0xfa, 0xff, 0xfa, 0xff]]
// EHT capabilities: 320 MHz, MCS 0–13 on two streams for ≤80, 160 and 320 MHz.
const EHT: [number, number[]] = [255, [108, 0, 0, 0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0x22, 0x22, 0x22, 0x22, 0x22, 0x22, 0x22, 0x22, 0x22]]
// EHT operation: 320 MHz centered on channel 31.
const EHT_OPERATION: [number, number[]] = [255, [106, 0x01, 0, 0, 0, 0, 4, 15, 31]]

describe('parseInformationElements', () => {
  it('reads legacy rates and ignores membership selectors', () => {
    const ie = parseInformationElements(elements([1, [0x82, 0x84, 0x8b, 0x96, 0x24, 0x30, 0x48, 0x6c]], [50, [0x0c, 0x12, 0x18, 0x60, 0xff]]))
    expect(Math.max(...ie.rates)).toBe(54)
    expect(ie.rates).not.toContain(63.5) // 0xff is the HT PHY selector, not a rate
    expect(estimateMaxRate(ie, 20)).toEqual({ rateMbps: 54, streams: 1 })
  })

  it('reads BSS load and country', () => {
    const ie = parseInformationElements(elements([7, [0x4b, 0x52, 0x20, 1, 13, 20]], [11, [5, 0, 128, 0, 0]]))
    expect(ie.country).toBe('KR')
    expect(ie.bssLoad?.stationCount).toBe(5)
    expect(ie.bssLoad?.utilization).toBeCloseTo(0.502, 2)
  })

  it('reads RSN suites and management frame protection', () => {
    const ie = parseInformationElements(elements(rsn([2, 8], { capabilities: 0x80 })))
    expect(ie.rsn).toEqual({ pairwise: ['CCMP'], akms: ['PSK', 'SAE'], pmfRequired: false, pmfCapable: true })
    const required = parseInformationElements(elements(rsn([8], { capabilities: 0xc0 })))
    expect(required.rsn?.pmfRequired).toBe(true)
  })

  it('recognizes WPA1, WPS and OWE transition vendor elements', () => {
    const ie = parseInformationElements(elements(WPA1, WPS, [221, [0x50, 0x6f, 0x9a, 0x1c, 1, 2, 3]]))
    expect(ie.wpa).toEqual({ pairwise: ['TKIP'], akms: ['PSK'] })
    expect(ie.wps).toBe(true)
    expect(ie.oweTransition).toBe(true)
  })

  it('derives streams and rates for each Wi-Fi generation', () => {
    const n = parseInformationElements(elements(HT))
    expect(n.ht).toEqual({ streams: 2, width40: true, shortGi: true })
    expect(estimateMaxRate(n, 40)).toEqual({ rateMbps: 300, streams: 2 })
    expect(estimateMaxRate(n, 20)).toEqual({ rateMbps: 144.4, streams: 2 })

    const ac = parseInformationElements(elements(HT, VHT))
    expect(ac.vht).toEqual({ streams: 2, maxMcs: 9, shortGi: true })
    expect(estimateMaxRate(ac, 80)).toEqual({ rateMbps: 866.6, streams: 2 })

    const ax = parseInformationElements(elements(HT, VHT, HE))
    expect(ax.he).toEqual({ streams: 2, maxMcs: 11 })
    expect(estimateMaxRate(ax, 160)).toEqual({ rateMbps: 2402, streams: 2 })

    const be = parseInformationElements(elements(HE, EHT, EHT_OPERATION))
    expect(be.eht).toEqual({ streams: 2, maxMcs: 13, width320: true })
    expect(be.ehtOperation).toEqual({ width: 320, centerChannel: 31 })
    expect(estimateMaxRate(be, 320)).toEqual({ rateMbps: 5764.8, streams: 2 })
  })

  it('reads the secondary channel position', () => {
    expect(parseInformationElements(elements([61, [6, 0x05, 0, 0]])).htSecondary).toBe('above')
    expect(parseInformationElements(elements([61, [6, 0x07, 0, 0]])).htSecondary).toBe('below')
    expect(parseInformationElements(elements([61, [6, 0x00, 0, 0]])).htSecondary).toBeNull()
  })

  it('survives truncated and malformed input', () => {
    const whole = elements(rsn([2]), HT, VHT, HE, EHT)
    for (let length = 0; length <= whole.length; length++) {
      expect(() => parseInformationElements(whole.subarray(0, length))).not.toThrow()
    }
    expect(parseInformationElements(Uint8Array.from([48, 200, 1, 0])).rsn).toBeNull()
    expect(estimateMaxRate(parseInformationElements(new Uint8Array()), 20)).toBeNull()
  })

  it('round-trips base64', () => {
    const bytes = elements(HT)
    expect([...decodeBase64(toBase64(bytes))]).toEqual([...bytes])
  })
})

describe('what an access point says about roaming, multi-link and 6 GHz power', () => {
  /** HE Operation after its extension id: parameters, BSS colour, basic MCS set, then what the parameters announce. */
  const heOperation = (parameters: number, colour: number, rest: number[] = []): [number, number[]] => [
    255,
    [36, parameters & 0xff, (parameters >> 8) & 0xff, (parameters >> 16) & 0xff, colour, 0xfc, 0xff, ...rest],
  ]
  /** A basic Multi-Link element: control, then the common info with the fields the control announces. */
  const multiLink = (control: number, fields: number[]): [number, number[]] => {
    const info = [7 + fields.length, 0x02, 0x11, 0x22, 0x33, 0x44, 0x55, ...fields]
    return [255, [107, control & 0xff, control >> 8, ...info]]
  }

  it('finds none of it in a plain beacon', () => {
    const ie = parseInformationElements(elements(rsn([2])))
    expect(ie.roaming).toEqual({ k: false, v: false, r: false })
    expect(ie.mlo).toBeNull()
    expect(ie.powerClass).toBeNull()
    expect(ie.bssColor).toBeNull()
  })

  it('reads 802.11k, 802.11v and 802.11r each from its own element', () => {
    expect(parseInformationElements(elements([70, [0x73, 0x00, 0x00, 0x00, 0x00]])).roaming).toEqual({ k: true, v: false, r: false })
    expect(parseInformationElements(elements([127, [0x00, 0x00, 0x08, 0x00]])).roaming).toEqual({ k: false, v: true, r: false })
    expect(parseInformationElements(elements([54, [0x34, 0x12, 0x01]])).roaming).toEqual({ k: false, v: false, r: true })
    const all = parseInformationElements(elements([70, [0x02, 0, 0, 0, 0]], [127, [0, 0, 0x08]], [54, [0x34, 0x12, 0x00]]))
    expect(all.roaming).toEqual({ k: true, v: true, r: true })
  })

  it('does not take an element that announces nothing for support', () => {
    // Radio measurement with every capability off, extended capabilities without bit 19,
    // and elements too short to hold what they are named for.
    const ie = parseInformationElements(elements([70, [0, 0, 0, 0, 0]], [127, [0xff, 0xff, 0xf7, 0xff]], [127, [0xff, 0xff]], [54, [0x34]]))
    expect(ie.roaming).toEqual({ k: false, v: false, r: false })
  })

  it('takes a fast-transition key suite for 802.11r as well', () => {
    expect(parseInformationElements(elements(rsn([4]))).roaming.r).toBe(true)
    expect(parseInformationElements(elements(rsn([2, 9]))).roaming.r).toBe(true)
    expect(parseInformationElements(elements(rsn([2, 8]))).roaming.r).toBe(false)
  })

  it('reads the multi-link device and how many links it runs at once', () => {
    // Link id (1), change count (1), EML capabilities (2), then MLD capabilities: two links (value 1).
    const ie = parseInformationElements(elements(multiLink(0x01b0, [0x00, 0x05, 0x00, 0x00, 0x01, 0x00])))
    expect(ie.mlo).toEqual({ mldAddress: '02:11:22:33:44:55', maxLinks: 2 })
    // The same without the MLD capabilities field: a multi-link device, the count unknown.
    expect(parseInformationElements(elements(multiLink(0x0030, [0x00, 0x05]))).mlo).toEqual({ mldAddress: '02:11:22:33:44:55', maxLinks: null })
  })

  it('ignores the multi-link elements that are not the kind a beacon carries, and a cut-off one', () => {
    expect(parseInformationElements(elements(multiLink(0x0001, []))).mlo).toBeNull()
    expect(parseInformationElements(elements([255, [107, 0x00]])).mlo).toBeNull()
    expect(parseInformationElements(elements([255, [107, 0x00, 0x00, 7, 0x02, 0x11]])).mlo).toEqual({ mldAddress: null, maxLinks: null })
  })

  it('reads the BSS colour, and on 6 GHz the power class', () => {
    expect(parseInformationElements(elements(heOperation(0, 37)))).toMatchObject({ bssColor: 37, powerClass: null })
    // 6 GHz operation information: primary channel, control (regulatory info in bits 3 to 5), two centre channels, minimum rate.
    const sixGhz = (regulatory: number) => parseInformationElements(elements(heOperation(1 << 17, 5, [37, (regulatory << 3) | 0x02, 39, 47, 6])))
    expect(sixGhz(0).powerClass).toBe('lpi')
    expect(sixGhz(1).powerClass).toBe('sp')
    expect(sixGhz(2).powerClass).toBe('vlp')
    expect(sixGhz(7).powerClass).toBeNull()
    // With the fields that may come before it, each announced by its own bit.
    const withVht = parseInformationElements(elements(heOperation((1 << 17) | (1 << 14) | (1 << 15), 5, [1, 42, 0, 3, 37, 1 << 3, 39, 47, 6])))
    expect(withVht.powerClass).toBe('sp')
    // Announced but cut off: not guessed.
    expect(parseInformationElements(elements(heOperation(1 << 17, 5, [37]))).powerClass).toBeNull()
  })

  it('takes a colour of zero for none', () => {
    expect(parseInformationElements(elements(heOperation(0, 0))).bssColor).toBeNull()
  })
})
