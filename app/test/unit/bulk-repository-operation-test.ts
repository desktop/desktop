import { describe, it } from 'node:test'
import assert from 'node:assert'
import { spawn } from 'node:child_process'
import { GitError as DugiteError } from 'dugite'
import { Repository } from '../../src/models/repository'
import {
  BulkRepositoryOperationReasonCode,
  BulkRepositoryOperationStatus,
  getBulkOperationSummary,
} from '../../src/models/bulk-operation'
import {
  BULK_ROW_INACTIVITY_TIMEOUT_MS,
  BulkRepositoryAttentionError,
  BulkRepositoryOperationRunner,
  classifyBulkOperationError,
  DEFAULT_BULK_CONCURRENCY,
  killProcessTree,
} from '../../src/lib/stores/helpers/bulk-repository-operation'
import { ErrorWithMetadata } from '../../src/lib/error-with-metadata'
import { GitError, IGitResult } from '../../src/lib/git/core'

function makeRepo(id: number, name: string): Repository {
  return new Repository(`/tmp/repo-${id}-${name}`, id, null, false)
}

function makeGitError(
  gitError: DugiteError | null,
  stderr = '',
  gitErrorDescription: string | null = null
): GitError {
  const result: IGitResult = {
    exitCode: 1,
    stdout: '',
    stderr,
    gitError,
    gitErrorDescription,
    path: '/tmp/repo',
  }
  return new GitError(result, ['pull'], stderr)
}

