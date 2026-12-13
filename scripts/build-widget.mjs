#!/usr/bin/env node
// Builds native/widget into resources/widget/AirScannerWidget.appex: the WidgetKit
// extension that electron-builder embeds at AirScanner.app/Contents/PlugIns.
//
//   node scripts/build-widget.mjs              build (skipped when up to date)
//   node scripts/build-widget.mjs --force      rebuild
//   node scripts/build-widget.mjs --preview [dir]
//                                              render the widget's views to PNG files
//   node scripts/build-widget.mjs --check      self-test the data handling
//
// The extension is signed here, with its sandbox entitlements, because electron-builder
// leaves everything under Contents/PlugIns exactly as it finds it. It is signed with the
// certificate scripts/signing.mjs chooses, which is also the one the app is packaged
// with (scripts/package.mjs), or ad hoc where there is none.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { codesignArgs, describeIdentity, signingIdentity } from './signing.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const sourceDir = join(root, 'native', 'widget')
const outputDir = join(root, 'resources', 'widget')
const bundleName = 'AirScannerWidget.appex'
const bundle = join(outputDir, bundleName)
// Next to the bundle, not inside it: it records what the bundle was built from.
const stampFile = join(outputDir, 'build.stamp')
// The widget API used here (container backgrounds) starts with macOS 14.
const minimumSystem = '14.0'
const args = process.argv.slice(2)

if (process.platform !== 'darwin') {
  console.log('[widget] skipped: the widget only builds on macOS')
  process.exit(0)
}

process.on('uncaughtException', (error) => {
  console.error(`[widget] ${error.message}`)
  process.exit(1)
})

const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const identity = signingIdentity()

/**
 * The toolchain to build with. A DEVELOPER_DIR the caller set is respected. Otherwise
 * Xcode is preferred when it is installed and usable, selected or not, and the selected
 * toolchain (the Command Line Tools build everything here too) is the fallback.
 */
function toolchain() {
  if (process.env.DEVELOPER_DIR) return { env: process.env, name: process.env.DEVELOPER_DIR }
  const xcode = '/Applications/Xcode.app/Contents/Developer'
  if (existsSync(xcode)) {
    const env = { ...process.env, DEVELOPER_DIR: xcode }
    try {
      // Fails when the licence has not been accepted or first-launch setup is missing.
      execFileSync('xcrun', ['swiftc', '--version'], { stdio: 'ignore', env })
      return { env, name: xcode }
    } catch {
      console.warn('[widget] Xcode is installed but not usable; building with the selected toolchain')
    }
  }
  return { env: process.env, name: 'the selected toolchain' }
}

const { env, name: toolchainName } = toolchain()

function run(command, commandArgs) {
  try {
    execFileSync(command, commandArgs, { stdio: 'inherit', env })
  } catch (error) {
    // The tool has already printed what went wrong; a Node stack trace adds nothing.
    throw new Error(`${command} failed`, { cause: error })
  }
}

function swiftc(arch, output, sources, extra = []) {
  run('xcrun', [
    'swiftc',
    '-O',
    '-swift-version', '5',
    '-parse-as-library',
    '-target', `${arch}-apple-macos${minimumSystem}`,
    ...extra,
    '-o', output,
    ...sources.map((name) => join(sourceDir, name)),
  ])
}

const hostArch = process.arch === 'arm64' ? 'arm64' : 'x86_64'
const shared = ['WidgetViews.swift', 'WidgetData.swift', 'WidgetFeed.swift']

