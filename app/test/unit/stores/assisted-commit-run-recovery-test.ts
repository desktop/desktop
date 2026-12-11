import assert from 'node:assert'
import { describe, it } from 'node:test'
import { readFile, realpath, rename, writeFile } from 'fs/promises'
import { join } from 'path'
import { createAssistedCommitRunHarness } from '../../helpers/assisted-commit-run'
import {
  commitBytes,
  count,
  indexPath,
  optionalBytes,
  rawGit,
  seed,
  tip,
} from '../../helpers/assisted-commit'
import {
  deferred,
  makeCopilotAccount,
  splitResponse,
  wholeSelectionResponse,
} from '../../helpers/copilot-assisted-commit'
import { DefaultCommitMessage } from '../../../src/models/commit-message'
import { getWorkingDirectoryDiff } from '../../../src/lib/git/diff'
import { git } from '../../../src/lib/git/core'
import {
  DiffLineType,
  DiffSelection,
  DiffSelectionType,
  DiffType,
} from '../../../src/models/diff'
import { assistedCommitErrorCauses } from '../../../src/lib/assisted-commit-run'
import { AccountRequiresSignInError } from '../../../src/lib/credential-sessions'
import { Account } from '../../../src/models/account'
import { Repository } from '../../../src/models/repository'
import { GitHubRepository } from '../../../src/models/github-repository'
import { Owner } from '../../../src/models/owner'
import { RepoRulesInfo } from '../../../src/models/repo-rules'
import {
  isRepositoryGitPaused,
  withRepositoryGitOperation,
} from '../../../src/lib/git/repository-operation'

