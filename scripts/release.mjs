#!/usr/bin/env node
// Starts a release: raises the version, tags it and pushes. The rest happens on GitHub
// (.github/workflows/release.yml): build, signing, notarization, the GitHub release and
// the Homebrew cask.
//
//   npm run release -- patch     1.0.0 → 1.0.1   (also: minor, major, or a version like 1.2.0)

import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
const fail = (message) => {
  console.error(`[release] ${message}`)
  process.exit(1)
}

const step = process.argv[2]
if (!step || !/^(patch|minor|major|\d+\.\d+\.\d+)$/.test(step)) fail('say what to release: npm run release -- patch (or minor, major, or a version like 1.2.0)')

// A release is what is on GitHub's main branch, so that is what must be here.
if (git('status', '--porcelain') !== '') fail('there are uncommitted changes; commit or stash them first')
if (git('rev-parse', '--abbrev-ref', 'HEAD') !== 'main') fail('releases are made from the main branch')
git('fetch', '--quiet', 'origin', 'main')
if (git('rev-parse', 'HEAD') !== git('rev-parse', 'origin/main')) fail('main differs from origin/main; pull or push first')

// npm writes the version into package.json and package-lock.json, commits and tags it.
execFileSync('npm', ['version', step, '--message', 'AirScanner %s'], { cwd: root, stdio: 'inherit' })
const tag = git('describe', '--tags', '--abbrev=0')
execFileSync('git', ['push', 'origin', 'main', tag], { cwd: root, stdio: 'inherit' })

const remote = git('remote', 'get-url', 'origin').replace(/\.git$/, '').replace(/^git@github\.com:/, 'https://github.com/')
console.log(`[release] ${tag} is on its way. Progress: ${remote}/actions`)
