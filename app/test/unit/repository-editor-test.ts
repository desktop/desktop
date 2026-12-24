import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import { mkdir, writeFile } from 'fs/promises'
import { join } from 'path'
import { Repository } from '../../src/models/repository'
import {
  getRepositoryEditor,
  getRepositoryEditorTarget,
  resolveRepositoryEditor,
  setRepositoryEditor,
} from '../../src/lib/editors/repository-editor'
import { createTempDirectory } from '../helpers/temp'

const editors = [
  { editor: 'Visual Studio Code', path: '/editors/code' },
  { editor: 'Xcode', path: '/editors/xcode' },
  { editor: 'Android Studio', path: '/editors/android' },
]

beforeEach(() => localStorage.clear())

describe('repository editor resolution', () => {
  it('opens an Xcode workspace but preserves file-opening targets', async t => {
    const root = await createTempDirectory(t)
    await mkdir(join(root, 'ios', 'App.xcworkspace'), { recursive: true })
    await mkdir(join(root, 'ios', 'App.xcodeproj'))
    const repository = new Repository(root, 1, null, false)
    const resolved = await resolveRepositoryEditor(
      repository,
      editors,
      'Visual Studio Code',
      null
    )

    assert.equal(resolved.editor?.editor, 'Xcode')
    assert.equal(
      getRepositoryEditorTarget(root, repository, resolved),
      join(root, 'ios', 'App.xcworkspace')
    )
    const file = join(root, 'ios', 'App.swift')
    assert.equal(getRepositoryEditorTarget(file, repository, resolved), file)
  })

  it('opens the Android project root rather than its containing repository', async t => {
    const root = await createTempDirectory(t)
    await mkdir(join(root, 'android', 'app'), { recursive: true })
    await writeFile(join(root, 'android', 'settings.gradle.kts'), '')
    await writeFile(
      join(root, 'android', 'app', 'build.gradle.kts'),
      'plugins { id("com.android.application") }'
    )
    const repository = new Repository(root, 1, null, false)
    const resolved = await resolveRepositoryEditor(
      repository,
      editors,
      'Visual Studio Code',
      null
    )

    assert.equal(resolved.editor?.editor, 'Android Studio')
    assert.equal(resolved.repositoryTarget, join(root, 'android'))
  })

  it('prefers root Gradle settings over nested settings', async t => {
    const root = await createTempDirectory(t)
    await mkdir(join(root, 'nested'))
    await writeFile(join(root, 'settings.gradle.kts'), '')
    await writeFile(join(root, 'nested', 'settings.gradle.kts'), '')
    await writeFile(
      join(root, 'build.gradle.kts'),
      'plugins { id("com.android.application") }'
    )
    const repository = new Repository(root, 1, null, false)
    const resolved = await resolveRepositoryEditor(
      repository,
      editors,
      'Visual Studio Code',
      null
    )

    assert.equal(getRepositoryEditorTarget(root, repository, resolved), root)
  })

  it('keeps React Native in the preferred JS/TS editor despite native markers', async t => {
    const root = await createTempDirectory(t)
    await mkdir(join(root, 'ios', 'App.xcodeproj'), { recursive: true })
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({ dependencies: { expo: '*' } })
    )
    const repository = new Repository(root, 1, null, false)
    const resolved = await resolveRepositoryEditor(
      repository,
      editors,
      'Visual Studio Code',
      null
    )

    assert.equal(resolved.editor?.editor, 'Visual Studio Code')
    assert.equal(resolved.repositoryTarget, root)
  })

  it('keeps custom preferences and permits a repository override', async t => {
    const root = await createTempDirectory(t)
    await mkdir(join(root, 'App.xcodeproj'))
    const repository = new Repository(root, 1, null, false)
    const custom = { path: '/custom/editor', arguments: '%TARGET_PATH%' }
    const resolved = await resolveRepositoryEditor(
      repository,
      editors,
      'Visual Studio Code',
      custom
    )
    assert.deepEqual(resolved.customEditor, custom)
    assert.equal(resolved.editor, null)

    setRepositoryEditor(repository, { kind: 'editor', editor: 'Xcode' })
    const overridden = await resolveRepositoryEditor(
      repository,
      editors,
      'Visual Studio Code',
      custom
    )
    assert.equal(overridden.editor?.editor, 'Xcode')
    assert.equal(overridden.customEditor, null)
  })

  it('persists overrides per checkout without changing the global preference', async t => {
    const root = await createTempDirectory(t)
    const repository = new Repository(root, 1, null, false)
    const worktree = new Repository(join(root, 'worktree'), 1, null, false)
    localStorage.setItem('externalEditor', 'Visual Studio Code')
    const override = { kind: 'editor', editor: 'Android Studio' } as const

    setRepositoryEditor(repository, override)
    assert.deepEqual(
      getRepositoryEditor(new Repository(root, 1, null, false)),
      override
    )
    assert.equal(getRepositoryEditor(worktree), null)
    assert.equal(localStorage.getItem('externalEditor'), 'Visual Studio Code')

    setRepositoryEditor(repository, null)
    assert.equal(getRepositoryEditor(repository), null)
  })

  it('rejects removed explicit editors but falls back for automatic recommendations', async t => {
    const root = await createTempDirectory(t)
    await mkdir(join(root, 'App.xcodeproj'))
    const repository = new Repository(root, 1, null, false)
    const available = editors.filter(editor => editor.editor !== 'Xcode')
    const resolved = await resolveRepositoryEditor(
      repository,
      available,
      'Visual Studio Code',
      null
    )
    assert.equal(resolved.editor?.editor, 'Visual Studio Code')

    setRepositoryEditor(repository, { kind: 'editor', editor: 'Xcode' })
    await assert.rejects(
      resolveRepositoryEditor(
        repository,
        available,
        'Visual Studio Code',
        null
      ),
      /not installed/
    )
  })

  it('reports ambiguous native root targets without blocking individual files', async t => {
    const root = await createTempDirectory(t)
    await mkdir(join(root, 'First.xcodeproj'))
    await mkdir(join(root, 'Second.xcodeproj'))
    const repository = new Repository(root, 1, null, false)
    const resolved = await resolveRepositoryEditor(
      repository,
      editors,
      'Visual Studio Code',
      null
    )
    assert.throws(
      () => getRepositoryEditorTarget(root, repository, resolved),
      /Multiple projects/
    )
    const file = join(root, 'README.md')
    assert.equal(getRepositoryEditorTarget(file, repository, resolved), file)
  })
})
