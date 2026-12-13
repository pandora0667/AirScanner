#!/usr/bin/env node
// Packages the app with electron-builder, told which certificate to sign with.
//
//   node scripts/package.mjs           the disk image and the zip (npm run package)
//   node scripts/package.mjs --dir     only the app, in dist/mac-arm64 (npm run package:dir)
//
// A release build (the first form) is also notarized when electron-builder finds the
// credentials for it: APPLE_KEYCHAIN_PROFILE, or APPLE_API_KEY with its ID and issuer,
// in the environment or in electron-builder.env (a local file, not committed). A --dir
// build is for trying the app on this Mac and is never sent to Apple.
//
// package.json says "ad hoc", which is right where there is no certificate. Where there
// is one (scripts/signing.mjs says which), it is named here, so that the app is signed
// by the same one as the parts the build scripts signed before it.

import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describeIdentity, signingIdentity } from './signing.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const identity = signingIdentity()

const overrides = []
if (identity.kind !== 'ad-hoc') {
  // By SHA-1, which names one certificate. electron-builder reads a value that looks
  // like a number as one, so the rare SHA-1 without a letter is given as the name part.
  const numeric = /^\d+(e\d+)?$/i.test(identity.sign)
  overrides.push(`-c.mac.identity=${numeric ? identity.name.replace(/^[^:]*:\s*/, '') : identity.sign}`, '-c.mac.hardenedRuntime=true')
  // A development certificate signs for this developer's Macs only: no timestamp from
  // Apple is needed, and so no network.
  if (identity.kind === 'development') overrides.push('-c.mac.type=development', '-c.mac.timestamp=none')
}

const local = process.argv.includes('--dir')
if (local) overrides.push('-c.mac.notarize=false')

console.log(`[package] signing with: ${describeIdentity(identity)}${local ? ' (a local build: not notarized)' : ''}`)
if (identity.kind === 'development') {
  console.log('[package] a development certificate: this build keeps its identity across rebuilds, but other Macs will not open it')
}

const builder = join(root, 'node_modules', '.bin', 'electron-builder')
// Never published from here: on a build server electron-builder would otherwise upload to
// a GitHub release by itself when it sees a tag. The release workflow does that.
const result = spawnSync(builder, ['--mac', '--publish', 'never', ...process.argv.slice(2), ...overrides], { cwd: root, stdio: 'inherit' })
if (result.error) {
  console.error(`[package] ${result.error.message}`)
  process.exit(1)
}
process.exit(result.status ?? 1)
