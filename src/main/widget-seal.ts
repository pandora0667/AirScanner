// Encrypts the widget's snapshot to the public key the widget published.
//
// The widget publishes an X25519 public key (native/widget/WidgetFeed.swift) and keeps
// the private half inside its sandbox, so the snapshot means nothing to whatever only
// reads files: backups, sync tools, anything that scans the caches folder. It is not a
// defence against a program running as the user, which could put a key of its own in
// the widget's place; that needs a signing team (an App Group or keychain access group).
// Each snapshot is sealed with a one-time sender key:
//
//   "ASW1" | sender's public key (32) | nonce (12) | ciphertext | tag (16)
//
// The AES-256-GCM key is HKDF-SHA256 over the X25519 shared secret, salted with both
// public keys. The four magic bytes are authenticated as associated data.
// `SealedSnapshot.open` in WidgetFeed.swift is the other half; a fixed vector pinned in
// tests/widget.test.ts and native/widget/Check.swift keeps the two in step.

import { createCipheriv, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes } from 'node:crypto'

export const KEY_BYTES = 32

const MAGIC = Buffer.from('ASW1')
const INFO = Buffer.from('AirScanner widget feed v1')
// DER wrappers that turn a raw 32-byte X25519 key into the form node:crypto imports.
const SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex')
const PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex')

/** Fixed sender key and nonce, for tests only: sealing must be random in use. */
export interface SealEntropy {
  privateKey: Buffer
  nonce: Buffer
}

/** The raw public key that belongs to a raw X25519 private key. */
export function publicKeyOf(privateKey: Buffer): Buffer {
  const key = createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, privateKey]), format: 'der', type: 'pkcs8' })
  return createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(SPKI_PREFIX.length)
}

/** Seals `plaintext` to the widget's raw public key. Throws if the key is not usable. */
export function seal(plaintext: Buffer, recipient: Buffer, entropy?: SealEntropy): Buffer {
  if (recipient.length !== KEY_BYTES) throw new Error('The widget key must be 32 bytes')
  const recipientKey = createPublicKey({ key: Buffer.concat([SPKI_PREFIX, recipient]), format: 'der', type: 'spki' })
  const senderKey = entropy
    ? createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, entropy.privateKey]), format: 'der', type: 'pkcs8' })
    : generateKeyPairSync('x25519').privateKey
  const sender = createPublicKey(senderKey).export({ format: 'der', type: 'spki' }).subarray(SPKI_PREFIX.length)

  const secret = diffieHellman({ privateKey: senderKey, publicKey: recipientKey })
  const key = Buffer.from(hkdfSync('sha256', secret, Buffer.concat([sender, recipient]), INFO, 32))
  const nonce = entropy?.nonce ?? randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(MAGIC)
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()])
  return Buffer.concat([MAGIC, sender, nonce, body, cipher.getAuthTag()])
}
