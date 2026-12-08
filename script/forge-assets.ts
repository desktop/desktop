/* eslint-disable no-sync */
/// <reference path="./globals.d.ts" />

import * as cp from 'child_process'
import frontMatter from 'front-matter'
import * as path from 'path'
import { getPrintenvzPath } from 'printenvz'
import { getProxyCommandPath } from 'process-proxy'
import type { ForgeConfig } from '@electron-forge/shared-types'

interface IChooseALicense {
  readonly title: string
  readonly nickname?: string
  readonly featured?: boolean
  readonly hidden?: boolean
}

export interface ILicense {
  readonly name: string
  readonly featured: boolean
  readonly body: string
  readonly hidden: boolean
}

interface IOSXNotarizeOptions {
  readonly appleApiKey: string
  readonly appleApiKeyId: string
  readonly appleApiIssuer: string
}

import {
  getBundleID,
  getCompanyName,
  getProductName,
} from '../app/package-info'

import { isGitHubActions } from './build-platforms'
import {
  getChannel,
  getDistArchitecture,
  getExecutableName,
  getIconDirectory,
  isPublishable,
} from './dist-info'

import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs'
import { updateLicenseDump } from './licenses/update-license-dump'
import { verifyInjectedSassVariables } from './validate-sass/validate-all'
import { join } from 'path'
import assert from 'assert'
import { copyCopilotDependency } from './copilot'

const isPublishableBuild = isPublishable()
const isDevelopmentBuild = getChannel() === 'development'

const projectRoot = path.join(__dirname, '..')
const entitlementsSuffix = isDevelopmentBuild ? '-dev' : ''
const entitlementsPath = `${projectRoot}/script/entitlements${entitlementsSuffix}.plist`
const extendInfoPath = `${projectRoot}/script/info.plist`
const outRoot = path.join(projectRoot, 'out')

/** Assemble Desktop's non-JavaScript runtime resources for Forge. */
export async function prepareApplication() {
  copyDependencies()
  copyEmoji()
  copyStaticResources()
  generateLicenseMetadata(outRoot)
  await allowFailureInDevelopment(
    'Error verifying the Sass variables in the rendered app.',
    () => verifyInjectedSassVariables(outRoot)
  )
  await allowFailureInDevelopment('Error updating the license dump.', () =>
    updateLicenseDump(projectRoot, outRoot)
  )
}

async function allowFailureInDevelopment(
  message: string,
  action: () => Promise<void>
) {
  try {
    await action()
  } catch (error) {
    console.error(`${message} This is fatal for a published build.`)
    if (!isDevelopmentBuild) {
      throw error
    }
    console.error(error)
  }
}

/** Set up release signing only when packaging a macOS application. */
export async function prepareSigning() {
  if (
    isGitHubActions() &&
    process.platform === 'darwin' &&
    isPublishableBuild
  ) {
    if (getNotarizationOptions() === undefined) {
      throw new Error(
        'Unable to retrieve appleApiKey, appleApiKeyId, and/or appleApiIssuer to notarize macOS build'
      )
    }
    cp.execFileSync(path.join(__dirname, 'setup-macos-keychain'), {
      stdio: 'inherit',
    })
  }
}

/** Preserve Desktop's platform identity, resources, signing and notarization. */
export function getPackagerConfig(): NonNullable<
  ForgeConfig['packagerConfig']
