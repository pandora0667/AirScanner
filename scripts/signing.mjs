// Which certificate AirScanner's parts are signed with: the native modules, the widget
// extension, the development helper, and (through scripts/package.mjs) the packaged app.
// One rule for all of them, because macOS ties them together by their signer: an
// extension signed by another team than its app is not loaded, and notarization refuses
// an app with an ad-hoc signed part in it.
//
//   AIRSCANNER_SIGN_IDENTITY, then CSC_NAME   a certificate, by SHA-1 or by (part of) its
//                                             name; "-" signs ad hoc
//   otherwise                                 the first "Developer ID Application"
//                                             certificate in the keychain, else the first
//                                             "Apple Development" one, else ad hoc
//
// What follows from the certificate:
//   Developer ID Application   what an app handed to other people is signed with
//   Apple Development          for this developer's own Macs. It gives the app a lasting
//                              identity (the Keychain and Location Services grants then
//                              survive a rebuild), but other Macs will not open the app
//   ad hoc                     no certificate: a new identity with every build

import { execFileSync } from 'node:child_process'

/** @typedef {{ sign: string, name: string, kind: 'ad-hoc' | 'developer-id' | 'development' | 'other' }} SigningIdentity */

/** @type {SigningIdentity} */
const AD_HOC = { sign: '-', name: 'ad hoc', kind: 'ad-hoc' }

const DEVELOPER_ID = 'Developer ID Application:'
const DEVELOPMENT = 'Apple Development:'

/** What `security find-identity -v -p codesigning` prints, or '' where it cannot be asked. */
export function identityListing() {
  try {
    return execFileSync('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  } catch {
    return ''
  }
}

/** The certificates in a listing that can sign code, in the keychain's order. */
export function parseIdentities(listing) {
  const identities = []
  for (const line of listing.split('\n')) {
    const match = /^\s*\d+\)\s+([0-9A-F]{40})\s+"(.*)"/i.exec(line)
    if (match && !identities.some((identity) => identity.hash === match[1].toUpperCase())) identities.push({ hash: match[1].toUpperCase(), name: match[2] })
  }
  return identities
}

const kindOf = (name) => (name.startsWith(DEVELOPER_ID) ? 'developer-id' : name.startsWith(DEVELOPMENT) ? 'development' : 'other')

/** Of several certificates, the one to use: for distribution before for development, before anything else. */
function preferred(identities) {
  const rank = { 'developer-id': 0, development: 1, other: 2 }
  return [...identities].sort((a, b) => rank[kindOf(a.name)] - rank[kindOf(b.name)])[0]
}

/**
 * The identity to sign with (see the top of this file).
 *
 * A certificate is handed on by its SHA-1, never by its name: a name matches every
 * certificate that contains it, and codesign fails when there are two (a renewed one
 * beside the old, say). A name nothing matches is handed on as it is, so that codesign
 * says what is wrong with it.
 *
 * @param {Record<string, string | undefined>} [env]
 * @param {string} [listing] what `security find-identity` printed; asked for when left out
 * @returns {SigningIdentity}
 */
export function signingIdentity(env = process.env, listing) {
  const asked = (env.AIRSCANNER_SIGN_IDENTITY || env.CSC_NAME || '').trim()
  if (asked === '-') return AD_HOC
  if (asked === '' && env.CSC_IDENTITY_AUTO_DISCOVERY === 'false') return AD_HOC

  const identities = parseIdentities(listing ?? identityListing())
  let found
  if (asked === '') {
    // Only Apple's two kinds are picked without being asked for: a certificate for
    // something else that happens to be able to sign code is not AirScanner's.
    found = preferred(identities.filter((identity) => kindOf(identity.name) !== 'other'))
    if (!found) return AD_HOC
  } else if (/^[0-9a-f]{40}$/i.test(asked)) {
    found = identities.find((identity) => identity.hash === asked.toUpperCase()) ?? { hash: asked.toUpperCase(), name: asked }
  } else {
    found = preferred(identities.filter((identity) => identity.name.includes(asked)))
    if (!found) return { sign: asked, name: asked, kind: 'other' }
  }
  return { sign: found.hash, name: found.name, kind: kindOf(found.name) }
}

/**
 * The arguments for `codesign` that go with an identity. Everything a certificate signs
 * runs under the hardened runtime, which notarization asks for. What is handed to other
 * people also gets a timestamp from Apple; a development build does not, so that it can
 * be made without a network.
 *
 * @param {SigningIdentity} identity
 * @param {{ runtime?: boolean }} [options] runtime: false for what must not run under the hardened runtime
 */
export function codesignArgs(identity, { runtime = true } = {}) {
  const args = ['--force', '--sign', identity.sign]
  if (identity.kind === 'ad-hoc') return args
  if (runtime) args.push('--options', 'runtime')
  args.push(identity.kind === 'development' ? '--timestamp=none' : '--timestamp')
  return args
}

/** For the build logs: which certificate, without the long number. */
export function describeIdentity(identity) {
  return identity.kind === 'ad-hoc' ? 'ad hoc' : identity.name
}
