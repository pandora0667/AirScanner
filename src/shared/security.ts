// Security classification of a single network, and threat analysis across a scan.

import type { ParsedIE } from './ie'
import type { LinkInfo, SecurityFinding, SecurityInfo, SecurityLevel, SecurityProtocol, WifiNetwork } from './types'

const SAE_AKMS = ['SAE', 'FT-SAE', 'SAE-EXT', 'FT-SAE-EXT']
const PSK_AKMS = ['PSK', 'FT-PSK', 'PSK-SHA256']
const EAP_AKMS = ['802.1X', 'FT-802.1X', '802.1X-SHA256', 'FT-802.1X-SHA384']
const SUITE_B_AKMS = ['SUITE-B', 'SUITE-B-192']

const PROTOCOL_ORDER: SecurityProtocol[] = ['open', 'owe', 'wep', 'wpa', 'wpa2', 'wpa3']

function levelFor(protocols: SecurityProtocol[], ciphers: string[]): SecurityLevel {
  const has = (p: SecurityProtocol) => protocols.includes(p)
  if (has('open')) return 'open'
  if (has('wep')) return 'broken'
  if (has('wpa')) return has('wpa2') || has('wpa3') ? 'fair' : 'weak'
  if (has('wpa2')) return ciphers.includes('TKIP') ? 'fair' : 'good'
  if (has('wpa3')) return 'strong'
  if (has('owe')) return 'good'
  return 'fair'
}

function labelFor(protocols: SecurityProtocol[], enterprise: boolean): string {
  const wpa = protocols.filter((p) => p === 'wpa' || p === 'wpa2' || p === 'wpa3').map((p) => p.toUpperCase())
  if (wpa.length > 0) return `${wpa.join('/')} ${enterprise ? 'Enterprise' : 'Personal'}`
  if (protocols.includes('wep')) return 'WEP'
  if (protocols.includes('open') && protocols.includes('owe')) return 'Open + OWE'
  if (protocols.includes('owe')) return 'OWE'
  if (protocols.includes('open')) return 'Open'
  return 'Unknown'
}

function build(
  found: Set<SecurityProtocol>,
  enterprise: boolean,
  ciphers: string[],
  pmf: SecurityInfo['pmf'],
  wps: boolean,
): SecurityInfo {
  const protocols = PROTOCOL_ORDER.filter((p) => found.has(p))
  return { label: labelFor(protocols, enterprise), level: levelFor(protocols, ciphers), protocols, enterprise, ciphers, pmf, wps }
}

/**
 * Classifies a network. `modes` is CoreWLAN's list of security types a client could join
 * with; `ie` is the parsed beacon, which is exact but only available with Location access.
 */
export function describeSecurity(modes: string[], ie: ParsedIE | null): SecurityInfo {
  const has = (mode: string) => modes.includes(mode)
  const found = new Set<SecurityProtocol>()

  if (ie && (ie.rsn || ie.wpa)) {
    const akms = ie.rsn?.akms ?? []
    const any = (list: string[]) => akms.some((a) => list.includes(a))
    const enterprise = any(EAP_AKMS) || any(SUITE_B_AKMS) || (ie.wpa?.akms.includes('802.1X') ?? false)

    if (ie.wpa) found.add('wpa')
    if (any(SAE_AKMS) || any(SUITE_B_AKMS)) found.add('wpa3')
    if (any(PSK_AKMS)) found.add('wpa2')
    if (any(EAP_AKMS)) {
      // WPA3-Enterprise is 802.1X with SHA-256 key derivation and mandatory PMF.
      const wpa3Only = ie.rsn!.pmfRequired && !akms.includes('802.1X') && !akms.includes('FT-802.1X')
      found.add(wpa3Only ? 'wpa3' : 'wpa2')
      if (!wpa3Only && ie.rsn!.pmfCapable && akms.includes('802.1X-SHA256')) found.add('wpa3')
    }
    if (akms.includes('OWE')) found.add('owe')

    const ciphers = [...new Set([...(ie.rsn?.pairwise ?? []), ...(ie.wpa?.pairwise ?? [])])]
    const pmf = !ie.rsn ? 'none' : ie.rsn.pmfRequired ? 'required' : ie.rsn.pmfCapable ? 'capable' : 'none'
    return build(found, enterprise, ciphers, pmf, ie.wps)
  }

  const wps = ie?.wps ?? false
  // With a beacon in hand and no RSN/WPA element, the network is unencrypted or WEP.
  if (has('wep') || has('dynamic-wep')) return build(new Set(['wep']), false, ie ? ['WEP'] : [], ie ? 'none' : null, wps)
  if (ie?.oweTransition || has('owe-transition')) return build(new Set(['open', 'owe']), false, [], null, wps)
  if (has('none') || (ie && modes.length === 0)) return build(new Set(['open']), false, [], ie ? 'none' : null, wps)
  if (has('owe')) return build(new Set(['owe']), false, [], null, wps)

  // No beacon data: infer from the join modes. A network offers a generation exactly when
  // CoreWLAN lists that generation's own mode (the mixed/transition entries appear for
  // neighbouring generations too and say nothing by themselves).
  let enterprise = false
  for (const [mode, protocol] of [
    ['wpa-personal', 'wpa'],
    ['wpa2-personal', 'wpa2'],
    ['wpa3-personal', 'wpa3'],
  ] as const) {
    if (has(mode)) found.add(protocol)
  }
  if (found.size === 0) {
    for (const [mode, protocol] of [
      ['wpa-enterprise', 'wpa'],
      ['wpa2-enterprise', 'wpa2'],
      ['wpa3-enterprise', 'wpa3'],
    ] as const) {
      if (has(mode)) {
        found.add(protocol)
        enterprise = true
      }
    }
  }
  return build(found, enterprise, [], null, wps)
}

