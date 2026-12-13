import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@shared': resolve(fileURLToPath(new URL('.', import.meta.url)), 'src/shared') } },
  // Each file in its own module registry (vitest's default, said here because the tests
  // rely on it): several stand in for the same modules in different ways, and a shared
  // registry would let one file's real modules run another file's system tools.
  test: { include: ['tests/**/*.test.ts'], isolate: true },
})
