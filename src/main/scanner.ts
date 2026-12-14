// The scan loop: drives the helper, keeps the registry of networks and their signal
// history, and turns changes between scans into alerts.

import { EventEmitter } from 'node:events'
import { powerMonitor } from 'electron'
import { appendSample, cleanTracked, isKept, isSignalSample, noteNetworks, storedSamples, thinSamples, trackedInfoOf, type KeptInfo } from '@shared/history'
import { MAX_ROAM_EVENTS, linkPoint, roamBetween, storedRoams, type LinkPoint } from '@shared/roaming'
import { buildLink, buildNetworks, type RawChannel, type RawInterface, type RawScan, type ScannedNetwork } from '@shared/network'
import { analyzeSecurity, isConnectionFinding, linkFinding, type KnownNetwork } from '@shared/security'
import type {
  Band,
  LinkInfo,
  LinkSample,
  Measurement,
  PauseReason,
  RoamEvent,
  ScanState,
  SecurityLevel,
  SignalHistory,
  SignalSample,
  WifiNetwork,
} from '@shared/types'
import type { AlertCenter } from './alerts'
import { HelperError, type HelperClient } from './helper'
import { vendorOf } from './oui'
import type { SettingsService } from './settings'
import { Store } from './store'

interface KnownEntry {
  ssid: string | null
  /** Strongest security level seen recently, and when it was last seen at that level. */
  level: SecurityLevel
  levelAt: number
  firstSeen: number
  lastSeen: number
  /** One of the user's own access points (see KnownNetwork.trusted). */
  trusted?: boolean
}

/**
 * What is kept of the signal across a restart: the networks the user follows on the
 * Signal chart and the ones this Mac was connected to, each with its readings.
 */
interface SignalMemory {
  tracked: Record<string, number>
  /** network id → what to call it, and when this Mac was last connected to it */
  info: Record<string, KeptInfo>
  networks: Record<string, SignalSample[]>
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** What was stored, with anything that is not what it should be left out. */
function repairSignals(stored: unknown): SignalMemory {
  const value = isObject(stored) ? stored : {}
  const info: Record<string, KeptInfo> = {}
  for (const [id, entry] of Object.entries(isObject(value.info) ? value.info : {})) {
    if (!isObject(entry) || !Number.isFinite(entry.channel) || !['2.4', '5', '6'].includes(entry.band as string)) continue
    info[id] = {
      ssid: typeof entry.ssid === 'string' ? entry.ssid : null,
      channel: entry.channel as number,
      band: entry.band as KeptInfo['band'],
      connectedAt: Number.isFinite(entry.connectedAt) ? (entry.connectedAt as number) : 0,
    }
  }
  return {
    tracked: cleanTracked(value.tracked),
    info,
    networks: isObject(value.networks) ? (value.networks as Record<string, SignalSample[]>) : {},
  }
}

const LEVEL_RANK: Record<SecurityLevel, number> = { open: 0, broken: 1, weak: 2, fair: 3, good: 4, strong: 5 }

const MAX_LINK_SAMPLES = 3600
/** How often the kept signal history is written to disk while the app runs. */
const SAVE_HISTORY_MS = 5 * 60_000
/** How many of the kept roam events travel with the scan state. */
const ROAMS_SHOWN = 50
const MAX_KNOWN = 5000
const BACKGROUND_INTERVAL_SEC = 120
const DOWNGRADE_MEMORY_MS = 7 * 24 * 3600 * 1000
/**
 * A network counts as in range until it has gone unseen this long. macOS often answers
 * a scan from a partial cache, so even a strong network can be absent for a minute.
 */
const MIN_ABSENCE_MS = 75_000
/** After launch, wake or joining a network, new sightings are learned silently this long. */
const LEARNING_MS = 5 * 60 * 1000
/** How long before the same network in use is warned about again, however often the Mac joins it. */
const REWARN_MS = 6 * 3600_000
/** New networks weaker than this are not announced: fringe signals come and go constantly. */
const ANNOUNCE_MIN_RSSI = -80
const SIGNAL_ALERT_COOLDOWN_MS = 10 * 60 * 1000
/** Breathing room after a scan ends, however long it ran, before the next may start. */
const MIN_GAP_MS = 4000
/** How long after waking the first scan waits. */
const RESUME_HOLD_MS = 3000

interface ScanEvents {
  state: [ScanState]
  'link-sample': [LinkSample]
}

export class ScanService extends EventEmitter<ScanEvents> {
  private readonly known = new Store<Record<string, KnownEntry>>('known-networks', () => ({}))
  private readonly registry = new Map<string, WifiNetwork>()
  private readonly signals = new Store<SignalMemory>('signal-history', () => ({ tracked: {}, info: {}, networks: {} }), repairSignals)
  private readonly networkHistory = new Map<string, SignalSample[]>()
  private linkHistory: LinkSample[] = []
  /** The networks the user follows on the Signal chart: network id to colour slot. */
  private tracked: Record<string, number> = {}
  /** What is known of the networks whose history is kept (see `kept`). */
  private info: Record<string, KeptInfo> = {}
  private historyTimer: NodeJS.Timeout | null = null
  /** Moves between access points of the network in use, newest first. */
  private readonly roamStore = new Store<RoamEvent[]>('roaming', () => [], storedRoams)
  private roams: RoamEvent[] = []
  /** The last reading of the link while it was up, and whether it has been seen down since. */
  private lastLinkPoint: LinkPoint | null = null
  private linkWasDown = false

