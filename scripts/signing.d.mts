// Types for scripts/signing.mjs, for the tests.

export interface SigningIdentity {
  /** What `codesign --sign` is given: "-" or a certificate's SHA-1 (or a name nothing matched). */
  sign: string
  name: string
  kind: 'ad-hoc' | 'developer-id' | 'development' | 'other'
}

export function identityListing(): string
export function parseIdentities(listing: string): { hash: string; name: string }[]
export function signingIdentity(env?: Record<string, string | undefined>, listing?: string): SigningIdentity
export function codesignArgs(identity: SigningIdentity, options?: { runtime?: boolean }): string[]
export function describeIdentity(identity: SigningIdentity): string
