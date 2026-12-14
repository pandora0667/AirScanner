import { useEffect, useState, type ComponentType } from 'react'
import type { Page } from '@shared/types'
import { Sidebar } from './components/Sidebar'
import { Toasts } from './components/ui'
import { ChannelsPage } from './pages/ChannelsPage'
import { ConnectionPage } from './pages/ConnectionPage'
import { DevicesPage } from './pages/DevicesPage'
import { HelpPage } from './pages/HelpPage'
import { NetworksPage } from './pages/NetworksPage'
import { DiagnosticsPage } from './pages/DiagnosticsPage'
import { QualityPage } from './pages/QualityPage'
import { ReportsPage } from './pages/ReportsPage'
import { SecurityPage } from './pages/SecurityPage'
import { SettingsPage } from './pages/SettingsPage'
import { SignalPage } from './pages/SignalPage'
import { SurveyPage } from './pages/SurveyPage'
import { useT } from './hooks'
import { useApp, useLanguage } from './store'

const PAGES: Record<Page, ComponentType> = {
  networks: NetworksPage,
  signal: SignalPage,
  channels: ChannelsPage,
  security: SecurityPage,
  survey: SurveyPage,
  quality: QualityPage,
  diagnostics: DiagnosticsPage,
  connection: ConnectionPage,
  devices: DevicesPage,
  reports: ReportsPage,
  settings: SettingsPage,
  help: HelpPage,
}

/** Shown while the main process loads its data, which can wait on a Keychain prompt. */
function Splash() {
  const t = useT()
  const error = useApp((state) => state.startupError)
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 1500)
    return () => clearTimeout(timer)
  }, [])
  return (
    <div className="splash">
      {error ? (
        <p role="alert">
          {t.status.startupFailed} <span className="selectable">{error}</span>
        </p>
      ) : (
        slow && (
          <p>
            <i className="spinner" /> {t.status.unlocking}
          </p>
        )
      )}
    </div>
  )
}

export function App() {
  const ready = useApp((state) => state.ready)
  const page = useApp((state) => state.page)
  const accent = useApp((state) => state.settings.accent)
  const density = useApp((state) => state.settings.density)
  const language = useLanguage()

  useEffect(() => {
    const root = document.documentElement
    root.dataset.accent = accent
    root.dataset.density = density
    root.lang = language
  }, [accent, density, language])

  if (!ready) return <Splash />
  const Current = PAGES[page]
  return (
    <div className="app">
      <Sidebar />
      <main className="main">
        <Current />
      </main>
      <Toasts />
    </div>
  )
}