  private state: ScanState = {
    helper: 'starting',
    authorization: 'unknown',
    identified: false,
    scanning: false,
    paused: null,
    effectiveIntervalSec: 15,
    lastScanAt: null,
    lastScanDurationMs: null,
    scanCount: 0,
    error: null,
    link: null,
    networks: [],
    findings: [],
    countryCode: null,
    supportedChannels: { '2.4': [], '5': [], '6': [] },
  }

  private scanTimer: NodeJS.Timeout | null = null
  private linkTimer: NodeJS.Timeout | null = null
  private linkTick = 0
  private linkBusy = false
  private inFlight: Promise<void> | null = null
  private lastScanStart = 0
  private lastScanEnd = 0
  private holds = 0

  private visible = true
  private userPaused = false
  private suspended = false

  /** After waking, no scan starts before this time: the radio needs a moment to reassociate. */
  private notBefore = 0
  /** When the link was last read from the radio; 0 before the first reading. */
  private linkReadAt = 0
  /** When the Mac last joined or left a network. */
  private linkChangedAt = 0

  /** New sightings are recorded but not announced before this time. 0 = not started. */
  private learningUntil = 0
  private lastSsid: string | null = null
  private readonly announcedFindings = new Set<string>()
  /**
   * The warning about the network in use is given once per connection (`linkChangedAt`
   * names the connection), and not again for the same network for a while, so that a
   * Mac waking up next to an open network every morning is not told each time.
   */
  private connectionWarned = 0
  /**
   * While this lasts, every access point seen with the name of the network just joined
   * for the first time (or joined in a new place) is taken to belong to it.
   */
  private baseline: { ssid: string; until: number } | null = null
  private readonly networkWarnedAt = new Map<string, number>()
  private lowSignal = { below: 0, above: 0, active: false, notifiedAt: 0 }

