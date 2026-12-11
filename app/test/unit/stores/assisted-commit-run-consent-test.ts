import assert from 'node:assert'
import { describe, it } from 'node:test'
import { mkdir, readFile, unlink, writeFile } from 'fs/promises'
import { join } from 'path'
import { createAssistedCommitRunHarness } from '../../helpers/assisted-commit-run'
import {
  commitBytes,
  count,
  indexPath,
  optionalBytes,
  rawGit,
  seed,
} from '../../helpers/assisted-commit'
import {
  assistantMessage,
  deferred,
  splitResponse,
  wholeSelectionResponse,
} from '../../helpers/copilot-assisted-commit'
import { PopupType } from '../../../src/models/popup'
import { AssistedCommitError } from '../../../src/lib/git/assisted-commit'
import { getWorkingDirectoryDiff } from '../../../src/lib/git/diff'
import {
  DiffSelection,
  DiffSelectionType,
  DiffType,
} from '../../../src/models/diff'
import {
  CopilotAssistedCommitError,
  CopilotAssistedCommitResponseSchema,
} from '../../../src/lib/copilot-assisted-commit'
import { CopilotError } from '../../../src/lib/copilot-error'
import { ErrorWithMetadata } from '../../../src/lib/error-with-metadata'
import { assistedCommitErrorCauses } from '../../../src/lib/assisted-commit-run'
import { isRepositoryGitPaused } from '../../../src/lib/git/repository-operation'

