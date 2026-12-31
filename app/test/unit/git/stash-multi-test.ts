import { describe, it } from 'node:test'
import assert from 'node:assert'
import * as path from 'path'
import { appendFile, writeFile } from 'fs/promises'

import { Repository } from '../../../src/models/repository'
import {
  createDesktopStashEntry,
  getStashedFiles,
  getStashes,
} from '../../../src/lib/git/stash'
import { git } from '../../../src/lib/git'
import { setupFixtureRepository } from '../../helpers/repositories'
import { getStatusOrThrow } from '../../helpers/status'

describe('git/stash multiple entries', () => {
  it('returns every desktop stash entry for a branch, newest first', async t => {
    const testRepoPath = await setupFixtureRepository(t, 'test-repo')
    const repository = new Repository(testRepoPath, -1, null, false)
    const readme = path.join(repository.path, 'README.md')

    await appendFile(readme, 'first change\n')
    assert.equal(await createDesktopStashEntry(repository, 'master', []), true)

    await appendFile(readme, 'second change\n')
    assert.equal(await createDesktopStashEntry(repository, 'master', []), true)

    const stash = await getStashes(repository)
    const entries = stash.desktopEntries

    assert.equal(entries.length, 2)
    assert.equal(entries[0].name, 'refs/stash@{0}')
    assert.equal(entries[1].name, 'refs/stash@{1}')
    assert.equal(entries[0].branchName, 'master')
    assert.equal(entries[1].branchName, 'master')
    assert.equal(stash.stashEntryCount, 2)
    assert(entries[0].createdAt instanceof Date)
    assert(entries[1].createdAt instanceof Date)
  })

  it('stashes only the given paths', async t => {
    const testRepoPath = await setupFixtureRepository(t, 'test-repo')
    const repository = new Repository(testRepoPath, -1, null, false)
    const readme = path.join(repository.path, 'README.md')
    const extra = path.join(repository.path, 'extra.txt')

    await appendFile(readme, 'readme change\n')
    await writeFile(extra, 'extra file\n')

    assert.equal(
      await createDesktopStashEntry(repository, 'master', [], ['README.md']),
      true
    )

    const stash = await getStashes(repository)
    assert.equal(stash.desktopEntries.length, 1)

    const files = await getStashedFiles(
      repository,
      stash.desktopEntries[0].stashSha
    )
    assert.deepEqual(
      files.map(file => file.path),
      ['README.md']
    )

    const status = await getStatusOrThrow(repository)
    assert.equal(status.workingDirectory.files.length, 1)
    assert.equal(status.workingDirectory.files[0].path, 'extra.txt')
  })

  it('refuses to stash selected files while the index has staged changes', async t => {
    const testRepoPath = await setupFixtureRepository(t, 'test-repo')
    const repository = new Repository(testRepoPath, -1, null, false)
    const readme = path.join(repository.path, 'README.md')

    await appendFile(readme, 'staged change\n')
    await git(['add', 'README.md'], repository.path, 'test-stage')

    await assert.rejects(
      () => createDesktopStashEntry(repository, 'master', [], ['README.md']),
      /staged changes/
    )
  })
})