/** True when the first octet marks the address as locally administered (no vendor). */
export function isLocalMac(mac: string): boolean {
  const first = parseInt(mac.slice(0, 2), 16)
  return Number.isFinite(first) && (first & 0x02) !== 0
}

// ---------------------------------------------------------------------------------------
// Threat analysis

const LEVEL_RANK: Record<SecurityLevel, number> = { open: 0, broken: 1, weak: 2, fair: 3, good: 4, strong: 5 }

// Characters commonly swapped to make one network name pass for another.
const HOMOGLYPHS: Record<string, string> = { '0': 'o', '1': 'l', i: 'l', '5': 's', '3': 'e', '@': 'a', $: 's' }

/** Collapses the tricks used to make one SSID look like another. */
export function normalizeSsid(ssid: string): string {
  return ssid
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\u200B-\u200F\u2060\uFEFF_\-.·'"`]/g, '')
    .replace(/[0135i@$]/g, (c) => HOMOGLYPHS[c] ?? c)
}

function isProtected(network: WifiNetwork): boolean {
  return LEVEL_RANK[network.security.level] >= LEVEL_RANK.weak
}

/** A previously recorded network, used to notice changes between sessions. */
export interface KnownNetwork {
  bssid: string
  ssid: string | null
  level: SecurityLevel
  /**
   * One of the user's own access points: this Mac joined it, or it was there when the
   * network was first joined, or the user confirmed it.
   */
  trusted?: boolean
}

/**
 * A network with more of its own access points than this is someone's large
 * installation, not a home. (A home mesh of four three-band nodes already has twelve.)
 */
export const MAX_OWN_ACCESS_POINTS = 24

/**
 * Whether two access point addresses look like radios of one device. Makers number the
 * radios and extra networks of a router in a row, or change only the first octet, so
 * the four octets in the middle stay the same.
 */
export function resemblesBssid(a: string, b: string): boolean {
  const x = a.split(':')
  const y = b.split(':')
  return x.length === 6 && y.length === 6 && x.slice(1, 5).join(':') === y.slice(1, 5).join(':')
}

/**
 * What the link alone says about the network in use, for when no scan has seen its
 * access point: macOS withholds names without Location Services, and a scan made before
 * the Mac joined a network (or moved) knows nothing of it. Only the plainly weak kinds
 * of security can be told this way.
 */
export function linkFinding(link: LinkInfo | null): SecurityFinding | null {
  const level = link?.connected ? link.weakSecurity : null
  if (!link || !level) return null
  return {
    id: `connected:${link.bssid ?? 'link'}:${level}`,
    kind: level === 'open' ? 'connected-open' : 'connected-weak',
    severity: 'high',
    ssid: link.ssid,
    networkIds: [],
    involvesConnected: true,
    params: { ssid: link.ssid ?? '', security: link.security ?? '' },
  }
}

/** A finding about the security of the network this Mac is using. */
export function isConnectionFinding(finding: SecurityFinding): boolean {
  return finding.kind === 'connected-open' || finding.kind === 'connected-weak'
}

