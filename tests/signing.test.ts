// Which certificate the build signs with (scripts/signing.mjs): the choice among what is
// in the keychain, what the environment can ask for, and the codesign arguments that go
// with it. The keychain's listing is made up; the certificates do not exist.

import { describe, expect, it } from 'vitest'
import { codesignArgs, describeIdentity, parseIdentities, signingIdentity } from '../scripts/signing.mjs'

const DEV = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA1'
const DEV_OLD = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA2'
const DIST = 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB1'
const OTHER = 'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC1'

/** What `security find-identity -v -p codesigning` prints for these certificates. */
function listing(...identities: [hash: string, name: string][]): string {
  const lines = identities.map(([hash, name], index) => `  ${index + 1}) ${hash} "${name}"`)
  return [...lines, `     ${identities.length} valid identities found`, ''].join('\n')
}

const development: [string, string] = [DEV, 'Apple Development: Test Person (ABCDE12345)']
const developmentOld: [string, string] = [DEV_OLD, 'Apple Development: Test Person (ABCDE12345)']
const distribution: [string, string] = [DIST, 'Developer ID Application: Test Person (TEAM123456)']
const other: [string, string] = [OTHER, 'Some Company Code Signing']

describe('the certificate the build signs with', () => {
  it('is none, ad hoc, where the keychain has none', () => {
    expect(signingIdentity({}, listing())).toEqual({ sign: '-', name: 'ad hoc', kind: 'ad-hoc' })
    // Nor where the keychain could not be asked at all.
    expect(signingIdentity({}, '')).toMatchObject({ kind: 'ad-hoc' })
    expect(signingIdentity({}, 'security: something went wrong')).toMatchObject({ kind: 'ad-hoc' })
  })

  it('is the development certificate when that is all there is', () => {
    expect(signingIdentity({}, listing(development))).toEqual({ sign: DEV, name: 'Apple Development: Test Person (ABCDE12345)', kind: 'development' })
  })

  it('is the one for distribution when there are both, wherever it stands in the keychain', () => {
    expect(signingIdentity({}, listing(development, distribution))).toMatchObject({ sign: DIST, kind: 'developer-id' })
    expect(signingIdentity({}, listing(distribution, development))).toMatchObject({ sign: DIST, kind: 'developer-id' })
  })

  it('is not, by itself, a certificate that is neither of Apple\'s two kinds', () => {
    expect(signingIdentity({}, listing(other))).toMatchObject({ kind: 'ad-hoc' })
    expect(signingIdentity({}, listing(other, development))).toMatchObject({ sign: DEV })
  })

  it('is the first of two with the same name, by its SHA-1, so that codesign is not left to choose', () => {
    const found = signingIdentity({}, listing(development, developmentOld))
    expect(found.sign).toBe(DEV)
    expect(found.sign).not.toBe(found.name)
  })
})

