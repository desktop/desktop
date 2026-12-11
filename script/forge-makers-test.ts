import assert from 'node:assert/strict'
import { it } from 'node:test'
import { mkdir, readFile, writeFile } from 'fs/promises'
import { join } from 'path'
import { ForgeMakeResult } from '@electron-forge/shared-types'
import { createTempDirectory } from '../app/test/helpers/temp'
import { collectArtifacts } from './forge-makers'

it('preserves installer artifacts and rewrites Squirrel manifests to architecture-qualified packages', async t => {
  const root = await createTempDirectory(t)
  const makerDir = join(root, 'make')
  await mkdir(makerDir)
  const names = [
    'GitHubDesktopSetup-arm64.exe',
    'GitHubDesktopSetup-arm64.msi',
    'GitHubDesktop-3.7.3-beta1-full.nupkg',
    'GitHubDesktop-3.7.3-beta1-delta.nupkg',
    'RELEASES',
  ]
  for (const name of names) {
    await writeFile(
      join(makerDir, name),
      name === 'RELEASES'
        ? 'HASH GitHubDesktop-3.7.3-beta1-full.nupkg 123\r\nHASH GitHubDesktop-3.7.3-beta1-delta.nupkg 45\r\n'
        : name
    )
  }
  const result: ForgeMakeResult = {
    platform: 'win32',
    arch: 'arm64',
    artifacts: names.map(name => join(makerDir, name)),
    packageJSON: {},
  }
  await collectArtifacts([result], root)
  assert.equal(
    await readFile(join(root, 'RELEASES'), 'utf8'),
    'HASH GitHubDesktop-3.7.3-beta1-arm64-full.nupkg 123\r\nHASH GitHubDesktop-3.7.3-beta1-arm64-delta.nupkg 45\r\n'
  )
  for (const kind of ['full', 'delta']) {
    const name = `GitHubDesktop-3.7.3-beta1-arm64-${kind}.nupkg`
    assert.ok(result.artifacts.includes(join(root, name)))
    assert.equal(
      await readFile(join(root, name), 'utf8'),
      `GitHubDesktop-3.7.3-beta1-${kind}.nupkg`
    )
  }
  assert.equal(await readFile(join(root, names[0]), 'utf8'), names[0])
})