if (args.includes('--check')) {
  const scratch = mkdtempSync(join(tmpdir(), 'airscanner-widget-'))
  try {
    const binary = join(scratch, 'check')
    swiftc(hostArch, binary, [...shared, 'Check.swift'])
    run(binary, [])
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
  process.exit(0)
}

if (args.includes('--preview')) {
  // Not under out/, which is packed into the app as it stands.
  const target = resolve(args[args.indexOf('--preview') + 1] ?? join(root, 'dist', 'widget-preview'))
  const scratch = mkdtempSync(join(tmpdir(), 'airscanner-widget-'))
  try {
    const binary = join(scratch, 'preview')
    swiftc(hostArch, binary, ['WidgetViews.swift', 'Preview.swift'])
    run(binary, [target])
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
  process.exit(0)
}

function filesUnder(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => (entry.isDirectory() ? filesUnder(join(dir, entry.name)) : [join(dir, entry.name)]))
    .sort()
}

/** Everything the finished bundle depends on. A different value means it must be rebuilt. */
function fingerprint() {
  const hash = createHash('sha256')
  for (const file of filesUnder(sourceDir)) {
    hash.update(`${relative(sourceDir, file)}\0`)
    hash.update(readFileSync(file))
    hash.update('\0')
  }
  hash.update(readFileSync(fileURLToPath(import.meta.url)))
  hash.update(JSON.stringify({ identity: identity.sign, minimumSystem, version: packageJson.version, toolchain: toolchainName }))
  return hash.digest('hex')
}

const wanted = fingerprint()
// The stamp is written last, so a build that failed or was interrupted never looks current.
const current = existsSync(bundle) && existsSync(stampFile) && readFileSync(stampFile, 'utf8').trim() === wanted
if (current && !args.includes('--force')) {
  console.log('[widget] up to date')
  process.exit(0)
}

// Assembled and signed out of the way, then moved into place: what packaging picks up
// is always a complete, verified bundle.
const staging = join(outputDir, 'staging')
const staged = join(staging, bundleName)
const executable = join(staged, 'Contents', 'MacOS', 'AirScannerWidget')
rmSync(staging, { recursive: true, force: true })
rmSync(stampFile, { force: true })
mkdirSync(join(staged, 'Contents', 'MacOS'), { recursive: true })
mkdirSync(join(staged, 'Contents', 'Resources'), { recursive: true })

// An extension's entry point is NSExtensionMain, which starts the Swift @main bundle.
const extensionFlags = ['-application-extension', '-Xlinker', '-e', '-Xlinker', '_NSExtensionMain', '-module-name', 'AirScannerWidget']
const sources = [...shared, 'AirScannerWidget.swift']
const otherArch = hostArch === 'arm64' ? 'x86_64' : 'arm64'

console.log(`[widget] compiling (${hostArch}) with ${toolchainName}`)
swiftc(hostArch, `${executable}.${hostArch}`, sources, extensionFlags)
let universal = false
try {
  console.log(`[widget] compiling (${otherArch})`)
  swiftc(otherArch, `${executable}.${otherArch}`, sources, extensionFlags)
  run('lipo', ['-create', `${executable}.${hostArch}`, `${executable}.${otherArch}`, '-output', executable])
  universal = true
} catch {
  console.warn(`[widget] ${otherArch} build unavailable; producing a ${hostArch}-only widget`)
  cpSync(`${executable}.${hostArch}`, executable)
}
rmSync(`${executable}.${hostArch}`, { force: true })
rmSync(`${executable}.${otherArch}`, { force: true })

// The extension carries the app's version, so macOS can tell a newer copy from an older one.
const infoPlist = join(staged, 'Contents', 'Info.plist')
cpSync(join(sourceDir, 'Info.plist'), infoPlist)
for (const [key, value] of [
  ['CFBundleShortVersionString', packageJson.version],
  ['CFBundleVersion', packageJson.version],
  ['LSMinimumSystemVersion', minimumSystem],
]) {
  run('plutil', ['-replace', key, '-string', value, infoPlist])
}
for (const entry of readdirSync(sourceDir, { withFileTypes: true })) {
  if (entry.isDirectory() && entry.name.endsWith('.lproj')) {
    cpSync(join(sourceDir, entry.name), join(staged, 'Contents', 'Resources', entry.name), { recursive: true })
  }
}
mkdirSync(join(staged, 'Contents', 'Resources', 'en.lproj'), { recursive: true })

run('codesign', [...codesignArgs(identity), '--entitlements', join(sourceDir, 'widget.entitlements'), staged])
run('codesign', ['--verify', '--strict', staged])

rmSync(bundle, { recursive: true, force: true })
renameSync(staged, bundle)
rmSync(staging, { recursive: true, force: true })
writeFileSync(stampFile, `${wanted}\n`)
console.log(`[widget] built ${universal ? 'universal' : hostArch} extension at ${bundle} (signed: ${describeIdentity(identity)})`)