  constructor(
    private readonly helper: HelperClient,
    private readonly settings: SettingsService,
    private readonly alerts: AlertCenter,
  ) {
    super()

    helper.on('status', (status) => {
      this.patch({ helper: status })
      if (status === 'ready') {
        void this.loadChannels()
        void this.pollLink()
        this.reschedule()
      }
    })
    helper.on('authorization', (authorization) => {
      const gained = authorization === 'authorized' && this.state.authorization !== 'authorized'
      // Until a scan shows what macOS really hands over, the status is the best guess.
      const identified = this.state.scanCount === 0 ? authorization === 'authorized' : this.state.identified
      this.patch({ authorization, identified })
      if (gained) void this.scan()
    })
    helper.on('wifi', (type) => {
      if (type === 'country') void this.loadChannels()
      void this.pollLink()
      // The surroundings just changed (joined a network, toggled Wi-Fi): rescan soon.
      if (type !== 'country') this.reschedule(1500)
    })

    settings.on('changed', (next, previous) => {
      if (next.retainLostSec !== previous.retainLostSec) {
        this.prune(Date.now())
        this.publishNetworks()
      }
      this.reschedule()
    })

    powerMonitor.on('suspend', () => {
      this.suspended = true
      this.reschedule()
    })
    powerMonitor.on('resume', () => {
      this.suspended = false
      this.learningUntil = 0 // the Mac may have woken somewhere else
      // Held as a deadline, not just in this timer: the Wi-Fi events that follow a wake
      // re-arm the timer too, and must not bring the scan forward.
      this.notBefore = Date.now() + RESUME_HOLD_MS
      this.reschedule(RESUME_HOLD_MS)
    })
    powerMonitor.on('on-battery', () => this.reschedule())
    powerMonitor.on('on-ac', () => this.reschedule())
  }

  start(): void {
    this.restoreHistory()
    this.roams = this.roamStore.get()
    this.patch({ roams: this.roams.slice(0, ROAMS_SHOWN) })
    this.helper.start()
    this.linkTimer = setInterval(() => this.onLinkTick(), 1000)
    this.historyTimer = setInterval(() => this.saveHistory(), SAVE_HISTORY_MS)
  }

  stop(): void {
    if (this.scanTimer) clearTimeout(this.scanTimer)
    if (this.linkTimer) clearInterval(this.linkTimer)
    if (this.historyTimer) clearInterval(this.historyTimer)
    this.historyTimer = null
    this.helper.stop()
    // The last minutes since the timer, so that quitting loses nothing.
    this.saveHistory()
  }

  /** How current `state.link` is, for readers that must not pass on an old reading. */
  get linkTimes(): { readAt: number; changedAt: number } {
    return { readAt: this.linkReadAt, changedAt: this.linkChangedAt }
  }

  getState(): ScanState {
    return this.state
  }

  getHistory(): SignalHistory {
    return { networks: Object.fromEntries(this.networkHistory), link: this.linkHistory, tracked: this.tracked, kept: this.info }
  }

  /** The user chose which networks to follow on the Signal chart. Their history is kept from now on. */
  setTracked(tracked: unknown): void {
    this.tracked = cleanTracked(tracked)
    const info = { ...this.info }
    for (const id of Object.keys(this.tracked)) {
      // What to call it once it is out of range.
      const network = this.registry.get(id)
      if (network) info[id] = { ...trackedInfoOf(network), connectedAt: info[id]?.connectedAt ?? 0 }
    }
    this.info = info
    this.saveHistory()
  }

  private kept(id: string, now: number): boolean {
    return isKept(id, this.tracked, this.info, now)
  }

  private restoreHistory(): void {
    const stored = this.signals.get()
    const now = Date.now()
    this.tracked = cleanTracked(stored.tracked)
    this.info = { ...stored.info }
    for (const [id, samples] of Object.entries(stored.networks)) {
      const readings = storedSamples(samples, isSignalSample, now)
      if (readings.length > 0 && !this.networkHistory.has(id)) this.networkHistory.set(id, readings)
    }
  }

  /** Writes the kept history to the store, letting go of what has grown too old to keep. */
  private saveHistory(): void {
    const now = Date.now()
    const networks: Record<string, SignalSample[]> = {}
    for (const [id, samples] of this.networkHistory) {
      if (!this.kept(id, now)) {
        if (!this.registry.has(id)) this.networkHistory.delete(id)
        continue
      }
      const readings = thinSamples(samples, now)
      if (readings.length > 0) networks[id] = readings
      // A network out of range gets no new readings, so its old ones are thinned here.
      if (!this.registry.has(id)) readings.length > 0 ? this.networkHistory.set(id, readings) : this.networkHistory.delete(id)
    }
    this.info = noteNetworks(this.info, [], this.tracked, now)
    this.signals.set({ tracked: this.tracked, info: this.info, networks })
  }

