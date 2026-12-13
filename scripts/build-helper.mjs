#!/usr/bin/env node
// Builds native/helper into resources/helper/AirScannerHelper.app (universal when the
// toolchain allows it) and signs it with the certificate scripts/signing.mjs chooses, ad
// hoc where there is none. Skips the build when the bundle is newer than its sources,
// because an ad-hoc signature changes with every build and macOS then asks the user to
// grant Location Services again. A bundle signed by another certificate than the one
// now chosen (or ad hoc, once there is a certificate) is signed again without a rebuild.

import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { codesignArgs, describeIdentity, signingIdentity } from './signing.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const sourceDir = join(root, 'native', 'helper')
const bundle = join(root, 'resources', 'helper', 'AirScannerHelper.app')
const executable = join(bundle, 'Contents', 'MacOS', 'AirScannerHelper')
// Next to the bundle, not inside it: which certificate the bundle was signed with.
const signStamp = join(root, 'resources', 'helper', 'sign.stamp')
const force = process.argv.includes('--force')
const minimumSystem = '13.0'

if (process.platform !== 'darwin') {
  console.log('[helper] skipped: the Wi-Fi helper only builds on macOS')
  process.exit(0)
}

function newestMtime(dir) {
  let newest = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    newest = Math.max(newest, entry.isDirectory() ? newestMtime(path) : statSync(path).mtimeMs)
  }
  return newest
}

function run(command, args) {
  execFileSync(command, args, { stdio: 'inherit' })
}

// With a certificate, the Location Services grant survives a rebuild (the grant follows
// the signing identity); ad hoc, it is asked for again. Not under the hardened runtime:
// the helper carries no entitlements, and under it macOS would refuse it Location
// Services without asking.
const identity = signingIdentity()
function sign() {
  run('codesign', [...codesignArgs(identity, { runtime: false }), bundle])
  writeFileSync(signStamp, `${identity.sign}\n`)
}
// A bundle from before the stamp existed was signed ad hoc.
const signedWith = existsSync(signStamp) ? readFileSync(signStamp, 'utf8').trim() : '-'

if (!force && existsSync(executable) && statSync(executable).mtimeMs > newestMtime(sourceDir)) {
  if (signedWith === identity.sign) {
    console.log('[helper] up to date')
  } else {
    sign()
    console.log(`[helper] up to date; signed again (${describeIdentity(identity)})`)
  }
  process.exit(0)
}

function compile(arch, output) {
  run('swiftc', [
    '-O',
    '-swift-version', '5',
    '-target', `${arch}-apple-macos${minimumSystem}`,
    '-o', output,
    join(sourceDir, 'main.swift'),
  ])
}

rmSync(bundle, { recursive: true, force: true })
mkdirSync(join(bundle, 'Contents', 'MacOS'), { recursive: true })
mkdirSync(join(bundle, 'Contents', 'Resources'), { recursive: true })

const hostArch = process.arch === 'arm64' ? 'arm64' : 'x86_64'
const otherArch = hostArch === 'arm64' ? 'x86_64' : 'arm64'
const hostBinary = `${executable}.${hostArch}`
const otherBinary = `${executable}.${otherArch}`

console.log(`[helper] compiling (${hostArch})`)
compile(hostArch, hostBinary)

let universal = false
try {
  console.log(`[helper] compiling (${otherArch})`)
  compile(otherArch, otherBinary)
  run('lipo', ['-create', hostBinary, otherBinary, '-output', executable])
  universal = true
} catch {
  console.warn(`[helper] ${otherArch} build unavailable; producing a ${hostArch}-only helper`)
  cpSync(hostBinary, executable)
}
rmSync(hostBinary, { force: true })
rmSync(otherBinary, { force: true })

cpSync(join(sourceDir, 'Info.plist'), join(bundle, 'Contents', 'Info.plist'))
for (const entry of readdirSync(sourceDir, { withFileTypes: true })) {
  if (entry.isDirectory() && entry.name.endsWith('.lproj')) {
    cpSync(join(sourceDir, entry.name), join(bundle, 'Contents', 'Resources', entry.name), { recursive: true })
  }
}
// Declares English as a supported localization alongside the .lproj folders above.
mkdirSync(join(bundle, 'Contents', 'Resources', 'en.lproj'), { recursive: true })

sign()
console.log(`[helper] built ${universal ? 'universal' : hostArch} bundle at ${bundle} (signed: ${describeIdentity(identity)})`)
