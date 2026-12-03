/* eslint-disable no-sync */
import assert from 'node:assert'
import { describe, it } from 'node:test'
import { existsSync } from 'fs'
import { readFile, rename, stat, symlink, utimes, writeFile } from 'fs/promises'
import { join } from 'path'
import {
  acceptVerifiedAssistedCommitTransaction,
  rollbackAssistedCommitTransaction,
  AssistedCommitError,
} from '../../../src/lib/git/assisted-commit'
import {
  seed,
  request,
  single,
  indexPath,
  count,
  rawGit,
} from '../../helpers/assisted-commit'
import { createTempDirectory } from '../../helpers/temp'

describe('assisted local completion fence', () => {
  it('refuses a substituted selected-path symlink ancestor before local acceptance', async t => {
    const repository = await seed(t, { 'directory/selected': 'before\n' })
    await writeFile(join(repository.path, 'directory', 'selected'), 'after\n')
    const result = await single(repository, await request(repository))
    const saved = join(await createTempDirectory(t), 'saved')
    const parent = join(repository.path, 'directory')
    await rename(parent, saved)
    await symlink(saved, parent, __WIN32__ ? 'junction' : 'dir')
    await assert.rejects(
      acceptVerifiedAssistedCommitTransaction(result, () =>
        assert.fail('Must not accept')
      ),
      error =>
        error instanceof AssistedCommitError &&
        error.code === 'selection-changed'
    )
    await rollbackAssistedCommitTransaction(result)
    assert.strictEqual(await count(repository), 1)
    assert.strictEqual(
      await readFile(join(parent, 'selected'), 'utf8'),
      'after\n'
    )
  })

  it('keeps rollback available when cancellation wins before local acceptance', async t => {
    const repository = await seed(t, { selected: 'before\n' })
    await writeFile(join(repository.path, 'selected'), 'after\n')
    const result = await single(repository, await request(repository))
    const controller = new AbortController()
    controller.abort()
    await assert.rejects(
      acceptVerifiedAssistedCommitTransaction(
        result,
        () => assert.fail('Must not accept'),
        { signal: controller.signal }
      ),
      error =>
        error instanceof AssistedCommitError && error.code === 'cancelled'
    )
    await rollbackAssistedCommitTransaction(result)
    assert.strictEqual(await count(repository), 1)
  })

  it('verifies selected content before acceptance instead of finalizing unchecked output', async t => {
    const repository = await seed(t, { selected: 'before\n' })
    await writeFile(join(repository.path, 'selected'), 'after\n')
    const result = await single(repository, await request(repository))
    await writeFile(join(repository.path, 'selected'), 'external edit\n')
    await assert.rejects(
      acceptVerifiedAssistedCommitTransaction(result, () =>
        assert.fail('Must not accept')
      ),
      error =>
        error instanceof AssistedCommitError &&
        error.code === 'selection-changed'
    )
    await rollbackAssistedCommitTransaction(result)
    assert.strictEqual(await count(repository), 1)
    assert.strictEqual(
      await readFile(join(repository.path, 'selected'), 'utf8'),
      'external edit\n'
    )
  })

  it('restores the original index timestamp so native racy-stat entries cannot become falsely clean', async t => {
    const repository = await seed(t, { selected: 'before\n' })
    await writeFile(join(repository.path, 'selected'), 'AFTER!\n')
    const input = await request(repository)
    const index = await indexPath(repository)
    const originalTime = new Date('2010-01-01T00:00:00Z')
    await utimes(index, originalTime, originalTime)
    const result = await single(repository, input)
    await rollbackAssistedCommitTransaction(result)
    assert.strictEqual(
      Math.floor((await stat(index)).mtimeMs / 1000),
      originalTime.getTime() / 1000
    )
    assert.strictEqual(await count(repository), 1)
    assert.strictEqual(
      await readFile(join(repository.path, 'selected'), 'utf8'),
      'AFTER!\n'
    )
  })

  it('preserves racy-stat detection for unselected files when installing the final index', async t => {
    const repository = await seed(t, {
      selected: 'before\n',
      unselected: 'AAAA\n',
    })
    const index = await indexPath(repository)
    // Backdate the index and apply a same-size edit to `unselected` with the
    // exact same mtime so `unselected` is a racy-stat entry in the original index.
    const racyTime = new Date(Date.now() - 5_000)
    await utimes(index, racyTime, racyTime)
    await writeFile(join(repository.path, 'unselected'), 'BBBB\n')
    await utimes(join(repository.path, 'unselected'), racyTime, racyTime)
    await writeFile(join(repository.path, 'selected'), 'after\n')

    const result = await single(
      repository,
      await request(repository, ['selected'])
    )
    await acceptVerifiedAssistedCommitTransaction(result, () => {})

    const diffOutput = await rawGit(repository, ['diff', '--name-only'])
    assert.strictEqual(diffOutput, 'unselected')
  })

  it('completes assisted commits in a repository using core.splitIndex while preserving racy-stat detection', async t => {
    const repository = await seed(t, {
      selected: 'before\n',
      unselected: 'AAAA\n',
    })
    await rawGit(repository, ['config', 'core.splitIndex', 'true'])
    await writeFile(join(repository.path, 'selected'), 'staged\n')
    await rawGit(repository, ['add', '--', 'selected'])
    const index = await indexPath(repository)
    const racyTime = new Date(Date.now() - 5_000)
    await utimes(index, racyTime, racyTime)
    await writeFile(join(repository.path, 'unselected'), 'BBBB\n')
    await utimes(join(repository.path, 'unselected'), racyTime, racyTime)

    const result = await single(
      repository,
      await request(repository, ['selected'])
    )
    await acceptVerifiedAssistedCommitTransaction(result, () => {})

    assert.strictEqual(await count(repository), 2)
    const diffOutput = await rawGit(repository, ['diff', '--name-only'])
    assert.strictEqual(diffOutput, 'unselected')
  })

  it('accepts synchronously only while real HEAD, branch and index locks are held', async t => {
    const repository = await seed(t, {
      selected: 'before\n',
      other: 'before other\n',
    })
    await writeFile(join(repository.path, 'selected'), 'selected\n')
    const result = await single(
      repository,
      await request(repository, ['selected'])
    )
    const index = await indexPath(repository)
    let accepted = false
    await acceptVerifiedAssistedCommitTransaction(result, () => {
      assert.ok(existsSync(`${index}.lock`))
      assert.ok(existsSync(join(repository.path, '.git', 'HEAD.lock')))
      assert.ok(
        existsSync(
          join(repository.path, '.git', 'refs', 'heads', 'master.lock')
        )
      )
      accepted = true
    })
    assert.strictEqual(accepted, true)
    assert.strictEqual(existsSync(`${index}.lock`), false)
    assert.strictEqual(
      existsSync(join(repository.path, '.git', 'HEAD.lock')),
      false
    )
    await assert.rejects(
      rollbackAssistedCommitTransaction(result),
      error => error instanceof AssistedCommitError && error.code === 'disposed'
    )
  })
})
