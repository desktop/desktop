import assert from 'node:assert'
import { describe, it } from 'node:test'
import {
  AssistedCommitMeasure,
  AssistedCommitErrorStage,
  createAssistedCommitMetrics,
} from '../../src/lib/assisted-commit/metrics'
import { assistedCommitErrorCauses } from '../../src/lib/assisted-commit-run'
import { ErrorWithMetadata } from '../../src/lib/error-with-metadata'
import { CopilotAssistedCommitError } from '../../src/lib/copilot-assisted-commit'
import { CopilotError } from '../../src/lib/copilot-error'
import { CopilotSessionError } from '../../src/lib/copilot-operation'
import { AccountRequiresSignInError } from '../../src/lib/credential-sessions'
import {
  AssistedCommitError,
  IAssistedCommitRecovery,
} from '../../src/lib/git/assisted-commit'

describe('assisted commit processing metrics', () => {
  it('records exactly one bounded type per failure, traversing wrappers without inspecting text', async () => {
    const cases: ReadonlyArray<
      readonly [unknown, boolean, AssistedCommitMeasure]
    > = [
      [
        new AccountRequiresSignInError(),
        false,
        'copilotAssistedCommitErrorAuthorizationCount',
      ],
      [
        new Error('Access changed'),
        true,
        'copilotAssistedCommitErrorAuthorizationCount',
      ],
      [
        new CopilotError('Private billing text', 402),
        false,
        'copilotAssistedCommitErrorQuotaOrBillingCount',
      ],
      [
        new CopilotAssistedCommitError('timed-out', 'Private text'),
        false,
        'copilotAssistedCommitErrorTimeoutCount',
      ],
      [
        new CopilotAssistedCommitError('invalid-response', 'Private text'),
        false,
        'copilotAssistedCommitErrorInvalidPlanCount',
      ],
      [
        new AssistedCommitError('unsafe-plan', 'Private text'),
        false,
        'copilotAssistedCommitErrorInvalidPlanCount',
      ],
      [
        new AssistedCommitError('invalid-plan', 'Private text'),
        false,
        'copilotAssistedCommitErrorInvalidPlanCount',
      ],
      [
        new CopilotAssistedCommitError('prompt-too-large', 'Private text'),
        false,
        'copilotAssistedCommitErrorInvalidRequestCount',
      ],
      [
        new AssistedCommitError('unsafe-selection', 'Private text'),
        false,
        'copilotAssistedCommitErrorInvalidRequestCount',
      ],
      [
        new AssistedCommitError('selection-changed', 'Private path'),
        false,
        'copilotAssistedCommitErrorInputChangedCount',
      ],
      [
        new AssistedCommitError('index-changed', 'Private path'),
        false,
        'copilotAssistedCommitErrorInputChangedCount',
      ],
      [
        new AssistedCommitError('repository-changed', 'Private ref'),
        false,
        'copilotAssistedCommitErrorInputChangedCount',
      ],
      [
        new AssistedCommitError('commit-failed', 'Private hook output'),
        false,
        'copilotAssistedCommitErrorCommitCount',
      ],
      [
        new AssistedCommitError('cleanup-failed', 'Private path', {
          cause: new CopilotAssistedCommitError('timed-out', 'Private text'),
        }),
        false,
        'copilotAssistedCommitErrorRecoveryCount',
      ],
      [
        new AssistedCommitError('recovery-failed', 'Private path', {
          cause: new AssistedCommitError('commit-failed', 'Private output'),
        }),
        false,
        'copilotAssistedCommitErrorRecoveryCount',
      ],
      [
        new Error(
          '401 quota_exceeded timed-out invalid-plan /private/path https://private.example'
        ),
        false,
        'copilotAssistedCommitErrorOtherCount',
      ],
      [
        { code: 'timed-out', statusCode: 402 },
        false,
        'copilotAssistedCommitErrorOtherCount',
      ],
    ]
    for (const [error, authorizationChanged, measure] of cases) {
      const counts = new Map<AssistedCommitMeasure, number>()
      const metrics = createAssistedCommitMetrics(
        true,
        async (key, value = 1) => {
          counts.set(key, (counts.get(key) ?? 0) + value)
        }
      )
      const wrapped = new ErrorWithMetadata(
        new AggregateError([new Error('Wrapper', { cause: error })]),
        {}
      )
      metrics.diagnose(wrapped)
      assert.strictEqual(counts.has('copilotAssistedCommitErrorCount'), false)
      metrics.failed(wrapped, authorizationChanged)
      await metrics.flush()
      metrics.failed(new Error('Different retry failure'), false)
      await metrics.flush()
      const errors = [...counts].filter(([key]) =>
        key.startsWith('copilotAssistedCommitError')
      )
      assert.deepStrictEqual(errors, [
        ['copilotAssistedCommitErrorCount', 1],
        [measure, 1],
        ['copilotAssistedCommitErrorBeforePlanningCount', 1],
      ])
    }
  })

  it('records the current stage once, including fresh planning after rejected split validation', async () => {
    const stages: ReadonlyArray<
      readonly [AssistedCommitErrorStage, AssistedCommitMeasure]
    > = [
      ['before-planning', 'copilotAssistedCommitErrorBeforePlanningCount'],
      ['planning', 'copilotAssistedCommitErrorPlanningCount'],
      ['validation', 'copilotAssistedCommitErrorValidationCount'],
      ['execution', 'copilotAssistedCommitErrorExecutionCount'],
    ]
    for (const [stage, measure] of stages) {
      const counts: string[] = []
      const metrics = createAssistedCommitMetrics(true, async key => {
        counts.push(key)
      })
      metrics.setStage('planning')
      metrics.setStage('validation')
      metrics.setStage(stage)
      metrics.failed(new Error('Failure'), false)
      metrics.setStage('execution')
      metrics.failed(new Error('Retry failure'), false)
      await metrics.flush()
      assert.deepStrictEqual(counts, [
        'copilotAssistedCommitErrorCount',
        'copilotAssistedCommitErrorOtherCount',
        measure,
        'copilotAssistedCommitOtherUnknownCount',
      ])
    }
  })

  it('records exactly one bounded sub-reason for invalid-request failures', async () => {
    const cases: ReadonlyArray<readonly [unknown, AssistedCommitMeasure]> = [
      [
        new CopilotAssistedCommitError('prompt-too-large', 'Too large'),
        'copilotAssistedCommitInvalidRequestPromptTooLargeCount',
      ],
      [
        new AssistedCommitError('unsafe-selection', 'No delta', {
          diagnostic: 'no-commit-delta',
        }),
        'copilotAssistedCommitInvalidRequestNoCommitDeltaCount',
      ],
      [
        new AssistedCommitError('unsafe-selection', 'Partial mismatch', {
          diagnostic: 'partial-conversion',
        }),
        'copilotAssistedCommitInvalidRequestPartialConversionCount',
      ],
      [
        new AssistedCommitError('unsafe-selection', 'Submodule', {
          diagnostic: 'submodule-or-conflict',
        }),
        'copilotAssistedCommitInvalidRequestSubmoduleOrConflictCount',
      ],
      [
        new AssistedCommitError('unsafe-selection', 'Config key', {
          diagnostic: 'repo-or-config',
        }),
        'copilotAssistedCommitInvalidRequestRepoOrConfigCount',
      ],
      [
        new AssistedCommitError('unsafe-selection', 'Empty', {
          diagnostic: 'selection-or-file',
        }),
        'copilotAssistedCommitInvalidRequestSelectionOrFileCount',
      ],
      [
        new AssistedCommitError('unsafe-selection', 'Untagged fallback'),
        'copilotAssistedCommitInvalidRequestSelectionOrFileCount',
      ],
      [
        new AssistedCommitError('unsafe-selection', 'Recovered wrapper', {
          cause: new AssistedCommitError('unsafe-selection', 'Active merge', {
            diagnostic: 'submodule-or-conflict',
          }),
        }),
        'copilotAssistedCommitInvalidRequestSubmoduleOrConflictCount',
      ],
      [
        new CopilotAssistedCommitError('invalid-request', 'Invalid timeout'),
        'copilotAssistedCommitInvalidRequestRepoOrConfigCount',
      ],
    ]
    for (const [error, expectedReason] of cases) {
      const counts = new Map<AssistedCommitMeasure, number>()
      const metrics = createAssistedCommitMetrics(
        true,
        async (key, value = 1) => {
          counts.set(key, (counts.get(key) ?? 0) + value)
        }
      )
      metrics.failed(error, false)
      await metrics.flush()
      const reasons = [...counts].filter(([key]) =>
        key.startsWith('copilotAssistedCommitInvalidRequest')
      )
      assert.deepStrictEqual(reasons, [[expectedReason, 1]])
    }
  })

  it('records exactly one bounded sub-reason for other failures using structured metadata only', async () => {
    const cases: ReadonlyArray<readonly [unknown, AssistedCommitMeasure]> = [
      [
        new CopilotSessionError('Rate limited', { statusCode: 429 }),
        'copilotAssistedCommitOtherRateLimitCount',
      ],
      [
        new CopilotError('Rate limited', 429),
        'copilotAssistedCommitOtherRateLimitCount',
      ],
      [
        new CopilotSessionError('Bad request', { statusCode: 400 }),
        'copilotAssistedCommitOtherHttp4xxCount',
      ],
      [
        new CopilotError('Forbidden', 403),
        'copilotAssistedCommitOtherHttp4xxCount',
      ],
      [
        new CopilotSessionError('Upstream failed', { statusCode: 503 }),
        'copilotAssistedCommitOtherHttp5xxCount',
      ],
      [
        new CopilotSessionError('Aborted', { errorType: 'session.aborted' }),
        'copilotAssistedCommitOtherSessionErrorCount',
      ],
      [
        new AggregateError([
          new CopilotSessionError('Upstream failed', { statusCode: 502 }),
          new CopilotSessionError('Rate limited', { statusCode: 429 }),
        ]),
        'copilotAssistedCommitOtherRateLimitCount',
      ],
      [
        { statusCode: 429, errorType: 'rate_limit' },
        'copilotAssistedCommitOtherUnknownCount',
      ],
      [
        new Error('429 500 session.error'),
        'copilotAssistedCommitOtherUnknownCount',
      ],
    ]
    for (const [error, expectedReason] of cases) {
      const counts = new Map<AssistedCommitMeasure, number>()
      const metrics = createAssistedCommitMetrics(
        true,
        async (key, value = 1) => {
          counts.set(key, (counts.get(key) ?? 0) + value)
        }
      )
      metrics.failed(error, false)
      await metrics.flush()
      const reasons = [...counts].filter(([key]) =>
        key.startsWith('copilotAssistedCommitOther')
      )
      assert.deepStrictEqual(reasons, [[expectedReason, 1]])
    }
  })

  it('diagnoses nested cyclic recovery errors once without changing shared failure traversal', async () => {
    const counts = new Map<AssistedCommitMeasure, number>()
    const metrics = createAssistedCommitMetrics(
      true,
      async (key, value = 1) => {
        counts.set(key, (counts.get(key) ?? 0) + value)
      }
    )
    const recoveryErrors: unknown[] = []
    const recovery: IAssistedCommitRecovery = {
      snapshot: {
        id: 'synthetic-snapshot',
        repositoryId: 1,
        repositoryPath: '/unused-metrics-fixture',
        originalHead: { ref: 'refs/heads/main', sha: null },
        selectedTree: 'synthetic-tree',
        analysis: { snapshotId: 'synthetic-snapshot', changes: [] },
        originalSelection: [],
      },
      createdCommits: [],
      expectedTip: null,
      observedHead: null,
      history: 'interfered',
      index: 'interfered',
      errors: recoveryErrors,
    }
    const cancelled = new AssistedCommitError('cancelled', 'User cancelled')
    const failure = new AssistedCommitError(
      'recovery-failed',
      'Rollback failed',
      {
        cause: cancelled,
        recovery,
      }
    )
    const drift = new AssistedCommitError(
      'index-changed',
      'External index changed'
    )
    const nested = new AssistedCommitError(
      'recovery-failed',
      'Nested recovery',
      {
        recovery: {
          ...recovery,
          errors: [
            new ErrorWithMetadata(
              new Error('Wrapped drift', { cause: drift }),
              {}
            ),
          ],
        },
      }
    )
    recoveryErrors.push(new AggregateError([nested, failure, drift]))
    const sharedCauses = assistedCommitErrorCauses(failure)
    assert.deepStrictEqual(sharedCauses, [failure, cancelled])

    metrics.diagnose(new ErrorWithMetadata(failure, {}))
    await metrics.flush()
    assert.strictEqual(
      counts.get('copilotAssistedCommitRepositoryChangedCount'),
      1
    )
    metrics.diagnose(new AggregateError([failure, nested, drift]))
    await metrics.flush()
    assert.strictEqual(
      counts.get('copilotAssistedCommitRepositoryChangedCount'),
      1
    )
    assert.deepStrictEqual(assistedCommitErrorCauses(failure), sharedCauses)
    assert.strictEqual(failure.recovery, recovery)
    assert.strictEqual(failure.cause, cancelled)
  })

  for (const [milliseconds, thresholds] of [
    [15000, 0],
    [15001, 1],
    [30000, 1],
    [30001, 2],
    [60000, 2],
    [70000, 3],
    [120000, 3],
    [120001, 4],
  ]) {
    it(`counts cumulative strict thresholds at ${milliseconds}ms, excluding user waits`, async t => {
      let now = 100
      t.mock.method(performance, 'now', () => now)
      const counts = new Map<AssistedCommitMeasure, number>()
      const metrics = createAssistedCommitMetrics(
        true,
        async (key, value = 1) => {
          counts.set(key, (counts.get(key) ?? 0) + value)
        }
      )
      now += 1000
      metrics.wait()
      now += 200000
      metrics.resume()
      now += milliseconds - 1000
      metrics.accepted(2)
      now += 200000
      metrics.accepted(2)
      await metrics.flush()
      assert.strictEqual(counts.get('copilotAssistedCommitAcceptedCount'), 1)
      assert.strictEqual(
        counts.get('copilotAssistedCommitCreatedCommitCount'),
        2
      )
      assert.strictEqual(
        counts.get('copilotAssistedCommitMultiCommitRunCount'),
        1
      )
      const fields: ReadonlyArray<AssistedCommitMeasure> = [
        'copilotAssistedCommitOver15sCount',
        'copilotAssistedCommitOver30sCount',
        'copilotAssistedCommitOver60sCount',
        'copilotAssistedCommitOver120sCount',
      ]
      assert.deepStrictEqual(
        fields.map(field => counts.get(field) ?? 0),
        fields.map((_, index) => (index < thresholds ? 1 : 0))
      )
    })
  }

  it('does not retry a metric after synchronous or asynchronous persistence errors', async () => {
    for (const asynchronous of [false, true]) {
      let attempts = 0
      const metrics = createAssistedCommitMetrics(true, () => {
        attempts++
        const error = new Error('Synthetic statistics failure')
        if (asynchronous) {
          return Promise.reject(error)
        }
        throw error
      })
      metrics.once('copilotAssistedCommitStartedCount')
      await metrics.flush()
      metrics.once('copilotAssistedCommitStartedCount')
      await metrics.flush()
      assert.strictEqual(attempts, 1)
    }
  })

  it('excludes empty commits from every AI run, output, recovery and duration metric', async t => {
    let now = 0
    t.mock.method(performance, 'now', () => now)
    const counts: string[] = []
    const metrics = createAssistedCommitMetrics(false, async key => {
      counts.push(key)
    })
    metrics.once('copilotAssistedCommitStartedCount')
    metrics.failed(new AccountRequiresSignInError(), true)
    metrics.recovery('started')
    metrics.recovery('succeeded')
    now = 130000
    metrics.accepted(1)
    metrics.accepted(1)
    await metrics.flush()
    assert.deepStrictEqual(counts, ['copilotAssistedCommitEmptyCommitCount'])
  })
})
