#!/usr/bin/env node
// Rasterizes resources/icon.svg to resources/icon.png (1024×1024) with macOS's own
// `sips`. The PNG is checked in; run this only after editing the SVG.

import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const resources = join(dirname(fileURLToPath(import.meta.url)), '..', 'resources')
execFileSync('sips', ['-s', 'format', 'png', join(resources, 'icon.svg'), '--out', join(resources, 'icon.png')], { stdio: 'inherit' })
