/* eslint-disable no-sync */

import * as path from 'path'
import type * as electronInstaller from 'electron-winstaller'
import type { ForgeMakeResult } from '@electron-forge/shared-types'
import { getProductName, getCompanyName } from '../app/package-info'
import {
  getOSXZipName,
  getWindowsIdentifierName,
  getWindowsStandaloneName,
  getWindowsInstallerName,
  shouldMakeDelta,
  getUpdatesURL,
  isPublishable,
  getBundleSizes,
  getDistRoot,
  getIconDirectory,
} from './dist-info'
import { isGitHubActions } from './build-platforms'
import { existsSync, writeFileSync } from 'fs'
import { computeBundleHashSync } from '../app/src/lib/compute-bundle-hash'
import { copyFile, readFile, writeFile } from 'fs/promises'
import { basename, join } from 'path'
import { assertNonNullable } from '../app/src/lib/fatal-error'

const productName = getProductName()
const outputDir = getDistRoot()

const assertExistsSync = (path: string) => {
  if (!existsSync(path)) {
    throw new Error(`Expected ${path} to exist`)
  }
}

/** Preserve Squirrel identity, delta updates, MSI/EXE names and Azure signing. */
export function getWindowsInstallerOptions(): Omit<
  electronInstaller.Options,
  'appDirectory' | 'outputDirectory'
> {
  const iconSource = join(getIconDirectory(), 'icon-logo.ico')

  if (!existsSync(iconSource)) {
    console.error(`expected setup icon not found at location: ${iconSource}`)
    throw new Error(`Missing installer icon: ${iconSource}`)
  }

  const splashScreenPath = path.resolve(
    __dirname,
    '../app/static/logos/win32-installer-splash.gif'
  )

  if (!existsSync(splashScreenPath)) {
    console.error(
      `expected setup splash screen gif not found at location: ${splashScreenPath}`
    )
    throw new Error(`Missing installer splash screen: ${splashScreenPath}`)
  }

  const iconUrl = 'https://desktop.githubusercontent.com/app-icon.ico'

  const nugetPkgName = getWindowsIdentifierName()
  const options: Omit<
    electronInstaller.Options,
    'appDirectory' | 'outputDirectory'
  > = {
    name: nugetPkgName,
    authors: getCompanyName(),
    iconUrl: iconUrl,
    setupIcon: iconSource,
    loadingGif: splashScreenPath,
    exe: `${nugetPkgName}.exe`,
    title: productName,
    setupExe: getWindowsStandaloneName(),
    setupMsi: getWindowsInstallerName(),
    noMsi: process.env.DESKTOP_SKIP_MSI === '1',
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

  return options
}

/** Copy Forge artifacts to the paths consumed by Desktop's release service. */
export async function collectArtifacts(
  results: ForgeMakeResult[],
  outputDir: string
) {
  for (const result of results) {
    const names = new Map<string, string>()
    for (const artifact of result.artifacts) {
      const name = basename(artifact)
      const destinationName =
        result.platform === 'darwin' && name.endsWith('.zip')
          ? getOSXZipName()
          : name.replace(/-(full|delta)\.nupkg$/, `-${result.arch}-$1.nupkg`)
      const destination = join(outputDir, destinationName)
      await copyFile(artifact, destination)
      names.set(name, destinationName)
    }

    if (result.platform === 'win32') {
      const releases = join(outputDir, 'RELEASES')
      const contents = await readFile(releases, 'utf8')
      await writeFile(
        releases,
        contents.replace(/\S+\.nupkg/g, name => names.get(name) ?? name)
      )
    }
    result.artifacts = result.artifacts.map(artifact =>
      join(outputDir, names.get(basename(artifact)) ?? basename(artifact))
    )
  }
  return results
}

/** Record release-service metadata only after every maker succeeds. */
export async function finishMaking(results: ForgeMakeResult[]) {
  await collectArtifacts(results, outputDir)
  await writeFile(
    join(outputDir, 'bundle-size.json'),
    JSON.stringify(getBundleSizes())
  )
  await writeFile(
    join(outputDir, 'bundle-hash.json'),
    JSON.stringify({
      bundleHash: computeBundleHashSync(path.join(__dirname, '..', 'out')),
    })
  )
  return results
}