  setVisible(visible: boolean): void {
    if (this.visible === visible) return
    this.visible = visible
    this.reschedule()
  }

  setPaused(paused: boolean): void {
    this.userPaused = paused
    this.reschedule()
  }

  get isPaused(): boolean {
    return this.userPaused
  }

  /**
   * Suspends scanning until the returned function is called. A scan takes the radio off
   * its channel for seconds at a time, which would corrupt a latency or speed measurement.
   */
  hold(): () => void {
    this.holds++
    this.reschedule()
    let released = false
    return () => {
      if (released) return
      released = true
      this.holds--
      this.reschedule()
    }
  }

  /** Resolves once no scan is in progress. */
  idle(): Promise<void> {
    return this.inFlight ?? Promise.resolve()
  }

  /** Clears everything remembered about past scans. */
  forget(): void {
    this.registry.clear()
    this.networkHistory.clear()
    this.linkHistory = []
    this.tracked = {}
    this.info = {}
    this.roams = []
    this.lastLinkPoint = null
    this.linkWasDown = false
    this.announcedFindings.clear()
    this.connectionWarned = 0
    this.networkWarnedAt.clear()
    this.baseline = null
    this.learningUntil = 0
    this.patch({ networks: [], findings: [], roams: [], scanCount: 0, lastScanAt: null })
  }

  async requestAuthorization(): Promise<void> {
    await this.helper.request('authorize')
  }

  // -------------------------------------------------------------------------------------
  // Scheduling

  private pauseReason(): PauseReason {
    if (this.suspended) return 'suspended'
    if (this.holds > 0) return 'test'
    if (this.userPaused) return 'user'
    if (!this.visible && this.settings.get().backgroundMode === 'pause') return 'background'
    return null
  }

  private intervalSec(): number {
    const settings = this.settings.get()
    let seconds = settings.scanIntervalSec
    if (!this.visible && settings.backgroundMode === 'slow') seconds = Math.max(seconds, BACKGROUND_INTERVAL_SEC)
    if (settings.slowOnBattery && powerMonitor.isOnBatteryPower()) seconds *= 2
    return seconds
  }

  /** (Re)arms the scan timer. `soonMs` forces the next scan to start within that delay. */
  private reschedule(soonMs?: number): void {
    if (this.scanTimer) clearTimeout(this.scanTimer)
    this.scanTimer = null

    const paused = this.pauseReason()
    const effectiveIntervalSec = this.intervalSec()
    if (paused !== this.state.paused || effectiveIntervalSec !== this.state.effectiveIntervalSec) {
      this.patch({ paused, effectiveIntervalSec })
    }
    if (paused || this.helper.status !== 'ready' || this.inFlight) return

    // A real scan can outlast a short interval; without the gap the next one would start
    // the instant it finished.
    const due =
      this.lastScanStart === 0
        ? 0
        : Math.max(this.lastScanStart + effectiveIntervalSec * 1000, this.lastScanEnd + MIN_GAP_MS) - Date.now()
    const delay = soonMs !== undefined ? Math.min(soonMs, Math.max(0, due)) : Math.max(0, due)
    // Never longer than the hold itself, whatever the clock has done since waking.
    const hold = Math.min(RESUME_HOLD_MS, this.notBefore - Date.now())
    this.scanTimer = setTimeout(() => void this.scan(), Math.max(delay, hold))
  }

  /** Runs a scan now, or joins the one already in progress. */
  scan(): Promise<void> {
    if (this.inFlight) return this.inFlight
    if (this.helper.status !== 'ready') return Promise.resolve()
    if (this.scanTimer) clearTimeout(this.scanTimer)
    this.scanTimer = null

    this.lastScanStart = Date.now()
    this.patch({ scanning: true })
    this.inFlight = this.helper
      .request<RawScan>('scan')
      .then((raw) => {
        this.ingest(raw)
        this.helper.markHealthy()
        this.patch({ scanning: false, error: null, failures: 0, cached: raw.cached === true, lastScanDurationMs: Date.now() - this.lastScanStart })
      })
      .catch((error: unknown) => {
        const code = error instanceof HelperError ? error.code : 'error'
        const message = error instanceof Error ? error.message : String(error)
        if (code === 'power-off') this.clearNetworks()
        this.patch({ scanning: false, error: { code, message }, failures: (this.state.failures ?? 0) + 1 })
        void this.pollLink()
      })
      .finally(() => {
        this.inFlight = null
        this.lastScanEnd = Date.now()
        this.reschedule()
      })
    return this.inFlight
  }