describe('AppStore assisted commit runs (consent and classification)', () => {
  function awaitPopup(
    h: Awaited<ReturnType<typeof createAssistedCommitRunHarness>>,
    type: PopupType
  ) {
    const ready = deferred<void>()
    const subscription = h.appStore.onDidUpdate(() => {
      if (h.appStore['popupManager'].areTherePopupsOfType(type)) {
        ready.resolve()
      }
    })
    return { promise: ready.promise, subscription }
  }
  it('accepts assisted-specific consent, then performs the correct action without ordinary message generation', async t => {
    let now = 0
    t.mock.method(performance, 'now', () => now)
    const source = await seed(t, { 'file.txt': 'before\n' })
    await writeFile(join(source.path, 'file.txt'), 'after\n')
    const h = await createAssistedCommitRunHarness(t)
    const repository = await h.register(source)
    h.propose.mock.mockImplementation(async (_account, analysis) => {
      now += 70000
      return wholeSelectionResponse(analysis)
    })
    h.assisted.dialogs['lastConsent'] = null
    const popupReady = awaitPopup(h, PopupType.AssistedCommitDisclaimer)
    t.after(() => popupReady.subscription.dispose())
    const operation = h.dispatcher.createCopilotAssistedCommits(
      repository,
      h.request(repository)
    )
    await popupReady.promise
    assert.strictEqual(
      h.state(repository).changesState.assistedCommit.kind,
      'awaiting-consent'
    )
    assert.strictEqual(h.propose.mock.callCount(), 0)
    assert.strictEqual(isRepositoryGitPaused(repository.path), false)
    assert.strictEqual(await count(repository), 1)
    const popup = h.appStore['popupManager'].currentPopup
    assert.ok(popup?.type === PopupType.AssistedCommitDisclaimer)
    now += 200000
    popup.onAccepted()
    const result = await operation
    const measures = await h.measures()
    assert.strictEqual(measures.copilotAssistedCommitOver15sCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitOver30sCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitOver60sCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitOver120sCount, 0)
    assert.strictEqual(result.kind, 'local-ready')
    assert.strictEqual(h.propose.mock.callCount(), 1)
    assert.strictEqual(await count(repository), 2)
    assert.strictEqual(
      h.appStore['commitMessageGenerationDisclaimerLastSeen'],
      null
    )
    assert.ok(h.assisted.dialogs['lastConsent'] !== null)
  })

  for (const action of [
    'decline',
    'cancel',
    'stale-selection',
    'stale-options',
  ] as const) {
    it(`starts nothing when assisted consent is ${action}`, async t => {
      const source = await seed(t, { 'one.txt': 'one\n', 'two.txt': 'two\n' })
      await writeFile(join(source.path, 'one.txt'), 'ONE\n')
      await writeFile(join(source.path, 'two.txt'), 'TWO\n')
      const h = await createAssistedCommitRunHarness(t)
      const repository = await h.register(source)
      h.assisted.dialogs['lastConsent'] = null
      const originalIndex = await optionalBytes(await indexPath(repository))
      const popupReady = awaitPopup(h, PopupType.AssistedCommitDisclaimer)
      t.after(() => popupReady.subscription.dispose())
      const operation = h.dispatcher.createCopilotAssistedCommits(
        repository,
        h.request(repository)
      )
      await popupReady.promise
      const popup = h.appStore['popupManager'].currentPopup
      assert.ok(popup?.type === PopupType.AssistedCommitDisclaimer)
      if (action === 'decline') {
        assert.ok(popup.id !== undefined)
        h.dispatcher.closePopupById(popup.id)
      } else if (action === 'cancel') {
        h.cancel(repository)
      } else {
        if (action === 'stale-selection') {
          h.stores.repositoryStateCache.updateChangesState(
            repository,
            state => ({
              workingDirectory:
                state.workingDirectory.withIncludeAllFiles(false),
            })
          )
        } else {
          h.stores.repositoryStateCache.update(repository, () => ({
            signOffCommits: true,
          }))
        }

        popup.onAccepted()
      }
      const result = await operation
      assert.strictEqual(
        result.kind,
        action === 'decline'
          ? 'declined'
          : action === 'cancel'
          ? 'cancelled'
          : 'error'
      )
      const measures = await h.measures()
      assert.strictEqual(measures.copilotAssistedCommitStartedCount, 1)
      assert.strictEqual(measures.copilotAssistedCommitPlanningStartedCount, 0)
      assert.strictEqual(
        measures.copilotAssistedCommitConsentDeclinedCount,
        action === 'decline' ? 1 : 0
      )
      assert.strictEqual(
        measures.copilotAssistedCommitCancelledCount,
        action === 'cancel' ? 1 : 0
      )
      assert.strictEqual(
        measures.copilotAssistedCommitErrorCount,
        action.startsWith('stale-') ? 1 : 0
      )
      assert.strictEqual(h.propose.mock.callCount(), 0)
      assert.strictEqual(await count(repository), 1)
      assert.deepStrictEqual(
        await optionalBytes(await indexPath(repository)),
        originalIndex
      )
      assert.strictEqual(h.state(repository).isCommitting, false)
    })
  }

  it('rejects selected content changed while consent is open without capturing or analyzing it', async t => {
    const source = await seed(t, { file: 'before\n' })
    await writeFile(join(source.path, 'file'), 'selected\n')
    const h = await createAssistedCommitRunHarness(t)
    const repository = await h.register(source)
    h.assisted.dialogs['lastConsent'] = null
    const popupReady = awaitPopup(h, PopupType.AssistedCommitDisclaimer)
    t.after(() => popupReady.subscription.dispose())
    const operation = h.dispatcher.createCopilotAssistedCommits(
      repository,
      h.request(repository)
    )
    await popupReady.promise
    await writeFile(join(repository.path, 'file'), 'new user content\n')
    const popup = h.appStore['popupManager'].currentPopup
    assert.ok(popup?.type === PopupType.AssistedCommitDisclaimer)
    popup.onAccepted()
    const result = await operation
    assert.strictEqual(result.kind, 'error')
    assert.strictEqual(h.propose.mock.callCount(), 0)
    assert.strictEqual(await count(repository), 1)
    assert.strictEqual(
      await readFile(join(repository.path, 'file'), 'utf8'),
      'new user content\n'
    )
  })

  it('keeps consent fresh for 30 days but never shares manual-generation consent', async t => {
    const source = await seed(t, { 'file.txt': 'before\n' })
    await writeFile(join(source.path, 'file.txt'), 'after\n')
    const h = await createAssistedCommitRunHarness(t)
    const repository = await h.register(source)
    h.assisted.dialogs['lastConsent'] = Date.now() - 29 * 24 * 60 * 60 * 1000
    assert.strictEqual(
      (
        await h.dispatcher.createCopilotAssistedCommits(
          repository,
          h.request(repository)
        )
      ).kind,
      'local-ready'
    )
    await writeFile(join(source.path, 'file.txt'), 'again\n')
    await h.appStore._loadStatus(repository)
    h.assisted.dialogs['lastConsent'] = Date.now() - 31 * 24 * 60 * 60 * 1000
    h.appStore['commitMessageGenerationDisclaimerLastSeen'] = Date.now()
    const popupReady = awaitPopup(h, PopupType.AssistedCommitDisclaimer)
    t.after(() => popupReady.subscription.dispose())
    const operation = h.dispatcher.createCopilotAssistedCommits(
      repository,
      h.request(repository)
    )
    await popupReady.promise
    h.cancel(repository)
    assert.strictEqual((await operation).kind, 'cancelled')
  })

  it('captures different same-file hunks exactly once while excluding an unselected hunk', async t => {
    const base = Array.from({ length: 70 }, (_, index) => `line ${index + 1}\n`)
    const source = await seed(t, { 'file.txt': base.join('') })
    const changed = [...base]
    changed[1] = 'selected first\n'
    changed[30] = 'selected second\n'
    changed[60] = 'UNSELECTED\n'
    await writeFile(join(source.path, 'file.txt'), changed.join(''))
    const h = await createAssistedCommitRunHarness(t)
    const repository = await h.register(source)
    const file = h.request(repository).files[0]
    const diff = await getWorkingDirectoryDiff(repository, file)
    assert.ok(diff.kind === DiffType.Text)
    let selection = DiffSelection.fromInitialSelection(DiffSelectionType.None)
    for (const hunk of diff.hunks.slice(0, 2)) {
      for (const [index, line] of hunk.lines.entries()) {
        if (line.isIncludeableLine()) {
          selection = selection.withLineSelection(
            hunk.unifiedDiffStart + index,
            true
          )
        }
      }
    }
    await h.dispatcher.changeFileLineSelection(repository, file, selection)
    h.propose.mock.mockImplementation(async (_account, analysis) => {
      assert.strictEqual(analysis.changes.length, 2)
      assert.ok(
        analysis.changes.every(change => !change.diff.includes('UNSELECTED'))
      )
      return splitResponse(analysis)
    })
    const result = await h.dispatcher.createCopilotAssistedCommits(
      repository,
      h.request(repository)
    )
    assert.strictEqual(result.kind, 'local-ready')
    assert.strictEqual(await count(repository), 3)
    const expected = [...base]
    expected[1] = changed[1]
    expected[30] = changed[30]
    assert.deepStrictEqual(
      await commitBytes(repository, 'HEAD', 'file.txt'),
      Buffer.from(expected.join(''))
    )
    assert.strictEqual(
      await readFile(join(repository.path, 'file.txt'), 'utf8'),
      changed.join('')
    )
    assert.ok(
      h
        .state(repository)
        .changesState.workingDirectory.files.every(
          file => file.selection.getSelectionType() === DiffSelectionType.None
        )
    )
  })

  it('uses one fresh entire-selection message for a valid but unsafe split through the real planner adapter', async t => {
    const source = await seed(t, { replaced: 'old file\n' })
    await unlink(join(source.path, 'replaced'))
    await mkdir(join(source.path, 'replaced'))
    await writeFile(join(source.path, 'replaced', 'child'), 'new child\n')
    const h = await createAssistedCommitRunHarness(t)
    const repository = await h.register(source)
    h.propose.mock.restore()
    h.planner.send.mock.mockImplementation(async options => {
      assert.strictEqual(
        options.responseSchema,
        CopilotAssistedCommitResponseSchema
      )
      const analysis = h.assisted.state['runs'].get(repository.id)?.snapshot
        ?.analysis
      assert.ok(analysis)
      const addition = analysis.changes.find(
        change => change.path === 'replaced/child'
      )
      const deletion = analysis.changes.find(
        change => change.path === 'replaced'
      )
      assert.ok(addition && deletion)
      const content =
        h.planner.send.mock.callCount() === 0
          ? {
              kind: 'plan',
              snapshotId: analysis.snapshotId,
              commits: [
                { title: 'Add child alone', changeIds: [addition.id] },
                { title: 'Delete file alone', changeIds: [deletion.id] },
              ],
            }
          : wholeSelectionResponse(
              analysis,
              'Replace old file with child directory'
            )
      assert.ok(options.prompt.includes('replaced'))
      return assistantMessage(JSON.stringify({ result: content }))
    })
    const result = await h.dispatcher.createCopilotAssistedCommits(
      repository,
      h.request(repository)
    )
    if (result.kind === 'error') {
      assert.fail(
        assistedCommitErrorCauses(result.error)
          .map(cause => (cause instanceof Error ? cause.stack : String(cause)))
          .join('\n')
      )
    }
    assert.strictEqual(result.kind, 'local-ready')
    assert.strictEqual(h.planner.send.mock.callCount(), 2)
    const measures = await h.measures()
    assert.strictEqual(measures.copilotAssistedCommitPlanningStartedCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitPlanValidatedCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitPlanRejectedCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitFallbackCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitAcceptedCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitErrorCount, 0)
    assert.strictEqual(await count(repository), 2)
    assert.strictEqual(
      await rawGit(repository, ['show', '-s', '--format=%s', 'HEAD']),
      'Replace old file with child directory'
    )
  })

  it('never treats invalid ownership, model quota, cleanup failure or wrapped cancellation as success', async t => {
    const source = await seed(t, { 'file.txt': 'before\n' })
    await writeFile(join(source.path, 'file.txt'), 'after\n')
    const h = await createAssistedCommitRunHarness(t)
    const repository = await h.register(source)
    const originalIndex = await optionalBytes(await indexPath(repository))
    h.propose.mock.mockImplementation(async (_account, analysis) => ({
      ...wholeSelectionResponse(analysis),
      commits: [{ title: 'Invalid', changeIds: ['unknown-id'] }],
    }))
    assert.strictEqual(
      (
        await h.dispatcher.createCopilotAssistedCommits(
          repository,
          h.request(repository)
        )
      ).kind,
      'error'
    )
    assert.strictEqual(h.propose.mock.callCount(), 1)
    const payment = new CopilotError('Quota reached', 402, {
      paymentRequiredErrorCode: 'quota_exceeded',
      retryAfter: '60',
    })
    h.propose.mock.mockImplementation(async () => {
      throw new Error('SDK failed', { cause: payment })
    })
    const quota = await h.dispatcher.createCopilotAssistedCommits(
      repository,
      h.request(repository)
    )
    assert.strictEqual(quota.kind, 'error')
    if (quota.kind === 'error') {
      assert.ok(assistedCommitErrorCauses(quota.error).includes(payment))
    }
    h.propose.mock.mockImplementation(async () => {
      throw new CopilotAssistedCommitError(
        'cleanup-failed',
        'SDK cleanup failed',
        {
          cause: new CopilotAssistedCommitError('cancelled', 'Cancelled'),
          cleanupErrors: [new Error('FS cleanup failed')],
        }
      )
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
    h.propose.mock.mockImplementation(async () => {
      h.cancel(repository)
      throw new Error('SDK wrapper', {
        cause: new CopilotAssistedCommitError('cancelled', 'Cancelled'),
      })
    })
    assert.strictEqual(
      (
        await h.dispatcher.createCopilotAssistedCommits(
          repository,
          h.request(repository)
        )
      ).kind,
      'cancelled'
    )
    assert.strictEqual(await count(repository), 1)
    assert.deepStrictEqual(
      await optionalBytes(await indexPath(repository)),
      originalIndex
    )
    assert.strictEqual(h.commits.mock.callCount(), 0)
    const measures = await h.measures()
    assert.strictEqual(measures.copilotAssistedCommitStartedCount, 4)
    assert.strictEqual(measures.copilotAssistedCommitPlanRejectedCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitErrorCount, 3)
    assert.strictEqual(measures.copilotAssistedCommitErrorInvalidPlanCount, 1)
    assert.strictEqual(
      measures.copilotAssistedCommitErrorQuotaOrBillingCount,
      1
    )
    assert.strictEqual(measures.copilotAssistedCommitErrorRecoveryCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitCancelledCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitAcceptedCount, 0)
  })

  it('classifies settlement failures by the recovery-enriched failure outcome', async t => {
    const source = await seed(t, { 'file.txt': 'before\n' })
    await writeFile(join(source.path, 'file.txt'), 'after\n')
    const h = await createAssistedCommitRunHarness(t)
    const repository = await h.register(source)
    const recovery = h.assisted.recovery
    const handleFailure = recovery.handleFailure
    const finish = recovery.finish
    const settlementError = new Error('Settlement failed')
    t.mock.method(
      recovery,
      'handleFailure',
      async (...args: Parameters<typeof handleFailure>) => {
        const failure = await handleFailure(...args)
        if (failure.outcome.kind !== 'error') {
          return failure
        }
        const enriched = new AssistedCommitError(
          'recovery-failed',
          'Rollback failed',
          { cause: failure.outcome.error }
        )
        return {
          ...failure,
          outcome: {
            kind: 'error' as const,
            error: new ErrorWithMetadata(enriched, {}),
          },
        }
      }
    )
    t.mock.method(
      recovery,
      'finish',
      async (...args: Parameters<typeof finish>) => {
        await finish(...args)
        throw settlementError
      }
    )
    h.propose.mock.mockImplementation(
      async (_account, _analysis, _path, options) => {
        options?.onPlanningStarted?.()
        throw new Error('SDK failed')
      }
    )

    await assert.rejects(
      h.dispatcher.createCopilotAssistedCommits(
        repository,
        h.request(repository)
      ),
      error => error === settlementError
    )

    const measures = await h.measures()
    assert.strictEqual(measures.copilotAssistedCommitErrorCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitErrorRecoveryCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitErrorOtherCount, 0)
    assert.strictEqual(measures.copilotAssistedCommitErrorPlanningCount, 1)
  })
})