> {
  // get notarization deets, unless we're not going to publish this
  const osxNotarize = isPublishableBuild ? getNotarizationOptions() : undefined

  const iconPath = getIconDirectory()
  const assetsCarPath = join(iconPath, 'Assets.car')
  assert(
    existsSync(assetsCarPath),
    `Unable to find Assets.car at ${assetsCarPath}`
  )

  return {
    name: getExecutableName(),
    asar: false, // TODO: Probably wanna enable this down the road.
    // Packager probes for a sibling .icon file and requires macOS 26 to compile
    // it. Use a distinct basename so older build hosts use the prebuilt ICNS.
    icon: join(
      iconPath,
      process.platform === 'darwin' ? 'icon-logo-legacy.icns' : 'icon-logo'
    ),
    extraResource: [assetsCarPath],
    overwrite: true,
    tmpdir: false,
    derefSymlinks: true,
    prune: false, // Runtime dependencies have already been bundled.
    ignore: [
      new RegExp('/node_modules/electron($|/)'),
      new RegExp('/node_modules/@electron/packager($|/)'),
      new RegExp('/\\.git($|/)'),
      new RegExp('/node_modules/\\.bin($|/)'),
      /^\/bundle-meta\.json$/,
    ],
    appCopyright: `Copyright © ${new Date().getFullYear()} GitHub, Inc.`,

    // macOS
    appBundleId: getBundleID(),
    appCategoryType: 'public.app-category.developer-tools',
    darwinDarkModeSupport: true,
    osxSign: {
      optionsForFile: (path: string) => ({
        hardenedRuntime: true,
        entitlements: entitlementsPath,
      }),
      type: isPublishableBuild ? 'distribution' : 'development',
      // For development, we will use '-' as the identifier so that codesign
      // will sign the app to run locally. We need to disable 'identity-validation'
      // or otherwise it will replace '-' with one of the regular codesigning
      // identities in our system.
      identity: isDevelopmentBuild ? '-' : undefined,
      identityValidation: !isDevelopmentBuild,
    },
    osxNotarize,
    protocols: [
      {
        name: getBundleID(),
        schemes: [
          !isDevelopmentBuild
            ? 'x-github-desktop-auth'
            : 'x-github-desktop-dev-auth',
          'x-github-client',
          'github-mac',
        ],
      },
    ],
    extendInfo: extendInfoPath,

    // Windows
    win32metadata: {
      CompanyName: getCompanyName(),
      FileDescription: '',
      OriginalFilename: '',
      ProductName: getProductName(),
      InternalName: getProductName(),
    },
  }
}

function removeAndCopy(source: string, destination: string) {
  rmSync(destination, { recursive: true, force: true })
  cpSync(source, destination, { recursive: true, verbatimSymlinks: true })
}

function copyEmoji() {
  const emojiImages = path.join(projectRoot, 'gemoji', 'images', 'emoji')
  const emojiImagesDestination = path.join(outRoot, 'emoji')
  removeAndCopy(emojiImages, emojiImagesDestination)

  // Remove unicode-based emoji images (use the unicode emojis instead)
  const emojiImagesUnicode = path.join(emojiImagesDestination, 'unicode')
  rmSync(emojiImagesUnicode, { recursive: true, force: true })

  const emojiJSON = path.join(projectRoot, 'gemoji', 'db', 'emoji.json')
  const emojiJSONDestination = path.join(outRoot, 'emoji.json')
  removeAndCopy(emojiJSON, emojiJSONDestination)
}

function copyStaticResources() {
  const dirName = process.platform
  const platformSpecific = path.join(projectRoot, 'app', 'static', dirName)
  const common = path.join(projectRoot, 'app', 'static', 'common')
  const destination = path.join(outRoot, 'static')
  rmSync(destination, { recursive: true, force: true })
  if (existsSync(platformSpecific)) {
    cpSync(platformSpecific, destination, {
      recursive: true,
      verbatimSymlinks: true,
    })
  }
  cpSync(common, destination, {
    recursive: true,
    force: false,
    verbatimSymlinks: true,
  })
}

