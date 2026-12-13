import { useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { ALL_COLUMNS, favoriteKey } from '@shared/defaults'
import { fmt, relativeTime, type Dictionary } from '@shared/i18n'
import { BANDS, type Band, type NetworkColumn, type SecurityLevel, type WifiNetwork } from '@shared/types'
import { Icon } from '../components/Icon'
import { NetworkDetail } from '../components/NetworkDetail'
import { Page } from '../components/Page'
import { textWidth } from '../components/charts/scale'
import { Badge, Empty, Meter, Popover, Segmented, Select, SignalBars } from '../components/ui'
import { formatRate, networkName, securityTone } from '../format'
import { useNow, useSize, useT } from '../hooks'
import { useApp } from '../store'

type SortKey = 'name' | NetworkColumn
type SecurityFilter = 'all' | 'secure' | 'insecure'

const LEVEL_RANK: Record<SecurityLevel, number> = { open: 0, broken: 1, weak: 2, fair: 3, good: 4, strong: 5 }
const GENERATION_RANK = { legacy: 0, wifi4: 1, wifi5: 2, wifi6: 3, wifi6e: 4, wifi7: 5 }
const BAND_RANK: Record<Band, number> = { '2.4': 0, '5': 1, '6': 2 }

/** Sort value per column; null sorts last regardless of direction. */
function sortValue(network: WifiNetwork, key: SortKey, t: Dictionary): string | number | null {
  switch (key) {
    case 'name': return network.ssid?.toLocaleLowerCase() ?? null
    case 'signal': return network.rssi
    case 'snr': return network.snr
    case 'channel': return BAND_RANK[network.channel.band] * 1000 + network.channel.number
    case 'band': return BAND_RANK[network.channel.band]
    case 'width': return network.channel.width
    case 'security': return LEVEL_RANK[network.security.level]
    case 'generation': return GENERATION_RANK[network.generation]
    case 'maxRate': return network.maxRateMbps
    case 'utilization': return network.utilization
    case 'vendor': return network.vendor?.toLocaleLowerCase() ?? null
    case 'bssid': return network.bssid
    case 'lastSeen': return network.lastSeen
    default: return networkName(network, t)
  }
}

const NUMERIC: SortKey[] = ['signal', 'snr', 'width', 'maxRate', 'utilization']
/** Right-aligned columns: the numeric ones, plus the relative time that ends the row. */
const RIGHT: SortKey[] = [...NUMERIC, 'lastSeen']

/** Room each column's content needs, in points, including cell padding. */
const CONTENT_WIDTH: Record<NetworkColumn, number> = {
  signal: 98,
  snr: 72,
  channel: 56,
  band: 72,
  width: 78,
  security: 186,
  generation: 72,
  maxRate: 86,
  utilization: 104,
  vendor: 200,
  bssid: 150,
  lastSeen: 84,
}
/** The name column never gets less than this. */
const NAME_MIN = 200
/** First and last cells are inset further than the rest (18pt against 10pt). */
const EDGE = 16
/** Columns where the interesting end is the high one, so the first click sorts descending. */
const DESCENDING_FIRST: SortKey[] = ['signal', 'snr', 'width', 'security', 'generation', 'maxRate', 'utilization', 'lastSeen']

export function NetworksPage() {
  const t = useT()
  const now = useNow(2000)
  const networks = useApp((state) => state.scan.networks)
  const scanning = useApp((state) => state.scan.scanning)
  const scanCount = useApp((state) => state.scan.scanCount)
  const columns = useApp((state) => state.settings.columns)
  const favorites = useApp((state) => state.settings.favorites)
  const selectedId = useApp((state) => state.selectedId)
  const select = useApp((state) => state.select)
  const band = useApp((state) => state.networkBand)
  const setBand = useApp((state) => state.setNetworkBand)
  const toggleFavorite = useApp((state) => state.toggleFavorite)
  const updateSettings = useApp((state) => state.updateSettings)
  const toast = useApp((state) => state.toast)

  const [query, setQuery] = useState('')
  const [security, setSecurity] = useState<SecurityFilter>('all')
  const [favoritesOnly, setFavoritesOnly] = useState(false)
  const [sort, setSort] = useState<{ key: SortKey; descending: boolean }>({ key: 'signal', descending: true })

  const favoriteKeys = useMemo(() => new Set(favorites.map((f) => f.key)), [favorites])

  // The table shows as many of the chosen columns as fit its measured width, in order,
  // so a row always ends on a whole column instead of being cut mid-cell. Columns that
  // do not fit remain available in the detail panel.
  const [wrapRef, { width: wrapWidth }] = useSize<HTMLDivElement>()
  const fitted = useMemo(() => {
    if (wrapWidth === 0) return { shown: columns, used: 0, slack: 0 }
    let budget = wrapWidth - NAME_MIN - EDGE
    let used = 0
    const shown: NetworkColumn[] = []
    for (const column of columns) {
      // A long translated header can need more room than the values under it.
      const needed = Math.max(CONTENT_WIDTH[column], Math.ceil(textWidth(t.networks.col[column], 11.5)) + 36)
      if (needed > budget) break
      shown.push(column)
      budget -= needed
      used += needed
    }
    return { shown, used, slack: budget }
  }, [columns, wrapWidth, t])
  const shownColumns = fitted.shown
  // Room left over goes partly to the manufacturer, which is otherwise cut at a fixed
  // width beside empty space.
  const vendorExtra = shownColumns.includes('vendor') ? Math.min(180, Math.floor(fitted.slack / 2)) : 0

  const rows = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase()
    const matches = (network: WifiNetwork) => {
      if (band !== 'all' && network.channel.band !== band) return false
      if (favoritesOnly && !favoriteKeys.has(favoriteKey(network))) return false
      const secure = LEVEL_RANK[network.security.level] >= LEVEL_RANK.good
      if (security === 'secure' && !secure) return false
      if (security === 'insecure' && secure) return false
      if (!needle) return true
      return [network.ssid, network.bssid, network.vendor, network.security.label].some((field) => field?.toLocaleLowerCase().includes(needle))
    }
    const direction = sort.descending ? -1 : 1
    return networks.filter(matches).sort((a, b) => {
      // The connected network and favorites stay on top and out-of-range networks sink,
      // whatever the sort.
      const pinned =
        Number(b.connected) - Number(a.connected) ||
        Number(favoriteKeys.has(favoriteKey(b))) - Number(favoriteKeys.has(favoriteKey(a))) ||
        Number(b.active) - Number(a.active)
      if (pinned !== 0) return pinned
      const va = sortValue(a, sort.key, t)
      const vb = sortValue(b, sort.key, t)
      if (va === null || vb === null) return va === vb ? b.rssi - a.rssi : va === null ? 1 : -1
      const order = typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb))
      return order * direction || b.rssi - a.rssi
    })
  }, [networks, query, band, security, favoritesOnly, favoriteKeys, sort, t])

  const selected = networks.find((n) => n.id === selectedId) ?? null
  const active = networks.filter((n) => n.active)
  const perBand = BANDS.map((b) => ({ band: b, count: active.filter((n) => n.channel.band === b).length })).filter((b) => b.count > 0)
  const subtitle =
    perBand.length > 1
      ? fmt(t.networks.subtitleBands, { count: active.length, bands: perBand.map((b) => `${fmt(t.common.band, { band: b.band })} ${b.count}`).join(' · ') })
      : fmt(t.networks.subtitle, { count: active.length })

  const onSort = (key: SortKey) =>
    setSort((current) => (current.key === key ? { key, descending: !current.descending } : { key, descending: DESCENDING_FIRST.includes(key) }))

  const exportCsv = async () => {
    try {
      const path = await window.api.reports.export('csv')
      if (path) toast(fmt(t.reports.exported, { path }))
    } catch (error) {
      toast(fmt(t.reports.exportFailed, { error: error instanceof Error ? error.message : String(error) }), true)
    }
  }

  const header = (key: SortKey, label: string) => {
    const right = RIGHT.includes(key)
    const arrow = <span className="sort">{sort.key === key ? (sort.descending ? '↓' : '↑') : ''}</span>
    return (
      <th
        key={key}
        className={`sortable ${right ? 'right' : ''}`}
        aria-sort={sort.key === key ? (sort.descending ? 'descending' : 'ascending') : undefined}
        onClick={() => onSort(key)}
      >
        {right && arrow}
        {label}
        {!right && arrow}
      </th>
    )
  }

  const cell = (network: WifiNetwork, column: NetworkColumn): ReactNode => {
    const dash = <span className="faint">{t.common.notAvailable}</span>
    switch (column) {
      case 'signal':
        return (
          <span className="signal-cell num">
            <SignalBars rssi={network.rssi} />
            {network.rssi} dBm
          </span>
        )
      case 'snr':
        return network.snr === null ? dash : <span className="num">{network.snrEstimated ? '≈ ' : ''}{network.snr} dB</span>
      case 'channel':
        return <span className="num">{network.channel.number}</span>
      case 'band':
        return fmt(t.common.band, { band: network.channel.band })
      case 'width':
        return <span className="num">{network.channel.width} MHz</span>
      case 'security':
        return (
          <Badge tone={securityTone(network.security.level)} icon={network.security.level === 'open' ? 'unlock' : 'lock'}>
            {network.security.label}
          </Badge>
        )
      case 'generation':
        return t.generation[network.generation]
      case 'maxRate':
        return network.maxRateMbps === null ? dash : <span className="num">{formatRate(network.maxRateMbps)}</span>
      case 'utilization':
        return network.utilization === null ? (
          dash
        ) : (
          <span className="load-cell num">
            <Meter value={network.utilization} tone={network.utilization > 0.8 ? 'critical' : network.utilization > 0.5 ? 'warning' : undefined} />
            {Math.round(network.utilization * 100)}%
          </span>
        )
      case 'vendor':
        return network.vendor ? <span className="clip">{network.vendor}</span> : network.localMac ? <span className="faint">{t.networks.localMac}</span> : dash
      case 'bssid':
        return network.bssid ? <span className="mono selectable">{network.bssid}</span> : dash
      case 'lastSeen':
        return network.active ? <span className="muted">{relativeTime(t, network.lastSeen, now)}</span> : relativeTime(t, network.lastSeen, now)
    }
  }

  return (
    <Page
      title={t.networks.title}
      subtitle={subtitle}
      flush
      actions={
        <button className="btn" onClick={() => void exportCsv()}>
          <Icon name="download" size={14} />
          {t.networks.exportCsv}
        </button>
      }
    >
      <div className="toolbar">
        <div className="search">
          <Icon name="search" size={14} />
          <input className="input" type="search" placeholder={t.networks.search} value={query} onChange={(event) => setQuery(event.target.value)} />
        </div>
        <Segmented
          label={t.networks.filterBand}
          value={band}
          onChange={setBand}
          options={[{ value: 'all' as const, label: t.common.all }, ...BANDS.map((b) => ({ value: b, label: fmt(t.common.band, { band: b }) }))]}
        />
        <Select
          label={t.networks.filterSecurity}
          value={security}
          onChange={setSecurity}
          options={[
            { value: 'all', label: t.networks.securityAll },
            { value: 'secure', label: t.networks.securitySecure },
            { value: 'insecure', label: t.networks.securityInsecure },
          ]}
        />
        <button className={`btn ${favoritesOnly ? 'active' : ''}`} aria-pressed={favoritesOnly} onClick={() => setFavoritesOnly(!favoritesOnly)}>
          <Icon name="star" size={14} filled={favoritesOnly} />
          {t.networks.favoritesOnly}
        </button>
        <Popover
          button={(toggle, open) => (
            <button className={`btn ${open ? 'active' : ''}`} onClick={toggle}>
              <Icon name="columns" size={14} />
              {t.networks.columns}
            </button>
          )}
        >
          {ALL_COLUMNS.map((column) => (
            <label
              key={column}
              className={columns.includes(column) && !shownColumns.includes(column) ? 'unshown' : ''}
              title={columns.includes(column) && !shownColumns.includes(column) ? t.networks.columnNoRoom : undefined}
            >
              <input
                type="checkbox"
                checked={columns.includes(column)}
                onChange={(event) => void updateSettings({ columns: event.target.checked ? [...columns, column] : columns.filter((c) => c !== column) })}
              />
              {t.networks.col[column]}
            </label>
          ))}
        </Popover>
      </div>

      <div className="split">
        <div className="table-wrap" ref={wrapRef}>
          {rows.length === 0 ? (
            <Empty icon="wifi">
              <p>{networks.length > 0 ? t.networks.empty : scanning || scanCount === 0 ? t.networks.emptyScanning : t.networks.emptyNone}</p>
            </Empty>
          ) : (
            <table
              className="data"
              style={
                {
                  visibility: wrapWidth === 0 ? 'hidden' : undefined,
                  '--name-max': `${Math.max(120, wrapWidth - fitted.used - vendorExtra - EDGE - 28)}px`,
                  '--vendor-max': `${180 + vendorExtra}px`,
                } as CSSProperties
              }
            >
              <thead>
                <tr>
                  {header('name', t.networks.col.name)}
                  {shownColumns.map((column) => header(column, t.networks.col[column]))}
                </tr>
              </thead>
              <tbody>
                {rows.map((network) => {
                  const favorite = favoriteKeys.has(favoriteKey(network))
                  return (
                    <tr
                      key={network.id}
                      className={`clickable ${network.id === selectedId ? 'selected' : ''} ${network.active ? '' : 'dim'}`}
                      onClick={() => select(network.id === selectedId ? null : network.id)}
                    >
                      <td>
                        <span className="name-cell">
                          <button
                            className={`star ${favorite ? 'on' : ''}`}
                            aria-label={favorite ? t.networks.unfavorite : t.networks.favorite}
                            aria-pressed={favorite}
                            title={favorite ? t.networks.unfavorite : t.networks.favorite}
                            disabled={!network.identified}
                            onClick={(event) => {
                              event.stopPropagation()
                              toggleFavorite(network)
                            }}
                          >
                            <Icon name="star" size={14} filled={favorite} />
                          </button>
                          <span className={`name ${network.ssid ? '' : 'faint'} ${network.connected ? 'strong' : ''}`}>{networkName(network, t)}</span>
                          {network.connected && <Badge tone="accent">{t.common.connected}</Badge>}
                          {!network.active && <Badge>{t.networks.stale}</Badge>}
                        </span>
                      </td>
                      {shownColumns.map((column) => (
                        <td key={column} className={RIGHT.includes(column) ? 'right' : ''}>
                          {cell(network, column)}
                        </td>
                      ))}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>
        {selected && <NetworkDetail network={selected} />}
      </div>
    </Page>
  )
}