  // -------------------------------------------------------------------------------------
  // Scan results

  private ingest(raw: RawScan): void {
    const now = Date.now()
    const link = buildLink(raw.interface)
    if (!link.power) {
      // Wi-Fi was switched off while the scan ran. Whatever came back is from before.
      this.noteLink(link, now)
      this.state = { ...this.state, link }
      this.clearNetworks()
      return
    }
    const scanned = buildNetworks(raw, link, vendorOf)
    const seen = new Set<string>()

    for (const network of scanned) {
      seen.add(network.id)
      const previous = this.registry.get(network.id)
      this.registry.set(network.id, { ...network, firstSeen: previous?.firstSeen ?? now, lastSeen: now, active: true })
      if (network.identified) {
        this.networkHistory.set(network.id, appendSample(this.networkHistory.get(network.id) ?? [], { t: now, rssi: network.rssi }))
      }
    }
    // What to call them later, and that this Mac was on one: both decide what is kept.
    this.info = noteNetworks(this.info, scanned, this.tracked, now)

    const absenceMs = Math.max(MIN_ABSENCE_MS, this.intervalSec() * 3000)
    for (const [id, network] of this.registry) {
      if (seen.has(id)) continue
      // Placeholder ids are only meaningful within one scan.
      if (!network.identified) {
        this.remove(id)
        continue
      }
      if (network.active && now - network.lastSeen > absenceMs) {
        this.registry.set(id, { ...network, active: false, connected: false })
      }
    }
    this.prune(now)

    const identified = scanned.filter((n) => n.identified)
    if (identified.length > 0) this.trackKnown(identified, link, now)

    this.noteLink(link, now)
    this.state = {
      ...this.state,
      authorization: raw.authorization,
      identified: scanned.length > 0 ? identified.length > 0 : this.state.identified,
      link: this.withSecurityLabel(link),
      lastScanAt: now,
      scanCount: this.state.scanCount + 1,
      countryCode: link.countryCode ?? mostCommon(scanned.map((n) => n.countryCode)),
    }
    this.publishNetworks()
  }

  /** Updates the persistent record of known access points and raises change alerts. */
  private trackKnown(scanned: ScannedNetwork[], link: LinkInfo, now: number): void {
    const known = { ...this.known.get() }
    const unknown = scanned.filter((n) => !known[n.bssid!]).length
    // Just started, a different network, or mostly unfamiliar surroundings: this is a new
    // place. Its networks surface over several scans, and announcing them would be noise.
    if (this.learningUntil === 0 || link.ssid !== this.lastSsid || unknown > scanned.length / 2) {
      this.learningUntil = now + LEARNING_MS
    }
    this.lastSsid = link.ssid
    const learning = now < this.learningUntil
    const fresh: ScannedNetwork[] = []

    for (const network of scanned) {
      const bssid = network.bssid!
      const entry = known[bssid]
      const level = network.security.level
      if (!entry) {
        known[bssid] = { ssid: network.ssid, level, levelAt: now, firstSeen: now, lastSeen: now }
        if (!learning && network.rssi >= ANNOUNCE_MIN_RSSI) fresh.push(network)
        continue
      }
      if (entry.ssid && network.ssid && entry.ssid !== network.ssid) {
        this.alerts.add('ssid-changed', 'low', { from: entry.ssid, to: network.ssid, bssid })
      }
      // Remember the stronger level for a while so a downgrade stays visible, but accept
      // a lasting change eventually.
      const keepsLevel = LEVEL_RANK[level] < LEVEL_RANK[entry.level] && now - entry.levelAt < DOWNGRADE_MEMORY_MS
      known[bssid] = {
        ...entry,
        ssid: network.ssid ?? entry.ssid,
        lastSeen: now,
        level: keepsLevel ? entry.level : level,
        levelAt: keepsLevel ? entry.levelAt : now,
      }
    }

    if (fresh.length > 0) {
      // Named networks are listed; hidden ones only add to the count.
      const names = [...new Set(fresh.map((n) => n.ssid).filter((ssid): ssid is string => ssid !== null))]
      const hidden = fresh.filter((n) => n.ssid === null).length
      const listed = names.slice(0, 3).join(', ') + (names.length > 3 ? '…' : '')
      this.alerts.add('new-network', 'info', { count: names.length + hidden, names: listed })
    }

    this.trustOwn(known, scanned, link, now)

    const entries = Object.entries(known)
    if (entries.length > MAX_KNOWN) {
      // The user's own access points are kept whatever their age.
      entries.sort((a, b) => Number(b[1].trusted ?? false) - Number(a[1].trusted ?? false) || b[1].lastSeen - a[1].lastSeen)
      this.known.set(Object.fromEntries(entries.slice(0, MAX_KNOWN)))
    } else {
      this.known.set(known)
    }
  }