function copyDependencies() {
  console.log('  Copying desktop-askpass-trampoline…')
  const trampolineSource = path.resolve(
    projectRoot,
    'app/node_modules/desktop-trampoline/build/Release'
  )
  const desktopTrampolineDir = path.resolve(outRoot, 'desktop-trampoline')
  const desktopAskpassTrampolineFile =
    process.platform === 'win32'
      ? 'desktop-askpass-trampoline.exe'
      : 'desktop-askpass-trampoline'

  rmSync(desktopTrampolineDir, { recursive: true, force: true })
  mkdirSync(desktopTrampolineDir, { recursive: true })
  cpSync(
    path.resolve(trampolineSource, desktopAskpassTrampolineFile),
    path.resolve(desktopTrampolineDir, desktopAskpassTrampolineFile),
    { recursive: true, verbatimSymlinks: true }
  )

  console.log('  Copying copilot…')
  copyCopilotDependency(
    path.join(projectRoot, 'app', 'node_modules'),
    path.join(outRoot, 'copilot'),
    process.platform,
    getDistArchitecture()
  )

  // Dev builds for macOS require a SSH wrapper to use SSH_ASKPASS
  if (process.platform === 'darwin' && isDevelopmentBuild) {
    console.log('  Copying ssh-wrapper')
    const sshWrapperFile = 'ssh-wrapper'
    cpSync(
      path.resolve(
        projectRoot,
        'app/node_modules/desktop-trampoline/build/Release',
        sshWrapperFile
      ),
      path.resolve(desktopTrampolineDir, sshWrapperFile),
      { recursive: true, verbatimSymlinks: true }
    )
  }

  console.log('  Copying git environment…')
  const gitDir = path.resolve(outRoot, 'git')
  rmSync(gitDir, { recursive: true, force: true })
  mkdirSync(gitDir, { recursive: true })
  cpSync(path.resolve(projectRoot, 'app/node_modules/dugite/git'), gitDir, {
    recursive: true,
    verbatimSymlinks: true,
  })

  console.log('  Copying desktop credential helper…')
  const mingw = getDistArchitecture() === 'x64' ? 'ucrt64' : 'clangarm64'
  const gitCoreDir =
    process.platform === 'win32'
      ? path.resolve(outRoot, 'git', mingw, 'libexec', 'git-core')
      : path.resolve(outRoot, 'git', 'libexec', 'git-core')

  const desktopCredentialHelperTrampolineFile =
    process.platform === 'win32'
      ? 'desktop-credential-helper-trampoline.exe'
      : 'desktop-credential-helper-trampoline'

  const desktopCredentialHelperFile = `git-credential-desktop${
    process.platform === 'win32' ? '.exe' : ''
  }`

  cpSync(
    path.resolve(trampolineSource, desktopCredentialHelperTrampolineFile),
    path.resolve(gitCoreDir, desktopCredentialHelperFile),
    { recursive: true, verbatimSymlinks: true }
  )

  if (process.platform === 'darwin') {
    console.log('  Copying app-path binary…')
    const appPathMain = path.resolve(outRoot, 'main')
    rmSync(appPathMain, { recursive: true, force: true })
    cpSync(
      path.resolve(projectRoot, 'app/node_modules/app-path/main'),
      appPathMain,
      { recursive: true, verbatimSymlinks: true }
    )
  }

  console.log('  Copying process-proxy binary')
  cpSync(
    getProxyCommandPath(process.platform, getDistArchitecture()),
    path.resolve(
      outRoot,
      process.platform === 'win32' ? 'process-proxy.exe' : 'process-proxy'
    ),
    { recursive: true, verbatimSymlinks: true }
  )

  console.log('  Copying printenvz binary')
  cpSync(
    getPrintenvzPath(),
    path.resolve(
      outRoot,
      process.platform === 'win32' ? 'printenvz.exe' : 'printenvz'
    ),
    { recursive: true, verbatimSymlinks: true }
  )
}

function generateLicenseMetadata(outRoot: string) {
  const chooseALicense = path.join(outRoot, 'static', 'choosealicense.com')
  const licensesDir = path.join(chooseALicense, '_licenses')

  const files = readdirSync(licensesDir)

  const licenses = new Array<ILicense>()
  for (const file of files) {
    const fullPath = path.join(licensesDir, file)
    const contents = readFileSync(fullPath, 'utf8')
    const result = frontMatter<IChooseALicense>(contents)

    const licenseText = result.body.trim()
    // ensure that any license file created in the app does not trigger the
    // "no newline at end of file" warning when viewing diffs
    const licenseTextWithNewLine = `${licenseText}\n`

    const license: ILicense = {
      name: result.attributes.nickname || result.attributes.title,
      featured: result.attributes.featured || false,
      hidden:
        result.attributes.hidden === undefined || result.attributes.hidden,
      body: licenseTextWithNewLine,
    }

    if (!license.hidden) {
      licenses.push(license)
    }
  }

  const licensePayload = path.join(outRoot, 'static', 'available-licenses.json')
  const text = JSON.stringify(licenses)
  writeFileSync(licensePayload, text, 'utf8')

  // embed the license alongside the generated license payload
  const chooseALicenseLicense = path.join(chooseALicense, 'LICENSE.md')
  const licenseDestination = path.join(
    outRoot,
    'static',
    'LICENSE.choosealicense.md'
  )

  const licenseText = readFileSync(chooseALicenseLicense, 'utf8')
  const licenseWithHeader = `GitHub Desktop uses licensing information provided by choosealicense.com.

The bundle in available-licenses.json has been generated from a source list provided at https://github.com/github/choosealicense.com, which is made available under the below license:

------------

${licenseText}`

  writeFileSync(licenseDestination, licenseWithHeader, 'utf8')

  // sweep up the choosealicense directory as the important bits have been bundled in the app
  rmSync(chooseALicense, { recursive: true, force: true })
}

function getNotarizationOptions(): IOSXNotarizeOptions | undefined {
  const {
    APPLE_API_KEY_PATH: appleApiKey,
    APPLE_API_KEY_ID: appleApiKeyId,
    APPLE_API_ISSUER: appleApiIssuer,
  } = process.env

  return appleApiKey && appleApiKeyId && appleApiIssuer
    ? { appleApiKey, appleApiKeyId, appleApiIssuer }
    : undefined
}
