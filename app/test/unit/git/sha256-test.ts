import assert from 'node:assert/strict'
import { describe, it, TestContext } from 'node:test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { exec } from 'dugite'

import {
  getBranchCheckouts,
  getCommitRangeChangedFiles,
  getCommitRangeDiff,
  getCommitsInRange,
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
