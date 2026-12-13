import { describe, expect, it } from 'vitest'
import { parseInformationElements } from '@shared/ie'
import { MAX_OWN_ACCESS_POINTS, analyzeSecurity, describeSecurity, isLocalMac, normalizeSsid, resemblesBssid, type KnownNetwork } from '@shared/security'
import { elements, network, rsn, SECURITY, WPA1, WPS } from './helpers'

const parse = (...items: [number, number[]][]) => parseInformationElements(elements(...items))

describe('describeSecurity', () => {
  it('classifies from the beacon when it is available', () => {
    expect(describeSecurity([], parse(rsn([2])))).toMatchObject({ label: 'WPA2 Personal', level: 'good', pmf: 'none' })
    expect(describeSecurity([], parse(rsn([2, 8], { capabilities: 0x80 })))).toMatchObject({ label: 'WPA2/WPA3 Personal', level: 'good', pmf: 'capable' })
    expect(describeSecurity([], parse(rsn([8], { capabilities: 0xc0 })))).toMatchObject({ label: 'WPA3 Personal', level: 'strong', pmf: 'required' })
    expect(describeSecurity([], parse(rsn([1])))).toMatchObject({ label: 'WPA2 Enterprise', enterprise: true })
    expect(describeSecurity([], parse(rsn([5], { capabilities: 0xc0 })))).toMatchObject({ label: 'WPA3 Enterprise', level: 'strong', enterprise: true })
    expect(describeSecurity([], parse(rsn([18], { capabilities: 0xc0 })))).toMatchObject({ label: 'OWE', level: 'good' })
  })

  it('downgrades networks that still accept WPA1 or TKIP', () => {
    expect(describeSecurity([], parse(WPA1))).toMatchObject({ label: 'WPA Personal', level: 'weak', ciphers: ['TKIP'] })
    expect(describeSecurity([], parse(WPA1, rsn([2])))).toMatchObject({ label: 'WPA/WPA2 Personal', level: 'fair' })
    expect(describeSecurity([], parse(rsn([2], { pairwise: [2, 4] })))).toMatchObject({ label: 'WPA2 Personal', level: 'fair' })
  })

  it('treats a beacon without RSN or WPA as open or WEP', () => {
    expect(describeSecurity(['none'], parse())).toMatchObject({ label: 'Open', level: 'open' })
    expect(describeSecurity([], parse())).toMatchObject({ label: 'Open', level: 'open' })
    expect(describeSecurity(['wep'], parse(WPS))).toMatchObject({ label: 'WEP', level: 'broken', wps: true })
    expect(describeSecurity(['none'], parse([221, [0x50, 0x6f, 0x9a, 0x1c]]))).toMatchObject({ label: 'Open + OWE', level: 'open' })
  })

  it('falls back to the join modes without a beacon', () => {
    // These are the mode lists CoreWLAN really returns for each kind of network.
    expect(describeSecurity(['wpa-personal-mixed', 'wpa2-personal', 'personal', 'wpa3-transition'], null).label).toBe('WPA2 Personal')
    expect(describeSecurity(['personal', 'wpa3-personal', 'wpa3-transition'], null)).toMatchObject({ label: 'WPA3 Personal', level: 'strong' })
    expect(describeSecurity(['wpa-personal-mixed', 'wpa2-personal', 'personal', 'wpa3-personal', 'wpa3-transition'], null).label).toBe('WPA2/WPA3 Personal')
    expect(describeSecurity(['wpa-personal', 'wpa-personal-mixed', 'wpa2-personal', 'personal', 'wpa3-transition'], null)).toMatchObject({ label: 'WPA/WPA2 Personal', level: 'fair' })
    expect(describeSecurity(['wpa2-enterprise', 'enterprise'], null)).toMatchObject({ label: 'WPA2 Enterprise', enterprise: true })
    expect(describeSecurity(['none'], null)).toMatchObject({ label: 'Open', pmf: null })
    expect(describeSecurity([], null)).toMatchObject({ label: 'Unknown', level: 'fair' })
  })
})

