import type { Language } from '../types'
import { en, type Dictionary } from './en'
import { ko } from './ko'

export type { Dictionary }

const DICTIONARIES: Record<Language, Dictionary> = { en, ko }

export function getDictionary(language: Language): Dictionary {
  return DICTIONARIES[language]
}

/** Picks the UI language for a setting of "system" from the OS locale list. */
export function resolveLanguage(setting: 'system' | Language, systemLocales: readonly string[]): Language {
  if (setting !== 'system') return setting
  for (const locale of systemLocales) {
    const code = locale.toLowerCase().split(/[-_]/)[0]
    if (code === 'ko' || code === 'en') return code
  }
  return 'en'
}

/** Fills `{name}` placeholders. Unknown placeholders are left in place. */
export function fmt(template: string, params: Record<string, string | number> = {}): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => (key in params ? String(params[key]) : match))
}

/** "12s ago" style label for a past timestamp. */
export function relativeTime(t: Dictionary, timestamp: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - timestamp) / 1000))
  if (seconds < 5) return t.common.justNow
  if (seconds < 60) return fmt(t.common.secondsAgo, { n: seconds })
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return fmt(t.common.minutesAgo, { n: minutes })
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return fmt(t.common.hoursAgo, { n: hours })
  return fmt(t.common.daysAgo, { n: Math.floor(hours / 24) })
}

export function localeTag(language: Language): string {
  return language === 'ko' ? 'ko-KR' : 'en-US'
}
