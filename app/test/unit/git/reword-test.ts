import { describe, it } from 'node:test'
import assert from 'node:assert'
import { access, chmod, mkdir, readFile, writeFile } from 'fs/promises'
import * as Path from 'path'
import { exec } from 'dugite'
import {
  extractEditableCommitMessage,
  getCommit,
  getCommits,
  getRebaseInternalState,
  getRawCommitMessage,
  getTreeSHA,
  RebaseResult,
  reword,
  splitRawCommitMessage,
  undoReword,
} from '../../../src/lib/git'
import { formatCommitMessage } from '../../../src/lib/format-commit-message'
import { Repository } from '../../../src/models/repository'
import { setupEmptyRepositoryDefaultMain } from '../../helpers/repositories'
import { makeCommit } from '../../helpers/repository-scaffolding'
import { getStatusOrThrow } from '../../helpers/status'

async function addCommit(
  repository: Repository,
  name: string,
  message: string
) {
  await makeCommit(repository, {
    commitMessage: message,
    entries: [{ path: `${name}.txt`, contents: `${name} content\n` }],
  })
  const commit = await getCommit(repository, 'HEAD')
  assert.ok(commit, `Expected HEAD commit after creating ${name}`)
  return commit
}

describe('git/reword', () => {
  it('rewords HEAD without absorbing staged or unstaged changes', async t => {
    const repository = await setupEmptyRepositoryDefaultMain(t)
    const first = await addCommit(repository, 'first', 'Original HEAD')
    const treeBefore = await getTreeSHA(repository, 'HEAD')

    // Stage a new file and leave an unstaged edit on the tracked file
    await writeFile(Path.join(repository.path, 'staged.txt'), 'staged\n')
    await exec(['add', 'staged.txt'], repository.path)
    await writeFile(Path.join(repository.path, 'first.txt'), 'unstaged edit\n')
    await writeFile(Path.join(repository.path, 'untracked.txt'), 'untracked\n')

    const { result, resultingTipSha } = await reword(
      repository,
      first,
      null,
      'Edited HEAD\n\n#42 keep hash line\n'
    )

    assert.equal(result, RebaseResult.CompletedWithoutError)
    const updated = await getCommit(repository, 'HEAD')
    assert.ok(updated)
    assert.equal(resultingTipSha, updated.sha)
    assert.notEqual(updated.sha, first.sha)
    assert.equal(updated.summary, 'Edited HEAD')
    assert.equal(updated.body, '#42 keep hash line\n')
    assert.equal(await getTreeSHA(repository, 'HEAD'), treeBefore)

    // Verify working tree and staged index were untouched
    const status = await getStatusOrThrow(repository)
    const paths = status.workingDirectory.files.map(f => f.path).sort()
    assert.deepEqual(paths, ['first.txt', 'staged.txt', 'untracked.txt'])
    const stagedIndex = await exec(
      ['diff', '--cached', '--name-only'],
      repository.path
    )
    assert.equal(stagedIndex.stdout.trim(), 'staged.txt')
    assert.equal(
      await readFile(Path.join(repository.path, 'first.txt'), 'utf8'),
      'unstaged edit\n'
    )
  })

  it('rewords a merge commit at HEAD while preserving both parents', async t => {
    const repository = await setupEmptyRepositoryDefaultMain(t)
    await addCommit(repository, 'base', 'Base')

    await exec(['checkout', '-b', 'side'], repository.path)
    await addCommit(repository, 'side', 'Side commit')

    await exec(['checkout', 'main'], repository.path)
    await addCommit(repository, 'main', 'Main commit')

    await exec(
      ['merge', '--no-ff', 'side', '-m', 'Original merge'],
      repository.path
    )
    const mergeCommit = await getCommit(repository, 'HEAD')
    assert.ok(mergeCommit)
    assert.equal(mergeCommit.isMergeCommit, true)
    const originalParents = [...mergeCommit.parentSHAs]

    const { result, resultingTipSha } = await reword(
      repository,
      mergeCommit,
      mergeCommit.parentSHAs[0],
      'Updated merge message\n\nDetailed merge body\n'
    )

    assert.equal(result, RebaseResult.CompletedWithoutError)
    const updated = await getCommit(repository, 'HEAD')
    assert.ok(updated)
    assert.equal(resultingTipSha, updated.sha)
    assert.equal(updated.summary, 'Updated merge message')
    assert.equal(updated.body, 'Detailed merge body\n')
    assert.deepEqual(updated.parentSHAs, originalParents)
  })

  it('rewords an empty commit at HEAD', async t => {
    const repository = await setupEmptyRepositoryDefaultMain(t)
    await addCommit(repository, 'base', 'Base')
    await exec(
      ['commit', '--allow-empty', '-m', 'Empty original'],
      repository.path
    )
    const emptyHead = await getCommit(repository, 'HEAD')
    assert.ok(emptyHead)

    const { result, resultingTipSha } = await reword(
      repository,
      emptyHead,
      emptyHead.parentSHAs[0],
      'Empty updated\n'
    )

    assert.equal(result, RebaseResult.CompletedWithoutError)
    const updated = await getCommit(repository, 'HEAD')
    assert.ok(updated)
    assert.equal(resultingTipSha, updated.sha)
    assert.equal(updated.summary, 'Empty updated')
  })

  it('rewords an older commit via interactive rebase and preserves # lines and tree', async t => {
    const repository = await setupEmptyRepositoryDefaultMain(t)
    const first = await addCommit(repository, 'first', 'First')
    const second = await addCommit(repository, 'second', 'Second original')
    const third = await addCommit(repository, 'third', 'Third')
    const treeBefore = await getTreeSHA(repository, 'HEAD')

    const { result, resultingTipSha } = await reword(
      repository,
      second,
      first.sha,
      'Second updated\n\n#99 preserve hash\n$HOME literal\n'
    )

    assert.equal(result, RebaseResult.CompletedWithoutError)
    assert.equal(await getTreeSHA(repository, 'HEAD'), treeBefore)

    const commits = await getCommits(repository, 'HEAD', 10)
    assert.equal(commits.length, 3)
    assert.equal(resultingTipSha, commits[0].sha)
    assert.equal(commits[0].summary, third.summary)
    assert.equal(commits[1].summary, 'Second updated')
    assert.equal(commits[1].body, '#99 preserve hash\n$HOME literal\n')
    assert.equal(commits[2].sha, first.sha)

    const raw = await getRawCommitMessage(repository, commits[1].sha)
    assert.equal(raw, 'Second updated\n\n#99 preserve hash\n$HOME literal\n')
  })

  it('rewords the root commit via --root and keeps empty descendant commits', async t => {
    const repository = await setupEmptyRepositoryDefaultMain(t)
    const root = await addCommit(repository, 'root', 'Original root')
    await exec(
      ['commit', '--allow-empty', '-m', 'Empty middle'],
      repository.path
    )
    await addCommit(repository, 'tip', 'Tip commit')

    const { result, resultingTipSha } = await reword(
      repository,
      root,
      null,
      'Reworded root\n\nRoot details\n'
    )

    assert.equal(result, RebaseResult.CompletedWithoutError)
    const commits = await getCommits(repository, 'HEAD', 10)
    assert.equal(commits.length, 3)
    assert.equal(resultingTipSha, commits[0].sha)
    assert.equal(commits[0].summary, 'Tip commit')
    assert.equal(commits[1].summary, 'Empty middle')
    assert.equal(commits[2].summary, 'Reworded root')
    assert.equal(commits[2].body, 'Root details\n')
  })

  it('rejects rewording an older commit when a merge commit exists after it', async t => {
    const repository = await setupEmptyRepositoryDefaultMain(t)
    const base = await addCommit(repository, 'base', 'Base')
    const target = await addCommit(repository, 'target', 'Target')

    await exec(['checkout', '-b', 'side'], repository.path)
    await addCommit(repository, 'side', 'Side')

    await exec(['checkout', 'main'], repository.path)
    await addCommit(repository, 'main2', 'Main 2')
    await exec(
      ['merge', '--no-ff', 'side', '-m', 'Merge side'],
      repository.path
    )

    await assert.rejects(
      reword(repository, target, base.sha, 'Should fail\n'),
      /merge commit cannot exist/i
    )
  })

  it('aborts cleanly if a commit-msg hook fails during non-HEAD reword and honors noVerify', async t => {
    if (process.platform === 'win32') {
      return
    }

    const repository = await setupEmptyRepositoryDefaultMain(t)
    const first = await addCommit(repository, 'first', 'First')
    const second = await addCommit(repository, 'second', 'Second')
    const third = await addCommit(repository, 'third', 'Third')

    const hooksDir = Path.join(repository.path, '.git', 'hooks')
    await mkdir(hooksDir, { recursive: true })
    const hookPath = Path.join(hooksDir, 'commit-msg')
    await writeFile(
      hookPath,
      '#!/bin/sh\necho "commit-msg hook rejected" >&2\nexit 1\n'
    )
    await chmod(hookPath, 0o755)

    await assert.rejects(
      reword(repository, second, first.sha, 'Rejected by hook\n')
    )

    // Rebase must have been aborted cleanly and HEAD restored
    assert.equal(await getRebaseInternalState(repository), null)
    const headAfterFail = await getCommit(repository, 'HEAD')
    assert.equal(headAfterFail?.sha, third.sha)

    // With noVerify: true, reword succeeds
    const { result } = await reword(
      repository,
      second,
      first.sha,
      'Accepted with noVerify\n',
      { noVerify: true }
    )
    assert.equal(result, RebaseResult.CompletedWithoutError)
    const commits = await getCommits(repository, 'HEAD', 10)
    assert.equal(commits[1].summary, 'Accepted with noVerify')
  })

  it('rejects an empty commit message', async t => {
    const repository = await setupEmptyRepositoryDefaultMain(t)
    const head = await addCommit(repository, 'first', 'First')

    await assert.rejects(
      reword(repository, head, null, '   \n  '),
      /cannot be empty/i
    )
  })

  it('bypasses prepare-commit-msg hook on HEAD reword when noVerify is true', async t => {
    if (process.platform === 'win32') {
      return
    }

    const repository = await setupEmptyRepositoryDefaultMain(t)
    const head = await addCommit(repository, 'first', 'Original HEAD')

    const hooksDir = Path.join(repository.path, '.git', 'hooks')
    await mkdir(hooksDir, { recursive: true })
    const hookPath = Path.join(hooksDir, 'prepare-commit-msg')

    // Failing prepare-commit-msg hook must fail normally, but succeed with noVerify: true
    await writeFile(
      hookPath,
      '#!/bin/sh\necho "prepare-commit-msg rejected" >&2\nexit 1\n'
    )
    await chmod(hookPath, 0o755)

    await assert.rejects(reword(repository, head, null, 'Should fail\n'))

    const resAfterFailHook = await reword(
      repository,
      head,
      null,
      'Bypassed failing hook\n',
      { noVerify: true }
    )
    assert.equal(resAfterFailHook.result, RebaseResult.CompletedWithoutError)
    const headAfterFailBypass = await getCommit(repository, 'HEAD')
    assert.ok(headAfterFailBypass)
    assert.equal(headAfterFailBypass.summary, 'Bypassed failing hook')

    // Message-mutating prepare-commit-msg hook must not alter the message when noVerify: true
    await writeFile(
      hookPath,
      '#!/bin/sh\necho "MUTATED_BY_HOOK" >> "$1"\nexit 0\n'
    )
    await chmod(hookPath, 0o755)

    const resAfterMutateHook = await reword(
      repository,
      headAfterFailBypass,
      null,
      'Bypassed mutating hook\n',
      { noVerify: true }
    )
    assert.equal(resAfterMutateHook.result, RebaseResult.CompletedWithoutError)
    const rawAfter = await getRawCommitMessage(repository, 'HEAD')
    assert.equal(rawAfter, 'Bypassed mutating hook\n')
  })

  it('rolls back HEAD reword if a pre-commit hook mutates the commit tree', async t => {
    if (process.platform === 'win32') {
      return
    }

    const repository = await setupEmptyRepositoryDefaultMain(t)
    const head = await addCommit(repository, 'first', 'Original message')
    const treeBefore = await getTreeSHA(repository, 'HEAD')

    // Dirty working tree file that a formatting pre-commit hook will stage
    await writeFile(Path.join(repository.path, 'first.txt'), 'dirty edit\n')

    const hooksDir = Path.join(repository.path, '.git', 'hooks')
    await mkdir(hooksDir, { recursive: true })
    const hookPath = Path.join(hooksDir, 'pre-commit')
    await writeFile(hookPath, '#!/bin/sh\ngit add first.txt\n')
    await chmod(hookPath, 0o755)

    await assert.rejects(
      reword(repository, head, null, 'Edited message\n'),
      /hook modified the commit contents/i
    )

    assert.equal((await getCommit(repository, 'HEAD'))?.sha, head.sha)
    assert.equal(await getTreeSHA(repository, 'HEAD'), treeBefore)
    assert.equal(
      await readFile(Path.join(repository.path, 'first.txt'), 'utf8'),
      'dirty edit\n'
    )
  })

  it('rolls back non-HEAD reword if a Git hook mutates commit contents', async t => {
    if (process.platform === 'win32') {
      return
    }

    const repository = await setupEmptyRepositoryDefaultMain(t)
    const first = await addCommit(repository, 'first', 'First')
    const second = await addCommit(repository, 'second', 'Second')
    const third = await addCommit(repository, 'third', 'Third')
    const treeBefore = await getTreeSHA(repository, 'HEAD')

    const hooksDir = Path.join(repository.path, '.git', 'hooks')
    await mkdir(hooksDir, { recursive: true })
    const hookPath = Path.join(hooksDir, 'post-rewrite')
    await writeFile(
      hookPath,
      '#!/bin/sh\nif [ "$1" = "rebase" ]; then\n  printf "hook-mutated\\n" > second.txt\n  git add second.txt\n  git commit --amend --no-verify --no-edit >/dev/null 2>&1\nfi\n'
    )
    await chmod(hookPath, 0o755)

    await assert.rejects(
      reword(repository, second, first.sha, 'Second edited\n'),
      /hook modified the commit contents/i
    )

    assert.equal((await getCommit(repository, 'HEAD'))?.sha, third.sha)
    assert.equal(await getTreeSHA(repository, 'HEAD'), treeBefore)
    assert.equal(
      await readFile(Path.join(repository.path, 'second.txt'), 'utf8'),
      'second content\n'
    )
  })

  it('does not abort an already in-progress external rebase', async t => {
    const repository = await setupEmptyRepositoryDefaultMain(t)
    const first = await addCommit(repository, 'first', 'First')
    const second = await addCommit(repository, 'second', 'Second')
    await addCommit(repository, 'third', 'Third')

    // Simulate an external in-progress rebase-merge directory
    const rebaseMergeDir = Path.join(repository.path, '.git', 'rebase-merge')
    await mkdir(rebaseMergeDir, { recursive: true })
    await writeFile(Path.join(rebaseMergeDir, 'head-name'), 'refs/heads/main\n')
    await writeFile(Path.join(rebaseMergeDir, 'orig-head'), `${second.sha}\n`)
    await writeFile(Path.join(rebaseMergeDir, 'onto'), `${first.sha}\n`)
    await writeFile(
      Path.join(repository.path, '.git', 'REBASE_HEAD'),
      `${second.sha}\n`
    )

    await assert.rejects(
      reword(repository, second, first.sha, 'Should reject\n'),
      /rebase is already in progress/i
    )
    // External rebase-merge state must remain untouched
    await access(Path.join(rebaseMergeDir, 'orig-head'))
    assert.notEqual(await getRebaseInternalState(repository), null)
  })

  it('rejects rewording a shallow clone boundary commit (HEAD and non-HEAD) while allowing non-boundary commits', async t => {
    const repository = await setupEmptyRepositoryDefaultMain(t)
    const first = await addCommit(repository, 'first', 'Shallow root')
    const second = await addCommit(repository, 'second', 'Child commit')

    // Mark first commit as a shallow boundary (depth-2 clone): first is rejected,
    // while HEAD (second, non-boundary) can still be reworded safely.
    await writeFile(
      Path.join(repository.path, '.git', 'shallow'),
      `${first.sha}\n`
    )

    await assert.rejects(
      reword(repository, first, null, 'Should reject\n'),
      /shallow clone boundary/i
    )

    const headRes = await reword(
      repository,
      second,
      first.sha,
      'Child edited\n'
    )
    assert.equal(headRes.result, RebaseResult.CompletedWithoutError)
    const newHead = await getCommit(repository, 'HEAD')
    assert.ok(newHead)
    assert.equal(newHead.summary, 'Child edited')

    // Depth-1 clone where HEAD itself is the shallow boundary must be rejected
    // because `git commit --amend` drops the grafted parent and turns HEAD into
    // an orphan root commit.
    await writeFile(
      Path.join(repository.path, '.git', 'shallow'),
      `${newHead.sha}\n`
    )

    await assert.rejects(
      reword(repository, newHead, null, 'Should reject depth-1 HEAD\n'),
      /shallow clone boundary/i
    )
  })

  it('splitRawCommitMessage preserves leading indentation on the first body line', () => {
    const parsed = splitRawCommitMessage(
      'Fix parser\n\n    indented code block\n    line two\n\n'
    )
    assert.equal(parsed.summary, 'Fix parser')
    assert.equal(parsed.body, '    indented code block\n    line two')
  })

  it('extractEditableCommitMessage preserves >100 KiB bodies, indentation, and malformed co-author lines', async t => {
    const repository = await setupEmptyRepositoryDefaultMain(t)
    const longBody = `    ${'x'.repeat(110_000)}`
    const fullMessage = [
      'Large commit',
      '',
      longBody,
      '',
      'Co-authored-by: Valid Dev <valid@example.com>',
      'Co-authored-by: octocat-no-email',
      'Signed-off-by: Maintainer <m@example.com>',
    ].join('\n')

    await writeFile(Path.join(repository.path, 'big.txt'), 'data\n')
    await exec(['add', 'big.txt'], repository.path)
    // Pass large (>100 KiB) message via stdin rather than `-m` to avoid
    // exceeding Windows CreateProcess command-line length limits (ENAMETOOLONG).
    const commitRes = await exec(['commit', '-F', '-'], repository.path, {
      stdin: fullMessage,
    })
    assert.equal(commitRes.exitCode, 0, commitRes.stderr)
    const head = await getCommit(repository, 'HEAD')
    assert.ok(head)

    // Raw message is NOT truncated to 100 KiB unlike Commit.body
    const raw = await getRawCommitMessage(repository, head.sha)
    assert.ok(raw !== null && raw.length > 110_000)

    const ghEditable = await extractEditableCommitMessage(repository, raw, true)
    assert.equal(ghEditable.summary, 'Large commit')
    assert.equal(ghEditable.coAuthors.length, 1)
    assert.equal(ghEditable.coAuthors[0].email, 'valid@example.com')
    assert.ok(ghEditable.description.startsWith('    xxxx'))
    assert.ok(
      ghEditable.description.includes('Co-authored-by: octocat-no-email')
    )
    assert.ok(
      ghEditable.description.includes(
        'Signed-off-by: Maintainer <m@example.com>'
      )
    )
    assert.ok(!ghEditable.description.includes('valid@example.com'))

    // Non-GitHub repo keeps ALL Co-authored-by trailers verbatim in description
    const nonGhEditable = await extractEditableCommitMessage(
      repository,
      raw,
      false
    )
    assert.equal(nonGhEditable.coAuthors.length, 0)
    assert.ok(
      nonGhEditable.description.includes(
        'Co-authored-by: Valid Dev <valid@example.com>'
      )
    )
  })

  it('extractEditableCommitMessage strips folded co-author trailers and respects custom trailer separators', async t => {
    const repository = await setupEmptyRepositoryDefaultMain(t)
    await exec(['config', 'trailer.separators', ':#'], repository.path)

    const raw = [
      'Folded trailer commit',
      '',
      'Body text stays.',
      '',
      'Co-authored-by: Folded Dev',
      '  <folded@example.com>',
      'Co-authored-by# Sep Dev <sep@example.com>',
      'Signed-off-by: Maintainer <m@example.com>',
    ].join('\n')

    const editable = await extractEditableCommitMessage(repository, raw, true)
    assert.equal(editable.summary, 'Folded trailer commit')
    assert.deepEqual(
      editable.coAuthors.map(a => `${a.name} <${a.email}>`),
      ['Folded Dev <folded@example.com>', 'Sep Dev <sep@example.com>']
    )
    assert.equal(
      editable.description,
      'Body text stays.\n\nSigned-off-by: Maintainer <m@example.com>'
    )
  })

  it('undoReword atomically compares expectedTipSha and preserves staged and unstaged changes', async t => {
    const repository = await setupEmptyRepositoryDefaultMain(t)
    const original = await addCommit(repository, 'first', 'Original')

    const { resultingTipSha } = await reword(
      repository,
      original,
      null,
      'Reworded\n'
    )
    assert.ok(resultingTipSha !== null && resultingTipSha !== original.sha)

    // Dirty working tree + staged file
    await writeFile(Path.join(repository.path, 'first.txt'), 'dirty edit\n')
    await writeFile(Path.join(repository.path, 'staged.txt'), 'staged\n')
    await exec(['add', 'staged.txt'], repository.path)

    // Mismatched expectedTipSha must fail closed without altering HEAD
    await assert.rejects(
      undoReword(repository, 'main', original.sha, original.sha)
    )
    assert.equal((await getCommit(repository, 'HEAD'))?.sha, resultingTipSha)

    // Exact expectedTipSha succeeds and preserves index + working tree
    await undoReword(repository, 'main', resultingTipSha, original.sha)
    assert.equal((await getCommit(repository, 'HEAD'))?.sha, original.sha)
    assert.equal(
      await readFile(Path.join(repository.path, 'first.txt'), 'utf8'),
      'dirty edit\n'
    )
    const staged = await exec(
      ['diff', '--cached', '--name-only'],
      repository.path
    )
    assert.equal(staged.stdout.trim(), 'staged.txt')
  })

  it('preserves # lines on HEAD reword even when commit.cleanup=strip is configured', async t => {
    const repository = await setupEmptyRepositoryDefaultMain(t)
    await exec(['config', 'commit.cleanup', 'strip'], repository.path)
    const head = await addCommit(repository, 'first', 'Original HEAD')

    const expectedMessage = 'Edited HEAD\n\n#42 keep this\nbody line\n'
    const { result } = await reword(repository, head, null, expectedMessage)

    assert.equal(result, RebaseResult.CompletedWithoutError)
    const rawAfter = await getRawCommitMessage(repository, 'HEAD')
    assert.equal(rawAfter, expectedMessage)
  })

  it('preserves untouched descendant commit messages verbatim (trailing spaces, blank lines, # lines) during non-HEAD reword', async t => {
    const repository = await setupEmptyRepositoryDefaultMain(t)
    await exec(['config', 'commit.cleanup', 'strip'], repository.path)
    const first = await addCommit(repository, 'first', 'First')
    const second = await addCommit(repository, 'second', 'Second original')

    const descendantRaw =
      'Third untouched\n\nLine with trailing spaces   \n\n\nParagraph after double blank\n#42 keep comment\n'
    await writeFile(Path.join(repository.path, 'third.txt'), 'third\n')
    await exec(['add', 'third.txt'], repository.path)
    const commitRes = await exec(
      ['commit', '--cleanup=verbatim', '-F', '-'],
      repository.path,
      { stdin: descendantRaw }
    )
    assert.equal(commitRes.exitCode, 0, commitRes.stderr)

    const { result } = await reword(
      repository,
      second,
      first.sha,
      'Second reworded\n\n#99 target hash\n'
    )
    assert.equal(result, RebaseResult.CompletedWithoutError)

    const descendantAfter = await getRawCommitMessage(repository, 'HEAD')
    assert.equal(descendantAfter, descendantRaw)
    const targetAfter = await getRawCommitMessage(repository, 'HEAD~1')
    assert.equal(targetAfter, 'Second reworded\n\n#99 target hash\n')
  })

  it('extractEditableCommitMessage strips space-before-separator co-author trailers and matches git log --no-divider around --- dividers', async t => {
    const repository = await setupEmptyRepositoryDefaultMain(t)

    // Case 1: Space/tab before separator + whitespace-only separator line,
    // followed by toggling co-authors off and saving via reword()
    const rawSpaceSep = [
      'Pair commit',
      '',
      'Implemented feature.',
      '   ',
      'Co-authored-by \t : Valid Dev <valid@example.com>',
      'Co-authored-by :',
      '  Folded Dev <folded@example.com>',
      'Signed-off-by: Maintainer <m@example.com>',
      '   ',
    ].join('\n')

    await writeFile(Path.join(repository.path, 'pair.txt'), 'pair\n')
    await exec(['add', 'pair.txt'], repository.path)
    await exec(['commit', '--cleanup=verbatim', '-F', '-'], repository.path, {
      stdin: rawSpaceSep,
    })
    const head = await getCommit(repository, 'HEAD')
    assert.ok(head)

    const editable = await extractEditableCommitMessage(
      repository,
      rawSpaceSep,
      true
    )
    assert.deepEqual(
      editable.coAuthors.map(a => `${a.name} <${a.email}>`),
      ['Valid Dev <valid@example.com>', 'Folded Dev <folded@example.com>']
    )
    assert.equal(
      editable.description,
      'Implemented feature.\n   \nSigned-off-by: Maintainer <m@example.com>'
    )

    // Simulate user toggling "Remove Co-Authors" (trailers: []) and saving
    const savedMsg = await formatCommitMessage(repository, {
      summary: editable.summary,
      description: editable.description,
      trailers: [],
    })
    await reword(repository, head, null, savedMsg)
    const rawAfterSave = await getRawCommitMessage(repository, 'HEAD')
    assert.ok(rawAfterSave !== null)
    assert.ok(!/co-authored-by/i.test(rawAfterSave))
    assert.ok(
      rawAfterSave.includes('Signed-off-by: Maintainer <m@example.com>')
    )

    // Case 2: Co-authored-by before a `---` divider followed by later paragraphs
    // is NOT a commit trailer in `git log %(trailers)` or `mergeTrailers --no-divider`,
    // so it must not be extracted as a ghost co-author chip while remaining in description.
    const rawDivider = [
      'Commit with divider',
      '',
      'Intro.',
      '',
      'Co-authored-by: Valid Dev <valid@example.com>',
      '---',
      'Later paragraph.',
      '',
      'Final paragraph.',
    ].join('\n')
    const editableDivider = await extractEditableCommitMessage(
      repository,
      rawDivider,
      true
    )
    assert.deepEqual(editableDivider.coAuthors, [])
    assert.equal(
      editableDivider.description,
      [
        'Intro.',
        '',
        'Co-authored-by: Valid Dev <valid@example.com>',
        '---',
        'Later paragraph.',
        '',
        'Final paragraph.',
      ].join('\n')
    )

    // Case 3: Real co-author trailer AFTER a `---` divider at the end of the message
    // IS extracted and stripped cleanly so toggling off removes it on save.
    const rawAfterDivider = [
      'Commit with trailing co-author after divider',
      '',
      'Intro.',
      '---',
      'Notes.',
      '',
      'Co-authored-by : After Divider <after@example.com>',
    ].join('\n')
    const editableAfterDiv = await extractEditableCommitMessage(
      repository,
      rawAfterDivider,
      true
    )
    assert.deepEqual(
      editableAfterDiv.coAuthors.map(a => `${a.name} <${a.email}>`),
      ['After Divider <after@example.com>']
    )
    assert.equal(editableAfterDiv.description, 'Intro.\n---\nNotes.')
  })
})