describe('helpers', () => {
  it('detects locally administered addresses', () => {
    expect(isLocalMac('02:00:00:00:00:01')).toBe(true)
    expect(isLocalMac('ba:11:22:33:44:55')).toBe(true)
    expect(isLocalMac('f8:32:e4:00:00:01')).toBe(false)
  })

  it('normalizes the tricks used in lookalike names', () => {
    expect(normalizeSsid('Starbucks WiFi')).toBe(normalizeSsid('starbucks-wifi'))
    expect(normalizeSsid('Free\u200BWifi')).toBe(normalizeSsid('FreeWifi'))
    expect(normalizeSsid('PayPa1')).toBe(normalizeSsid('PayPal'))
    expect(normalizeSsid('Home')).not.toBe(normalizeSsid('Homer'))
  })
})

describe('analyzeSecurity', () => {
  const kinds = (findings: ReturnType<typeof analyzeSecurity>) => findings.map((f) => f.kind)

  it('flags an unencrypted copy of an encrypted network as an evil twin', () => {
    const real = network({ ssid: 'Office', security: SECURITY.wpa2 })
    const twin = network({ ssid: 'Office', security: SECURITY.open })
    const findings = analyzeSecurity([real, twin], null)
    const evil = findings.find((f) => f.kind === 'evil-twin')
    expect(evil).toMatchObject({ severity: 'high', ssid: 'Office', networkIds: [twin.id], involvesConnected: false })
    expect(evil?.params).toMatchObject({ count: 1, security: 'WPA2 Personal', weak: 'Open' })
  })

  it('does not treat OWE transition or uniformly open networks as evil twins', () => {
    const oweOpen = network({ ssid: 'Guest', security: { ...SECURITY.open, protocols: ['open', 'owe'], label: 'Open + OWE' } })
    const oweSecure = network({ ssid: 'Guest', security: { ...SECURITY.wpa3, protocols: ['owe'], label: 'OWE', level: 'good' } })
    expect(kinds(analyzeSecurity([oweOpen, oweSecure], null))).not.toContain('evil-twin')
    expect(kinds(analyzeSecurity([network({ ssid: 'Cafe', security: SECURITY.open }), network({ ssid: 'Cafe', security: SECURITY.open })], null))).not.toContain('evil-twin')
  })

  it('flags lookalike names, more seriously when the imitation is weaker', () => {
    const real = network({ ssid: 'CorpNet', security: SECURITY.wpa3 })
    const fake = network({ ssid: 'Corp-Net', security: SECURITY.open })
    const lookalike = analyzeSecurity([real, fake], null).find((f) => f.kind === 'lookalike-ssid')
    expect(lookalike).toMatchObject({ severity: 'medium', ssid: 'Corp-Net' })
    expect(lookalike?.params.original).toBe('CorpNet')

    const equal = analyzeSecurity([network({ ssid: 'Lab 5G', security: SECURITY.wpa2 }), network({ ssid: 'Lab_5G', security: SECURITY.wpa2 })], null)
    expect(equal.find((f) => f.kind === 'lookalike-ssid')?.severity).toBe('low')
  })

  it('flags a known access point whose security got weaker', () => {
    const ap = network({ ssid: 'Home', security: SECURITY.open })
    const known = new Map<string, KnownNetwork>([[ap.bssid!, { bssid: ap.bssid!, ssid: 'Home', level: 'good' }]])
    expect(kinds(analyzeSecurity([ap], null, known))).toContain('security-downgrade')
    // Going from strong to merely good is a configuration change, not an attack.
    const softer = network({ ssid: 'Home2', security: SECURITY.wpa2 })
    const knownStrong = new Map<string, KnownNetwork>([[softer.bssid!, { bssid: softer.bssid!, ssid: 'Home2', level: 'strong' }]])
    expect(kinds(analyzeSecurity([softer], null, knownStrong))).not.toContain('security-downgrade')
  })

  it('reports the connected network once, as the urgent finding', () => {
    const open = network({ ssid: 'Airport', security: SECURITY.open, connected: true })
    const findings = analyzeSecurity([open], null)
    expect(kinds(findings)).toEqual(['connected-open'])
    expect(findings[0]).toMatchObject({ severity: 'high', involvesConnected: true })

    const wep = network({ ssid: 'Old', security: SECURITY.wep, connected: true })
    expect(kinds(analyzeSecurity([wep], null))).toEqual(['connected-weak'])
  })

  it('notes weak neighbours, mixed vendors and WPS at low priority', () => {
    const findings = analyzeSecurity(
      [
        network({ ssid: 'OpenCafe', security: SECURITY.open }),
        network({ ssid: 'Legacy', security: SECURITY.wep }),
        network({ ssid: 'Mesh', vendor: 'ASUS' }),
        network({ ssid: 'Mesh', vendor: 'TP-Link' }),
        network({ ssid: 'Mine', security: { ...SECURITY.wpa2, wps: true }, connected: true }),
        network({ ssid: 'Theirs', security: { ...SECURITY.wpa2, wps: true } }),
      ],
      null,
    )
    expect(findings.find((f) => f.kind === 'open-network')).toMatchObject({ severity: 'low', ssid: 'OpenCafe' })
    expect(findings.find((f) => f.kind === 'wep-network')).toMatchObject({ severity: 'medium', ssid: 'Legacy' })
    expect(findings.find((f) => f.kind === 'mixed-vendors')?.params.vendors).toBe('ASUS, TP-Link')
    // WPS is only worth mentioning on the user's own network.
    expect(findings.filter((f) => f.kind === 'wps-enabled').map((f) => f.ssid)).toEqual(['Mine'])
    expect(findings.every((f, i) => i === 0 || ['high', 'medium', 'low', 'info'].indexOf(f.severity) >= ['high', 'medium', 'low', 'info'].indexOf(findings[i - 1].severity))).toBe(true)
  })

  it('ignores networks that are out of range or unidentified', () => {
    const gone = network({ ssid: 'Office', security: SECURITY.open, active: false })
    const anonymous = network({ ssid: null, bssid: null, identified: false, security: SECURITY.open })
    expect(analyzeSecurity([network({ ssid: 'Office' }), gone, anonymous], null)).toEqual([])
  })
})