  /**
   * Marks the access points that are the user's own, for the "unfamiliar access point"
   * warning to compare against. Joining a protected network vouches for the access
   * point joined, and for the others broadcasting that name at the time: but only when
   * the network is new to this Mac, or none of its known access points is in sight (the
   * same network in another place). Where known ones are in sight, a new one has to be
   * confirmed by the user, even when this Mac is connected to it: that is the case the
   * warning exists for.
   */
  private trustOwn(known: Record<string, KnownEntry>, scanned: ScannedNetwork[], link: LinkInfo, now: number): void {
    if (!link.connected || !link.ssid || !link.bssid) return
    const joined = scanned.find((network) => network.bssid === link.bssid)
    if (!joined || LEVEL_RANK[joined.security.level] < LEVEL_RANK.weak) return
    const sameName = scanned.filter((network) => network.ssid === link.ssid)
    const knownInSight = sameName.some((network) => known[network.bssid!]?.trusted)
    if (!knownInSight) this.baseline = { ssid: link.ssid, until: now + LEARNING_MS }
    if (this.baseline?.ssid !== link.ssid || now >= this.baseline.until) return
    for (const network of sameName) {
      const entry = known[network.bssid!]
      if (entry && LEVEL_RANK[network.security.level] >= LEVEL_RANK.weak) known[network.bssid!] = { ...entry, trusted: true }
    }
  }

  /** The user says this access point is theirs. */
  trustAccessPoint(bssid: unknown): void {
    if (typeof bssid !== 'string') return
    const known = this.known.get()
    const entry = known[bssid]
    if (!entry || entry.trusted) return
    this.known.set({ ...known, [bssid]: { ...entry, trusted: true } })
    this.publishNetworks()
  }

  private publishNetworks(): void {
    const networks = [...this.registry.values()]
    const known = new Map<string, KnownNetwork>()
    for (const [bssid, entry] of Object.entries(this.known.get())) known.set(bssid, { bssid, ssid: entry.ssid, level: entry.level, trusted: entry.trusted === true })
    const findings = this.state.identified ? analyzeSecurity(networks, this.state.link, known) : []
    // Where no scan has seen the access point in use (names withheld, or a network
    // joined since the last scan), the link itself still tells an unencrypted or weakly
    // encrypted one.
    if (!networks.some((network) => network.active && network.identified && network.connected)) {
      const fromLink = linkFinding(this.state.link)
      if (fromLink) findings.unshift(fromLink)
    }

    const now = Date.now()
    for (const finding of findings) {
      const urgent = finding.severity === 'high' || (finding.severity === 'medium' && finding.involvesConnected)
      if (!urgent) continue
      if (isConnectionFinding(finding)) {
        if (this.connectionWarned === this.linkChangedAt) continue
        // Dealt with for this connection either way: a warning held back now because
        // the network was warned about recently must not surface hours into it.
        this.connectionWarned = this.linkChangedAt
        if (now - (this.networkWarnedAt.get(finding.id) ?? -Infinity) < REWARN_MS) continue
        this.networkWarnedAt.set(finding.id, now)
      } else {
        if (this.announcedFindings.has(finding.id)) continue
        this.announcedFindings.add(finding.id)
      }
      this.alerts.add('threat', finding.severity, finding.params, finding)
    }
    this.patch({ networks, findings })
  }

