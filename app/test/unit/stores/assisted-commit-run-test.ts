import assert from 'node:assert'
import { describe, it } from 'node:test'
import { readFile, writeFile } from 'fs/promises'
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
  assistantMessage,
  deferred,
  splitResponse,
} from '../../helpers/copilot-assisted-commit'
import { DefaultCommitMessage } from '../../../src/models/commit-message'
import { PopupType } from '../../../src/models/popup'
import {
  AssistedCommitError,
  rollbackAssistedCommitTransaction,
} from '../../../src/lib/git/assisted-commit'
import { CopilotAssistedCommitError } from '../../../src/lib/copilot-assisted-commit'
import { assistedCommitErrorCauses } from '../../../src/lib/assisted-commit-run'

describe('AppStore assisted commit runs', () => {
  for (const failure of ['timed-out', 'invalid-response'] as const) {
    it(`classifies ${failure} after real planner dispatch`, async t => {
      const source = await seed(t, { file: 'before\n' })
      await writeFile(join(source.path, 'file'), 'after\n')
      const h = await createAssistedCommitRunHarness(t)
      const repository = await h.register(source)
      h.propose.mock.restore()
      h.planner.send.mock.mockImplementation(async () => {
        if (failure === 'timed-out') {
          throw new CopilotAssistedCommitError('timed-out', 'Synthetic timeout')
        }
        return assistantMessage('Not a valid response')
      })
      const outcome = await h.dispatcher.createCopilotAssistedCommits(
        repository,
        h.request(repository)
      )
      assert.strictEqual(outcome.kind, 'error')
      const measures = await h.measures()
      assert.strictEqual(measures.copilotAssistedCommitErrorCount, 1)
      assert.strictEqual(measures.copilotAssistedCommitErrorPlanningCount, 1)
      assert.strictEqual(
        measures.copilotAssistedCommitErrorBeforePlanningCount,
        0
      )
      assert.strictEqual(
        measures.copilotAssistedCommitErrorTimeoutCount,
        failure === 'timed-out' ? 1 : 0
      )
      assert.strictEqual(
        measures.copilotAssistedCommitErrorInvalidPlanCount,
        failure === 'invalid-response' ? 1 : 0
      )
    })
  }

  for (const failure of ['prompt-too-large', 'session-setup'] as const) {
    it(`does not count model planning when ${failure} prevents request dispatch`, async t => {
      const source = await seed(t, { one: 'before\n', two: 'before\n' })
      const selected =
        failure === 'prompt-too-large'
          ? `${'x'.repeat(2200000)}\n`
          : 'selected\n'
      await writeFile(join(source.path, 'one'), selected)
      await writeFile(join(source.path, 'two'), selected)
      const h = await createAssistedCommitRunHarness(t)
      const repository = await h.register(source)
      h.propose.mock.restore()
      const setupError = new Error('Synthetic session setup failure')
      if (failure === 'session-setup') {
        h.planner.createSession.mock.mockImplementation(async () => {
          throw setupError
        })
      }
      const outcome = await h.dispatcher.createCopilotAssistedCommits(
        repository,
        h.request(repository)
      )
      assert.strictEqual(outcome.kind, 'error')
      if (outcome.kind === 'error') {
        assert.ok(
          assistedCommitErrorCauses(outcome.error).some(error =>
            failure === 'prompt-too-large'
              ? error instanceof CopilotAssistedCommitError &&
                error.code === 'prompt-too-large'
              : error === setupError
          )
        )
      }
      assert.strictEqual(h.planner.send.mock.callCount(), 0)
      const measures = await h.measures()
      assert.strictEqual(measures.copilotAssistedCommitStartedCount, 1)
      assert.strictEqual(measures.copilotAssistedCommitPlanningStartedCount, 0)
      assert.strictEqual(measures.copilotAssistedCommitErrorCount, 1)
      assert.strictEqual(
        measures.copilotAssistedCommitErrorBeforePlanningCount,
        1
      )
      assert.strictEqual(
        measures.copilotAssistedCommitErrorInvalidRequestCount,
        failure === 'prompt-too-large' ? 1 : 0
      )
      assert.strictEqual(
        measures.copilotAssistedCommitErrorOtherCount,
        failure === 'session-setup' ? 1 : 0
      )
      assert.strictEqual(measures.copilotAssistedCommitAcceptedCount, 0)
    })
  }

  it('awaits one real selected-only commit, preserves the manual draft, and finalizes its capability', async t => {
    const source = await seed(t, {
      'selected.txt': 'before\n',
      'other.txt': 'other before\n',
    })
    await writeFile(join(source.path, 'selected.txt'), 'selected after\n')
    await writeFile(join(source.path, 'other.txt'), 'other after\n')
    const h = await createAssistedCommitRunHarness(t)
    const repository = await h.register(source)
    const other = h
      .state(repository)
      .changesState.workingDirectory.files.find(
        file => file.path === 'other.txt'
      )
    assert.ok(other)
    await h.dispatcher.changeFileIncluded(repository, other, false)
    const draft = {
      ...DefaultCommitMessage,
      summary: 'Saved manual title',
      description: 'Saved manual body',
      timestamp: Date.now(),
    }
    await h.dispatcher.setCommitMessage(repository, draft)
    const result = await h.dispatcher.createCopilotAssistedCommits(
      repository,
      h.request(repository)
    )
    assert.strictEqual(result.kind, 'local-ready')
    assert.strictEqual(await count(repository), 2)
    assert.strictEqual(h.propose.mock.callCount(), 1)
    assert.strictEqual(h.commits.mock.callCount(), 1)
    const measures = await h.measures()
    assert.strictEqual(measures.copilotAssistedCommitStartedCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitPlanningStartedCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitPlanValidatedCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitExecutionStartedCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitAcceptedCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitCreatedCommitCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitMultiCommitRunCount, 0)
    assert.strictEqual(measures.copilotAssistedCommitFallbackCount, 0)
    assert.strictEqual(measures.copilotAssistedCommitErrorCount, 0)
    assert.strictEqual(
      Object.entries(measures)
        .filter(([key]) => /^copilotAssistedCommitError.+Count$/.test(key))
        .reduce((sum, [, value]) => sum + Number(value), 0),
      0
    )
    assert.strictEqual(measures.copilotAssistedCommitRecoveryAttemptCount, 0)
    assert.strictEqual(measures.manualCommitWorkflowCount, 0)
    assert.strictEqual(h.state(repository).isCommitting, false)
    assert.strictEqual(
      h.state(repository).changesState.assistedCommit.kind,
      'idle'
    )
    assert.deepStrictEqual(
      h.state(repository).changesState.commitMessage,
      draft
    )
    assert.deepStrictEqual(
      await commitBytes(repository, 'HEAD', 'selected.txt'),
      Buffer.from('selected after\n')
    )
    assert.deepStrictEqual(
      await commitBytes(repository, 'HEAD', 'other.txt'),
      Buffer.from('other before\n')
    )
    assert.strictEqual(
      await readFile(join(repository.path, 'other.txt'), 'utf8'),
      'other after\n'
    )
    if (result.kind === 'local-ready') {
      await assert.rejects(
        rollbackAssistedCommitTransaction(result.result),
        error =>
          error instanceof AssistedCommitError && error.code === 'disposed'
      )
    }
  })

  it('executes a complete multi-commit plan and applies trailers and sign-off to every commit', async t => {
    const source = await seed(t, {
      'one.txt': 'one before\n',
      'two.txt': 'two before\n',
    })
    await writeFile(join(source.path, 'one.txt'), 'one after\n')
    await writeFile(join(source.path, 'two.txt'), 'two after\n')
    const h = await createAssistedCommitRunHarness(t)
    const repository = await h.register(source)
    h.propose.mock.mockImplementation(async (_account, analysis) =>
      splitResponse(analysis)
    )
    h.dispatcher.updateCommitOptions(repository, { signOffCommits: true })
    const input = h.request(repository, {
      trailers: [
        {
          token: 'Co-Authored-By',
          value: 'Known Author <known@example.invalid>',
        },
      ],
    })
    const result = await h.dispatcher.createCopilotAssistedCommits(
      repository,
      input
    )
    assert.strictEqual(result.kind, 'local-ready')
    assert.strictEqual(await count(repository), 3)
    assert.strictEqual(h.commits.mock.callCount(), 2)
    const measures = await h.measures()
    assert.strictEqual(measures.copilotAssistedCommitAcceptedCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitCreatedCommitCount, 2)
    assert.strictEqual(measures.copilotAssistedCommitMultiCommitRunCount, 1)
    assert.strictEqual(measures.manualCommitWorkflowCount, 0)
    if (result.kind === 'local-ready') {
      for (const sha of result.result.commits) {
        const message = await rawGit(repository, [
          'show',
          '-s',
          '--format=%B',
          sha,
        ])
        assert.match(
          message,
          /Co-Authored-By: Known Author <known@example.invalid>/
        )
        assert.match(message, /Signed-off-by:/)
      }
    }
    assert.strictEqual(
      await readFile(join(repository.path, 'one.txt'), 'utf8'),
      'one after\n'
    )
    assert.strictEqual(
      await readFile(join(repository.path, 'two.txt'), 'utf8'),
      'two after\n'
    )
  })

  it('creates Empty commit without consent, credentials, a model, or manual-draft changes', async t => {
    const source = await seed(t, { 'unselected.txt': 'before\n' })
    await writeFile(join(source.path, 'unselected.txt'), 'unselected after\n')
    const h = await createAssistedCommitRunHarness(t)
    const repository = await h.register(source)
    await h.dispatcher.changeIncludeAllFiles(repository, false)
    h.dispatcher.updateCommitOptions(repository, { allowEmptyCommit: true })
    h.assisted.dialogs['lastConsent'] = null
    const draft = {
      ...DefaultCommitMessage,
      summary: 'Manual draft',
      description: 'Keep this',
      timestamp: Date.now(),
    }
    await h.dispatcher.setCommitMessage(repository, draft)
    const result = await h.dispatcher.createCopilotAssistedCommits(
      repository,
      h.request(repository)
    )
    assert.strictEqual(result.kind, 'local-ready')
    assert.strictEqual(
      await rawGit(repository, ['show', '-s', '--format=%s', 'HEAD']),
      'Empty commit'
    )
    assert.strictEqual(h.propose.mock.callCount(), 0)
    assert.strictEqual(h.planner.createClient.mock.callCount(), 0)
    const measures = await h.measures()
    assert.strictEqual(measures.copilotAssistedCommitEmptyCommitCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitStartedCount, 0)
    assert.strictEqual(measures.copilotAssistedCommitPlanningStartedCount, 0)
    assert.strictEqual(measures.copilotAssistedCommitPlanValidatedCount, 0)
    assert.strictEqual(measures.copilotAssistedCommitExecutionStartedCount, 0)
    assert.strictEqual(measures.copilotAssistedCommitAcceptedCount, 0)
    assert.strictEqual(measures.copilotAssistedCommitCreatedCommitCount, 0)
    assert.strictEqual(measures.manualCommitWorkflowCount, 0)
    assert.strictEqual(
      h.appStore['popupManager'].areTherePopupsOfType(
        PopupType.AssistedCommitDisclaimer
      ),
      false
    )
    assert.deepStrictEqual(
      h.state(repository).changesState.commitMessage,
      draft
    )
    assert.strictEqual(h.state(repository).allowEmptyCommit, false)
    assert.deepStrictEqual(
      await commitBytes(repository, 'HEAD', 'unselected.txt'),
      Buffer.from('before\n')
    )
    assert.strictEqual(
      await readFile(join(repository.path, 'unselected.txt'), 'utf8'),
      'unselected after\n'
    )
  })

  it('blocks duplicate and competing backend actions while analysis is pending', async t => {
    const source = await seed(t, { 'file.txt': 'before\n' })
    await writeFile(join(source.path, 'file.txt'), 'after\n')
    const h = await createAssistedCommitRunHarness(t)
    const repository = await h.register(source)
    const analyzing = deferred<void>()
    const stop = deferred<void>()
    h.propose.mock.mockImplementation(
      async (_account, analysis, _path, options) => {
        analyzing.resolve()
        await stop.promise
        if (options?.signal?.aborted) {
          throw new AssistedCommitError(
            'cancelled',
            'Cancelled synthetic analysis'
          )
        }
        return splitResponse(analysis)
      }
    )
    const run = h.dispatcher.createCopilotAssistedCommits(
      repository,
      h.request(repository)
    )
    await analyzing.promise
    assert.strictEqual(
      (
        await h.dispatcher.createCopilotAssistedCommits(
          repository,
          h.request(repository)
        )
      ).kind,
      'busy'
    )
    await assert.rejects(
      h.dispatcher.setCommitMode(repository, 'manual'),
      /assisted commit run/
    )
    await assert.rejects(
      h.dispatcher.setPushAfterCommit(repository, true),
      /assisted commit run/
    )
    await assert.rejects(
      h.dispatcher.updateCommitOptions(repository, {
        allowEmptyCommit: true,
      }),
      /assisted commit run/
    )
    await assert.rejects(
      h.appStore._discardChanges(
        repository,
        h.request(repository).files,
        false
      ),
      /assisted commit run/
    )
    const commit = h.state(repository).commitLookup.values().next().value
    assert.ok(commit)
    await assert.rejects(
      h.appStore._undoCommit(repository, commit, false),
      /assisted commit run/
    )
    h.cancel(repository)
    stop.resolve()
    assert.strictEqual((await run).kind, 'cancelled')
    const measures = await h.measures()
    assert.strictEqual(measures.copilotAssistedCommitStartedCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitCancelledCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitErrorCount, 0)
    assert.strictEqual(measures.copilotAssistedCommitAcceptedCount, 0)
    assert.strictEqual(await count(repository), 1)
    assert.strictEqual(h.commits.mock.callCount(), 0)
    assert.strictEqual(h.state(repository).isCommitting, false)
  })

  it('cancel after the first commit removes every run commit and restores the original index and selection', async t => {
    const source = await seed(t, {
      'one.txt': 'before one\n',
      'two.txt': 'before two\n',
    })
    await writeFile(join(source.path, 'one.txt'), 'after one\n')
    await writeFile(join(source.path, 'two.txt'), 'after two\n')
    await rawGit(source, ['add', '--', 'two.txt'])
    const h = await createAssistedCommitRunHarness(t)
    const repository = await h.register(source)
    const originalHead = await tip(repository)
    const originalIndex = await optionalBytes(await indexPath(repository))
    const originalSelections = h
      .request(repository)
      .files.map(file => file.selection)
    h.propose.mock.mockImplementation(async (_account, analysis) =>
      splitResponse(analysis)
    )
    const subscription = h.appStore.onDidUpdate(() => {
      const state = h.state(repository).changesState.assistedCommit
      if (state.kind === 'committing' && state.index === 1) {
        h.cancel(repository)
      }
    })
    t.after(() => subscription.dispose())
    const result = await h.dispatcher.createCopilotAssistedCommits(
      repository,
      h.request(repository)
    )
    assert.strictEqual(result.kind, 'cancelled')
    assert.strictEqual(await tip(repository), originalHead)
    const measures = await h.measures()
    assert.strictEqual(measures.copilotAssistedCommitAcceptedCount, 0)
    assert.strictEqual(measures.copilotAssistedCommitCreatedCommitCount, 0)
    assert.strictEqual(measures.copilotAssistedCommitCancelledCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitRecoveryAttemptCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitRecoverySuccessCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitRecoveryErrorCount, 0)
    assert.deepStrictEqual(
      await optionalBytes(await indexPath(repository)),
      originalIndex
    )
    assert.strictEqual(h.commits.mock.callCount(), 0)
    assert.strictEqual(
      h.state(repository).changesState.assistedCommit.kind,
      'idle'
    )
    h.request(repository).files.forEach((file, index) =>
      assert.ok(file.selection.equals(originalSelections[index]))
    )
    assert.strictEqual(
      await readFile(join(repository.path, 'one.txt'), 'utf8'),
      'after one\n'
    )
    assert.strictEqual(
      await readFile(join(repository.path, 'two.txt'), 'utf8'),
      'after two\n'
    )
  })

  it('Cancel after successful execution but before ready rolls back the successful result', async t => {
    const source = await seed(t, { 'file.txt': 'before\n' })
    await writeFile(join(source.path, 'file.txt'), 'after\n')
    const h = await createAssistedCommitRunHarness(t)
    const repository = await h.register(source)
    const originalHead = await tip(repository)
    const originalIndex = await optionalBytes(await indexPath(repository))
    const subscription = h.appStore.onDidUpdate(() => {
      if (
        h.state(repository).changesState.assistedCommit.kind === 'finishing'
      ) {
        h.cancel(repository)
      }
    })
    t.after(() => subscription.dispose())
    const result = await h.dispatcher.createCopilotAssistedCommits(
      repository,
      h.request(repository)
    )
    assert.strictEqual(result.kind, 'cancelled')
    assert.strictEqual(await tip(repository), originalHead)
    assert.deepStrictEqual(
      await optionalBytes(await indexPath(repository)),
      originalIndex
    )
    assert.strictEqual(h.commits.mock.callCount(), 0)
    assert.strictEqual(h.request(repository).files.length, 1)
  })

  it('rejects selected-file changes during final reconciliation and rolls back the completed result', async t => {
    const source = await seed(t, { file: 'before\n' })
    await writeFile(join(source.path, 'file'), 'selected\n')
    const h = await createAssistedCommitRunHarness(t)
    const repository = await h.register(source)
    const originalHead = await tip(repository)
    const refresh = h.assisted.recovery['refresh'].bind(h.assisted.recovery)
    h.assisted.recovery['refresh'] = async (...args) => {
      if (
        h.state(repository).changesState.assistedCommit.kind === 'finishing'
      ) {
        await writeFile(join(repository.path, 'file'), 'CURRENT user edit\n')
      }
      return refresh(...args)
    }
    const result = await h.dispatcher.createCopilotAssistedCommits(
      repository,
      h.request(repository)
    )
    assert.strictEqual(result.kind, 'error')
    assert.strictEqual(await tip(repository), originalHead)
    const measures = await h.measures()
    assert.strictEqual(measures.copilotAssistedCommitSelectionChangedCount, 1)
    assert.strictEqual(measures.copilotAssistedCommitAcceptedCount, 0)
    assert.strictEqual(measures.copilotAssistedCommitErrorCount, 1)
    assert.strictEqual(
      await readFile(join(repository.path, 'file'), 'utf8'),
      'CURRENT user edit\n'
    )
    assert.strictEqual(h.commits.mock.callCount(), 0)
  })
})
