// Small shared controls.

import { useState, type ReactNode } from 'react'
import { rssiBars } from '@shared/signal'
import type { Tone } from '../format'
import { useDismiss } from '../hooks'
import { useApp } from '../store'
import { Icon, type IconName } from './Icon'

export function PageHeader({ title, subtitle, children }: { title: string; subtitle?: string; children?: ReactNode }) {
  return (
    <header className="page-header">
      <div className="page-title">
        <h1>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {children && <div className="page-actions">{children}</div>}
    </header>
  )
}

interface CardProps {
  title?: string
  hint?: string
  action?: ReactNode
  children: ReactNode
  pad?: boolean
  className?: string
}

export function Card({ title, hint, action, children, pad = true, className }: CardProps) {
  return (
    <section className={className ? `card ${className}` : 'card'}>
      {title && (
        <div className="card-head">
          <h2>{title}</h2>
          {action}
        </div>
      )}
      {hint && <p className="hint card-hint">{hint}</p>}
      {pad ? <div className="card-pad">{children}</div> : children}
    </section>
  )
}

export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  label,
}: {
  value: T
  options: { value: T; label: string }[]
  onChange: (value: T) => void
  label?: string
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <button
          key={String(option.value)}
          role="radio"
          aria-checked={option.value === value}
          className={option.value === value ? 'on' : ''}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (checked: boolean) => void; label: string }) {
  return <button className="switch" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)} />
}

export function Select<T extends string | number>({
  value,
  options,
  onChange,
  label,
}: {
  value: T
  options: { value: T; label: string }[]
  onChange: (value: T) => void
  label?: string
}) {
  return (
    <select
      className="select"
      aria-label={label}
      value={String(value)}
      onChange={(event) => {
        const picked = options.find((option) => String(option.value) === event.target.value)
        if (picked) onChange(picked.value)
      }}
    >
      {options.map((option) => (
        <option key={String(option.value)} value={String(option.value)}>
          {option.label}
        </option>
      ))}
    </select>
  )
}

export function Badge({ tone = 'neutral', icon, children }: { tone?: Tone | 'accent'; icon?: IconName; children: ReactNode }) {
  return (
    <span className={`badge ${tone === 'neutral' ? '' : tone}`}>
      {icon && <Icon name={icon} size={12} />}
      {children}
    </span>
  )
}

/** A status dot with its label: the colour never stands alone. */
export function Status({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      <i className={`dot ${tone === 'neutral' ? '' : tone}`} />
      {children}
    </span>
  )
}

export function Meter({ value, tone }: { value: number; tone?: 'warning' | 'critical' }) {
  return (
    <div className={`meter ${tone ?? ''}`}>
      <i style={{ width: `${Math.round(Math.min(1, Math.max(0, value)) * 100)}%` }} />
    </div>
  )
}

/** Four-bar signal glyph. Neutral ink: the dBm figure beside it carries the detail. */
export function SignalBars({ rssi, size = 16 }: { rssi: number | null; size?: number }) {
  const bars = rssi === null ? 0 : rssiBars(rssi)
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" style={{ flex: 'none' }}>
      {[0, 1, 2, 3].map((i) => (
        <rect
          key={i}
          x={1 + i * 3.8}
          y={11 - i * 3}
          width={2.6}
          height={4 + i * 3}
          rx={1}
          fill="currentColor"
          opacity={i < bars ? 1 : 0.22}
        />
      ))}
    </svg>
  )
}

export function Empty({ icon, title, children }: { icon: IconName; title?: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <Icon name={icon} size={32} />
      {title && <h3>{title}</h3>}
      {children}
    </div>
  )
}

export function Popover({ button, children }: { button: (toggle: () => void, open: boolean) => ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const ref = useDismiss<HTMLDivElement>(open, () => setOpen(false))
  return (
    <div className="popover-anchor" ref={ref}>
      {button(() => setOpen((value) => !value), open)}
      {open && <div className="popover">{children}</div>}
    </div>
  )
}

export function Disclosure({ title, children, defaultOpen = false }: { title: string; children: ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div className={`disclosure ${open ? 'open' : ''}`}>
      <button aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="chevron" size={14} />
        {title}
      </button>
      {open && <div className="disclosure-body">{children}</div>}
    </div>
  )
}

export function Toasts() {
  const toasts = useApp((state) => state.toasts)
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast ${toast.error ? 'error' : ''}`}>
          <Icon name={toast.error ? 'warning' : 'check'} />
          <span>{toast.text}</span>
        </div>
      ))}
    </div>
  )
}
