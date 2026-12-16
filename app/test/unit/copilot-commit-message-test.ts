import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  isDependencyLockfilePath,
  parseCopilotCommitMessage,
  selectFilesForCommitMessageDiff,
} from '../../src/lib/copilot-commit-message'

describe('parseCopilotCommitMessage', () => {
  it('parses object payloads', () => {
    assert.deepEqual(
      parseCopilotCommitMessage(
        '{"title":"Fix token renewal","description":"Preserve credentials"}'
      ),
      { title: 'Fix token renewal', description: 'Preserve credentials' }
    )
  })

  it('preserves code fences inside JSON descriptions', () => {
    for (const fence of ['```json', '```sh', '```']) {
      const expected = {
        title: 'Document configuration',
        description: `Example:\n${fence}\n{"enabled":true}\n\`\`\``,
      }
      assert.deepEqual(
        parseCopilotCommitMessage(JSON.stringify(expected)),
        expected
      )
    }
  })

  it('rejects Markdown-wrapped responses without extracting their JSON', () => {
    const content = '{"title":"Document configuration","description":""}'
    for (const fence of ['```json', '```']) {
      assert.throws(
        () => parseCopilotCommitMessage(`${fence}\n${content}\n\`\`\``),
        {
          message:
            'Copilot returned invalid JSON for commit message generation',
        }
      )
    }
  })

  it('rejects arrays, null, and primitives as non-object payloads', () => {
    for (const content of [
      '[]',
      '[{"title":"Not an object"}]',
      'null',
      '"text"',
      '42',
      'true',
    ]) {
      assert.throws(() => parseCopilotCommitMessage(content), {
        message:
          'Copilot returned an invalid commit message payload: expected an object',
      })
    }
  })
})

describe('selectFilesForCommitMessageDiff', () => {
  it('recognizes dependency lockfiles case-insensitively and in subdirectories', () => {
    assert.equal(isDependencyLockfilePath('package-lock.json'), true)
    assert.equal(isDependencyLockfilePath('packages/web/yarn.lock'), true)
    assert.equal(isDependencyLockfilePath('rust\\Cargo.lock'), true)
    assert.equal(isDependencyLockfilePath('src/display-name.ts'), false)
    assert.equal(isDependencyLockfilePath('package.json'), false)
  })

  it('excludes lockfiles when non-lockfile changes are also selected', () => {
    const files = [
      { path: 'package-lock.json' },
      { path: 'src/display-name.ts' },
      { path: 'apps/web/pnpm-lock.yaml' },
    ]
    assert.deepEqual(selectFilesForCommitMessageDiff(files), [
      { path: 'src/display-name.ts' },
    ])
  })

  it('retains lockfiles when only lockfiles are selected', () => {
    const files = [{ path: 'package-lock.json' }, { path: 'app/yarn.lock' }]
    assert.deepEqual(selectFilesForCommitMessageDiff(files), files)
  })

  it('excludes renames crossing the lockfile boundary in both directions when non-lockfile changes are selected', () => {
    const readme = { path: 'README.md', status: { kind: 'Modified' } }
    const fromLockfile = {
      path: 'yarn.lock.bak',
      status: { kind: 'Renamed', oldPath: 'yarn.lock' },
    }
    const toLockfile = {
      path: 'yarn.lock',
      status: { kind: 'Renamed', oldPath: 'yarn.lock.bak' },
    }
    const nonLockfileRename = {
      path: 'src/new.ts',
      status: { kind: 'Renamed', oldPath: 'src/old.ts' },
    }

    assert.deepEqual(
      selectFilesForCommitMessageDiff([readme, fromLockfile, toLockfile]),
      [readme]
    )
    assert.deepEqual(
      selectFilesForCommitMessageDiff([fromLockfile, nonLockfileRename]),
      [nonLockfileRename]
    )
  })

  it('retains cross-boundary lockfile renames when they are the only selected changes', () => {
    const fromLockfile = [
      {
        path: 'yarn.lock.bak',
        status: { kind: 'Renamed', oldPath: 'yarn.lock' },
      },
    ]
    const toLockfile = [
      {
        path: 'yarn.lock',
        status: { kind: 'Renamed', oldPath: 'yarn.lock.bak' },
      },
    ]
    assert.deepEqual(
      selectFilesForCommitMessageDiff(fromLockfile),
      fromLockfile
    )
    assert.deepEqual(selectFilesForCommitMessageDiff(toLockfile), toLockfile)
  })
})
