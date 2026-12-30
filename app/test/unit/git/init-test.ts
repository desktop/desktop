import { describe, it } from 'node:test'
import assert from 'node:assert'
import * as path from 'path'
import { existsSync } from 'fs'
import { writeFile } from 'fs/promises'

import {
  getDefaultObjectFormat,
  initGitRepository,
} from '../../../src/lib/git/init'
import { getDefaultBranch } from '../../../src/lib/helpers/default-branch'
import { getRepositoryObjectFormat, getStatus } from '../../../src/lib/git'
import { withLocalGitEnvironment } from '../../../src/lib/git/execution-environment'
import { createTempDirectory } from '../../helpers/temp'
import { exec } from 'dugite'

describe('git/init', () => {
  it('creates a new git repository', async t => {
    const tempDir = await createTempDirectory(t)
    await initGitRepository(tempDir)

    const gitDir = path.join(tempDir, '.git')
    assert.equal(existsSync(gitDir), true)
  })

  it('creates a repository with a default branch', async t => {
    const tempDir = await createTempDirectory(t)
    await initGitRepository(tempDir)

    const { Repository } = await import('../../../src/models/repository')
    const repo = new Repository(tempDir, -1, null, false)
    const status = await getStatus(repo)
    assert.notEqual(status, null)
    assert.equal(status!.exists, true)

    const head = await exec(['symbolic-ref', '--short', 'HEAD'], tempDir)
    assert.equal(head.stdout.trim(), await getDefaultBranch())
  })

  it('honors the Git default and allows explicitly overriding it', async t => {
    const defaultPath = await createTempDirectory(t)
    const sha1Path = await createTempDirectory(t)
    const sha256Path = await createTempDirectory(t)

    await withLocalGitEnvironment({ GIT_DEFAULT_HASH: 'sha256' }, async () => {
      await initGitRepository(defaultPath)
      await initGitRepository(sha1Path, 'sha1')
    })
    await initGitRepository(sha256Path, 'sha256')

    assert.strictEqual(await getRepositoryObjectFormat(defaultPath), 'sha256')
    assert.strictEqual(await getRepositoryObjectFormat(sha1Path), 'sha1')
    assert.strictEqual(await getRepositoryObjectFormat(sha256Path), 'sha256')
  })

  it("detects Git's configured default object format", async () => {
    await withLocalGitEnvironment({ GIT_DEFAULT_HASH: 'sha1' }, async () => {
      assert.strictEqual(await getDefaultObjectFormat(), 'sha1')
    })

    await withLocalGitEnvironment({ GIT_DEFAULT_HASH: 'sha256' }, async () => {
      assert.strictEqual(await getDefaultObjectFormat(), 'sha256')
    })

    await withLocalGitEnvironment(
      {
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'init.defaultObjectFormat',
        GIT_CONFIG_VALUE_0: 'sha256',
      },
      async () => {
        assert.strictEqual(await getDefaultObjectFormat(), 'sha256')
      }
    )
  })

  it('detects the default from the configured global Git config', async t => {
    const configPath = path.join(await createTempDirectory(t), 'gitconfig')
    await writeFile(configPath, '[init]\n\tdefaultObjectFormat = sha256\n')

    await withLocalGitEnvironment(
      {
        GIT_CONFIG_GLOBAL: configPath,
        GIT_CONFIG_NOSYSTEM: '1',
      },
      async () => {
        assert.strictEqual(await getDefaultObjectFormat(), 'sha256')
      }
    )
  })

  it('ignores repository redirection variables while detecting the default', async t => {
    const outsideRepository = await createTempDirectory(t)
    const gitDir = path.join(outsideRepository, 'redirected.git')

    await withLocalGitEnvironment(
      {
        GIT_DEFAULT_HASH: 'sha256',
        GIT_DIR: gitDir,
        GIT_WORK_TREE: outsideRepository,
        GIT_OBJECT_DIRECTORY: path.join(outsideRepository, 'objects'),
      },
      async () => {
        assert.strictEqual(await getDefaultObjectFormat(), 'sha256')
      }
    )

    assert.strictEqual(existsSync(gitDir), false)
    assert.strictEqual(
      existsSync(path.join(outsideRepository, 'objects')),
      false
    )
  })
})
