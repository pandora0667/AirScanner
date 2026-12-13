// Renderer state: a mirror of what the main process publishes, plus view state.

import { create } from 'zustand'
import { DEFAULT_SETTINGS, favoriteKey } from '@shared/defaults'
import { getDictionary, resolveLanguage } from '@shared/i18n'
import { MAX_TRACKED, cleanTracked, extendHistory, noteNetworks, trackedInfoOf, type KeptInfo } from '@shared/history'
import type {
  AlertEvent,
  AppInfo,
  Band,
  DeepPartial,
  Language,
  LinkSample,
  Page,
  ScanState,
  Settings,
  SignalSample,
  WifiNetwork,
} from '@shared/types'
import { alertShownInWindow, alertText } from './format'

const MAX_LINK_SAMPLES = 3600

export interface Toast {
  id: number
  text: string
  error: boolean
}

const EMPTY_SCAN: ScanState = {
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

interface AppState {
  ready: boolean
  /** Why startup failed, if it did. */
  startupError: string | null
  page: Page
  scan: ScanState
  history: Record<string, SignalSample[]>
  linkSamples: LinkSample[]
  settings: Settings
  info: AppInfo | null
  alerts: AlertEvent[]
  selectedId: string | null
  /**
   * Network id → colour slot on the Signal chart. A network keeps its slot while
   * tracked, in range or not, and the choice is remembered across restarts.
   */
  tracked: Record<string, number>
  /** Whether `tracked` is settled: chosen by the user, or picked for them once. */
  autoTracked: boolean
  /** The networks whose history stays when they leave the list, and what to call them then. */
  kept: Record<string, KeptInfo>
  networkBand: Band | 'all'
  toasts: Toast[]

  setPage(page: Page): void
  select(id: string | null): void
  toggleTracked(id: string): void
  setNetworkBand(band: Band | 'all'): void
  toast(text: string, error?: boolean): void
  updateSettings(patch: DeepPartial<Settings>): Promise<void>
  toggleFavorite(network: WifiNetwork): void
  refreshInfo(): Promise<void>
}

let toastId = 0

export const useApp = create<AppState>((set, get) => ({
  ready: false,
  startupError: null,
  page: 'networks',
  scan: EMPTY_SCAN,
  history: {},
  linkSamples: [],
  settings: DEFAULT_SETTINGS,
  info: null,
  alerts: [],
  selectedId: null,
  tracked: {},
  autoTracked: false,
  kept: {},
  networkBand: 'all',
  toasts: [],

  setPage: (page) => set({ page }),
  select: (selectedId) => set({ selectedId }),
  setNetworkBand: (networkBand) => set({ networkBand }),

  toggleTracked: (id) => {
    const tracked = { ...get().tracked }
    const kept = { ...get().kept }
    if (id in tracked) {
      delete tracked[id]
    } else {
      const used = new Set(Object.values(tracked))
      const slot = Array.from({ length: MAX_TRACKED }, (_, i) => i).find((i) => !used.has(i))
      if (slot === undefined) return
      tracked[id] = slot
      // What to call it if it is out of range before the next scan.
      const network = get().scan.networks.find((n) => n.id === id)
      if (network) kept[id] = { ...trackedInfoOf(network), connectedAt: kept[id]?.connectedAt ?? 0 }
    }
    set({ tracked, kept, autoTracked: true })
    // The main process keeps these networks' history, and the choice itself, from now on.
    void window.api.scan.setTracked(tracked)
  },

  toast: (text, error = false) => {
    const id = ++toastId
    set({ toasts: [...get().toasts, { id, text, error }] })
    setTimeout(() => set({ toasts: get().toasts.filter((t) => t.id !== id) }), error ? 6000 : 3500)
  },

  updateSettings: async (patch) => {
    set({ settings: await window.api.settings.update(patch) })
  },

  toggleFavorite: (network) => {
    const key = favoriteKey(network)
    const { favorites } = get().settings
    const next = favorites.some((f) => f.key === key)
      ? favorites.filter((f) => f.key !== key)
      : [...favorites, { key, ssid: network.ssid, bssid: network.ssid ? null : network.bssid, addedAt: Date.now() }]
    void get().updateSettings({ favorites: next })
  },

  refreshInfo: async () => {
    set({ info: await window.api.app.getInfo() })
  },
}))

/** Starts with the connected network and its strongest neighbours on the Signal chart. */
function autoTrack(scan: ScanState): Record<string, number> {
  const candidates = scan.networks
    .filter((n) => n.identified && n.active)
    .sort((a, b) => Number(b.connected) - Number(a.connected) || b.rssi - a.rssi)
    .slice(0, 3)
  return Object.fromEntries(candidates.map((n, slot) => [n.id, slot]))
}

function applyScan(scan: ScanState): void {
  useApp.setState((state) => {
    const patch: Partial<AppState> = { scan }
    // The count of scans only goes back when the stored data was cleared: the choice of
    // networks and their history went with it.
    const cleared = scan.scanCount < state.scan.scanCount
    let tracked = cleared ? {} : state.tracked
    if (cleared) Object.assign(patch, { tracked, autoTracked: false })
    if ((cleared || !state.autoTracked) && scan.networks.some((n) => n.identified)) {
      tracked = autoTrack(scan)
      Object.assign(patch, { tracked, autoTracked: true })
    }
    if (scan.scanCount !== state.scan.scanCount) {
      // The same rule as the main process, which keeps these networks' readings too.
      const seen = scan.networks.filter((n) => n.lastSeen === scan.lastScanAt)
      const kept = noteNetworks(cleared ? {} : state.kept, seen, tracked, scan.lastScanAt ?? Date.now())
      patch.kept = kept
      patch.history = extendHistory(cleared ? {} : state.history, scan, [...Object.keys(tracked), ...Object.keys(kept)])
    }
    if (state.selectedId && !scan.networks.some((n) => n.id === state.selectedId)) patch.selectedId = null
    return patch
  })
}

/** Loads initial state and subscribes to updates from the main process. */
export async function initApp(): Promise<void> {
  const api = window.api
  await api.app.whenReady()
  const [settings, info, scan, history, alerts] = await Promise.all([
    api.settings.get(),
    api.app.getInfo(),
    api.scan.getState(),
    api.scan.getHistory(),
    api.alerts.list(),
  ])
  // The networks the user chose to follow come back as they were; with none chosen, the
  // first scan picks the connected network and its strongest neighbours.
  const tracked = cleanTracked(history.tracked)
  const chosen = Object.keys(tracked).length > 0
  useApp.setState({
    settings,
    info,
    history: history.networks,
    linkSamples: history.link,
    kept: history.kept ?? {},
    ...(chosen ? { tracked, autoTracked: true } : {}),
    alerts,
    ready: true,
  })
  applyScan(scan)

  api.scan.onState(applyScan)
  api.scan.onLinkSample((sample) =>
    useApp.setState((state) => ({ linkSamples: [...state.linkSamples, sample].slice(-MAX_LINK_SAMPLES) })),
  )
  api.settings.onChanged((next) => {
    useApp.setState({ settings: next })
    void useApp.getState().refreshInfo()
  })
  api.alerts.onNew((alert) => {
    useApp.setState((state) => ({ alerts: [alert, ...state.alerts].slice(0, 200) }))
    const { settings, toast } = useApp.getState()
    if (alertShownInWindow(alert, settings.notifications)) {
      const t = getDictionary(resolveLanguage(settings.language, navigator.languages))
      toast(alertText(alert, t), alert.severity === 'high')
    }
  })
  api.app.onNavigate((page) => useApp.getState().setPage(page))
}

export function useLanguage(): Language {
  return useApp((state) => resolveLanguage(state.settings.language, navigator.languages))
}
