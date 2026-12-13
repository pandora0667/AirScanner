#!/usr/bin/env node
// Compacts the IEEE OUI registry (from the `oui-data` package) into resources/oui.json:
// a flat { "AABBCC": "Vendor" } map holding only the organization name.

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const output = join(root, 'resources', 'oui.json')
const source = createRequire(import.meta.url).resolve('oui-data')

if (!process.argv.includes('--force') && existsSync(output) && statSync(output).mtimeMs > statSync(source).mtimeMs) {
  console.log('[oui] up to date')
  process.exit(0)
}

// Corporate suffixes carry no information in a narrow table column.
const suffix = /[,.\s]+(inc|incorporated|corp|corporation|co|company|ltd|limited|llc|gmbh|ag|sa|s\.a|bv|b\.v|ab|oy|plc|pte|pty|kg|srl|s\.r\.l|spa|s\.p\.a|a\/s|as|nv|kk|k\.k)\.?$/i

function clean(name) {
  let result = name.trim().replace(/\s+/g, ' ')
  for (let i = 0; i < 3; i++) result = result.replace(suffix, '').trim()
  return result.replace(/[,.\s]+$/, '')
}

const registry = JSON.parse(readFileSync(source, 'utf8'))
const compact = {}
for (const [prefix, entry] of Object.entries(registry)) {
  const name = clean(String(entry).split('\n')[0])
  if (name && name.toLowerCase() !== 'private') compact[prefix.toUpperCase()] = name
}

mkdirSync(dirname(output), { recursive: true })
writeFileSync(output, JSON.stringify(compact))
console.log(`[oui] wrote ${Object.keys(compact).length} vendors to ${output}`)
