import { EventEmitter } from 'node:events'
import { app } from 'electron'
import { DEFAULT_SETTINGS, mergeSettings, sanitizeSettings } from '@shared/defaults'
import { getDictionary, resolveLanguage, type Dictionary } from '@shared/i18n'
import type { DeepPartial, Language, Settings } from '@shared/types'
import { Store } from './store'

export class SettingsService extends EventEmitter<{ changed: [Settings, Settings] }> {
  private readonly store: Store<Settings>

  constructor() {
    super()
    this.store = new Store<Settings>(
      'settings',
      () => structuredClone(DEFAULT_SETTINGS),
      (loaded) => sanitizeSettings(mergeSettings(structuredClone(DEFAULT_SETTINGS), loaded)),
    )
  }

  get(): Settings {
    return this.store.get()
  }

  update(patch: DeepPartial<Settings>): Settings {
    const previous = this.store.get()
    const next = sanitizeSettings(mergeSettings(previous, patch))
    this.store.set(next)
    this.emit('changed', next, previous)
    return next
  }

  /** Re-reads defaults after the stores were wiped. */
  notifyReset(previous: Settings): void {
    this.emit('changed', this.store.get(), previous)
  }

  get language(): Language {
    return resolveLanguage(this.get().language, app.getPreferredSystemLanguages())
  }

  /** Strings for main-process UI: notifications, menus, tray and reports. */
  get t(): Dictionary {
    return getDictionary(this.language)
  }
}