describe('bulk-repository-operation', () => {
  it('defines a bounded default concurrency between 3 and 4', () => {
    assert.ok(DEFAULT_BULK_CONCURRENCY >= 3 && DEFAULT_BULK_CONCURRENCY <= 4)
  })

  it('enforces the concurrency limit and isolates per-repository failures', async () => {
    const repos = [
      makeRepo(1, 'alpha'),
      makeRepo(2, 'beta'),
      makeRepo(3, 'gamma'),
      makeRepo(4, 'delta'),
      makeRepo(5, 'epsilon'),
      makeRepo(6, 'zeta'),
    ]

    let activeCount = 0
    let maxActiveCount = 0

    const runner = new BulkRepositoryOperationRunner(
      'fetch',
      repos,
      async repo => {
        activeCount++
        maxActiveCount = Math.max(maxActiveCount, activeCount)
        await new Promise(resolve => setTimeout(resolve, 15))
        activeCount--

        if (repo.id === 2) {
          throw new Error('network timeout')
        }
        if (repo.id === 5) {
          throw new BulkRepositoryAttentionError('Authentication required')
        }
        return { status: BulkRepositoryOperationStatus.Completed }
      },
      () => {},
      3
    )

    const finalState = await runner.start()
    assert.equal(maxActiveCount, 3)
    assert.equal(finalState.isRunning, false)
    assert.equal(finalState.items.length, 6)

    const summary = getBulkOperationSummary(finalState.items)
    assert.equal(summary.completed, 4)
    assert.equal(summary.failed, 1)
    assert.equal(summary.needsManualAttention, 1)
    assert.equal(summary.conflicts, 0)
    assert.equal(summary.waiting, 0)
    assert.equal(summary.inProgress, 0)
  })

  it('deduplicates repositories by id', async () => {
    const repo1 = makeRepo(1, 'alpha')
    const repo2 = makeRepo(2, 'beta')
    const visited: number[] = []

    const runner = new BulkRepositoryOperationRunner(
      'pull',
      [repo1, repo2, repo1],
      async repo => {
        visited.push(repo.id)
        return { status: BulkRepositoryOperationStatus.Completed }
      },
      () => {}
    )

    const finalState = await runner.start()
    assert.deepEqual(visited, [1, 2])
    assert.equal(finalState.items.length, 2)
  })

  it('cancels pending items safely without aborting in-flight items', async () => {
    const repos = [
      makeRepo(1, 'one'),
      makeRepo(2, 'two'),
      makeRepo(3, 'three'),
      makeRepo(4, 'four'),
    ]

    let releaseFirst!: () => void
    const firstBlocked = new Promise<void>(resolve => {
      releaseFirst = resolve
    })

    const runner = new BulkRepositoryOperationRunner(
      'fetch',
      repos,
      async repo => {
        if (repo.id === 1) {
          await firstBlocked
        }
        return { status: BulkRepositoryOperationStatus.Completed }
      },
      () => {},
      1
    )

    const runPromise = runner.start()
    // Allow item 1 to enter the worker while items 2-4 are waiting.
    await new Promise(resolve => setTimeout(resolve, 10))
    runner.cancelPending()
    releaseFirst()

    const finalState = await runPromise
    assert.equal(
      finalState.items[0].status,
      BulkRepositoryOperationStatus.Completed
    )
    assert.equal(
      finalState.items[1].status,
      BulkRepositoryOperationStatus.Cancelled
    )
    assert.equal(
      finalState.items[2].status,
      BulkRepositoryOperationStatus.Cancelled
    )
    assert.equal(
      finalState.items[3].status,
      BulkRepositoryOperationStatus.Cancelled
    )
  })

  it('classifies conflicts, uncommitted changes, auth failures, and diverged branches', () => {
    const repo = makeRepo(1, 'repo')

    const conflictOutcome = classifyBulkOperationError(
      new ErrorWithMetadata(makeGitError(DugiteError.MergeConflicts), {
        repository: repo,
      })
    )
    assert.equal(conflictOutcome.status, BulkRepositoryOperationStatus.Conflict)

    const localChangesOutcome = classifyBulkOperationError(
      makeGitError(DugiteError.LocalChangesOverwritten)
    )
    assert.equal(
      localChangesOutcome.status,
      BulkRepositoryOperationStatus.NeedsManualAttention
    )

    const authOutcome = classifyBulkOperationError(
      makeGitError(DugiteError.HTTPSAuthenticationFailed)
    )
    assert.equal(
      authOutcome.status,
      BulkRepositoryOperationStatus.NeedsManualAttention
    )

    const divergedOutcome = classifyBulkOperationError(
      makeGitError(
        null,
        'fatal: Need to specify how to reconcile divergent branches.'
      )
    )
    assert.equal(
      divergedOutcome.status,
      BulkRepositoryOperationStatus.NeedsManualAttention
    )

    const missingOutcome = classifyBulkOperationError(
      makeGitError(DugiteError.NotAGitRepository)
    )
    assert.equal(
      missingOutcome.status,
      BulkRepositoryOperationStatus.NeedsManualAttention
    )
  })

  it('kills hung child process trees on inactivity timeout and marks FetchTimeout without orphans', async () => {
    assert.equal(BULK_ROW_INACTIVITY_TIMEOUT_MS, 120_000)

    const repo = makeRepo(1, 'hung-repo')
    let parentPid: number | undefined
    let childPid: number | undefined

    const runner = new BulkRepositoryOperationRunner(
      'fetch',
      [repo],
      (_r, _updateStatus, context) =>
        new Promise(resolve => {
          // Spawn a process that spawns a long-lived grandchild, mimicking
          // git -> git-remote-http -> git-credential-desktop.
          const cp = spawn(
            process.execPath,
            [
              '-e',
              `const { spawn } = require('child_process');
               const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10000)'], { stdio: 'ignore' });
               console.log('CHILD:' + child.pid);
               setInterval(() => {}, 10000);`,
            ],
            { stdio: ['ignore', 'pipe', 'ignore'] }
          )
          parentPid = cp.pid
          context.registerChildProcess(cp)

          cp.stdout?.on('data', chunk => {
            const match = /CHILD:(\d+)/.exec(chunk.toString('utf8'))
            if (match) {
              childPid = Number.parseInt(match[1], 10)
            }
          })

          context.signal.addEventListener(
            'abort',
            () => {
              // Reject only if not already settled; runner races abort too.
              resolve({ status: BulkRepositoryOperationStatus.Completed })
            },
            { once: true }
          )
        }),
      () => {},
      1,
      80
    )

    const finalState = await runner.start()
    assert.equal(finalState.isRunning, false)
    assert.equal(
      finalState.items[0].status,
      BulkRepositoryOperationStatus.Failed
    )
    assert.equal(
      finalState.items[0].reasonCode,
      BulkRepositoryOperationReasonCode.FetchTimeout
    )
    assert.match(finalState.items[0].errorMessage ?? '', /Timed out/i)

    // Give OS a brief moment to reap killed processes
    await new Promise(resolve => setTimeout(resolve, 100))

    const isAlive = (pid: number | undefined): boolean => {
      if (!pid) {
        return false
      }
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    }

    assert.equal(isAlive(parentPid), false)
    assert.equal(isAlive(childPid), false)
  })

  it('stop() aborts in-flight rows, marks them Cancelled, and releases the runner', async () => {
    const repos = [makeRepo(1, 'r1'), makeRepo(2, 'r2')]
    const states: BulkRepositoryOperationStatus[][] = []
    let workerStartedResolve!: () => void
    const workerStarted = new Promise<void>(resolve => {
      workerStartedResolve = resolve
    })

    const runner = new BulkRepositoryOperationRunner(
      'fetch',
      repos,
      (_r, _updateStatus, context) =>
        new Promise(() => {
          workerStartedResolve()
          void context.signal
        }),
      state => {
        states.push(state.items.map(i => i.status))
      },
      1
    )

    const runPromise = runner.start()
    await workerStarted

    runner.stop()
    const afterStop = runner.getState()
    assert.equal(afterStop.isRunning, false)
    assert.deepEqual(
      afterStop.items.map(i => i.status),
      [
        BulkRepositoryOperationStatus.Cancelled,
        BulkRepositoryOperationStatus.Cancelled,
      ]
    )

    const finalState = await runPromise
    assert.equal(finalState.isRunning, false)
    assert.deepEqual(
      finalState.items.map(i => i.status),
      [
        BulkRepositoryOperationStatus.Cancelled,
        BulkRepositoryOperationStatus.Cancelled,
      ]
    )
    assert.ok(states.length >= 2)
  })

  it('killProcessTree does not enumerate or SIGKILL children of a reused root PID during grace period', async t => {
    if (process.platform === 'win32') {
      t.skip('POSIX-specific PID identity check')
      return
    }

    const signals: Array<{ pid: number; signal: NodeJS.Signals }> = []
    let afterSigterm = false
    let graceGetDescendantCalls = 0

    await killProcessTree(1000, {
      graceMs: 25,
      getDescendantPids: async () => {
        if (!afterSigterm) {
          return [1001]
        }
        graceGetDescendantCalls++
        return [2001]
      },
      getProcessIdentity: async targetPid => {
        if (!afterSigterm) {
          if (targetPid === 1000) {
            return 'start-1000-old'
          }
          if (targetPid === 1001) {
            return 'start-1001-old'
          }
          return null
        }
        // After SIGTERM, root 1000 exited and PID 1000 was reused by an unrelated process
        if (targetPid === 1000) {
          return 'start-1000-new'
        }
        if (targetPid === 2001) {
          return 'start-2001-new'
        }
        // Original reparented descendant 1001 is still alive
        if (targetPid === 1001) {
          return 'start-1001-old'
        }
        return null
      },
      sendSignal: (targetPid, signal) => {
        signals.push({ pid: targetPid, signal })
        if (signal === 'SIGTERM' && targetPid === 1000) {
          afterSigterm = true
        }
      },
    })

    await new Promise(resolve => setTimeout(resolve, 60))

    assert.equal(graceGetDescendantCalls, 0)
    assert.deepEqual(
      signals.filter(s => s.signal === 'SIGKILL'),
      [{ pid: 1001, signal: 'SIGKILL' }]
    )
  })

  it('killProcessTree revalidates identities before sending SIGTERM', async t => {
    if (process.platform === 'win32') {
      t.skip('POSIX-specific PID identity check')
      return
    }

    const signals: Array<{ pid: number; signal: NodeJS.Signals }> = []
    const lookupCounts = new Map<number, number>()
    let descendantCalls = 0

    await killProcessTree(1000, {
      graceMs: 20,
      getDescendantPids: async () => {
        descendantCalls++
        return descendantCalls === 1 ? [1001] : []
      },
      getProcessIdentity: async targetPid => {
        const count = (lookupCounts.get(targetPid) ?? 0) + 1
        lookupCounts.set(targetPid, count)
        if (targetPid === 1001) {
          // Child 1001 was replaced between initial capture and pre-SIGTERM revalidation
          return count === 1 ? 'start-1001-old' : 'start-1001-reused'
        }
        return 'start-1000-old'
      },
      sendSignal: (targetPid, signal) => {
        signals.push({ pid: targetPid, signal })
      },
    })

    assert.deepEqual(signals, [
      { pid: 1000, signal: 'SIGTERM' },
      { pid: 1000, signal: 'SIGKILL' },
    ])
  })

  it('prefers actionable fatal/error Git lines over --progress output in error messages', () => {
    const progressFirstError = makeGitError(
      null,
      'remote: Enumerating objects: 5, done.\nremote: Counting objects: 100% (5/5), done.\nfatal: early EOF\n'
    )
    const outcome = classifyBulkOperationError(progressFirstError, 'fetch')
    assert.equal(outcome.status, BulkRepositoryOperationStatus.Failed)
    assert.equal(outcome.errorMessage, 'fatal: early EOF')
  })
})
