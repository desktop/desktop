import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { detectRepositoryProjectTypes } from '../../src/lib/editors/project-scanner'
import { createTempDirectory } from '../helpers/temp'

describe('detectRepositoryProjectTypes', () => {
  it('detects React Native alongside native projects', async t => {
    const root = await mkdtemp(join(tmpdir(), 'project-scanner-'))
    t.after(() => rm(root, { recursive: true, force: true }))

    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({ dependencies: { 'react-native': '*' } })
    )
    await mkdir(join(root, 'ios', 'App.xcodeproj'), { recursive: true })
    await mkdir(join(root, 'android', 'app'), { recursive: true })
    await writeFile(
      join(root, 'android', 'app', 'build.gradle'),
      "plugins { id 'com.android.application' }"
    )

    const types = await detectRepositoryProjectTypes(root)

    assert.deepEqual([...types].sort(), ['android', 'ios', 'react-native'])
  })

  it('ignores dependency and generated folders', async t => {
    const root = await mkdtemp(join(tmpdir(), 'project-scanner-'))
    t.after(() => rm(root, { recursive: true, force: true }))

    for (const name of ['node_modules', 'Pods', '.git', 'build']) {
      await mkdir(join(root, name))
      await writeFile(join(root, name, 'package.json'), 'invalid JSON')
      await mkdir(join(root, name, 'App.xcodeproj'))
    }

    assert.deepEqual([...(await detectRepositoryProjectTypes(root))], [])
  })

  it('reads files two levels deep but not three levels deep', async t => {
    const root = await mkdtemp(join(tmpdir(), 'project-scanner-'))
    t.after(() => rm(root, { recursive: true, force: true }))

    const manifest = JSON.stringify({ dependencies: { expo: '*' } })

    await mkdir(join(root, 'packages', 'mobile', 'nested'), {
      recursive: true,
    })
    await writeFile(
      join(root, 'packages', 'mobile', 'nested', 'package.json'),
      manifest
    )

    assert.deepEqual([...(await detectRepositoryProjectTypes(root))], [])

    await writeFile(join(root, 'packages', 'mobile', 'package.json'), manifest)

    assert.deepEqual(
      [...(await detectRepositoryProjectTypes(root))],
      ['react-native']
    )
  })

  it('reports malformed package manifests', async t => {
    const root = await mkdtemp(join(tmpdir(), 'project-scanner-'))
    t.after(() => rm(root, { recursive: true, force: true }))

    await writeFile(join(root, 'package.json'), '{invalid')

    await assert.rejects(detectRepositoryProjectTypes(root), /Invalid JSON in/)
  })

  it('rejects package manifests that are not objects', async t => {
    const root = await mkdtemp(join(tmpdir(), 'project-scanner-'))
    t.after(() => rm(root, { recursive: true, force: true }))

    await writeFile(join(root, 'package.json'), '[]')

    await assert.rejects(
      detectRepositoryProjectTypes(root),
      /Expected a JSON object/
    )
  })

  it('reports a missing repository directory', async t => {
    const root = await mkdtemp(join(tmpdir(), 'project-scanner-'))
    t.after(() => rm(root, { recursive: true, force: true }))

    await assert.rejects(detectRepositoryProjectTypes(join(root, 'missing')), {
      code: 'ENOENT',
    })
  })

  it('detects convention-plugin Android modules without scanning their sources', async t => {
    const root = await createTempDirectory(t)
    const module = join(root, 'android', 'app')
    await mkdir(join(module, 'src', 'main'), { recursive: true })
    await writeFile(
      join(module, 'build.gradle.kts'),
      'plugins { alias(libs.plugins.android.application) }'
    )
    await writeFile(
      join(module, 'src', 'main', 'AndroidManifest.xml'),
      '<manifest />'
    )
    await writeFile(join(module, 'src', 'package.json'), 'not JSON')

    assert.deepEqual(
      [...(await detectRepositoryProjectTypes(root))],
      ['android']
    )
  })

  it('does not traverse symbolic links outside the repository', async t => {
    const root = await createTempDirectory(t)
    const outside = await createTempDirectory(t)
    await writeFile(join(outside, 'package.json'), 'not JSON')
    await symlink(outside, join(root, 'linked'), __WIN32__ ? 'junction' : 'dir')

    assert.deepEqual([...(await detectRepositoryProjectTypes(root))], [])
  })
})
