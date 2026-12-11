import assert from 'node:assert'
import { after, before, describe, it, mock } from 'node:test'
import type { TestContext } from 'node:test'
import { writeFile } from 'fs/promises'
import * as Path from 'path'
import { exec } from 'dugite'
import type { AppStore } from '../../../src/lib/stores/app-store'
import type { TestStatsDatabase } from '../../helpers/databases/test-stats-database'
import { PopupType } from '../../../src/models/popup'
import { TipState } from '../../../src/models/tip'
import {
  MultiCommitOperationKind,
  MultiCommitOperationStepKind,
} from '../../../src/models/multi-commit-operation'
import { setupEmptyRepository } from '../../helpers/repositories'
import { makeCommit } from '../../helpers/repository-scaffolding'

describe('AppStore multi-commit conflict cleanup', () => {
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

  async function setupConflictedRebaseRepo(t: TestContext) {
    const repository = await setupEmptyRepository(t)
    t.after(() => appStore['gitStoreCache'].remove(repository))

    await makeCommit(repository, {
      commitMessage: 'Add file with line1',
      entries: [{ path: 'file.txt', contents: 'line1\n' }],
    })
    await makeCommit(repository, {
      commitMessage: 'Replace line1 with line2',
      entries: [{ path: 'file.txt', contents: 'line2\n' }],
    })
    await makeCommit(repository, {
      commitMessage: 'Replace line2 with line3',
      entries: [{ path: 'file.txt', contents: 'line3\n' }],
    })

    // Rebase HEAD~1 onto HEAD~2 (dropping the middle commit) to trigger a conflict
    await exec(['rebase', '--onto', 'HEAD~2', 'HEAD~1'], repository.path)

    // Load status so AppStore detects the rebase conflict and initializes multiCommitOperationState
    await appStore._loadStatus(repository)

    const cache = appStore['repositoryStateCache']
    const state = cache.get(repository)
    assert.notEqual(state.changesState.conflictState, null)
    assert.notEqual(state.multiCommitOperationState, null)

    await appStore._setMultiCommitOperationStep(repository, {
      kind: MultiCommitOperationStepKind.ShowConflicts,
      conflictState: {
        kind: 'multiCommitOperation',
        manualResolutions: new Map(),
        ourBranch: 'main',
        theirBranch: 'main',
      },
    })

    return { repository, cache }
  }

  it('clears multiCommitOperationState when rebase is aborted externally', async t => {
    const { repository, cache } = await setupConflictedRebaseRepo(t)
    assert.notEqual(cache.get(repository).multiCommitOperationState, null)

    const abortResult = await exec(['rebase', '--abort'], repository.path)
    assert.equal(abortResult.exitCode, 0, abortResult.stderr)

    await appStore._loadStatus(repository)

    const afterState = cache.get(repository)
    assert.equal(afterState.changesState.conflictState, null)
    assert.equal(afterState.multiCommitOperationState, null)
  })

  it('clears multiCommitOperationState when rebase is resolved and continued externally', async t => {
    const { repository, cache } = await setupConflictedRebaseRepo(t)
    assert.notEqual(cache.get(repository).multiCommitOperationState, null)

    await writeFile(Path.join(repository.path, 'file.txt'), 'resolved\n')
    await exec(['add', 'file.txt'], repository.path)
    const continueResult = await exec(
      ['rebase', '--continue'],
      repository.path,
      { env: { GIT_EDITOR: 'true' } }
    )
    assert.equal(continueResult.exitCode, 0, continueResult.stderr)

    await appStore._loadStatus(repository)

    const afterState = cache.get(repository)
    assert.equal(afterState.changesState.conflictState, null)
    assert.equal(afterState.multiCommitOperationState, null)
  })

  it('aborts in-flight copilot conflict resolution when conflict is cleared externally', async t => {
    const { repository, cache } = await setupConflictedRebaseRepo(t)
    const abortController = new AbortController()

    cache.updateMultiCommitOperationState(repository, () => ({
      step: {
        kind: MultiCommitOperationStepKind.ShowCopilotConflictsLoading,
        conflictState: {
          kind: 'multiCommitOperation',
          manualResolutions: new Map(),
          ourBranch: 'main',
          theirBranch: 'main',
        },
      },
      copilotResolutionAbortController: abortController,
    }))

    const abortResult = await exec(['rebase', '--abort'], repository.path)
    assert.equal(abortResult.exitCode, 0, abortResult.stderr)

    await appStore._loadStatus(repository)

    assert.equal(abortController.signal.aborted, true)
    assert.equal(cache.get(repository).multiCommitOperationState, null)
  })

  it('preserves active non-conflict steps when conflictState is null', async t => {
    const repository = await setupEmptyRepository(t)
    const cache = appStore['repositoryStateCache']
    t.after(() => {
      appStore['gitStoreCache'].remove(repository)
      appStore._closePopup(PopupType.MultiCommitOperation)
    })

    appStore._initializeMultiCommitOperation(
      repository,
      {
        kind: MultiCommitOperationKind.CherryPick,
        sourceBranch: null,
        commits: [],
        branchCreated: false,
      },
      null,
      [],
      null
    )

    // ChooseBranch with MultiCommitOperation popup open should be preserved
    await appStore._setMultiCommitOperationStep(repository, {
      kind: MultiCommitOperationStepKind.ChooseBranch,
      defaultBranch: null,
      currentBranch: null as never,
      allBranches: [],
      recentBranches: [],
    })
    await appStore._showPopup({
      type: PopupType.MultiCommitOperation,
      repository,
    })

    await appStore._loadStatus(repository)
    assert.notEqual(cache.get(repository).multiCommitOperationState, null)

    // ShowProgress with MultiCommitOperation popup in stack (even behind another popup) should be preserved
    await appStore._setMultiCommitOperationStep(repository, {
      kind: MultiCommitOperationStepKind.ShowProgress,
    })
    await appStore._showPopup({
      type: PopupType.MultiCommitOperation,
      repository,
    })
    await appStore._showPopup({
      type: PopupType.About,
    })

    await appStore._loadStatus(repository)
    assert.notEqual(cache.get(repository).multiCommitOperationState, null)

    // CreateBranch step (e.g. cherry-picking to a new branch) should be preserved
    appStore._closePopup(PopupType.About)
    appStore._closePopup(PopupType.MultiCommitOperation)
    await appStore._setMultiCommitOperationStep(repository, {
      kind: MultiCommitOperationStepKind.CreateBranch,
      targetBranchName: 'feature',
      allBranches: [],
      defaultBranch: null,
      upstreamDefaultBranch: null,
      upstreamGhRepo: null,
      tip: { kind: TipState.Unborn, ref: 'refs/heads/main' },
    })

    await appStore._loadStatus(repository)
    assert.notEqual(cache.get(repository).multiCommitOperationState, null)
  })
})
