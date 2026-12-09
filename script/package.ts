/* eslint-disable no-sync */

import * as cp from 'child_process'
import * as path from 'path'
import * as electronInstaller from 'electron-winstaller'
import { getProductName, getCompanyName } from '../app/package-info'
import {
  getDistPath,
  getOSXZipPath,
  getLinuxDebName,
  getLinuxRpmName,
  getWindowsIdentifierName,
  getWindowsStandaloneName,
  getWindowsInstallerName,
  shouldMakeDelta,
  getUpdatesURL,
  isPublishable,
  getBundleSizes,
  getDistRoot,
  getDistArchitecture,
  getExecutableName,
  getIconDirectory,
} from './dist-info'
import { isGitHubActions } from './build-platforms'
import { existsSync, rmSync, writeFileSync } from 'fs'
import { getVersion } from '../app/package-info'
import { computeBundleHashSync } from '../app/src/lib/compute-bundle-hash'
import { rename } from 'fs/promises'
import { join } from 'path'
import { assertNonNullable } from '../app/src/lib/fatal-error'

const distPath = getDistPath()
const productName = getProductName()
const outputDir = getDistRoot()

const assertExistsSync = (path: string) => {
  if (!existsSync(path)) {
    throw new Error(`Expected ${path} to exist`)
  }
}

if (process.platform === 'darwin') {
  packageOSX()
} else if (process.platform === 'win32') {
  packageWindows()
} else if (process.platform === 'linux') {
  packageLinux()
} else {
  console.error(`I don't know how to package for ${process.platform} :(`)
  process.exit(1)
}

console.log('Writing bundle size info…')
writeFileSync(
  path.join(getDistRoot(), 'bundle-size.json'),
  JSON.stringify(getBundleSizes())
)

console.log('Writing bundle hash…')
writeFileSync(
  path.join(getDistRoot(), 'bundle-hash.json'),
  JSON.stringify({
    bundleHash: computeBundleHashSync(path.join(__dirname, '..', 'out')),
  })
)

function packageOSX() {
  const dest = getOSXZipPath()
  rmSync(dest, { recursive: true, force: true })

  console.log('Packaging for macOS…')
  cp.execSync(
    `ditto -ck --keepParent "${distPath}/${productName}.app" "${dest}"`
  )
}

function packageWindows() {
  const iconSource = join(getIconDirectory(), 'icon-logo.ico')

  if (!existsSync(iconSource)) {
    console.error(`expected setup icon not found at location: ${iconSource}`)
    process.exit(1)
  }

  const splashScreenPath = path.resolve(
    __dirname,
    '../app/static/logos/win32-installer-splash.gif'
  )

  if (!existsSync(splashScreenPath)) {
    console.error(
      `expected setup splash screen gif not found at location: ${splashScreenPath}`
    )
    process.exit(1)
  }

  const iconUrl = 'https://desktop.githubusercontent.com/app-icon.ico'

  const nugetPkgName = getWindowsIdentifierName()
  const options: electronInstaller.Options = {
    name: nugetPkgName,
    appDirectory: distPath,
    outputDirectory: outputDir,
    authors: getCompanyName(),
    iconUrl: iconUrl,
    setupIcon: iconSource,
    loadingGif: splashScreenPath,
    exe: `${nugetPkgName}.exe`,
    title: productName,
    setupExe: getWindowsStandaloneName(),
    setupMsi: getWindowsInstallerName(),
  }

  if (shouldMakeDelta()) {
    const url = new URL(getUpdatesURL())
    // Make sure Squirrel.Windows isn't affected by partially or completely
    // disabled releases.
    url.searchParams.set('bypassStaggeredRelease', '1')
    options.remoteReleases = url.toString()
  }

  if (isGitHubActions() && isPublishable()) {
    assertNonNullable(process.env.RUNNER_TEMP, 'Missing RUNNER_TEMP env var')

    const acsPath = join(process.env.RUNNER_TEMP, 'acs')
    const dlibPath = join(acsPath, 'bin', 'x64', 'Azure.CodeSigning.Dlib.dll')

    assertExistsSync(dlibPath)

    const metadataPath = join(acsPath, 'metadata.json')
    const acsMetadata = {
      Endpoint: 'https://wus3.codesigning.azure.net/',
      CodeSigningAccountName: 'GitHubInc',
      CertificateProfileName: 'GitHubInc',
      CorrelationId: `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`,
    }
    writeFileSync(metadataPath, JSON.stringify(acsMetadata))

    options.signWithParams = `/v /fd SHA256 /tr "http://timestamp.acs.microsoft.com" /td SHA256 /dlib "${dlibPath}" /dmdf "${metadataPath}"`
  }

  console.log('Packaging for Windows…')
  electronInstaller
    .createWindowsInstaller(options)
    .then(() => console.log(`Installers created in ${outputDir}`))
    .then(async () => {
      // electron-winstaller (more specifically Squirrel.Windows) doesn't let
      // us control the name of the nuget packages but we want them to include
      // the architecture similar to how the setup exe and msi do so we'll just
      // have to rename them here after the fact.
      const arch = getDistArchitecture()
      const prefix = `${getWindowsIdentifierName()}-${getVersion()}`

      for (const kind of shouldMakeDelta() ? ['full', 'delta'] : ['full']) {
        const from = join(outputDir, `${prefix}-${kind}.nupkg`)
        const to = join(outputDir, `${prefix}-${arch}-${kind}.nupkg`)

        console.log(`Renaming ${from} to ${to}`)
        await rename(from, to)
      }
    })
    .catch(e => {
      console.error(`Error packaging: ${e}`)
      process.exit(1)
    })
}

