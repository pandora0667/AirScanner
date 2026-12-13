#!/usr/bin/env node
// Builds native/wifi into resources/native/wifi.node: the Node-API module through which
// the packaged app reads Wi-Fi (CoreWLAN) and asks for Location Services itself.
//
//   node scripts/build-wifi.mjs            build (skipped when up to date)
//   node scripts/build-wifi.mjs --force    rebuild
//   node scripts/build-wifi.mjs --check    load the built module and talk to it
//
// Needs only the Command Line Tools (clang). Signed with the certificate
// scripts/signing.mjs chooses (ad hoc where there is none); electron-builder signs it
// again inside the packaged app.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { codesignArgs, signingIdentity } from './signing.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const source = join(root, 'native', 'wifi', 'wifi.m')
const outputDir = join(root, 'resources', 'native')
const output = join(outputDir, 'wifi.node')
const stampFile = join(outputDir, 'wifi.stamp')
// The oldest macOS the app itself runs on.
const minimumSystem = '13.0'
const args = process.argv.slice(2)

if (process.platform !== 'darwin') {
  console.log('[wifi] skipped: the module only builds on macOS')
  process.exit(0)
}

process.on('uncaughtException', (error) => {
  console.error(`[wifi] ${error.message}`)
  process.exit(1)
})

function run(command, commandArgs, env = process.env) {
  try {
    execFileSync(command, commandArgs, { stdio: 'inherit', env })
  } catch (error) {
    throw new Error(`${command} failed`, { cause: error })
  }
}

const identity = signingIdentity()
const wanted = createHash('sha256')
  .update(readFileSync(source))
  .update(readFileSync(fileURLToPath(import.meta.url)))
  .update(JSON.stringify({ identity: identity.sign, minimumSystem }))
  .digest('hex')
/** Whether the module on disk was built, for both architectures, from the sources as they are now. */
const current = () => existsSync(output) && existsSync(stampFile) && readFileSync(stampFile, 'utf8').trim() === wanted

/**
 * Loads the module and has a conversation with it: that it starts, answers each kind of
 * request in the shape the app expects, turns down what it does not understand, and is
 * quiet after close(). What it reads depends on the Mac (no Wi-Fi, Wi-Fi off), so both
 * an answer and a proper refusal count.
 */