  private prune(now: number): void {
    const retainMs = this.settings.get().retainLostSec * 1000
    for (const [id, network] of this.registry) {
      if (!network.active && now - network.lastSeen > retainMs) this.remove(id)
    }
  }

  private remove(id: string): void {
    this.registry.delete(id)
    if (!this.kept(id, Date.now())) this.networkHistory.delete(id)
  }

  /** The radio is off: nothing is in range, and nothing has been scanned to say so. */
  private clearNetworks(): void {
    this.registry.clear()
    this.patch({ networks: [], findings: [], lastScanAt: null })
  }

  // -------------------------------------------------------------------------------------
  // Connected link

  private onLinkTick(): void {
    if (this.suspended || this.helper.status !== 'ready') return
    this.linkTick++
    // Every second while someone is watching and every five seconds otherwise. While
    // paused in the background a slow reading still keeps the tray and the widget honest.
    if (!this.visible && this.linkTick % (this.pauseReason() !== null ? 30 : 5) !== 0) return
    void this.pollLink()
  }

  private async pollLink(): Promise<void> {
    if (this.linkBusy || this.helper.status !== 'ready') return
    this.linkBusy = true
    try {
      const raw = await this.helper.request<RawInterface>('interface', {}, 5000)
      this.applyLink(buildLink(raw))
    } catch {
      // Transient: the next tick retries.
    } finally {
      this.linkBusy = false
    }
  }

  /** Records when the link was read, and when the Mac joined or left a network. */
  private noteLink(link: LinkInfo, now: number): void {
    const previous = this.state.link
    if (!previous || previous.connected !== link.connected || previous.ssid !== link.ssid) this.linkChangedAt = now
    this.linkReadAt = now
  }

  private applyLink(link: LinkInfo): void {
    const previous = this.state.link
    this.noteLink(link, Date.now())
    this.followRoaming(link, Date.now())
    const changed =
      !previous ||
      previous.connected !== link.connected ||
      previous.power !== link.power ||
      previous.ssid !== link.ssid ||
      previous.bssid !== link.bssid ||
      previous.channel?.number !== link.channel?.number ||
      previous.channel?.band !== link.channel?.band

    if (changed) {
      // Roamed or reconnected: move the "connected" flag without waiting for a scan.
      if (link.bssid || !link.connected) {
        for (const [id, network] of this.registry) {
          const connected = link.bssid !== null && network.bssid === link.bssid
          if (network.connected !== connected) this.registry.set(id, { ...network, connected })
        }
      }
      if (!link.power) this.clearNetworks()
      this.state = { ...this.state, link: this.withSecurityLabel(link) }
      this.publishNetworks()
    } else {
      // Routine reading: update quietly; live values travel as link samples.
      this.state = { ...this.state, link: this.withSecurityLabel(link) }
    }

    if (link.connected && link.rssi !== null) {
      const sample: LinkSample = { t: Date.now(), rssi: link.rssi, noise: link.noise, txRate: link.txRate }
      this.linkHistory.push(sample)
      if (this.linkHistory.length > MAX_LINK_SAMPLES) this.linkHistory.splice(0, this.linkHistory.length - MAX_LINK_SAMPLES)
      this.emit('link-sample', sample)
      this.watchSignal(link)
    } else {
      this.lowSignal = { below: 0, above: 0, active: false, notifiedAt: this.lowSignal.notifiedAt }
    }
  }

