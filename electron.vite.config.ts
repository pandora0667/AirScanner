import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import type { Plugin } from 'vite'

const shared = resolve(__dirname, 'src/shared')

/**
 * The page ships with a strict Content-Security-Policy. Vite's dev server needs inline
 * scripts (React refresh) and a websocket (HMR), so the policy is relaxed while serving.
 */
function devContentSecurityPolicy(): Plugin {
  return {
    name: 'airscanner:dev-csp',
    apply: 'serve',
    transformIndexHtml: (html) =>
      html.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'").replace("connect-src 'self'", "connect-src 'self' ws:"),
  }
}

export default defineConfig({
  main: {
    resolve: { alias: { '@shared': shared } },
  },
  preload: {
    resolve: { alias: { '@shared': shared } },
    // The renderer is sandboxed, so the preload script must be one self-contained file.
    build: { externalizeDeps: false },
  },
  renderer: {
    resolve: {
      alias: {
        '@shared': shared,
        '@': resolve(__dirname, 'src/renderer/src'),
      },
    },
    plugins: [react(), devContentSecurityPolicy()],
  },
})