async function check() {
  if (!existsSync(output)) throw new Error('not built yet: run `npm run build:wifi`')
  const loaded = { exports: {} }
  process.dlopen(loaded, output)
  const wifi = loaded.exports
  for (const name of ['open', 'write', 'close']) {
    if (typeof wifi[name] !== 'function') throw new Error(`the module does not export ${name}()`)
  }

  const waiting = []
  const received = []
  const listener = (text) => {
    const message = JSON.parse(text)
    received.push(message)
    const index = waiting.findIndex((entry) => entry.matches(message))
    if (index >= 0) waiting.splice(index, 1)[0].resolve(message)
  }
  const next = (what, matches, ms = 20_000) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no ${what} within ${ms / 1000} s`)), ms)
      waiting.push({ matches, resolve: (message) => (clearTimeout(timer), resolve(message)) })
    })
  let id = 0
  const ask = (cmd, params = {}) => {
    const request = { id: ++id, cmd, ...params }
    const answer = next(`answer to "${cmd}"`, (message) => message.id === request.id)
    wifi.write(JSON.stringify(request))
    return answer
  }
  const AUTHORIZATIONS = ['not-determined', 'restricted', 'denied', 'authorized', 'services-disabled', 'unknown']
  // What a failed expectation got, as the types of its fields: values are the user's own network.
  const shape = (value) => JSON.stringify(value, (_key, field) => (field === null || typeof field === 'object' ? field : typeof field))
  const expect = (condition, what, got) => {
    if (!condition) throw new Error(`unexpected ${what}${got === undefined ? '' : `: ${shape(got)}`}`)
  }

  const ready = next('"ready" event', (message) => message.event === 'ready')
  wifi.open(listener)
  const hello = await ready
  expect(typeof hello.version === 'number' && AUTHORIZATIONS.includes(hello.authorization), `ready event ${JSON.stringify(hello)}`)

  const status = await ask('status')
  expect(status.ok === true && AUTHORIZATIONS.includes(status.data.authorization) && typeof status.data.power === 'boolean' && 'interface' in status.data, 'answer to status', status)

  const link = await ask('interface')
  if (link.ok) {
    const keys = ['name', 'power', 'ssid', 'bssid', 'rssi', 'noise', 'txRate', 'txPower', 'channel', 'phy', 'security', 'countryCode', 'hardwareAddress', 'connected']
    expect(keys.every((key) => key in link.data) && typeof link.data.power === 'boolean' && typeof link.data.connected === 'boolean' && typeof link.data.security === 'string', 'answer to interface', link)
  } else {
    expect(link.error?.code === 'no-interface', `refusal of interface: ${JSON.stringify(link.error)}`)
  }

  const channels = await ask('channels')
  expect(channels.ok ? Array.isArray(channels.data.channels) && channels.data.channels.every((channel) => channel && typeof channel.number === 'number') : channels.error?.code === 'no-interface', 'answer to channels')

  // What an earlier scan left in the system's cache: no new scan is started for a check.
  const scan = await ask('scan', { cached: true })
  if (scan.ok) {
    const keys = ['ssid', 'bssid', 'rssi', 'noise', 'channel', 'security', 'phy', 'beaconInterval', 'countryCode', 'ibss', 'ie']
    expect(scan.data.cached === true && typeof scan.data.timestamp === 'number' && Array.isArray(scan.data.networks) && 'interface' in scan.data, 'answer to scan', { ...scan, data: { ...scan.data, networks: scan.data.networks.length } })
    expect(scan.data.networks.every((network) => keys.every((key) => key in network) && Array.isArray(network.security) && Array.isArray(network.phy)), 'network in the scan')
  } else {
    expect(['no-interface', 'power-off'].includes(scan.error?.code), `refusal of scan: ${JSON.stringify(scan.error)}`)
  }

  const unknown = await ask('no-such-command')
  expect(unknown.ok === false && unknown.error?.code === 'unknown-command', 'answer to an unknown command')
  const malformed = next('refusal of a malformed request', (message) => message.ok === false && message.error?.code === 'bad-request')
  wifi.write('not json')
  await malformed

  // After close() nothing more arrives, not even the answer to a request made before it.
  wifi.write(JSON.stringify({ id: ++id, cmd: 'interface' }))
  wifi.close()
  const before = received.length
  wifi.write(JSON.stringify({ id: ++id, cmd: 'status' }))
  await new Promise((resolve) => setTimeout(resolve, 500))
  expect(received.length === before || (received.length === before + 1 && received[before].id === id - 1), 'message after close()')
  // And it can be opened again.
  const again = next('"ready" event after reopening', (message) => message.event === 'ready')
  wifi.open(listener)
  await again
  wifi.close()

  const archs = execFileSync('lipo', ['-archs', output], { encoding: 'utf8' }).trim()
  const named = scan.ok ? scan.data.networks.filter((network) => network.ssid !== null).length : 0
  console.log(
    `[wifi] module loads (${archs}) and answers; Location Services: ${status.data.authorization}; ` +
      (scan.ok ? `${scan.data.networks.length} networks in the cache, ${named} with a name` : `scan refused (${scan.error.code})`),
  )
  if (!current()) {
    console.warn('[wifi] the built module is not marked as built from the current sources (edited since, or built for this architecture only): run `npm run build:wifi`')
  }
}

if (args.includes('--check')) {
  await check()
  process.exit(0)
}

// The stamp is written last, so a build that failed half-way never looks current.
if (!args.includes('--force') && current()) {
  console.log('[wifi] up to date')
  process.exit(0)
}

mkdirSync(outputDir, { recursive: true })
rmSync(stampFile, { force: true })
const staged = `${output}.building`
// A loadable bundle whose Node-API symbols are resolved from the program that loads it.
const flags = [
  '-O2',
  '-fobjc-arc',
  '-Wall',
  '-Wextra',
  '-Werror',
  '-bundle',
  '-undefined',
  'dynamic_lookup',
  `-mmacosx-version-min=${minimumSystem}`,
  '-framework',
  'Foundation',
  '-framework',
  'CoreWLAN',
  '-framework',
  'CoreLocation',
]
const hostArch = process.arch === 'arm64' ? 'arm64' : 'x86_64'
const otherArch = hostArch === 'arm64' ? 'x86_64' : 'arm64'
let universal = true
// clang leaves empty folders behind in the temporary folder when it builds for two
// architectures at once, so it gets one of its own, removed afterwards.
const compileTemp = mkdtempSync(join(tmpdir(), 'airscanner-wifi-build-'))
const compileEnv = { ...process.env, TMPDIR: compileTemp }
try {
  try {
    run('xcrun', ['clang', ...flags, '-arch', hostArch, '-arch', otherArch, '-o', staged, source], compileEnv)
  } catch {
    universal = false
    console.warn(`[wifi] ${otherArch} build unavailable; producing a ${hostArch}-only module`)
    run('xcrun', ['clang', ...flags, '-arch', hostArch, '-o', staged, source], compileEnv)
  }
} finally {
  rmSync(compileTemp, { recursive: true, force: true })
}
run('codesign', [...codesignArgs(identity), staged])
renameSync(staged, output)
// A module for this Mac's architecture only is good for running here, not for packaging
// the other one (after-pack.cjs refuses it). Left without a stamp, so the next run tries
// for both again.
if (universal) writeFileSync(stampFile, `${wanted}\n`)
console.log(`[wifi] built ${universal ? 'universal' : hostArch} module at ${output}`)