describe('unfamiliar access points', () => {
  const ROUTER = '60:cf:84:fa:22:60'
  const NODE = '30:c5:99:02:c5:b0'
  const STRANGER = 'a4:2b:b0:11:22:33'
  const own = (...bssids: string[]) => new Map<string, KnownNetwork>(bssids.map((bssid) => [bssid, { bssid, ssid: 'Home', level: 'good', trusted: true }]))
  const home = (bssid: string, more: Parameters<typeof network>[0] = {}) => network({ ssid: 'Home', bssid, ...more })
  const unfamiliar = (findings: ReturnType<typeof analyzeSecurity>) => findings.filter((finding) => finding.kind === 'unfamiliar-ap')

  it('tells radios of one device by the middle of their addresses', () => {
    expect(resemblesBssid('60:cf:84:fa:22:60', '60:cf:84:fa:22:64')).toBe(true)
    // A second network on the same router: only the first octet differs.
    expect(resemblesBssid('60:cf:84:fa:22:60', 'd2:cf:84:fa:22:69')).toBe(true)
    expect(resemblesBssid('60:cf:84:fa:22:60', '60:cf:84:fa:23:60')).toBe(false)
    expect(resemblesBssid('60:cf:84:fa:22:60', '30:c5:99:02:c5:b0')).toBe(false)
    expect(resemblesBssid('60:cf:84:fa:22:60', 'not an address')).toBe(false)
  })

  it('warns when one appears with the name of a network in use, next to the ones that are known', () => {
    const findings = unfamiliar(analyzeSecurity([home(ROUTER, { connected: true }), home(NODE), home(STRANGER, { vendor: 'Some Maker' })], null, own(ROUTER, NODE)))
    expect(findings).toMatchObject([{ id: `unfamiliar:${STRANGER}`, severity: 'high', ssid: 'Home', networkIds: [STRANGER], involvesConnected: false, params: { ssid: 'Home', bssid: STRANGER, vendor: 'Some Maker' } }])
    // Connected to it: that is said too.
    const joined = unfamiliar(analyzeSecurity([home(ROUTER), home(STRANGER, { connected: true })], null, own(ROUTER)))
    expect(joined).toMatchObject([{ severity: 'high', involvesConnected: true }])
    // The network is in sight but not the one in use: a warning of the second rank.
    expect(unfamiliar(analyzeSecurity([home(ROUTER), home(STRANGER), network({ connected: true })], null, own(ROUTER)))).toMatchObject([{ severity: 'medium' }])
  })

  it('only notes what looks like another radio of a known device', () => {
    const findings = unfamiliar(analyzeSecurity([home(ROUTER, { connected: true }), home('60:cf:84:fa:22:64'), home('d2:cf:84:fa:22:69')], null, own(ROUTER)))
    expect(findings.map((finding) => finding.severity)).toEqual(['low', 'low'])
  })

  it('says nothing once the user has confirmed it', () => {
    expect(unfamiliar(analyzeSecurity([home(ROUTER, { connected: true }), home(STRANGER)], null, own(ROUTER, STRANGER)))).toEqual([])
  })

  it('says nothing where it cannot tell', () => {
    const networks = [home(ROUTER, { connected: true }), home(STRANGER)]
    // A network never joined has no access points known to be its own.
    expect(unfamiliar(analyzeSecurity(networks, null, new Map()))).toEqual([])
    expect(unfamiliar(analyzeSecurity(networks, null, new Map([[ROUTER, { bssid: ROUTER, ssid: 'Home', level: 'good' }]])))).toEqual([])
    // None of the known ones in sight: the same name somewhere else.
    expect(unfamiliar(analyzeSecurity([home(STRANGER, { connected: true })], null, own(ROUTER)))).toEqual([])
    // A known one of another name does not count.
    expect(unfamiliar(analyzeSecurity(networks, null, new Map([[ROUTER, { bssid: ROUTER, ssid: 'Office', level: 'good', trusted: true }]])))).toEqual([])
    // A large installation: new access points turn up there all the time.
    const many = Array.from({ length: MAX_OWN_ACCESS_POINTS + 1 }, (_, index) => `02:00:00:00:01:${index.toString(16).padStart(2, '0')}`)
    expect(unfamiliar(analyzeSecurity([home(many[0], { connected: true }), home(STRANGER)], null, own(...many)))).toEqual([])
    expect(unfamiliar(analyzeSecurity([home(many[0], { connected: true }), home(STRANGER)], null, own(...many.slice(1))))).toHaveLength(0)
    expect(unfamiliar(analyzeSecurity([home(many[1], { connected: true }), home(STRANGER)], null, own(...many.slice(1))))).toHaveLength(1)
  })

  it('leaves unencrypted copies to the evil twin warning, and company networks alone', () => {
    const open = analyzeSecurity([home(ROUTER, { connected: true }), home(STRANGER, { security: SECURITY.open })], null, own(ROUTER))
    expect(unfamiliar(open)).toEqual([])
    expect(open.map((finding) => finding.kind)).toContain('evil-twin')
    const enterprise = { ...SECURITY.wpa2, label: 'WPA2 Enterprise', enterprise: true }
    expect(unfamiliar(analyzeSecurity([home(ROUTER, { connected: true }), home(STRANGER, { security: enterprise })], null, own(ROUTER)))).toEqual([])
  })
})
