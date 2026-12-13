#!/usr/bin/env node
// Builds native/neighbors into resources/native/neighbors.node: the small Node-API
// module the app loads to read the neighbour (ARP) table inside its own process.
//
//   node scripts/build-neighbors.mjs            build (skipped when up to date)
//   node scripts/build-neighbors.mjs --force    rebuild
//   node scripts/build-neighbors.mjs --check    run the parser's self-test and load the built module
//
// Needs only the Command Line Tools (clang). Signed with the certificate
// scripts/signing.mjs chooses (ad hoc where there is none); electron-builder signs it
// again inside the packaged app.
//
// The module's parser cannot be tried from a terminal, where macOS hands a tool an empty
// table. So every build first runs native/neighbors/check.c, which feeds the same source
// well-formed, truncated and corrupted tables under AddressSanitizer, and stops if that fails.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { codesignArgs, signingIdentity } from './signing.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const source = join(root, 'native', 'neighbors', 'neighbors.c')
const selfTestSource = join(root, 'native', 'neighbors', 'check.c')
const outputDir = join(root, 'resources', 'native')
const output = join(outputDir, 'neighbors.node')
const stampFile = join(outputDir, 'neighbors.stamp')
// The oldest macOS the app itself runs on.
const minimumSystem = '13.0'
const args = process.argv.slice(2)

if (process.platform !== 'darwin') {
  console.log('[neighbors] skipped: the module only builds on macOS')
  process.exit(0)
}

process.on('uncaughtException', (error) => {
  console.error(`[neighbors] ${error.message}`)
  process.exit(1)
})

function run(command, commandArgs, env = process.env) {
  try {
    execFileSync(command, commandArgs, { stdio: 'inherit', env })
  } catch (error) {
    throw new Error(`${command} failed`, { cause: error })
  }
}

const warnings = ['-Wall', '-Wextra', '-Werror']

/** Builds and runs the parser's self-test. Throws when it fails. */
function selfTest() {
  const scratch = mkdtempSync(join(tmpdir(), 'airscanner-neighbors-check-'))
  const program = join(scratch, 'check')
  try {
    const compile = (sanitizers) => execFileSync('xcrun', ['clang', '-std=c11', '-g', '-O1', ...warnings, ...sanitizers, '-o', program, selfTestSource], { stdio: ['ignore', 'inherit', 'pipe'] })
    try {
      compile(['-fsanitize=address,undefined', '-fno-sanitize-recover=all'])
    } catch (sanitized) {
      // A toolchain without the sanitizer runtime still checks what the parser returns.
      // Whether that is the reason shows when the plain build works.
      try {
        compile([])
      } catch (plain) {
        process.stderr.write(String(plain.stderr ?? '') || `${plain.message}\n`)
        throw new Error('the self-test did not compile', { cause: plain })
      }
      if (!/sanitize|asan|ubsan/i.test(String(sanitized.stderr))) process.stderr.write(String(sanitized.stderr ?? ''))
      console.warn('[neighbors] the build with sanitizers failed; running the self-test without them')
    }
    try {
      // Reported and ended with an exit status, not a crash report. A parser that stops
      // advancing would never return: the program limits its own processor time.
      execFileSync(program, [], {
        stdio: 'inherit',
        timeout: 1_200_000,
        killSignal: 'SIGKILL',
        env: { ...process.env, ASAN_OPTIONS: 'abort_on_error=0:exitcode=1', UBSAN_OPTIONS: 'print_stacktrace=1' },
      })
    } catch (error) {
      const stuck = error.code === 'ETIMEDOUT' || ['SIGXCPU', 'SIGALRM', 'SIGKILL'].includes(error.signal)
      throw new Error(stuck ? 'the self-test did not finish: the parser no longer comes to an end' : 'the self-test failed', { cause: error })
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

const identity = signingIdentity()
const wanted = createHash('sha256')
  .update(readFileSync(source))
  .update(readFileSync(selfTestSource))
  .update(readFileSync(fileURLToPath(import.meta.url)))
  .update(JSON.stringify({ identity: identity.sign, minimumSystem }))
  .digest('hex')
/** Whether the module on disk was built, for both architectures, from the sources as they are now. */
const current = () => existsSync(output) && existsSync(stampFile) && readFileSync(stampFile, 'utf8').trim() === wanted

if (args.includes('--check')) {
  selfTest()
  if (!existsSync(output)) throw new Error('not built yet: run `npm run build:native`')
  const loaded = { exports: {} }
  process.dlopen(loaded, output)
  const list = loaded.exports.neighbors?.()
  if (!Array.isArray(list)) throw new Error('neighbors() did not return a list')
  const wellFormed = list.every(
    (entry) => /^\d+\.\d+\.\d+\.\d+$/.test(entry.ip) && /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(entry.mac) && typeof entry.interface === 'string',
  )
  if (!wellFormed) throw new Error('neighbors() returned an entry that is not { ip, mac, interface }')
  // A tool run from a terminal usually gets an empty list: macOS shows these addresses
  // to an app's own process, which is where the module is used. The parser was
  // exercised by the self-test above, not by this.
  const archs = execFileSync('lipo', ['-archs', output], { encoding: 'utf8' }).trim()
  console.log(`[neighbors] module loads (${archs}); ${list.length} entr${list.length === 1 ? 'y' : 'ies'} visible to this process`)
  // The self-test ran on the sources; the module loaded may have been built from older ones.
  if (!current()) {
    console.warn('[neighbors] the built module is not marked as built from the current sources (edited since, or built for this architecture only): run `npm run build:native`')
  }
  process.exit(0)
}

// The stamp is written last, so a build that failed half-way never looks current.
if (!args.includes('--force') && current()) {
  console.log('[neighbors] up to date')
  process.exit(0)
}

try {
  selfTest()
} catch (error) {
  throw new Error(`${error.message}; the module was not built`, { cause: error })
}
mkdirSync(outputDir, { recursive: true })
rmSync(stampFile, { force: true })
const staged = `${output}.building`
// A loadable bundle whose Node-API symbols are resolved from the program that loads it.
const flags = ['-O2', ...warnings, '-bundle', '-undefined', 'dynamic_lookup', `-mmacosx-version-min=${minimumSystem}`]
const hostArch = process.arch === 'arm64' ? 'arm64' : 'x86_64'
const otherArch = hostArch === 'arm64' ? 'x86_64' : 'arm64'
let universal = true
// clang leaves empty folders behind in the temporary folder when it builds for two
// architectures at once, so it gets one of its own, removed afterwards.
const compileTemp = mkdtempSync(join(tmpdir(), 'airscanner-neighbors-build-'))
const compileEnv = { ...process.env, TMPDIR: compileTemp }
try {
  try {
    run('xcrun', ['clang', ...flags, '-arch', hostArch, '-arch', otherArch, '-o', staged, source], compileEnv)
  } catch {
    universal = false
    console.warn(`[neighbors] ${otherArch} build unavailable; producing a ${hostArch}-only module`)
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
console.log(`[neighbors] built ${universal ? 'universal' : hostArch} module at ${output}`)
