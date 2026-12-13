// electron-builder hook, run before the app is assembled. `npm run package` has already
// built the native parts; this covers electron-builder being run on its own, so the app
// never picks up a missing or outdated native module or widget. The scripts return at
// once when there is nothing to do. (The helper app is for development runs only and is
// not packaged.)

const { execFileSync } = require('node:child_process')
const { join } = require('node:path')

exports.default = async function beforePack(context) {
  if (context.electronPlatformName !== 'darwin') return

  // electron-builder fetches Electron itself and would look up its checksums online on
  // every run. The electron package already carries them, so once the download is in
  // the cache, packaging works without a network.
  context.packager.config.electronDownload ??= { checksums: require('electron/checksums.json') }
  for (const script of ['build-neighbors.mjs', 'build-wifi.mjs', 'build-widget.mjs']) {
    execFileSync(process.execPath, [join(__dirname, script)], { stdio: 'inherit' })
  }
}
