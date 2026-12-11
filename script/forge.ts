import { access, mkdir, rm, writeFile } from 'fs/promises'
import { join } from 'path'
import { getProductName } from '../app/package-info'
import appPackage from '../app/package.json'
import buildPackage from '../package.json'
import { bundle, outRoot } from './bundle'
import { getForgeConfig } from './forge-config'
import {
  getDistArchitecture,
  getDistPath,
  getDistRoot,
  getExecutableName,
} from './dist-info'
import { prepareApplication } from './forge-assets'
import { run } from './run'

async function main() {
  const command = process.argv[2]
  if (!['compile', 'package', 'make', 'start'].includes(command)) {
    throw new Error(`Unknown Forge command: ${command}`)
  }
  if (!['darwin', 'win32', 'linux'].includes(process.platform)) {
    throw new Error(`Unsupported Desktop platform: ${process.platform}`)
  }

  if (command === 'compile') {
    await bundle()
    return
  }

  const { api, utils } = await import('@electron-forge/core')
  const config = getForgeConfig()
  if (
    command === 'package' ||
    (command === 'start' && process.env.NODE_ENV !== 'production')
  ) {
    await rm(outRoot, { recursive: true, force: true })
  }
  await mkdir(outRoot, { recursive: true })
  await writeFile(
    join(outRoot, 'package.json'),
    JSON.stringify({
      ...appPackage,
      productName: getProductName(),
      dependencies: {},
      devDependencies: { electron: buildPackage.devDependencies.electron },
    })
  )
  utils.registerForgeConfigForDirectory(outRoot, config)
  const options = {
    dir: outRoot,
    arch: getDistArchitecture(),
    outDir: getDistRoot(),
  }

  if (command === 'make') {
    await api.make({ ...options, fromPackage: true })
    return
  }

  if (command === 'package' && process.env.DESKTOP_SKIP_PACKAGE === '1') {
    await bundle()
    await prepareApplication()
    return
  }

  if (command === 'package') {
    await rm(getDistRoot(), { recursive: true, force: true })
    await api.package(options)
    return
  }

  // Keep the installed app's identity and entitlements during development.
  // Running Electron's generic executable breaks macOS keychain/askpass flows.
  const appRoot =
    process.platform === 'darwin'
      ? join(getDistPath(), `${getExecutableName()}.app/Contents/Resources/app`)
      : join(getDistPath(), 'resources/app')

  // Reuse the app from `npm run build:dev` and only watch-compile into it;
  // packaging (and macOS signing) only happens when no app exists yet.
  if (process.env.NODE_ENV !== 'production' && !(await pathExists(appRoot))) {
    console.log('No development app found in dist, packaging one first…')
    await rm(getDistPath(), { recursive: true, force: true })
    await api.package(options)
  }
  let dispose: (() => Promise<void>) | undefined
  config.hooks = {
    preStart: async () => {
      if (process.env.NODE_ENV !== 'production') {
        dispose = await bundle(true, appRoot)
      }
    },
    postStart: async (_config, child) => {
      child.on('exit', async (code, signal) => {
        if (!child.restarted) {
          await dispose?.()
          process.exitCode = signal === null ? code ?? 1 : 1
        }
      })
    },
  }
  config.plugins = [
    {
      name: 'desktop-start',
      __isElectronForgePlugin: true,
      init: () => {},
      startLogic: async () => {
        const child = run({ stdio: 'inherit' })
        if (child === null) {
          throw new Error(
            'Packaged Desktop app not found. Run npm run build:prod first.'
          )
        }
        return Object.assign(child, { restarted: false })
      },
    },
  ]
  utils.registerForgeConfigForDirectory(outRoot, config)
  try {
    await api.start({ dir: outRoot, interactive: Boolean(process.stdin.isTTY) })
  } catch (error) {
    await dispose?.()
    throw error
  }
}

async function pathExists(path: string) {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
