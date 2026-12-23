import assert from 'node:assert/strict'
import { describe, it, TestContext } from 'node:test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { exec } from 'dugite'
import { clone } from '../../../src/lib/git/clone'
import { push } from '../../../src/lib/git/push'
import type { IRemote } from '../../../src/models/remote'

import {
  getBranchCheckouts,
  getCommitRangeChangedFiles,
  getCommitRangeDiff,
  getCommitsInRange,
  getEmptyTreeSHA,
  getIndexChanges,
  getRepositoryObjectFormat,
  getStatus,
  IndexStatus,
  initGitRepository,
} from '../../../src/lib/git'
import { DiffType } from '../../../src/models/diff'
import { Repository } from '../../../src/models/repository'
import { makeCommit, switchTo } from '../../helpers/repository-scaffolding'
import { createTempDirectory } from '../../helpers/temp'

async function setupSHA256Repository(t: TestContext): Promise<Repository> {
  const path = await createTempDirectory(t)
  await initGitRepository(path, 'sha256')
  return new Repository(path, -1, null, false)
}

describe('SHA-256 Git repositories', () => {
  it('returns Git’s empty-tree object ID for both hash formats', async t => {
    for (const objectFormat of ['sha1', 'sha256'] as const) {
      const path = await createTempDirectory(t)
      await initGitRepository(path, objectFormat)
      const repository = new Repository(path, -1, null, false)
      const emptyTreeSHA = await getEmptyTreeSHA(repository)
      const gitObjectSHA = await exec(
        ['hash-object', '-t', 'tree', '--stdin'],
        path,
        { stdin: '' }
      )

      assert.strictEqual(emptyTreeSHA, gitObjectSHA.stdout.trim())
      assert.strictEqual(emptyTreeSHA.length, objectFormat === 'sha1' ? 40 : 64)
    }
  })

  it('clones and pushes SHA-256 repositories created outside Desktop', async t => {
    const externalPath = await createTempDirectory(t)
    const remotePath = await createTempDirectory(t)
    const externalRepository = new Repository(externalPath, -1, null, false)
    const remote: IRemote = { name: 'origin', url: remotePath }

    await exec(
      ['init', '--object-format=sha256', '--initial-branch=main'],
      externalPath
    )
    await exec(['init', '--bare', '--object-format=sha256'], remotePath)
    await exec(['symbolic-ref', 'HEAD', 'refs/heads/main'], remotePath)
    await makeCommit(externalRepository, {
      entries: [{ path: 'README.md', contents: 'created outside Desktop\n' }],
      commitMessage: 'Create external SHA-256 repository',
    })
    await exec(['remote', 'add', remote.name, remotePath], externalPath)
    await push(externalRepository, remote, 'main', null, null)

    const clonedPath = await createTempDirectory(t)
    await clone(remotePath, clonedPath, { defaultBranch: 'main' })
    const clonedRepository = new Repository(clonedPath, -2, null, false)
    const format = await getRepositoryObjectFormat(clonedPath)
    const status = await getStatus(clonedRepository)

    assert.strictEqual(format, 'sha256')
    assert.strictEqual(status?.currentTip?.length, 64)
    assert.strictEqual(
      await exec(['show', 'HEAD:README.md'], clonedPath).then(result =>
        result.stdout.trim()
      ),
      'created outside Desktop'
    )
  })

  it('reads staged changes before the first commit', async t => {
    const repository = await setupSHA256Repository(t)
    await writeFile(join(repository.path, 'file.txt'), 'hello\n')
    const add = await exec(['add', '--', 'file.txt'], repository.path)
    assert.strictEqual(add.exitCode, 0)

    assert.strictEqual(
      (await getIndexChanges(repository)).get('file.txt'),
      IndexStatus.Added
    )
  })

  it('reads commits and the initial commit diff', async t => {
    const repository = await setupSHA256Repository(t)
    await makeCommit(repository, {
      entries: [{ path: 'file.txt', contents: 'hello\n' }],
      commitMessage: 'Initial commit',
    })

    assert.strictEqual(
      await getRepositoryObjectFormat(repository.path),
      'sha256'
    )
    const status = await getStatus(repository)
    assert.ok(status?.currentTip)
    assert.strictEqual(status.currentTip.length, 64)
    const commits = await getCommitsInRange(repository, 'HEAD')
    assert.deepStrictEqual(commits, [
      { sha: status.currentTip, summary: 'Initial commit' },
    ])

    const changed = await getCommitRangeChangedFiles(repository, [
      status.currentTip,
    ])
    assert.deepStrictEqual(
      changed.files.map(file => file.path),
      ['file.txt']
    )
    const diff = await getCommitRangeDiff(repository, changed.files[0], [
      status.currentTip,
    ])
    assert.strictEqual(diff.kind, DiffType.Text)
    assert.ok(diff.kind === DiffType.Text)
    assert.match(diff.text, /\+hello/)
  })

  it('records branch checkouts for branch pruning', async t => {
    const repository = await setupSHA256Repository(t)
    await makeCommit(repository, {
      entries: [{ path: 'file.txt', contents: 'hello\n' }],
    })
    await switchTo(repository, 'recent-branch')

    const checkouts = await getBranchCheckouts(
      repository,
      new Date(Date.now() - 60 * 60 * 1000)
    )
    assert.ok(checkouts.has('recent-branch'))
  })
})
