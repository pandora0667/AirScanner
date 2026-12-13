// electron-builder hook, run on the packaged app before it is signed.

const { execFileSync, spawnSync } = require('node:child_process')
const { existsSync, rmSync } = require('node:fs')
const { join } = require('node:path')

function output(command, args) {
  // codesign reports on stderr.
  return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

/**
 * Whether electron-builder is about to sign the app with a certificate, decided the way
 * it decides itself: not when signing is switched off or skipped for a pull request,
 * by name when one is given (in the configuration, then CSC_NAME), and otherwise by
 * what it would discover (a certificate file, or a Developer ID in the keychain).
 */
function signsWithCertificate(configured, packager) {
  if (configured === null) return false
  const pullRequest = ['TRAVIS_PULL_REQUEST', 'CIRCLE_PULL_REQUEST', 'BITRISE_PULL_REQUEST', 'APPVEYOR_PULL_REQUEST_NUMBER', 'GITHUB_BASE_REF'].some(
    (key) => process.env[key] && process.env[key] !== 'false',
  )
  if (pullRequest && !['true', '1', ''].includes(process.env.CSC_FOR_PULL_REQUEST?.trim())) return false
  const name = ((typeof configured === 'string' && configured) || process.env.CSC_NAME || '').trim()
  if (name !== '') return name !== '-'
  if (process.env.CSC_IDENTITY_AUTO_DISCOVERY === 'false') return false
  // A certificate file, from the configuration or CSC_LINK.
  if (typeof packager.getCscLink === 'function' ? packager.getCscLink() : process.env.CSC_LINK) return true
  // Otherwise a Developer ID in the keychain it searches.
  const keychain = process.env.CSC_KEYCHAIN ? [process.env.CSC_KEYCHAIN] : []
  const listing = spawnSync('security', ['find-identity', '-v', '-p', 'codesigning', ...keychain], { encoding: 'utf8' })
  return /"Developer ID Application:/.test(listing.stdout ?? '')
}

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return
  const app = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)

  // Electron's demo app, in case the packaged Electron still carries it.
  rmSync(join(app, 'Contents', 'Resources', 'default_app.asar'), { force: true })

  // A module built for this Mac only cannot be loaded by an app packaged for the other
  // architecture: the app would start and then show no networks, or no devices.
  const archs = (file) => output('lipo', ['-archs', file]).trim().split(/\s+/)
  const executable = join(app, 'Contents', 'MacOS', context.packager.appInfo.productFilename)
  for (const [file, what, script] of [
    ['neighbors.node', 'neighbour-table', 'build:native'],
    ['wifi.node', 'Wi-Fi', 'build:wifi'],
  ]) {
    const module = join(app, 'Contents', 'Resources', 'native', file)
    if (!existsSync(module)) {
      throw new Error(`The ${what} module is missing from the app. Run \`npm run ${script}\` (or \`npm run package\`).`)
    }
    const missing = archs(executable).filter((arch) => !archs(module).includes(arch))
    if (missing.length > 0) {
      throw new Error(`The ${what} module was not built for ${missing.join(', ')}. Run \`npm run ${script} -- --force\` and check its output.`)
    }
  }
  // The helper app is how a development run reads Wi-Fi. In the packaged app it would be
  // a second program able to hold the Location permission, which nothing starts.
  if (existsSync(join(app, 'Contents', 'Resources', 'helper'))) {
    throw new Error('The development helper app was packaged. Remove resources/helper from build.extraResources in package.json.')
  }

  // electron-builder only warns when the widget is missing and never looks inside it,
  // so an app without a working widget would otherwise ship without anyone noticing.
  const widget = join(app, 'Contents', 'PlugIns', 'AirScannerWidget.appex')
  if (!existsSync(widget)) {
    throw new Error('The widget extension is missing from the app. Run `npm run build:widget` (or `npm run package`).')
  }
  try {
    output('codesign', ['--verify', '--strict', widget])
  } catch (error) {
    throw new Error(`The widget extension is not properly signed. Run \`npm run build:widget -- --force\`.\n${error.stderr ?? error.message}`)
  }
  const entitlements = output('codesign', ['-d', '--entitlements', '-', '--xml', widget])
  if (!entitlements.includes('com.apple.security.app-sandbox')) {
    throw new Error('The widget extension is not sandboxed, so macOS will not load it. Run `npm run build:widget -- --force`.')
  }

  // The app is about to be signed with a real certificate; the widget must be too. Said
  // here, before signing, because notarization would only reject it after the upload.
  // A certificate without a team (a self-signed one) is still a certificate, so the
  // signature itself is asked, not its team.
  const description = spawnSync('codesign', ['-dv', widget], { encoding: 'utf8' })
  const adHoc = /^Signature=adhoc$/m.test(`${description.stdout}\n${description.stderr}`)
  if (adHoc && signsWithCertificate(context.packager.platformSpecificBuildOptions.identity, context.packager)) {
    throw new Error(
      'The app is set up to be signed with a certificate but the widget extension is signed ad hoc. ' +
        'Package with `npm run package` (scripts/package.mjs), or name the certificate in AIRSCANNER_SIGN_IDENTITY or CSC_NAME, keep it in the keychain, and run it again.',
    )
  }
}