  /** Records a move to another access point of the same network, or a drop and return. */
  private followRoaming(link: LinkInfo, now: number): void {
    const point = linkPoint(link, now)
    if (!point) {
      if (this.lastLinkPoint) this.linkWasDown = true
      return
    }
    const event = roamBetween(this.lastLinkPoint, point, this.linkWasDown)
    this.lastLinkPoint = point
    this.linkWasDown = false
    if (!event) return
    this.roams = [event, ...this.roams].slice(0, MAX_ROAM_EVENTS)
    this.roamStore.set(this.roams)
    this.patch({ roams: this.roams.slice(0, ROAMS_SHOWN) })
  }

  /** The scanned beacon describes security more precisely than the interface does. */
  private withSecurityLabel(link: LinkInfo): LinkInfo {
    const network = link.bssid ? this.registry.get(link.bssid) : undefined
    return network ? { ...link, security: network.security.label } : link
  }

  /** Raises one alert when the signal stays below the threshold, and one when it recovers. */
  private watchSignal(link: LinkInfo): void {
    const threshold = this.settings.get().notifications.signalThreshold
    const rssi = link.rssi!
    const state = this.lowSignal
    if (rssi < threshold) {
      state.below++
      state.above = 0
    } else if (rssi >= threshold + 4) {
      state.above++
      state.below = 0
    }

    const now = Date.now()
    if (!state.active && state.below >= 5) {
      state.active = true
      if (now - state.notifiedAt > SIGNAL_ALERT_COOLDOWN_MS) {
        state.notifiedAt = now
        this.alerts.add('signal-low', 'medium', { ssid: link.ssid ?? '', rssi })
      }
    } else if (state.active && state.above >= 8) {
      state.active = false
      this.alerts.add('signal-recovered', 'info', { ssid: link.ssid ?? '', rssi })
    }
  }

  /** Averages the connected link over about three seconds, for site surveys. */
  async measure(): Promise<Measurement | null> {
    const readings: LinkInfo[] = []
    for (let i = 0; i < 6; i++) {
      try {
        const link = buildLink(await this.helper.request<RawInterface>('interface', {}, 5000))
        if (link.connected && link.rssi !== null) readings.push(link)
      } catch {
        // Skip a failed reading; the rest still make a usable average.
      }
      if (i < 5) await new Promise((resolve) => setTimeout(resolve, 500))
    }
    if (readings.length === 0) return null
    const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length
    const noises = readings.map((r) => r.noise).filter((n): n is number => n !== null)
    const last = readings[readings.length - 1]
    return {
      rssi: Math.round(mean(readings.map((r) => r.rssi!)) * 10) / 10,
      noise: noises.length > 0 ? Math.round(mean(noises)) : null,
      txRate: last.txRate,
      bssid: last.bssid,
      ssid: last.ssid,
      samples: readings.length,
    }
  }

  // -------------------------------------------------------------------------------------

  private async loadChannels(): Promise<void> {
    try {
      const { channels } = await this.helper.request<{ channels: (RawChannel | null)[] }>('channels', {}, 10_000)
      const byBand: Record<Band, Set<number>> = { '2.4': new Set(), '5': new Set(), '6': new Set() }
      for (const channel of channels) {
        if (channel?.band) byBand[channel.band].add(channel.number)
      }
      const sorted = (band: Band) => [...byBand[band]].sort((a, b) => a - b)
      this.patch({ supportedChannels: { '2.4': sorted('2.4'), '5': sorted('5'), '6': sorted('6') } })
    } catch {
      // Channel analysis falls back to regional defaults.
    }
  }

  private patch(change: Partial<ScanState>): void {
    this.state = { ...this.state, ...change }
    this.emit('state', this.state)
  }
}

function mostCommon(values: (string | null)[]): string | null {
  const counts = new Map<string, number>()
  for (const value of values) if (value) counts.set(value, (counts.get(value) ?? 0) + 1)
  let best: string | null = null
  let bestCount = 0
  for (const [value, count] of counts) {
    if (count > bestCount) {
      best = value
      bestCount = count
    }
  }
  return best
}
