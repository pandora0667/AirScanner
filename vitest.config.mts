import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@shared': resolve(fileURLToPath(new URL('.', import.meta.url)), 'src/shared') } },
  // Each file in its own module registry (vitest's default, said here because the tests
  // rely on it): several stand in for the same modules in different ways, and a shared
  // registry would let one file's real modules run another file's system tools.
  // Some tests run hours of the app's life on simulated time, which is seconds of real
  // work here and several times that on a build server. The limit is only there to stop a
  // test that hangs, so it is set well above both.
  test: { include: ['tests/**/*.test.ts'], isolate: true, testTimeout: 30_000 },
})