async function packageLinux() {
  const debArch = getDistArchitecture() === 'arm64' ? 'arm64' : 'amd64'
  const rpmArch = getDistArchitecture() === 'arm64' ? 'aarch64' : 'x86_64'

  const iconSource = path.resolve(
    __dirname,
    '../app/static/linux/icon-logo.png'
  )

  // Shared metadata used by both .deb and .rpm
  const sharedOptions = {
    src: distPath,
    dest: outputDir,
    icon: { '512x512': iconSource },
    bin: getExecutableName(),
    name: 'github-desktop-linux',
    productName,
    genericName: 'Git Client',
    categories: ['Development', 'RevisionControl'],
    mimeType: [
      'x-scheme-handler/x-github-client',
      'x-scheme-handler/x-github-desktop-auth',
      // Builds made with the development OAuth app redirect here
      'x-scheme-handler/x-github-desktop-dev-auth',
    ],
    desktopTemplate: path.resolve(__dirname, 'linux/desktop.ejs'),
    maintainer: 'GitHub Desktop Linux <noreply@github.com>',
    description: productName,
    productDescription:
      'GitHub Desktop - Simple collaboration from your desktop',
    homepage: 'https://desktop.github.com',
  }

  await packageDeb(sharedOptions, debArch)
  await packageRpm(sharedOptions, rpmArch)
}

async function packageDeb(
  sharedOptions: Record<string, unknown>,
  arch: string
) {
  const installer = require('electron-installer-debian')

  const options = {
    ...sharedOptions,
    arch,
    section: 'devel',
    priority: 'optional',
    depends: [
      'git',
      'libgtk-3-0',
      'libnss3',
      'libxss1',
      'libsecret-1-0',
    ],
    rename: (_dest: string) => {
      return path.join(outputDir, getLinuxDebName())
    },
  }

  console.log('Creating .deb package…')
  try {
    await installer(options)
    console.log(`  .deb created in ${outputDir}`)
  } catch (e) {
    console.error(`Error creating .deb package: ${e}`)
    process.exit(1)
  }
}

async function packageRpm(
  sharedOptions: Record<string, unknown>,
  arch: string
) {
  let installer
  try {
    installer = require('electron-installer-redhat')
  } catch (e) {
    console.warn(
      'electron-installer-redhat not found — skipping .rpm packaging.\n' +
        'Install it with: yarn add --dev electron-installer-redhat'
    )
    return
  }

  const options = {
    ...sharedOptions,
    arch,
    license: 'MIT',
    requires: [
      'git',
      'gtk3',
      'nss',
      'libXScrnSaver',
      'libsecret',
    ],
    rename: (_dest: string) => {
      return path.join(outputDir, getLinuxRpmName())
    },
  }

  console.log('Creating .rpm package…')
  try {
    await installer(options)
    console.log(`  .rpm created in ${outputDir}`)
  } catch (e) {
    console.error(`Error creating .rpm package: ${e}`)
    process.exit(1)
  }
}
