import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { mkdir, readFile, writeFile } from 'fs/promises'
import { join, resolve } from 'path'
import { build } from 'esbuild'
import { createTempDirectory } from '../app/test/helpers/temp'
import { desktopRuntimePlugin } from './bundle'

const targets = (['darwin', 'win32', 'linux'] as const).flatMap(platform =>
  ['arm64', 'x64'].map(arch => ({
    platform,
    arch,
    name: `${platform}-${arch}`,
  }))
)

describe('Koffi esbuild output', () => {
  for (const { platform, arch, name: target } of targets) {
    it(`bundles only ${target} when other native packages are installed`, async t => {
      const root = await createTempDirectory(t)
      const nodeModules = join(root, 'node_modules')
      for (const { name: installedTarget } of targets) {
        const directory = join(
          nodeModules,
          '@koromix',
          `koffi-${installedTarget}`
        )
        await mkdir(directory, { recursive: true })
        await writeFile(
          join(directory, 'package.json'),
          JSON.stringify({
            name: `@koromix/koffi-${installedTarget}`,
            main: 'index.js',
            type: 'commonjs',
          })
        )
        await writeFile(
          join(directory, 'index.js'),
          "module.exports = require('./koffi.node')"
        )
        await writeFile(join(directory, 'koffi.node'), installedTarget)
      }

      const entry = join(root, 'index.js')
      await writeFile(entry, "import koffi from 'koffi'; export default koffi")
      const result = await build({
        bundle: true,
        platform: 'node',
        format: 'cjs',
        entryPoints: [entry],
        outfile: join(root, 'out/bundle.js'),
        nodePaths: [nodeModules, resolve(__dirname, '../app/node_modules')],
        plugins: [desktopRuntimePlugin(nodeModules, platform, arch)],
        metafile: true,
      })
      const nativeFiles = Object.keys(result.metafile.outputs).filter(file =>
        file.endsWith('.node')
      )
      assert.deepEqual(nativeFiles.length, 1)
      assert.equal(await readFile(nativeFiles[0], 'utf8'), target)
    })
  }

  it('fails before compiling when the target native package is missing', async t => {
    const root = await createTempDirectory(t)
    assert.throws(
      () => desktopRuntimePlugin(join(root, 'node_modules'), 'darwin', 'x64'),
      /Cannot find module '@koromix\/koffi-darwin-x64'/
    )
  })
})