describe('AppStore assisted commit runs (recovery and rules)', () => {
  it('reconciles changed selected text by original content anchors, never stale line offsets', async t => {
    const base = 'line one\nline two\nline three\nline four\n'
    const source = await seed(t, { 'file.txt': base })
    await writeFile(
      join(source.path, 'file.txt'),
      'line one\nSELECTED\nline three\nUNSELECTED\n'
    )
    const h = await createAssistedCommitRunHarness(t)
    const repository = await h.register(source)
    const file = h.request(repository).files[0]
    const diff = await getWorkingDirectoryDiff(repository, file)
    assert.ok(diff.kind === DiffType.Text)
    let selection = DiffSelection.fromInitialSelection(DiffSelectionType.None)
    for (const hunk of diff.hunks) {
      for (const [index, line] of hunk.lines.entries()) {
        if (line.type === DiffLineType.Add && line.content === 'SELECTED') {
          selection = selection.withLineSelection(
            hunk.unifiedDiffStart + index,
            true
          )
        }
      }
    }
    await h.dispatcher.changeFileLineSelection(repository, file, selection)
    h.propose.mock.mockImplementation(async (_account, analysis) => {
      await writeFile(
        join(repository.path, 'file.txt'),
        'NEW UNSELECTED TOP\nline one\nSELECTED\nline three\nUNSELECTED\n'
      )
      return wholeSelectionResponse(analysis)
    })
    const result = await h.dispatcher.createCopilotAssistedCommits(
      repository,
      h.request(repository)
    )
    assert.strictEqual(result.kind, 'error')
    const currentFile =
      h.state(repository).changesState.workingDirectory.files[0]
    const currentDiff = await getWorkingDirectoryDiff(repository, currentFile)
    assert.ok(currentDiff.kind === DiffType.Text)
    const selected = currentDiff.hunks.flatMap(hunk =>
      hunk.lines
        .filter(
          (line, index) =>
            line.isIncludeableLine() &&
            currentFile.selection.isSelected(hunk.unifiedDiffStart + index)
        )
        .map(line => line.content)
    )
    assert.deepStrictEqual(selected, ['SELECTED'])
    assert.strictEqual(await count(repository), 1)
    assert.strictEqual(
      await readFile(join(repository.path, 'file.txt'), 'utf8'),
      'NEW UNSELECTED TOP\nline one\nSELECTED\nline three\nUNSELECTED\n'
    )
  })

  it('keeps newly renamed/deleted or ambiguous current content excluded, never restoring old bytes', async t => {
    const source = await seed(t, { 'file.txt': 'before\n' })
    await writeFile(join(source.path, 'file.txt'), 'selected\n')
    const h = await createAssistedCommitRunHarness(t)
    const repository = await h.register(source)
    h.propose.mock.mockImplementation(async (_account, analysis) => {
      await rename(
        join(repository.path, 'file.txt'),
        join(repository.path, 'moved.txt')
      )
      return wholeSelectionResponse(analysis)
    })
    assert.strictEqual(
      (
        await h.dispatcher.createCopilotAssistedCommits(
          repository,
          h.request(repository)
        )
      ).kind,
      'error'
    )
    assert.ok(
      h
        .state(repository)
        .changesState.workingDirectory.files.every(
          file => file.selection.getSelectionType() === DiffSelectionType.None
        )
    )
    assert.strictEqual(
      await readFile(join(repository.path, 'moved.txt'), 'utf8'),
      'selected\n'
    )
    assert.strictEqual(await count(repository), 1)
  })

  it('continues through unselected edits and coalesces Desktop status, indicator and diff readers', async t => {
    const source = await seed(t, { selected: 'before\n', other: 'other\n' })
    await writeFile(join(source.path, 'selected'), 'selected\n')
    const h = await createAssistedCommitRunHarness(t)
    const repository = await h.register(source)
    let reader: Promise<unknown> | undefined
    h.propose.mock.mockImplementation(async (_account, analysis) => {
      await writeFile(join(repository.path, 'other'), 'new unselected\n')
      reader = h.appStore._loadStatus(repository)
      await h.appStore._refreshRepository(repository)
      await h.appStore['refreshIndicatorForRepository'](repository)
      await h.appStore['updateChangesWorkingDirectoryDiff'](repository)
      return wholeSelectionResponse(analysis)
    })
    assert.strictEqual(
      (
        await h.dispatcher.createCopilotAssistedCommits(
          repository,
          h.request(repository)
        )
      ).kind,
      'local-ready'
    )
    await reader
    assert.deepStrictEqual(
      await commitBytes(repository, 'HEAD', 'other'),
      Buffer.from('other\n')
    )
    assert.strictEqual(
      await readFile(join(repository.path, 'other'), 'utf8'),
      'new unselected\n'
    )
    assert.ok(
      h
        .state(repository)
        .changesState.workingDirectory.files.some(file => file.path === 'other')
    )
    assert.ok(
      h
        .state(repository)
        .changesState.workingDirectory.files.every(
          file => file.selection.getSelectionType() === DiffSelectionType.None
        )
    )
    assert.strictEqual(isRepositoryGitPaused(repository.path), false)
  })

  it('rejects an in-flight index writer before admission and captures only after it settles', async t => {
    const source = await seed(t, { selected: 'before\n', other: 'before\n' })
    await writeFile(join(source.path, 'selected'), 'after\n')
    const h = await createAssistedCommitRunHarness(t)
    const repository = await h.register(source)
    const entered = deferred<void>()
    const finish = deferred<void>()
    const writer = withRepositoryGitOperation(
      repository.path,
      'mutation',
      async () => {
        entered.resolve()
        await finish.promise
        await git(['add', '--', 'selected'], repository.path, 'existing-stage')
      }
    )
    await entered.promise
    const run = h.dispatcher.createCopilotAssistedCommits(
      repository,
      h.request(repository)
    )
    await new Promise(resolve => setImmediate(resolve))
    assert.strictEqual(h.propose.mock.callCount(), 0)
    assert.strictEqual((await run).kind, 'busy')
    finish.resolve()
    await writer
    assert.strictEqual(
      (
        await h.dispatcher.createCopilotAssistedCommits(
          repository,
          h.request(repository)
        )
      ).kind,
      'local-ready'
    )
  })

  it('keeps repository A and B run state and frozen repository/account intent independent', async t => {
    const first = await seed(t, { file: 'first\n' })
    const second = await seed(t, { file: 'second\n' })
    await writeFile(join(first.path, 'file'), 'FIRST\n')
    await writeFile(join(second.path, 'file'), 'SECOND\n')
    const h = await createAssistedCommitRunHarness(t)
    const repoA = await h.register(first)
    const repoB = await h.register(second)
    const firstPath = await realpath(repoA.path)
    const analyzing = deferred<void>()
    const finish = deferred<void>()
    h.propose.mock.mockImplementation(async (_account, analysis, path) => {
      if (path === firstPath) {
        analyzing.resolve()
        await finish.promise
      }
      return wholeSelectionResponse(
        analysis,
        path === firstPath ? 'First repository' : 'Second repository'
      )
    })
    const runA = h.dispatcher.createCopilotAssistedCommits(
      repoA,
      h.request(repoA)
    )
    await analyzing.promise
    h.appStore['selectedRepository'] = repoB
    assert.strictEqual(h.state(repoB).changesState.assistedCommit.kind, 'idle')
    assert.strictEqual(
      (await h.dispatcher.createCopilotAssistedCommits(repoB, h.request(repoB)))
        .kind,
      'local-ready'
    )
    assert.strictEqual(
      h.state(repoA).changesState.assistedCommit.kind,
      'analyzing'
    )
    finish.resolve()
    assert.strictEqual((await runA).kind, 'local-ready')
    assert.strictEqual(
      await rawGit(repoA, ['show', '-s', '--format=%s', 'HEAD']),
      'First repository'
    )
    assert.strictEqual(
      await rawGit(repoB, ['show', '-s', '--format=%s', 'HEAD']),
      'Second repository'
    )
  })

  for (const change of ['sign-out', 'disabled', 'token'] as const) {
    it(`stops active analysis when authorization becomes ${change}`, async t => {
      const source = await seed(t, { file: 'before\n' })
      await writeFile(join(source.path, 'file'), 'after\n')
      const h = await createAssistedCommitRunHarness(t)
      const repository = await h.register(source)
      h.propose.mock.mockImplementation(async (_account, analysis) => {
        const account = makeCopilotAccount()
        if (change === 'token') {
          await h.stores.accountsStore.addAccount(
            h.appStore['accounts'][0].withToken('changed-token')
          )
        } else {
          h.appStore['accounts'] =
            change === 'sign-out'
              ? []
              : [
                  new Account(
                    account.login,
                    account.endpoint,
                    account.token,
                    account.emails,
                    account.avatarURL,
                    account.id,
                    account.name,
                    account.plan,
                    account.copilotEndpoint,
                    false,
                    account.features,
                    account.copilotLicenseType
                  ),
                ]
        }
        h.assisted.context['abortUnauthorized']()
        return wholeSelectionResponse(analysis)
      })
      const result = await h.dispatcher.createCopilotAssistedCommits(
        repository,
        h.request(repository)
      )
      assert.strictEqual(result.kind, 'error')
      const measures = await h.measures()
      assert.strictEqual(measures.copilotAssistedCommitStartedCount, 1)
      assert.strictEqual(measures.copilotAssistedCommitErrorCount, 1)
      assert.strictEqual(
        measures.copilotAssistedCommitErrorAuthorizationCount,
        1
      )
      assert.strictEqual(measures.copilotAssistedCommitCancelledCount, 0)
      assert.strictEqual(measures.copilotAssistedCommitConsentDeclinedCount, 0)
      assert.strictEqual(measures.copilotAssistedCommitAcceptedCount, 0)
      const run = h.assisted.state.runs.get(repository.id)
      assert.ok(run?.authorizationError)
      assert.strictEqual(run.controller.signal.aborted, true)
      assert.notStrictEqual(run.cancelledByUser, true)
      if (result.kind === 'error') {
        if (change === 'token') {
          assert.ok(
            assistedCommitErrorCauses(result.error).some(
              error => error instanceof AccountRequiresSignInError
            )
          )
        } else {
          assert.match(result.error.message, /Copilot access changed/)
        }
      }
      assert.strictEqual(await count(repository), 1)
      assert.strictEqual(h.state(repository).isCommitting, false)
      assert.strictEqual(h.commits.mock.callCount(), 0)
    })
  }

  it('retains exact recovery ownership on external history interference and safely retries only rollback', async t => {
    const source = await seed(t, { one: 'one\n', two: 'two\n' })
    await writeFile(join(source.path, 'one'), 'ONE\n')
    await writeFile(join(source.path, 'two'), 'TWO\n')
    const h = await createAssistedCommitRunHarness(t)
    const repository = await h.register(source)
    const originalHead = await tip(repository)
    const originalIndex = await optionalBytes(await indexPath(repository))
    const originalTree = await rawGit(repository, [
      'rev-parse',
      `${originalHead}^{tree}`,
    ])
    let runTip: string | undefined
    let externalTip: string | undefined
    const observer = h.assisted.context['progress'].bind(h.assisted.context)
    h.assisted.context['progress'] = async (run, progress) => {
      observer(run, progress)
      if (progress.kind === 'committing' && progress.index === 1) {
        runTip = await tip(repository)
        externalTip = await rawGit(
          repository,
          ['commit-tree', originalTree, '-p', runTip],
          { stdin: 'External work\n' }
        )
        await rawGit(repository, [
          'update-ref',
          'refs/heads/external-work',
          externalTip,
        ])
        await rawGit(repository, ['update-ref', 'HEAD', externalTip, runTip])
      }
    }
    h.propose.mock.mockImplementation(async (_account, analysis) =>
      splitResponse(analysis)
    )
    const result = await h.dispatcher.createCopilotAssistedCommits(
      repository,
      h.request(repository)
    )
    assert.strictEqual(result.kind, 'error')
    const failure = h.state(repository).changesState.assistedCommit
    assert.ok(failure.kind === 'error' && failure.retry === 'recovery')
    assert.ok(failure.recovery?.retryToken)
    assert.strictEqual(failure.recovery.history, 'interfered')
    assert.strictEqual(h.state(repository).isCommitting, true)
    assert.strictEqual(await tip(repository), externalTip)
    await assert.rejects(
      h.dispatcher.setCommitMode(repository, 'manual'),
      /assisted commit run/
    )
    await h.dispatcher.retryCopilotAssistedCommitRecovery(
      repository,
      failure.runId
    )
    assert.strictEqual(await tip(repository), externalTip)
    assert.strictEqual(
      h.state(repository).changesState.assistedCommit.kind,
      'error'
    )
    assert.ok(runTip && externalTip)
    await rawGit(repository, ['update-ref', 'HEAD', runTip, externalTip])
    await h.dispatcher.retryCopilotAssistedCommitRecovery(
      repository,
      failure.runId
    )
    assert.strictEqual(await tip(repository), originalHead)
    assert.strictEqual(
      await rawGit(repository, ['rev-parse', 'refs/heads/external-work']),
      externalTip
    )
    assert.deepStrictEqual(
      await optionalBytes(await indexPath(repository)),
      originalIndex
    )
    assert.strictEqual(h.state(repository).isCommitting, false)
    assert.strictEqual(
      h.state(repository).changesState.assistedCommit.kind,
      'idle'
    )
    assert.strictEqual(h.propose.mock.callCount(), 1)
    assert.strictEqual(h.commits.mock.callCount(), 0)
    const measures = await h.measures()
    assert.strictEqual(measures.copilotAssistedCommitStartedCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitErrorCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitRepositoryChangedCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitRecoveryRequiredCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitRecoveryAttemptCount, 3)
    assert.strictEqual(measures.copilotAssistedCommitErrorRecoveryCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitErrorExecutionCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitRecoveryErrorCount, 2)
    assert.strictEqual(measures.copilotAssistedCommitRecoverySuccessCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitAcceptedCount, 0)
  })

  it('preserves externally changed index bytes and reports retained recovery instead of overwriting them', async t => {
    const source = await seed(t, {
      one: 'one\n',
      two: 'two\n',
      other: 'other\n',
    })
    await writeFile(join(source.path, 'one'), 'changed one\n')
    await writeFile(join(source.path, 'two'), 'changed two\n')
    const h = await createAssistedCommitRunHarness(t)
    const repository = await h.register(source)
    const originalHead = await tip(repository)
    const originalIndex = await optionalBytes(await indexPath(repository))
    assert.ok(originalIndex)
    let changedIndex: Buffer | undefined
    const observer = h.assisted.context['progress'].bind(h.assisted.context)
    h.assisted.context['progress'] = async (run, progress) => {
      observer(run, progress)
      if (progress.kind === 'committing' && progress.index === 1) {
        changedIndex = Buffer.concat([
          originalIndex,
          Buffer.from('external-index-change'),
        ])
        await writeFile(await indexPath(repository), changedIndex)
      }
    }
    h.propose.mock.mockImplementation(async (_account, analysis) =>
      splitResponse(analysis)
    )
    assert.strictEqual(
      (
        await h.dispatcher.createCopilotAssistedCommits(
          repository,
          h.request(repository)
        )
      ).kind,
      'error'
    )
    const failure = h.state(repository).changesState.assistedCommit
    assert.ok(
      failure.kind === 'error' && failure.recovery?.index === 'interfered'
    )
    assert.deepStrictEqual(
      await optionalBytes(await indexPath(repository)),
      changedIndex
    )
    assert.strictEqual(await tip(repository), originalHead)
    await writeFile(await indexPath(repository), originalIndex)
    await h.dispatcher.retryCopilotAssistedCommitRecovery(
      repository,
      failure.runId
    )
    const retried = h.state(repository).changesState.assistedCommit
    if (retried.kind === 'error') {
      assert.fail(
        assistedCommitErrorCauses(retried.error)
          .map(cause => (cause instanceof Error ? cause.stack : String(cause)))
          .join('\n')
      )
    }
    assert.strictEqual(
      h.state(repository).changesState.assistedCommit.kind,
      'idle'
    )
    assert.strictEqual(h.commits.mock.callCount(), 0)
  })

  it('retains newer manual drafts edited during analysis and clears filters only on accepted success', async t => {
    const source = await seed(t, { file: 'before\n' })
    await writeFile(join(source.path, 'file'), 'after\n')
    const h = await createAssistedCommitRunHarness(t)
    const repository = await h.register(source)
    h.stores.repositoryStateCache.updateChangesState(repository, state => ({
      fileListFilter: { ...state.fileListFilter, filterText: 'file' },
    }))
    const newer = {
      ...DefaultCommitMessage,
      summary: 'New manual draft',
      description: 'Do not clear',
      timestamp: Date.now(),
    }
    h.propose.mock.mockImplementation(async (_account, analysis) => {
      await h.dispatcher.setCommitMessage(repository, newer)
      assert.strictEqual(
        h.state(repository).changesState.fileListFilter.filterText,
        'file'
      )
      return wholeSelectionResponse(analysis)
    })
    assert.strictEqual(
      (
        await h.dispatcher.createCopilotAssistedCommits(
          repository,
          h.request(repository)
        )
      ).kind,
      'local-ready'
    )
    assert.deepStrictEqual(
      h.state(repository).changesState.commitMessage,
      newer
    )
    assert.strictEqual(
      h.state(repository).changesState.fileListFilter.filterText,
      ''
    )
  })

  it('validates every generated message before history mutation, preserves instruction-shaped bodies, and includes sign-off in rules', async t => {
    const source = await seed(t, { one: 'one\n', two: 'two\n' })
    await writeFile(join(source.path, 'one'), 'ONE\n')
    await writeFile(join(source.path, 'two'), 'TWO\n')
    const h = await createAssistedCommitRunHarness(t)
    const local = await h.register(source)
    const github = new GitHubRepository(
      'synthetic',
      new Owner('synthetic-owner', 'https://api.github.com', 99),
      123,
      false,
      'https://github.com/synthetic-owner/synthetic'
    )
    const repository = new Repository(
      local.path,
      local.id,
      github,
      false,
      null,
      {},
      false,
      local.gitDir,
      local.mainWorktreePath,
      h.appStore['accounts'][0].login
    )
    h.appStore['adoptRepository'](repository)
    await h.appStore._loadStatus(repository)
    const rules = new RepoRulesInfo()
    rules.commitMessagePatterns.push({
      enforced: true,
      rulesetId: 1,
      humanDescription: 'must start with feat:',
      matcher: message => message.startsWith('feat:'),
    })
    h.stores.repositoryStateCache.updateChangesState(repository, () => ({
      currentRepoRulesInfo: rules,
    }))
    h.propose.mock.mockImplementation(async (_account, analysis) => {
      const plan = splitResponse(analysis)
      return {
        ...plan,
        commits:
          plan.kind === 'plan'
            ? plan.commits.map((commit, index) => ({
                ...commit,
                title: index === 0 ? 'feat: first' : 'Invalid second',
              }))
            : [],
      }
    })
    const original = await tip(repository)
    assert.strictEqual(
      (
        await h.dispatcher.createCopilotAssistedCommits(
          repository,
          h.request(repository)
        )
      ).kind,
      'error'
    )
    assert.strictEqual(await tip(repository), original)
    assert.strictEqual(h.commits.mock.callCount(), 0)
    const failedMeasures = await h.measures()
    assert.strictEqual(
      failedMeasures.copilotAssistedCommitErrorInvalidPlanCount,
      1
    )
    assert.strictEqual(
      failedMeasures.copilotAssistedCommitErrorValidationCount,
      1
    )
    rules.commitMessagePatterns.push({
      enforced: true,
      rulesetId: 2,
      humanDescription: 'must include Signed-off-by:',
      matcher: message => message.includes('Signed-off-by:'),
    })
    h.dispatcher.updateCommitOptions(repository, { signOffCommits: true })
    const body =
      'CUSTOM instruction body\n    Preserve indentation\n\nFinal paragraph.'
    h.propose.mock.mockImplementation(async (_account, analysis) => ({
      ...wholeSelectionResponse(
        analysis,
        'feat: follow repository instructions'
      ),
      commits: [
        {
          title: 'feat: follow repository instructions',
          description: body,
          changeIds: analysis.changes.map(change => change.id),
        },
      ],
    }))
    const result = await h.dispatcher.createCopilotAssistedCommits(
      repository,
      h.request(repository)
    )
    if (result.kind === 'error') {
      assert.fail(result.error.message)
    }
    assert.strictEqual(result.kind, 'local-ready')
    const message = await rawGit(repository, [
      'show',
      '-s',
      '--format=%B',
      'HEAD',
    ])
    assert.ok(message.includes(body))
    assert.match(message, /Signed-off-by:/)
  })

  it('keeps progress and Cancel attached to repository identity when refreshed metadata changes its hash', async t => {
    const source = await seed(t, { file: 'before\n' })
    await writeFile(join(source.path, 'file'), 'after\n')
    const h = await createAssistedCommitRunHarness(t)
    const repository = await h.register(source)
    const analyzing = deferred<void>()
    const finish = deferred<void>()
    h.propose.mock.mockImplementation(async (_account, analysis) => {
      analyzing.resolve()
      await finish.promise
      return wholeSelectionResponse(analysis)
    })
    const operation = h.dispatcher.createCopilotAssistedCommits(
      repository,
      h.request(repository)
    )
    await analyzing.promise
    const updated = new Repository(
      repository.path,
      repository.id,
      null,
      false,
      'New alias',
      {},
      false,
      repository.gitDir
    )
    assert.notStrictEqual(updated.hash, repository.hash)
    assert.strictEqual(
      h.state(updated).changesState.assistedCommit.kind,
      'analyzing'
    )
    h.cancel(updated)
    finish.resolve()
    assert.strictEqual((await operation).kind, 'cancelled')
    assert.strictEqual(
      h.state(updated).changesState.assistedCommit.kind,
      'idle'
    )
    assert.strictEqual(await count(repository), 1)
  })

  it('gates unavailable runtime before consent, capture or analysis', async t => {
    const source = await seed(t, { file: 'before\n' })
    await writeFile(join(source.path, 'file'), 'after\n')
    const h = await createAssistedCommitRunHarness(t)
    const repository = await h.register(source)
    h.runtime.mock.mockImplementation(async () => false)
    h.assisted.dialogs['lastConsent'] = null
    const result = await h.dispatcher.createCopilotAssistedCommits(
      repository,
      h.request(repository)
    )
    assert.strictEqual(result.kind, 'error')
    assert.strictEqual(h.propose.mock.callCount(), 0)
    assert.strictEqual(await count(repository), 1)
    assert.strictEqual(isRepositoryGitPaused(repository.path), false)
    assert.strictEqual(h.appStore['popupManager'].currentPopup, null)
  })
})
