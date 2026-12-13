// How the app loads its neighbour-table module: once, from its resources, and without
// ever letting a missing, broken or misbehaving module reach the scan as anything but
// an empty table.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const location = vi.hoisted(() => ({ root: '' }))

vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => location.root } }))

const ENTRY = { ip: '192.168.10.1', mac: '00:11:22:0f:f9:70', interface: 'en1' }

/** Stands in for the native module: what loading it does, and what it exports. */
function module(exports: object | (() => never)) {
  return vi.spyOn(process, 'dlopen').mockImplementation((target: object) => {
    if (typeof exports === 'function') exports()
    Object.assign((target as { exports: object }).exports, exports)
  })
}

async function readNeighbors() {
  return (await import('../src/main/neighbors')).readNeighbors()
}

beforeEach(() => {
  vi.resetModules()
  location.root = mkdtempSync(join(tmpdir(), 'airscanner-neighbors-test-'))
  mkdirSync(join(location.root, 'resources', 'native'), { recursive: true })
  writeFileSync(join(location.root, 'resources', 'native', 'neighbors.node'), 'stand-in')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(location.root, { recursive: true, force: true })
})

describe('neighbour-table module', () => {
  it('is loaded once from the app\'s resources and asked on every read', async () => {
    const neighbors = vi.fn(() => [ENTRY])
    const dlopen = module({ neighbors })
    expect(await readNeighbors()).toEqual([ENTRY])
    expect(await readNeighbors()).toEqual([ENTRY])
    expect(dlopen).toHaveBeenCalledTimes(1)
    expect(dlopen.mock.calls[0][1]).toBe(join(location.root, 'resources', 'native', 'neighbors.node'))
    expect(neighbors).toHaveBeenCalledTimes(2)
    expect(console.warn).not.toHaveBeenCalled()
  })

  it('passes on only well-formed entries', async () => {
    module({ neighbors: () => [ENTRY, null, { ip: '192.168.10.2' }, { ...ENTRY, mac: 7 }] })
    expect(await readNeighbors()).toEqual([ENTRY])
  })

  it.each([
    ['throws', { neighbors: () => { throw new Error('boom') } }],
    ['returns something that is not a list', { neighbors: () => 'nothing' }],
    ['exports no such function', {}],
  ])('is an empty table when the module %s', async (_name, exports) => {
    module(exports)
    expect(await readNeighbors()).toEqual([])
  })

  it('is an empty table, with the reason logged once, when the module cannot be loaded', async () => {
    const dlopen = module(() => {
      throw new Error('incompatible architecture')
    })
    expect(await readNeighbors()).toEqual([])
    expect(await readNeighbors()).toEqual([])
    expect(dlopen).toHaveBeenCalledTimes(1)
    expect(console.warn).toHaveBeenCalledTimes(1)
    expect(String(vi.mocked(console.warn).mock.calls[0])).toContain('neighbors.node')
  })

  it('is an empty table, with the reason logged once, when the module was never built', async () => {
    rmSync(join(location.root, 'resources', 'native', 'neighbors.node'))
    const dlopen = module({ neighbors: () => [ENTRY] })
    expect(await readNeighbors()).toEqual([])
    expect(await readNeighbors()).toEqual([])
    expect(dlopen).not.toHaveBeenCalled()
    expect(console.warn).toHaveBeenCalledTimes(1)
  })
})
