import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { getDictionary, localeTag, type Dictionary } from '@shared/i18n'
import { useLanguage } from './store'

export function useT(): Dictionary {
  return getDictionary(useLanguage())
}

export function useLocale(): string {
  return localeTag(useLanguage())
}

/** Current time, refreshed every `intervalMs`, for "12s ago" style labels. */
export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(timer)
  }, [intervalMs])
  return now
}

/** Tracks an element's content box. */
export function useSize<T extends HTMLElement>(): [RefObject<T | null>, { width: number; height: number }] {
  const ref = useRef<T>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      setSize((previous) => (previous.width === width && previous.height === height ? previous : { width, height }))
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return [ref, size]
}

/** Calls `onAway` on a click outside the element or on Escape. */
export function useDismiss<T extends HTMLElement>(open: boolean, onAway: () => void): RefObject<T | null> {
  const ref = useRef<T>(null)
  useEffect(() => {
    if (!open) return
    const onPointer = (event: PointerEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) onAway()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onAway()
    }
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, onAway])
  return ref
}
