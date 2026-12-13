import { useState, type ReactNode } from 'react'
import { fmt, relativeTime } from '@shared/i18n'
import { useNow, useT } from '../hooks'
import { useApp } from '../store'
import { Icon } from './Icon'
import { PageHeader } from './ui'

/** Explains why scan data is missing or anonymous, with the action that fixes it. */
function StatusBanner() {
  const t = useT()
  const helper = useApp((state) => state.scan.helper)
  const authorization = useApp((state) => state.scan.authorization)
  const identified = useApp((state) => state.scan.identified)
  const scanned = useApp((state) => state.scan.scanCount > 0)
  const power = useApp((state) => state.scan.link?.power)
  const error = useApp((state) => state.scan.error)
  const failures = useApp((state) => state.scan.failures ?? 0)
  const lastScanAt = useApp((state) => state.scan.lastScanAt)
  const now = useNow(10_000)

  if (helper === 'unavailable') {
    return (
      <div className="banner critical" role="alert">
        <Icon name="warning" size={18} />
        <div className="banner-text">
          <strong>{t.permission.helperTitle}</strong>
          <span>{t.permission.helperBody}</span>
        </div>
      </div>
    )
  }
  if (helper !== 'ready') return null

  if (power === false) {
    return (
      <div className="banner" role="status">
        <Icon name="wifi" size={18} />
        <div className="banner-text">
          <strong>{t.permission.wifiOffTitle}</strong>
          <span>{t.permission.wifiOffBody}</span>
        </div>
        <button className="btn" onClick={() => void window.api.app.openSystemPane('wifi')}>
          {t.connection.openWifiSettings}
        </button>
      </div>
    )
  }

  // One scan that could not run is routine (the radio was busy). Several in a row, or
  // none having worked yet, would otherwise look like an empty or frozen list.
  if (error && error.code !== 'power-off' && (failures >= 2 || !scanned)) {
    const body = error.code === 'no-interface' ? t.permission.scanFailedNoInterface : error.code === 'timeout' ? t.permission.scanFailedTimeout : t.permission.scanFailedBody
    return (
      <div className="banner critical" role="alert">
        <Icon name="warning" size={18} />
        <div className="banner-text">
          <strong>{t.permission.scanFailedTitle}</strong>
          <span>
            {body}
            {lastScanAt ? ` ${fmt(t.permission.scanFailedStale, { time: relativeTime(t, lastScanAt, now) })}` : ''}
          </span>
        </div>
        <button className="btn" onClick={() => void window.api.scan.scanNow()}>
          {t.common.retry}
        </button>
      </div>
    )
  }

  if (identified) return null
  const undecided = authorization === 'not-determined' || authorization === 'unknown' || authorization === 'authorized'
  // An undecided status says little by itself; wait for a scan to show names are missing.
  if (undecided && !scanned) return null
  const [title, body] = undecided
    ? [t.permission.title, t.permission.body]
    : authorization === 'services-disabled'
      ? [t.permission.servicesOffTitle, t.permission.servicesOffBody]
      : [t.permission.deniedTitle, t.permission.deniedBody]
  return (
    <div className="banner" role="status">
      <Icon name="lock" size={18} />
      <div className="banner-text">
        <strong>{title}</strong>
        <span>{body}</span>
      </div>
      <button className="btn primary" onClick={() => void window.api.scan.authorize()}>
        {undecided ? t.permission.allow : t.common.openSystemSettings}
      </button>
    </div>
  )
}

interface Props {
  title: string
  subtitle?: string
  actions?: ReactNode
  /** The body manages its own scrolling (full-height tables and canvases). */
  flush?: boolean
  /**
   * How far the page's column may grow. `fluid` uses the whole window; `wide` and the
   * narrower `list` stop at a maximum and centre beyond it. Card pages default to wide,
   * full-height ones to fluid.
   */
  width?: 'fluid' | 'wide' | 'list'
  children: ReactNode
}

export function Page({ title, subtitle, actions, flush = false, width = flush ? 'fluid' : 'wide', children }: Props) {
  const [scrolled, setScrolled] = useState(false)
  return (
    <div className={`page ${scrolled ? 'scrolled' : ''}`} data-width={width}>
      <PageHeader title={title} subtitle={subtitle}>
        {actions}
      </PageHeader>
      <StatusBanner />
      <div className={`page-body ${flush ? 'flush' : ''}`} onScroll={(event) => setScrolled(event.currentTarget.scrollTop > 0)}>
        {children}
      </div>
    </div>
  )
}