export function analyzeSecurity(
  networks: WifiNetwork[],
  link: LinkInfo | null,
  known: Map<string, KnownNetwork> = new Map(),
): SecurityFinding[] {
  const findings: SecurityFinding[] = []
  const active = networks.filter((n) => n.active && n.identified)
  const connected = active.find((n) => n.connected) ?? null

  const bySsid = new Map<string, WifiNetwork[]>()
  for (const network of active) {
    if (!network.ssid) continue
    const group = bySsid.get(network.ssid) ?? []
    group.push(network)
    bySsid.set(network.ssid, group)
  }

  // Evil twin: an unencrypted (or WEP) copy of a name that is otherwise encrypted. OWE
  // transition mode legitimately pairs an open BSS with an encrypted one, so skip it.
  for (const [ssid, group] of bySsid) {
    const secure = group.filter(isProtected)
    const exposed = group.filter((n) => !isProtected(n) && !n.security.protocols.includes('owe'))
    if (secure.length === 0 || exposed.length === 0) continue
    const involvesConnected = group.some((n) => n.connected)
    findings.push({
      id: `evil-twin:${ssid}:${exposed.map((n) => n.id).sort().join(',')}`,
      kind: 'evil-twin',
      severity: 'high',
      ssid,
      networkIds: exposed.map((n) => n.id),
      involvesConnected,
      params: { ssid, count: exposed.length, security: secure[0].security.label, weak: exposed[0].security.label },
    })
  }

  // An access point never seen before, broadcasting the name of a network this Mac uses,
  // next to the ones it knows. A copy with the same security is how a network is
  // impersonated by someone who has its password; a repeater added yesterday looks the
  // same, which is why the user can confirm it. Open copies are the evil twin above;
  // networks with many access points are left alone, new ones turn up there all the time.
  const own = new Map<string, string[]>()
  for (const entry of known.values()) {
    if (entry.trusted && entry.ssid) own.set(entry.ssid, [...(own.get(entry.ssid) ?? []), entry.bssid])
  }
  for (const [ssid, group] of bySsid) {
    const trusted = own.get(ssid)
    if (!trusted || trusted.length > MAX_OWN_ACCESS_POINTS) continue
    // Only where the known ones are: elsewhere the same name is another branch or a
    // namesake, and nothing can be said.
    if (!group.some((n) => n.bssid !== null && trusted.includes(n.bssid))) continue
    const inUse = group.some((n) => n.connected)
    for (const network of group) {
      if (network.bssid === null || trusted.includes(network.bssid)) continue
      if (!isProtected(network) || network.security.enterprise) continue
      const sameDevice = trusted.some((bssid) => resemblesBssid(bssid, network.bssid!))
      findings.push({
        id: `unfamiliar:${network.bssid}`,
        kind: 'unfamiliar-ap',
        // Another radio of a known device is worth a note; anything else, a warning.
        severity: sameDevice ? 'low' : inUse ? 'high' : 'medium',
        ssid,
        networkIds: [network.id],
        involvesConnected: network.connected,
        params: { ssid, bssid: network.bssid, vendor: network.vendor ?? '' },
      })
    }
  }

  // Lookalike names: distinct SSIDs that read the same, where one is less protected.
  const byLook = new Map<string, string[]>()
  for (const ssid of bySsid.keys()) {
    const key = normalizeSsid(ssid)
    if (key.length < 3) continue
    byLook.set(key, [...(byLook.get(key) ?? []), ssid])
  }
  for (const names of byLook.values()) {
    if (names.length < 2) continue
    const strength = (ssid: string) => Math.max(...bySsid.get(ssid)!.map((n) => LEVEL_RANK[n.security.level]))
    const sorted = [...names].sort((a, b) => strength(b) - strength(a) || a.localeCompare(b))
    const [original, ...others] = sorted
    for (const imitation of others) {
      const group = bySsid.get(imitation)!
      const weaker = strength(imitation) < strength(original)
      findings.push({
        id: `lookalike:${original}:${imitation}`,
        kind: 'lookalike-ssid',
        severity: weaker ? 'medium' : 'low',
        ssid: imitation,
        networkIds: group.map((n) => n.id),
        involvesConnected: group.some((n) => n.connected),
        params: { ssid: imitation, original, security: group[0].security.label },
      })
    }
  }

  // A known access point that now advertises weaker security than it used to.
  for (const network of active) {
    const before = network.bssid ? known.get(network.bssid) : undefined
    if (!before || LEVEL_RANK[network.security.level] >= LEVEL_RANK[before.level]) continue
    if (LEVEL_RANK[network.security.level] > LEVEL_RANK.weak) continue
    findings.push({
      id: `downgrade:${network.id}:${network.security.level}`,
      kind: 'security-downgrade',
      severity: 'high',
      ssid: network.ssid,
      networkIds: [network.id],
      involvesConnected: network.connected,
      params: { ssid: network.ssid ?? '', bssid: network.bssid ?? '', security: network.security.label },
    })
  }

  // The network this Mac is using.
  if (connected) {
    const level = connected.security.level
    if (level === 'open' || level === 'broken' || level === 'weak') {
      findings.push({
        id: `connected:${connected.id}:${level}`,
        kind: level === 'open' ? 'connected-open' : 'connected-weak',
        severity: 'high',
        ssid: connected.ssid,
        networkIds: [connected.id],
        involvesConnected: true,
        params: { ssid: connected.ssid ?? link?.ssid ?? '', security: connected.security.label },
      })
    }
  }

  // Same name served by hardware from several manufacturers. Usually a mixed-brand
  // extender setup, occasionally an impostor, so it is only worth a low-key note.
  for (const [ssid, group] of bySsid) {
    const vendors = new Set(group.filter((n) => n.vendor).map((n) => n.vendor!))
    if (vendors.size < 2 || findings.some((f) => f.kind === 'evil-twin' && f.ssid === ssid)) continue
    findings.push({
      id: `vendors:${ssid}:${[...vendors].sort().join('|')}`,
      kind: 'mixed-vendors',
      severity: group.some((n) => n.connected) ? 'low' : 'info',
      ssid,
      networkIds: group.map((n) => n.id),
      involvesConnected: group.some((n) => n.connected),
      params: { ssid, count: vendors.size, vendors: [...vendors].sort().join(', ') },
    })
  }

  // Per-network weaknesses, grouped by name so a mesh shows up once.
  const groups = new Map<string, WifiNetwork[]>()
  for (const network of active) {
    const key = network.ssid ?? `hidden:${network.id}`
    groups.set(key, [...(groups.get(key) ?? []), network])
  }
  for (const [key, group] of groups) {
    const ssid = group[0].ssid
    const involvesConnected = group.some((n) => n.connected)
    const base = { ssid, involvesConnected }
    const pick = (test: (n: WifiNetwork) => boolean) => group.filter(test)

    const open = pick((n) => n.security.level === 'open')
    const wep = pick((n) => n.security.level === 'broken')
    const weak = pick((n) => n.security.level === 'weak' || (n.security.level === 'fair' && n.security.ciphers.includes('TKIP')))
    const wps = pick((n) => n.security.wps && n.security.level !== 'open')

    // Already reported as the far more urgent "you are connected to this" finding.
    const reported = involvesConnected && findings.some((f) => f.kind === 'connected-open' || f.kind === 'connected-weak')
    if (reported) continue

    if (open.length > 0) {
      findings.push({ ...base, id: `open:${key}`, kind: 'open-network', severity: 'low', networkIds: open.map((n) => n.id), params: { ssid: ssid ?? '' } })
    }
    if (wep.length > 0) {
      findings.push({ ...base, id: `wep:${key}`, kind: 'wep-network', severity: 'medium', networkIds: wep.map((n) => n.id), params: { ssid: ssid ?? '' } })
    }
    if (weak.length > 0) {
      findings.push({
        ...base,
        id: `weak:${key}`,
        kind: 'weak-encryption',
        severity: involvesConnected ? 'medium' : 'low',
        networkIds: weak.map((n) => n.id),
        params: { ssid: ssid ?? '', security: weak[0].security.label },
      })
    }
    if (wps.length > 0 && involvesConnected) {
      findings.push({ ...base, id: `wps:${key}`, kind: 'wps-enabled', severity: 'info', networkIds: wps.map((n) => n.id), params: { ssid: ssid ?? '' } })
    }
  }

  const order = { high: 0, medium: 1, low: 2, info: 3 }
  return findings.sort(
    (a, b) => order[a.severity] - order[b.severity] || Number(b.involvesConnected) - Number(a.involvesConnected) || a.id.localeCompare(b.id),
  )
}
