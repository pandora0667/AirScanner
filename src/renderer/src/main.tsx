import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { initApp, useApp } from './store'
import './styles/tokens.css'
import './styles/app.css'
import './styles/pages.css'

initApp().catch((error: unknown) => useApp.setState({ startupError: error instanceof Error ? error.message : String(error) }))

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
