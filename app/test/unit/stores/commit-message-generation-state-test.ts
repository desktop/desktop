import assert from 'node:assert/strict'
import { describe, it, TestContext } from 'node:test'
import { writeFile } from 'fs/promises'
import { join } from 'path'
import { CommitMessageGenerationCancelledError } from '../../../src/lib/stores/copilot-store'
import { createAssistedCommitRunHarness } from '../../helpers/assisted-commit-run'
import { seed } from '../../helpers/assisted-commit'
import { deferred } from '../../helpers/copilot-assisted-commit'

async function setupCommitMessageGeneration(t: TestContext) {
  const source = await seed(t, { file: 'before\n' })
  await writeFile(join(source.path, 'file'), 'after\n')
  const h = await createAssistedCommitRunHarness(t)
  const repository = await h.register(source)
  h.appStore['commitMessageGenerationDisclaimerLastSeen'] = Date.now()
  const files = h.request(repository).files
  return { ...h, repository, files }
}

describe('commitMessageGeneration state', () => {
  it('starts idle and transitions to generating with an AbortController, then back to idle on completion', async t => {
    const h = await setupCommitMessageGeneration(t)

    assert.deepEqual(h.state(h.repository).commitMessageGeneration, {
      kind: 'idle',
    })

    const started = deferred<AbortSignal>()
    const gate = deferred<{ title: string; description: string }>()
    t.mock.method(
      h.planner.store,
      'generateCommitMessage',
      async (
        _account: unknown,
        _diff: unknown,
        _path: unknown,
        _model: unknown,
        _rules: unknown,
        signal?: AbortSignal
      ) => {
        assert.ok(signal)
        started.resolve(signal)
        return gate.promise
      }
    )

    const generationPromise = h.appStore._generateCommitMessage(
      h.repository,
      h.files
    )
    const signal = await started.promise

    const generatingState = h.state(h.repository).commitMessageGeneration
    assert.equal(generatingState.kind, 'generating')
    assert.equal(generatingState.abortController.signal, signal)
    assert.equal(signal.aborted, false)
    assert.equal(h.appStore['isRepositoryBusy'](h.repository), true)

    // Concurrent generation is rejected without replacing the active controller.
    const concurrent = await h.appStore._generateCommitMessage(
      h.repository,
      h.files
    )
    assert.equal(concurrent, false)
    const stateAfterConcurrent = h.state(h.repository).commitMessageGeneration
    assert.equal(stateAfterConcurrent.kind, 'generating')
    assert.equal(
      stateAfterConcurrent.abortController,
      generatingState.abortController
    )

    gate.resolve({ title: 'Generated summary', description: 'Body' })
    const result = await generationPromise

    assert.equal(result, true)
    assert.deepEqual(h.state(h.repository).commitMessageGeneration, {
      kind: 'idle',
    })
    assert.equal(h.appStore['isRepositoryBusy'](h.repository), false)
    assert.equal(
      h.state(h.repository).changesState.commitMessage.summary,
      'Generated summary'
    )
  })

  it('aborts the active controller when cancelled and returns to idle', async t => {
    const h = await setupCommitMessageGeneration(t)
    const started = deferred<AbortSignal>()
    const errors: Error[] = []
    h.appStore.onDidError(error => errors.push(error))

    t.mock.method(
      h.planner.store,
      'generateCommitMessage',
      async (
        _account: unknown,
        _diff: unknown,
        _path: unknown,
        _model: unknown,
        _rules: unknown,
        signal?: AbortSignal
      ) => {
        assert.ok(signal)
        started.resolve(signal)
        return new Promise((_resolve, reject) => {
          signal.addEventListener(
            'abort',
            () => reject(new CommitMessageGenerationCancelledError()),
            { once: true }
          )
        })
      }
    )

    const generationPromise = h.appStore._generateCommitMessage(
      h.repository,
      h.files
    )
    const signal = await started.promise
    assert.equal(signal.aborted, false)

    await h.appStore._cancelGenerateCommitMessage(h.repository)
    assert.equal(signal.aborted, true)

    const result = await generationPromise
    assert.equal(result, false)
    assert.equal(errors.length, 0)
    assert.deepEqual(h.state(h.repository).commitMessageGeneration, {
      kind: 'idle',
    })
  })

  it('treats cancelling while idle as a safe no-op', async t => {
    const h = await setupCommitMessageGeneration(t)

    assert.deepEqual(h.state(h.repository).commitMessageGeneration, {
      kind: 'idle',
    })
    await h.appStore._cancelGenerateCommitMessage(h.repository)
    assert.deepEqual(h.state(h.repository).commitMessageGeneration, {
      kind: 'idle',
    })
  })

  it('returns to idle when generation fails with an error', async t => {
    const h = await setupCommitMessageGeneration(t)
    const errors: Error[] = []
    h.appStore.onDidError(error => errors.push(error))

    t.mock.method(h.planner.store, 'generateCommitMessage', async () => {
      throw new Error('upstream failure')
    })

    const result = await h.appStore._generateCommitMessage(
      h.repository,
      h.files
    )
    assert.equal(result, false)
    assert.equal(errors.length, 1)
    assert.deepEqual(h.state(h.repository).commitMessageGeneration, {
      kind: 'idle',
    })
  })

  it('does not clear a newer generating controller when an older run finishes', async t => {
    const h = await setupCommitMessageGeneration(t)
    const started = deferred<void>()
    const gate = deferred<{ title: string; description: string }>()

    t.mock.method(h.planner.store, 'generateCommitMessage', async () => {
      started.resolve()
      return gate.promise
    })

    const generationPromise = h.appStore._generateCommitMessage(
      h.repository,
      h.files
    )
    await started.promise

    const replacementController = new AbortController()
    h.appStore['repositoryStateCache'].update(h.repository, () => ({
      commitMessageGeneration: {
        kind: 'generating',
        abortController: replacementController,
      },
    }))

    gate.resolve({ title: 'Stale summary', description: '' })
    await generationPromise

    const finalState = h.state(h.repository).commitMessageGeneration
    assert.equal(finalState.kind, 'generating')
    assert.equal(finalState.abortController, replacementController)
  })
})
