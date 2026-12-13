// electron-builder hook, run after the app is signed. electron-builder signs the app and
// the helper but leaves the widget extension as scripts/build-widget.mjs signed it. The
// two must come from the same signer: an ad-hoc extension inside a Developer ID app is
// rejected by notarization, and macOS ties an extension to its app by the signing team.

const { spawnSync } = require('node:child_process')
const { join } = require('node:path')

/** The signing team; null for an ad-hoc signature; undefined when there is no signature. */
function team(path) {
  // codesign writes its description to stderr.
  const result = spawnSync('codesign', ['-dv', path], { encoding: 'utf8' })
  if (result.status !== 0) return undefined
  const match = /^TeamIdentifier=(.+)$/m.exec(`${result.stdout}\n${result.stderr}`)
  return match && match[1] !== 'not set' ? match[1] : null
}

const name = (value) => value ?? 'no team (ad hoc)'

exports.default = async function afterSign(context) {
  if (context.electronPlatformName !== 'darwin') return
  const app = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
  const appTeam = team(app)
  const widgetTeam = team(join(app, 'Contents', 'PlugIns', 'AirScannerWidget.appex'))
  if (appTeam === undefined || widgetTeam === undefined) return // an unsigned build has nothing to compare
  if (appTeam !== widgetTeam) {
    throw new Error(
      `The app is signed by ${name(appTeam)} but its widget by ${name(widgetTeam)}. Both must be signed with the same certificate. ` +
        'Package with `npm run package` (scripts/package.mjs), which hands electron-builder the certificate the widget was signed with; ' +
        'to choose another, set AIRSCANNER_SIGN_IDENTITY ("-" for ad hoc).',
    )
  }
}
