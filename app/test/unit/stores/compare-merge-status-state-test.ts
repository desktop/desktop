import assert from 'node:assert'
import { after, before, describe, it, mock } from 'node:test'
import type { TestContext } from 'node:test'
import type { AppStore } from '../../../src/lib/stores/app-store'
import type { TestStatsDatabase } from '../../helpers/databases/test-stats-database'
import { ComparisonMode, HistoryTabMode } from '../../../src/lib/app-state'
import { Branch, BranchType } from '../../../src/models/branch'
import { ComputedAction } from '../../../src/models/computed-action'
import { MergeTreeResult } from '../../../src/models/merge'
import { TipState } from '../../../src/models/tip'
import { setupEmptyRepository } from '../../helpers/repositories'

function createDeferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(r => {
    resolve = r
  })
  return { promise, resolve }
}

function createBranch(name: string, sha: string): Branch {
  return new Branch(name, null, { sha }, BranchType.Local, `refs/heads/${name}`)
}

describe('AppStore compare mergeStatus state', () => {
  let appStore: AppStore
  let statsDb: TestStatsDatabase

  before(async () => {
    mock.module('../../../src/ui/main-process-proxy', {
      namedExports: {
        ...(await import('../../../src/ui/main-process-proxy')),
        getAppMenu: () => {},
      },
    })
    const { AppStore } = await import('../../../src/lib/stores/app-store')
    const { AliveStore } = await import('../../../src/lib/stores/alive-store')
    const { CopilotStore } = await import(
      '../../../src/lib/stores/copilot-store'
    )
    const { NotificationsStore } = await import(
      '../../../src/lib/stores/notifications-store'
    )
    const { PullRequestCoordinator } = await import(
      '../../../src/lib/stores/pull-request-coordinator'
    )
    const { createTestStores } = await import(
      '../../helpers/app-store-test-harness'
    )
    const { StatsStore } = await import('../../../src/lib/stats')
    const { TestStatsDatabase } = await import(
      '../../helpers/databases/test-stats-database'
    )
    const { TestActivityMonitor } = await import(
      '../../helpers/test-activity-monitor'
    )
    const { fakePost } = await import('../../fake-stats-post')

    mock.method(window, 'setTimeout', () => 0)
    mock.method(window, 'requestAnimationFrame', () => 0)
    mock.method(window, 'addEventListener', () => {})

    const stores = createTestStores()
    statsDb = new TestStatsDatabase()
    await statsDb.reset()
    const statsStore = new StatsStore(
      statsDb,
      new TestActivityMonitor(),
      fakePost
    )
    const coordinator = new PullRequestCoordinator(
      stores.pullRequestStore,
      stores.repositoriesStore
    )
    appStore = new AppStore(
      stores.gitHubUserStore,
      stores.cloningRepositoriesStore,
      stores.issuesStore,
      statsStore,
      stores.signInStore,
      stores.accountsStore,
      stores.repositoriesStore,
      coordinator,
      stores.repositoryStateCache,
      stores.apiRepositoriesStore,
      new NotificationsStore(
        stores.accountsStore,
        new AliveStore(stores.accountsStore),
        coordinator,
        statsStore,
        stores.repositoriesStore
      ),
      new CopilotStore(stores.accountsStore)
    )
  })

  after(() => {
    statsDb?.close()
    mock.restoreAll()
  })

  async function setupCompareRepo(t: TestContext, currentSha = 'base-sha') {
    const repository = await setupEmptyRepository(t)
    const cache = appStore['repositoryStateCache']
    const gitStore = appStore['gitStoreCache'].get(repository)
    t.after(() => appStore['gitStoreCache'].remove(repository))

    const currentBranch = createBranch('feature', currentSha)
    gitStore['_tip'] = { kind: TipState.Valid, branch: currentBranch }
    t.mock.method(gitStore, 'loadCommitBatch', async () => [currentSha])

    return { repository, cache, gitStore, currentBranch }
  }

  it('starts in History mode without mergeStatus', async t => {
    const { repository, cache } = await setupCompareRepo(t)
    const { compareState } = cache.get(repository)

    assert.strictEqual(compareState.formState.kind, HistoryTabMode.History)
    assert.strictEqual('mergeStatus' in compareState, false)
    assert.strictEqual('mergeStatus' in compareState.formState, false)
  })

  it('stores Loading then resolved mergeStatus on ICompareBranch when behind > 0', async t => {
    const { repository, cache, gitStore } = await setupCompareRepo(t)
    const targetBranch = createBranch('main', 'main-sha')
    const started = createDeferred<void>()
    const mergeDeferred = createDeferred<MergeTreeResult | null>()

    t.mock.method(gitStore, 'getCompareCommits', async () => ({
      commits: [],
      ahead: 1,
      behind: 2,
    }))
    t.mock.method(appStore as any, 'setupMergabilityPromise', () => {
      started.resolve()
      return mergeDeferred.promise
    })

    const comparePromise = appStore._executeCompare(repository, {
      kind: HistoryTabMode.Compare,
      branch: targetBranch,
      comparisonMode: ComparisonMode.Behind,
    })

    await started.promise

    const loadingForm = cache.get(repository).compareState.formState
    assert.strictEqual(loadingForm.kind, HistoryTabMode.Compare)
    assert.deepStrictEqual(loadingForm.mergeStatus, {
      kind: ComputedAction.Loading,
    })

    mergeDeferred.resolve({ kind: ComputedAction.Clean })
    await comparePromise

    const resolvedForm = cache.get(repository).compareState.formState
    assert.strictEqual(resolvedForm.kind, HistoryTabMode.Compare)
    assert.deepStrictEqual(resolvedForm.mergeStatus, {
      kind: ComputedAction.Clean,
    })
  })

  it('sets mergeStatus to null immediately when behind === 0', async t => {
    const { repository, cache, gitStore } = await setupCompareRepo(t)
    const targetBranch = createBranch('main', 'main-sha')

    t.mock.method(gitStore, 'getCompareCommits', async () => ({
      commits: [],
      ahead: 3,
      behind: 0,
    }))
    const mergeMock = t.mock.method(
      appStore as any,
      'setupMergabilityPromise',
      async () => ({ kind: ComputedAction.Clean })
    )

    await appStore._executeCompare(repository, {
      kind: HistoryTabMode.Compare,
      branch: targetBranch,
      comparisonMode: ComparisonMode.Ahead,
    })

    const { formState } = cache.get(repository).compareState
    assert.strictEqual(formState.kind, HistoryTabMode.Compare)
    assert.strictEqual(formState.mergeStatus, null)
    assert.strictEqual(mergeMock.mock.callCount(), 0)
  })

  it('discards stale mergeStatus when switching back to History mode', async t => {
    const { repository, cache, gitStore } = await setupCompareRepo(t)
    const targetBranch = createBranch('main', 'main-sha')
    const started = createDeferred<void>()
    const mergeDeferred = createDeferred<MergeTreeResult | null>()

    t.mock.method(gitStore, 'getCompareCommits', async () => ({
      commits: [],
      ahead: 0,
      behind: 2,
    }))
    t.mock.method(appStore as any, 'setupMergabilityPromise', () => {
      started.resolve()
      return mergeDeferred.promise
    })

    const comparePromise = appStore._executeCompare(repository, {
      kind: HistoryTabMode.Compare,
      branch: targetBranch,
      comparisonMode: ComparisonMode.Behind,
    })

    await started.promise

    await appStore._executeCompare(repository, {
      kind: HistoryTabMode.History,
    })

    assert.strictEqual(
      cache.get(repository).compareState.formState.kind,
      HistoryTabMode.History
    )

    mergeDeferred.resolve({
      kind: ComputedAction.Conflicts,
      conflictedFiles: 3,
    })
    await comparePromise

    const { formState } = cache.get(repository).compareState
    assert.strictEqual(formState.kind, HistoryTabMode.History)
    assert.strictEqual('mergeStatus' in formState, false)
  })

  it('discards stale mergeStatus when switching to a different comparison branch', async t => {
    const { repository, cache, gitStore } = await setupCompareRepo(t)
    const branchA = createBranch('branch-a', 'sha-a')
    const branchB = createBranch('branch-b', 'sha-b')
    const startedA = createDeferred<void>()
    const deferredA = createDeferred<MergeTreeResult | null>()
    const deferredB = createDeferred<MergeTreeResult | null>()

    t.mock.method(gitStore, 'getCompareCommits', async () => ({
      commits: [],
      ahead: 0,
      behind: 2,
    }))
    t.mock.method(
      appStore as any,
      'setupMergabilityPromise',
      (_repo: unknown, _base: Branch, compare: Branch) => {
        if (compare.name === branchA.name) {
          startedA.resolve()
          return deferredA.promise
        }
        return deferredB.promise
      }
    )

    const compareA = appStore._executeCompare(repository, {
      kind: HistoryTabMode.Compare,
      branch: branchA,
      comparisonMode: ComparisonMode.Behind,
    })

    await startedA.promise

    const compareB = appStore._executeCompare(repository, {
      kind: HistoryTabMode.Compare,
      branch: branchB,
      comparisonMode: ComparisonMode.Behind,
    })

    // Resolve B first, then stale A later
    deferredB.resolve({ kind: ComputedAction.Clean })
    await compareB

    deferredA.resolve({
      kind: ComputedAction.Conflicts,
      conflictedFiles: 5,
    })
    await compareA

    const { formState } = cache.get(repository).compareState
    assert.strictEqual(formState.kind, HistoryTabMode.Compare)
    assert.strictEqual(formState.comparisonBranch.name, branchB.name)
    assert.deepStrictEqual(formState.mergeStatus, {
      kind: ComputedAction.Clean,
    })
  })

  it('discards stale mergeStatus when switching to a branch with behind === 0', async t => {
    const { repository, cache, gitStore } = await setupCompareRepo(t)
    const branchA = createBranch('branch-a', 'sha-a')
    const branchB = createBranch('branch-b', 'sha-b')
    const startedA = createDeferred<void>()
    const deferredA = createDeferred<MergeTreeResult | null>()

    t.mock.method(gitStore, 'getCompareCommits', async (branch: Branch) => ({
      commits: [],
      ahead: 1,
      behind: branch.name === branchA.name ? 2 : 0,
    }))
    t.mock.method(appStore as any, 'setupMergabilityPromise', () => {
      startedA.resolve()
      return deferredA.promise
    })

    const compareA = appStore._executeCompare(repository, {
      kind: HistoryTabMode.Compare,
      branch: branchA,
      comparisonMode: ComparisonMode.Behind,
    })

    await startedA.promise

    await appStore._executeCompare(repository, {
      kind: HistoryTabMode.Compare,
      branch: branchB,
      comparisonMode: ComparisonMode.Ahead,
    })

    deferredA.resolve({ kind: ComputedAction.Clean })
    await compareA

    const { formState } = cache.get(repository).compareState
    assert.strictEqual(formState.kind, HistoryTabMode.Compare)
    assert.strictEqual(formState.comparisonBranch.name, branchB.name)
    assert.strictEqual(formState.mergeStatus, null)
  })

  it('preserves updated comparisonMode when reusing an in-flight computation for the same branch', async t => {
    const { repository, cache, gitStore } = await setupCompareRepo(t)
    const targetBranch = createBranch('main', 'main-sha')
    const started = createDeferred<void>()
    const mergeDeferred = createDeferred<MergeTreeResult | null>()

    t.mock.method(gitStore, 'getCompareCommits', async () => ({
      commits: [],
      ahead: 1,
      behind: 2,
    }))
    const mergeMock = t.mock.method(
      appStore as any,
      'setupMergabilityPromise',
      () => {
        started.resolve()
        return mergeDeferred.promise
      }
    )

    const compareBehind = appStore._executeCompare(repository, {
      kind: HistoryTabMode.Compare,
      branch: targetBranch,
      comparisonMode: ComparisonMode.Behind,
    })

    await started.promise

    const compareAhead = appStore._executeCompare(repository, {
      kind: HistoryTabMode.Compare,
      branch: targetBranch,
      comparisonMode: ComparisonMode.Ahead,
    })

    // Ensure compareAhead reaches the reuse check before resolving
    await new Promise(resolve => setImmediate(resolve))

    mergeDeferred.resolve({ kind: ComputedAction.Clean })
    await Promise.all([compareBehind, compareAhead])

    const { formState } = cache.get(repository).compareState
    assert.strictEqual(formState.kind, HistoryTabMode.Compare)
    assert.strictEqual(formState.comparisonMode, ComparisonMode.Ahead)
    assert.deepStrictEqual(formState.mergeStatus, {
      kind: ComputedAction.Clean,
    })
    assert.strictEqual(mergeMock.mock.callCount(), 1)
  })

  it('discards stale mergeStatus when repository tip changes mid-computation', async t => {
    const { repository, cache, gitStore } = await setupCompareRepo(t)
    const targetBranch = createBranch('main', 'main-sha')
    const started = createDeferred<void>()
    const mergeDeferred = createDeferred<MergeTreeResult | null>()

    t.mock.method(gitStore, 'getCompareCommits', async () => ({
      commits: [],
      ahead: 0,
      behind: 2,
    }))
    t.mock.method(appStore as any, 'setupMergabilityPromise', () => {
      started.resolve()
      return mergeDeferred.promise
    })

    const comparePromise = appStore._executeCompare(repository, {
      kind: HistoryTabMode.Compare,
      branch: targetBranch,
      comparisonMode: ComparisonMode.Behind,
    })

    await started.promise

    // Tip changes while mergeability check is in flight
    gitStore['_tip'] = {
      kind: TipState.Valid,
      branch: createBranch('feature', 'new-base-sha'),
    }

    mergeDeferred.resolve({ kind: ComputedAction.Clean })
    await comparePromise

    const { formState } = cache.get(repository).compareState
    assert.strictEqual(formState.kind, HistoryTabMode.Compare)
    assert.deepStrictEqual(formState.mergeStatus, {
      kind: ComputedAction.Loading,
    })
  })

  it('tracks in-flight mergeStatus independently per repository', async t => {
    const repo1 = await setupCompareRepo(t, 'repo1-base')
    const repo2 = await setupCompareRepo(t, 'repo2-base')
    const branch1 = createBranch('main', 'repo1-main')
    const branch2 = createBranch('main', 'repo2-main')
    const deferred1 = createDeferred<MergeTreeResult | null>()
    const deferred2 = createDeferred<MergeTreeResult | null>()

    t.mock.method(repo1.gitStore, 'getCompareCommits', async () => ({
      commits: [],
      ahead: 0,
      behind: 1,
    }))
    t.mock.method(repo2.gitStore, 'getCompareCommits', async () => ({
      commits: [],
      ahead: 0,
      behind: 1,
    }))
    t.mock.method(
      appStore as any,
      'setupMergabilityPromise',
      (repo: { path: string }) =>
        repo.path === repo1.repository.path
          ? deferred1.promise
          : deferred2.promise
    )

    const compare1 = appStore._executeCompare(repo1.repository, {
      kind: HistoryTabMode.Compare,
      branch: branch1,
      comparisonMode: ComparisonMode.Behind,
    })
    const compare2 = appStore._executeCompare(repo2.repository, {
      kind: HistoryTabMode.Compare,
      branch: branch2,
      comparisonMode: ComparisonMode.Behind,
    })

    deferred1.resolve({ kind: ComputedAction.Clean })
    deferred2.resolve({
      kind: ComputedAction.Conflicts,
      conflictedFiles: 2,
    })
    await Promise.all([compare1, compare2])

    const form1 = repo1.cache.get(repo1.repository).compareState.formState
    const form2 = repo2.cache.get(repo2.repository).compareState.formState
    assert.strictEqual(form1.kind, HistoryTabMode.Compare)
    assert.strictEqual(form2.kind, HistoryTabMode.Compare)
    assert.deepStrictEqual(form1.mergeStatus, {
      kind: ComputedAction.Clean,
    })
    assert.deepStrictEqual(form2.mergeStatus, {
      kind: ComputedAction.Conflicts,
      conflictedFiles: 2,
    })
  })
})
