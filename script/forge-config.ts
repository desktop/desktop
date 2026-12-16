import type { ForgeConfig } from '@electron-forge/shared-types'
import {
  getPackagerConfig,
  prepareApplication,
  prepareSigning,
} from './forge-assets'
import { finishMaking, getWindowsInstallerOptions } from './forge-makers'
import { bundle } from './bundle'
import { getDistRoot } from './dist-info'

/** Forge owns packaging and making; hooks supply Desktop's runtime assets. */
export function getForgeConfig(): ForgeConfig {
  return {
    outDir: getDistRoot(),
    packagerConfig: getPackagerConfig(),
    // Native modules are bundled and their target binaries are already selected.
    rebuildConfig: { onlyModules: [] },
    makers: [
      {
        name: '@electron-forge/maker-zip',
        platforms: ['darwin'],
        config: {},
      },
      {
        name: '@electron-forge/maker-squirrel',
        platforms: ['win32'],
        config: getWindowsInstallerOptions,
      },
    ],
    hooks: {
      generateAssets: async () => {
        await bundle()
        await prepareApplication()
      },
      prePackage: prepareSigning,
      postMake: async (_config, results) => finishMaking(results),
    },
  }
}
