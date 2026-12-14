import { fmt, relativeTime } from '@shared/i18n'
import type { Page } from '@shared/types'
import { useNow, useT } from '../hooks'
import { useApp } from '../store'
import { Icon, type IconName } from './Icon'
import { SignalBars } from './ui'

const GROUPS: { label: 'monitor' | 'analyze' | 'network' | 'output'; items: { page: Page; icon: IconName }[] }[] = [
  {
    label: 'monitor',
    items: [
      { page: 'networks', icon: 'wifi' },
      { page: 'signal', icon: 'activity' },
      { page: 'channels', icon: 'bars' },
    ],
  },
  {
    label: 'analyze',
    items: [
      { page: 'security', icon: 'shield' },
      { page: 'survey', icon: 'map' },
      { page: 'quality', icon: 'gauge' },
      { page: 'diagnostics', icon: 'activity' },
    ],
  },
  {
    label: 'network',
    items: [
      { page: 'connection', icon: 'globe' },
      { page: 'devices', icon: 'devices' },
    ],
  },
  { label: 'output', items: [{ page: 'reports', icon: 'doc' }] },
]

function NavItem({ page, icon, count }: { page: Page; icon: IconName; count?: number }) {
  const t = useT()
  const active = useApp((state) => state.page === page)
  const setPage = useApp((state) => state.setPage)
  return (
    <button className={`nav-item ${active ? 'active' : ''}`} aria-current={active ? 'page' : undefined} onClick={() => setPage(page)}>
      <Icon name={icon} />
      <span>{t.nav[page]}</span>
      {count ? <i className="nav-count">{count}</i> : null}
    </button>
  )
}

/** The latest one-second reading if it is fresh, otherwise the last scan's value. */
export function useLiveRssi(): number | null {
  const sample = useApp((state) => state.linkSamples[state.linkSamples.length - 1])
  const link = useApp((state) => state.scan.link)
  if (!link?.connected) return null
  return sample && Date.now() - sample.t < 10_000 ? sample.rssi : link.rssi
}

function Footer() {
  const t = useT()
  const now = useNow(1000)
  const scan = useApp((state) => state.scan)
  const rssi = useLiveRssi()
  const link = scan.link
  const paused = scan.paused === 'user'

  let status: string
  if (scan.helper === 'unavailable') status = t.status.helperUnavailable
  else if (scan.helper === 'starting') status = t.status.starting
  else if (link && !link.power) status = t.status.wifiOff
  else if (scan.scanning) status = t.status.scanning
  else if (scan.paused === 'test') status = t.status.pausedTest
  else if (paused) status = t.status.paused
  else if (scan.lastScanAt) status = fmt(scan.cached ? t.status.updatedCached : t.status.updated, { time: relativeTime(t, scan.lastScanAt, now) })
  else status = t.status.starting

  return (
    <div className="sidebar-footer">
      <div className="link-name">
        <SignalBars rssi={rssi} />
        <span>{link?.connected ? (link.ssid ?? t.common.connected) : t.status.noConnection}</span>
      </div>
      {link?.connected && link.channel && (
        <div className="link-meta num">
          {rssi !== null && `${rssi} dBm · `}
          {t.detail.channel} {link.channel.number} · {fmt(t.common.band, { band: link.channel.band })}
        </div>
      )}
      <div className="scan-status">
        {scan.scanning && <i className="spinner" />}
        <span className="label" title={scan.cached && scan.lastScanAt ? t.status.cachedHint : undefined}>
          {status}
        </span>
        <button className="btn ghost icon small" title={t.status.scanNow} aria-label={t.status.scanNow} disabled={scan.helper !== 'ready' || scan.scanning} onClick={() => void window.api.scan.scanNow()}>
          <Icon name="refresh" size={14} />
        </button>
        <button
          className="btn ghost icon small"
          title={paused ? t.status.resume : t.status.pause}
          aria-label={paused ? t.status.resume : t.status.pause}
          onClick={() => void window.api.scan.setPaused(!paused)}
        >
          <Icon name={paused ? 'play' : 'pause'} size={14} />
        </button>
      </div>
    </div>
  )
}

export function Sidebar() {
  const t = useT()
  const issues = useApp((state) => state.scan.findings.filter((f) => f.severity === 'high' || f.severity === 'medium').length)
  return (
    <nav className="sidebar">
      <div className="sidebar-top" />
      <div className="sidebar-scroll">
        {GROUPS.map((group) => (
          <div className="nav-group" key={group.label}>
            <div className="nav-label">{t.nav[group.label]}</div>
            {group.items.map((item) => (
              <NavItem key={item.page} {...item} count={item.page === 'security' ? issues : undefined} />
            ))}
          </div>
        ))}
        <div className="nav-group" style={{ marginTop: 12 }}>
          <NavItem page="settings" icon="gear" />
          <NavItem page="help" icon="help" />
        </div>
      </div>
      <Footer />
    </nav>
  )
}