describe('what the environment asks for', () => {
  const all = listing(development, distribution, other)

  it('ad hoc, whatever is in the keychain', () => {
    expect(signingIdentity({ AIRSCANNER_SIGN_IDENTITY: '-' }, all)).toMatchObject({ sign: '-', kind: 'ad-hoc' })
    expect(signingIdentity({ CSC_NAME: '-' }, all)).toMatchObject({ kind: 'ad-hoc' })
    expect(signingIdentity({ CSC_IDENTITY_AUTO_DISCOVERY: 'false' }, all)).toMatchObject({ kind: 'ad-hoc' })
  })

  it('a certificate by its SHA-1, in either case', () => {
    expect(signingIdentity({ AIRSCANNER_SIGN_IDENTITY: DEV }, all)).toMatchObject({ sign: DEV, kind: 'development' })
    expect(signingIdentity({ AIRSCANNER_SIGN_IDENTITY: OTHER.toLowerCase() }, all)).toEqual({ sign: OTHER, name: 'Some Company Code Signing', kind: 'other' })
  })

  it('a certificate by part of its name, and then the one for distribution before the others', () => {
    expect(signingIdentity({ AIRSCANNER_SIGN_IDENTITY: 'Test Person' }, all)).toMatchObject({ sign: DIST, kind: 'developer-id' })
    expect(signingIdentity({ AIRSCANNER_SIGN_IDENTITY: 'Apple Development' }, all)).toMatchObject({ sign: DEV })
    expect(signingIdentity({ CSC_NAME: 'Some Company' }, all)).toMatchObject({ sign: OTHER, kind: 'other' })
  })

  it('AirScanner\'s own variable before electron-builder\'s', () => {
    expect(signingIdentity({ AIRSCANNER_SIGN_IDENTITY: DEV, CSC_NAME: 'Some Company' }, all)).toMatchObject({ sign: DEV })
    // And a name, even with discovery switched off: that only stops the looking around.
    expect(signingIdentity({ CSC_NAME: 'Some Company', CSC_IDENTITY_AUTO_DISCOVERY: 'false' }, all)).toMatchObject({ sign: OTHER })
  })

  it('a name or number that nothing matches is handed on, for codesign to refuse', () => {
    expect(signingIdentity({ AIRSCANNER_SIGN_IDENTITY: 'Nobody' }, all)).toEqual({ sign: 'Nobody', name: 'Nobody', kind: 'other' })
    const absent = 'DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD1'
    expect(signingIdentity({ AIRSCANNER_SIGN_IDENTITY: absent }, all)).toMatchObject({ sign: absent, kind: 'other' })
    // Never quietly ad hoc: that would ship an app signed by nobody.
    expect(signingIdentity({ AIRSCANNER_SIGN_IDENTITY: 'Nobody' }, listing())).not.toMatchObject({ kind: 'ad-hoc' })
  })

  it('nothing, when it is only blank', () => {
    expect(signingIdentity({ AIRSCANNER_SIGN_IDENTITY: '  ', CSC_NAME: '' }, listing(development))).toMatchObject({ sign: DEV })
  })
})

describe('the keychain\'s listing', () => {
  it('is read a certificate a line, once each', () => {
    const text = `${listing(development, distribution)}\n${listing(development)}`
    expect(parseIdentities(text)).toEqual([
      { hash: DEV, name: development[1] },
      { hash: DIST, name: distribution[1] },
    ])
    expect(parseIdentities('     0 valid identities found\n')).toEqual([])
  })

  it('keeps a name with quotes or brackets in it whole', () => {
    expect(parseIdentities(`  1) ${DEV} "Apple Development: O"Brien (Team) (X1)"\n`)).toEqual([{ hash: DEV, name: 'Apple Development: O"Brien (Team) (X1)' }])
  })
})

describe('the arguments for codesign', () => {
  const adHoc = signingIdentity({}, listing())
  const dev = signingIdentity({}, listing(development))
  const dist = signingIdentity({}, listing(distribution))

  it('ad hoc: just that', () => {
    expect(codesignArgs(adHoc)).toEqual(['--force', '--sign', '-'])
    expect(codesignArgs(adHoc, { runtime: false })).toEqual(['--force', '--sign', '-'])
  })

  it('for distribution: the hardened runtime and Apple\'s timestamp, as notarization asks', () => {
    expect(codesignArgs(dist)).toEqual(['--force', '--sign', DIST, '--options', 'runtime', '--timestamp'])
  })

  it('for development: the hardened runtime, and no timestamp to fetch', () => {
    expect(codesignArgs(dev)).toEqual(['--force', '--sign', DEV, '--options', 'runtime', '--timestamp=none'])
  })

  it('without the hardened runtime where a part must not run under it', () => {
    expect(codesignArgs(dev, { runtime: false })).toEqual(['--force', '--sign', DEV, '--timestamp=none'])
    expect(codesignArgs(dist, { runtime: false })).toEqual(['--force', '--sign', DIST, '--timestamp'])
  })

  it('names the certificate in the logs by its name', () => {
    expect(describeIdentity(adHoc)).toBe('ad hoc')
    expect(describeIdentity(dev)).toBe('Apple Development: Test Person (ABCDE12345)')
  })
})
