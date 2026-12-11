import assert from 'node:assert/strict'
import { describe, it, TestContext } from 'node:test'
import {
  IConflictResolutionProgress,
  ICopilotResolutionSummary,
  ICopilotSkippedFile,
  IFileResolution,
} from '../../../src/lib/copilot-conflict-resolution'
import { MultiCommitOperationConflictState } from '../../../src/lib/app-state'
import {
  MultiCommitOperationKind,
  MultiCommitOperationStepKind,
} from '../../../src/models/multi-commit-operation'
import { createAssistedCommitRunHarness } from '../../helpers/assisted-commit-run'
import { seed } from '../../helpers/assisted-commit'
import { deferred } from '../../helpers/copilot-assisted-commit'

type CopilotResolutionResult = {
  readonly resolutions: ReadonlyArray<IFileResolution>
  readonly summary: ICopilotResolutionSummary
  readonly skippedFiles: ReadonlyArray<ICopilotSkippedFile>
} | null

function makeConflictState(
  ourBranch = 'main',
  theirBranch = 'feature'
): MultiCommitOperationConflictState {
  return {
    kind: 'multiCommitOperation',
    manualResolutions: new Map(),
    ourBranch,
    theirBranch,
  }
}

function makeResult(label: string): NonNullable<CopilotResolutionResult> {
  return {
    resolutions: [
      {
        path: `${label}.txt`,
        resolvedContent: `resolved ${label}\n`,
        reasoning: `Merged ${label}`,
      },
    ],
    summary: {
      markdown: `### Conflicting changes\n${label}\n\n### Resolution\nMerged ${label}`,
      ourLabel: 'main',
      theirLabel: 'feature',
      references: [],
    },
    skippedFiles: [
      {
        path: `${label}-skipped.bin`,
        reason: 'Binary file',
      },
    ],
  }
}

async function setupMultiCommitOperation(t: TestContext) {
  const source = await seed(t, { 'file.txt': 'hello\n' })
  const h = await createAssistedCommitRunHarness(t)
  const repository = await h.register(source)
  h.appStore['copilotConflictResolutionDisclaimerLastSeen'] = Date.now()
  h.appStore._initializeMultiCommitOperation(
    repository,
    {
      kind: MultiCommitOperationKind.Merge,
      sourceBranch: null,
      isSquash: false,
    },
    null,
    [],
    null,
    false
  )
  return { ...h, repository }
}

describe('copilotConflictResolution state', () => {
  it('initializes as idle and transitions idle -> running (with progress) -> completed', async t => {
    const h = await setupMultiCommitOperation(t)
    const conflictState = makeConflictState()

    const initial = h.state(h.repository).multiCommitOperationState
    assert.ok(initial)
    assert.deepEqual(initial.copilotConflictResolution, { kind: 'idle' })

    await h.appStore._setMultiCommitOperationStep(h.repository, {
      kind: MultiCommitOperationStepKind.ShowConflicts,
      conflictState,
    })

    const started = deferred<{
      onProgress?: (progress: IConflictResolutionProgress) => void
      signal?: AbortSignal
    }>()
    const gate = deferred<CopilotResolutionResult>()

    t.mock.method(
      h.appStore,
      '_resolveConflictsWithCopilot',
      async (
        _repo: unknown,
        onProgress?: (progress: IConflictResolutionProgress) => void,
        signal?: AbortSignal
      ) => {
        started.resolve({ onProgress, signal })
        return gate.promise
      }
    )

    const attemptPromise = h.appStore._attemptCopilotConflictResolution(
      h.repository
    )
    const { onProgress, signal } = await started.promise

    const runningMco = h.state(h.repository).multiCommitOperationState
    assert.ok(runningMco)
    assert.equal(
      runningMco.step.kind,
      MultiCommitOperationStepKind.ShowCopilotConflictsLoading
    )
    assert.equal(runningMco.copilotConflictResolution.kind, 'running')
    assert.equal(
      runningMco.copilotConflictResolution.abortController.signal,
      signal
    )
    assert.equal(runningMco.copilotConflictResolution.progress, null)
    assert.ok(runningMco.copilotConflictResolution.model.modelName.length > 0)
    const capturedModel = runningMco.copilotConflictResolution.model

    const progress: IConflictResolutionProgress = {
      filesResolved: 1,
      filesTotal: 2,
      reasoningSnippet: 'Comparing conflicting hunks across branches.',
    }
    onProgress?.(progress)

    const progressMco = h.state(h.repository).multiCommitOperationState
    assert.ok(progressMco)
    assert.equal(progressMco.copilotConflictResolution.kind, 'running')
    assert.deepEqual(progressMco.copilotConflictResolution.progress, progress)
    assert.equal(progressMco.copilotConflictResolution.model, capturedModel)

    const result = makeResult('round1')
    gate.resolve(result)
    await attemptPromise

    const completedMco = h.state(h.repository).multiCommitOperationState
    assert.ok(completedMco)
    assert.equal(
      completedMco.step.kind,
      MultiCommitOperationStepKind.ShowCopilotConflicts
    )
    assert.deepEqual(completedMco.copilotConflictResolution, {
      kind: 'completed',
      resolutions: result.resolutions,
      summary: result.summary,
      skippedFiles: result.skippedFiles,
      model: capturedModel,
    })
  })

  it('replaces round-1 completed state when round 2 starts and clears cleanly on null result', async t => {
    const h = await setupMultiCommitOperation(t)
    const conflictState = makeConflictState()

    // Seed round 1 completed state
    await h.appStore._setMultiCommitOperationStep(h.repository, {
      kind: MultiCommitOperationStepKind.ShowCopilotConflictsLoading,
      conflictState,
    })

    const round1Result = makeResult('round1')
    let callCount = 0
    const round2Started = deferred<void>()
    const round2Gate = deferred<CopilotResolutionResult>()

    t.mock.method(h.appStore, '_resolveConflictsWithCopilot', async () => {
      callCount++
      if (callCount === 1) {
        return round1Result
      }
      round2Started.resolve()
      return round2Gate.promise
    })

    await h.appStore._startCopilotConflictResolution(h.repository)
    const afterRound1 = h.state(h.repository).multiCommitOperationState
    assert.ok(afterRound1)
    assert.equal(afterRound1.copilotConflictResolution.kind, 'completed')

    // Round 2 starts: step transitions back to loading and _startCopilotConflictResolution runs
    await h.appStore._setMultiCommitOperationStep(h.repository, {
      kind: MultiCommitOperationStepKind.ShowCopilotConflictsLoading,
      conflictState,
    })
    const round2Promise = h.appStore._startCopilotConflictResolution(
      h.repository
    )
    await round2Started.promise

    const duringRound2 = h.state(h.repository).multiCommitOperationState
    assert.ok(duringRound2)
    assert.equal(duringRound2.copilotConflictResolution.kind, 'running')
    assert.equal(duringRound2.copilotConflictResolution.progress, null)

    // Round 2 returns null -> cleanly returns to manual ShowConflicts and idle
    round2Gate.resolve(null)
    await round2Promise

    const afterRound2 = h.state(h.repository).multiCommitOperationState
    assert.ok(afterRound2)
    assert.equal(
      afterRound2.step.kind,
      MultiCommitOperationStepKind.ShowConflicts
    )
    assert.deepEqual(afterRound2.copilotConflictResolution, { kind: 'idle' })
  })

  it('aborts in-flight run on stop and prevents stale run from clobbering a restarted run', async t => {
    const h = await setupMultiCommitOperation(t)
    const conflictState = makeConflictState()

    await h.appStore._setMultiCommitOperationStep(h.repository, {
      kind: MultiCommitOperationStepKind.ShowCopilotConflictsLoading,
      conflictState,
    })

    const run1Started = deferred<{
      onProgress?: (progress: IConflictResolutionProgress) => void
      signal?: AbortSignal
    }>()
    const run1Gate = deferred<CopilotResolutionResult>()
    const run2Started = deferred<{ signal?: AbortSignal }>()
    const run2Gate = deferred<CopilotResolutionResult>()
    let calls = 0

    t.mock.method(
      h.appStore,
      '_resolveConflictsWithCopilot',
      async (
        _repo: unknown,
        onProgress?: (progress: IConflictResolutionProgress) => void,
        signal?: AbortSignal
      ) => {
        calls++
        if (calls === 1) {
          run1Started.resolve({ onProgress, signal })
          return run1Gate.promise
        }
        run2Started.resolve({ signal })
        return run2Gate.promise
      }
    )

    const run1Promise = h.appStore._startCopilotConflictResolution(h.repository)
    const run1 = await run1Started.promise
    assert.equal(run1.signal?.aborted, false)

    // User clicks Stop: abort controller and switch back to manual
    h.appStore._abortCopilotConflictResolution(h.repository)
    h.appStore._switchToManualConflictResolution(h.repository, conflictState)

    assert.equal(run1.signal?.aborted, true)
    const afterStop = h.state(h.repository).multiCommitOperationState
    assert.ok(afterStop)
    assert.equal(
      afterStop.step.kind,
      MultiCommitOperationStepKind.ShowConflicts
    )
    assert.deepEqual(afterStop.copilotConflictResolution, { kind: 'idle' })

    // User restarts before run 1 finishes unwinding
    await h.appStore._setMultiCommitOperationStep(h.repository, {
      kind: MultiCommitOperationStepKind.ShowCopilotConflictsLoading,
      conflictState,
    })
    const run2Promise = h.appStore._startCopilotConflictResolution(h.repository)
    const run2 = await run2Started.promise
    assert.equal(run2.signal?.aborted, false)

    // Late progress and completion from stale run 1 must not touch run 2
    run1.onProgress?.({
      filesResolved: 99,
      filesTotal: 99,
      reasoningSnippet: 'Stale snippet from run 1',
    })
    run1Gate.resolve(makeResult('stale-run1'))
    await run1Promise

    const duringRun2 = h.state(h.repository).multiCommitOperationState
    assert.ok(duringRun2)
    assert.equal(duringRun2.copilotConflictResolution.kind, 'running')
    assert.equal(duringRun2.copilotConflictResolution.progress, null)
    assert.equal(
      duringRun2.copilotConflictResolution.abortController.signal,
      run2.signal
    )

    // Run 2 completes normally
    const run2Result = makeResult('run2')
    run2Gate.resolve(run2Result)
    await run2Promise

    const afterRun2 = h.state(h.repository).multiCommitOperationState
    assert.ok(afterRun2)
    assert.equal(
      afterRun2.step.kind,
      MultiCommitOperationStepKind.ShowCopilotConflicts
    )
    assert.equal(afterRun2.copilotConflictResolution.kind, 'completed')
    assert.deepEqual(
      afterRun2.copilotConflictResolution.resolutions,
      run2Result.resolutions
    )
  })

  it('returns to ShowConflicts and idle on error and emits the error', async t => {
    const h = await setupMultiCommitOperation(t)
    const conflictState = makeConflictState()
    const errors: Error[] = []
    h.appStore.onDidError(error => errors.push(error))

    await h.appStore._setMultiCommitOperationStep(h.repository, {
      kind: MultiCommitOperationStepKind.ShowCopilotConflictsLoading,
      conflictState,
    })

    t.mock.method(h.appStore, '_resolveConflictsWithCopilot', async () => {
      throw new Error('backend unavailable')
    })

    await h.appStore._startCopilotConflictResolution(h.repository)

    const afterError = h.state(h.repository).multiCommitOperationState
    assert.ok(afterError)
    assert.equal(
      afterError.step.kind,
      MultiCommitOperationStepKind.ShowConflicts
    )
    assert.deepEqual(afterError.copilotConflictResolution, { kind: 'idle' })
    assert.equal(errors.length, 1)
  })

  it('stashes completed result and updates returnToStepKind when ConfirmAbort is open during loading', async t => {
    const h = await setupMultiCommitOperation(t)
    const conflictState = makeConflictState()

    await h.appStore._setMultiCommitOperationStep(h.repository, {
      kind: MultiCommitOperationStepKind.ShowCopilotConflictsLoading,
      conflictState,
    })

    const started = deferred<void>()
    const gate = deferred<CopilotResolutionResult>()
    t.mock.method(h.appStore, '_resolveConflictsWithCopilot', async () => {
      started.resolve()
      return gate.promise
    })

    const runPromise = h.appStore._startCopilotConflictResolution(h.repository)
    await started.promise

    // User clicks Abort while loading -> ConfirmAbort with returnToStepKind = Loading
    await h.appStore._setMultiCommitOperationStep(h.repository, {
      kind: MultiCommitOperationStepKind.ConfirmAbort,
      conflictState,
      returnToStepKind:
        MultiCommitOperationStepKind.ShowCopilotConflictsLoading,
    })

    const result = makeResult('confirm-abort')
    gate.resolve(result)
    await runPromise

    const mco = h.state(h.repository).multiCommitOperationState
    assert.ok(mco)
    assert.equal(mco.step.kind, MultiCommitOperationStepKind.ConfirmAbort)
    assert.equal(
      mco.step.returnToStepKind,
      MultiCommitOperationStepKind.ShowCopilotConflicts
    )
    assert.equal(mco.copilotConflictResolution.kind, 'completed')
    assert.deepEqual(
      mco.copilotConflictResolution.resolutions,
      result.resolutions
    )
  })

  it('falls back to ShowConflicts and idle when account is missing at start', async t => {
    const h = await setupMultiCommitOperation(t)
    const conflictState = makeConflictState()

    // Remove all accounts so getAccountForCopilot returns undefined
    h.appStore['accounts'] = []

    await h.appStore._setMultiCommitOperationStep(h.repository, {
      kind: MultiCommitOperationStepKind.ShowCopilotConflictsLoading,
      conflictState,
    })

    await h.appStore._startCopilotConflictResolution(h.repository)

    const mco = h.state(h.repository).multiCommitOperationState
    assert.ok(mco)
    assert.equal(mco.step.kind, MultiCommitOperationStepKind.ShowConflicts)
    assert.deepEqual(mco.copilotConflictResolution, { kind: 'idle' })
  })
})
