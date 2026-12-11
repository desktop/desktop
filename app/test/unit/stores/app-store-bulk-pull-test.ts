import assert from 'node:assert'
import * as fs from 'node:fs/promises'
import * as Path from 'node:path'
import { after, before, describe, it, mock } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { exec, GitError as DugiteError } from 'dugite'
import type { AppStore } from '../../../src/lib/stores/app-store'
import type { TestStatsDatabase } from '../../helpers/databases/test-stats-database'
import type { RepositoryStateCache } from '../../../src/lib/stores/repository-state-cache'
import { Repository } from '../../../src/models/repository'
import {
  BulkRepositoryOperationReasonCode,
  BulkRepositoryOperationStatus,
} from '../../../src/models/bulk-operation'
import { PopupType } from '../../../src/models/popup'
import { GitError } from '../../../src/lib/git/core'
import { AssistedCommitError } from '../../../src/lib/git/assisted-commit/error'
import { setupEmptyRepository } from '../../helpers/repositories'
import { makeCommit } from '../../helpers/repository-scaffolding'
import { createTempDirectory } from '../../helpers/temp'

async function createUpstreamAndClone(
  t: import('node:test').TestContext
): Promise<{
  remotePath: string
  seedRepoPath: string
  localRepo: Repository
}> {
  const remotePath = await createTempDirectory(t)
  await exec(['init', '--bare'], remotePath)

  const seedRepo = await setupEmptyRepository(t)
  await makeCommit(seedRepo, {
    commitMessage: 'Initial commit',
    entries: [{ path: 'README.md', contents: 'initial\n' }],
  })
  await exec(['remote', 'add', 'origin', remotePath], seedRepo.path)
  await exec(['push', '-u', 'origin', 'HEAD'], seedRepo.path)

  const localParentDir = await createTempDirectory(t)
  const localPath = Path.join(localParentDir, 'local')
  await exec(['clone', remotePath, localPath], localParentDir)
  await exec(['config', 'user.name', 'Test User'], localPath)
  await exec(['config', 'user.email', 'test@example.com'], localPath)

  const localRepo = await repositoriesStoreGlobal.addRepository(
    localPath,
    undefined
  )

  return { remotePath, seedRepoPath: seedRepo.path, localRepo }
}

async function getHeadParentCount(repoPath: string): Promise<number> {
  const result = await exec(['show', '-s', '--format=%P', 'HEAD'], repoPath)
  const parents = result.stdout.trim()
  return parents.length === 0 ? 0 : parents.split(/\s+/).length
}

let repositoriesStoreGlobal: import('../../../src/lib/stores/repositories-store').RepositoriesStore

describe('AppStore bulk pull', () => {
  let appStore: AppStore
  let repositoryStateCache: RepositoryStateCache
  let repositoriesStore: import('../../../src/lib/stores/repositories-store').RepositoriesStore
  let statsDb: TestStatsDatabase | undefined

  after(async () => {
    appStore?.['repositoryIndicatorUpdater']?.stop()
    repositoriesStore?.['emitter']?.dispose()
    appStore?.['emitter']?.dispose()
    await setImmediate()
    statsDb?.close()
    mock.restoreAll()
  })

  before(async () => {
    const electron = await import('electron')
    ;(electron.ipcRenderer as any).send = () => {}
    mock.module('../../../src/ui/main-process-proxy', {
      namedExports: {
        ...(await import('../../../src/ui/main-process-proxy')),
        getAppMenu: () => {},
        updateMenuState: () => {},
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
    mock.method(window, 'setInterval', () => 0)
    mock.method(window, 'requestAnimationFrame', () => 0)
    mock.method(window, 'addEventListener', () => {})

    const stores = createTestStores()
    repositoryStateCache = stores.repositoryStateCache
    repositoriesStore = stores.repositoriesStore
    repositoriesStoreGlobal = stores.repositoriesStore
    statsDb = new TestStatsDatabase()
    await statsDb.reset()
    const statsStore = new StatsStore(
      statsDb,
      new TestActivityMonitor(),
      fakePost
    )
    const pullRequestCoordinator = new PullRequestCoordinator(
      stores.pullRequestStore,
      stores.repositoriesStore
    )
    const notificationsStore = new NotificationsStore(
      stores.accountsStore,
      new AliveStore(stores.accountsStore),
      pullRequestCoordinator,
      statsStore,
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
      pullRequestCoordinator,
      stores.repositoryStateCache,
      stores.apiRepositoriesStore,
      notificationsStore,
      new CopilotStore(stores.accountsStore)
    )
  })

  it('performs a clean fast-forward pull and transitions Fetching -> Pulling -> Completed', async t => {
    const { seedRepoPath, localRepo } = await createUpstreamAndClone(t)

    await fs.writeFile(Path.join(seedRepoPath, 'README.md'), 'updated\n')
    await exec(['add', 'README.md'], seedRepoPath)
    await exec(['commit', '-m', 'Upstream commit'], seedRepoPath)
    await exec(['push', 'origin', 'HEAD'], seedRepoPath)

    const seenStatuses: BulkRepositoryOperationStatus[] = []
    const origEmitUpdate = appStore['emitUpdate'].bind(appStore)
    t.mock.method(appStore as any, 'emitUpdate', () => {
      const s = appStore.getState().bulkOperationState?.items[0]?.status
      if (s !== undefined && seenStatuses[seenStatuses.length - 1] !== s) {
        seenStatuses.push(s)
      }
      origEmitUpdate()
    })

    const finalState = await appStore._startBulkPull([localRepo])
    assert.equal(
      finalState.items[0].status,
      BulkRepositoryOperationStatus.Completed
    )
    assert.ok(seenStatuses.includes(BulkRepositoryOperationStatus.Fetching))
    assert.ok(seenStatuses.includes(BulkRepositoryOperationStatus.Pulling))

    const content = await fs.readFile(
      Path.join(localRepo.path, 'README.md'),
      'utf8'
    )
    assert.equal(content, 'updated\n')
    appStore._clearAndDismissBulkOperation()
  })

  it('marks diverged branches as NeedsManualAttention(Diverged) without creating merge commits or rebasing', async t => {
    const { seedRepoPath, localRepo } = await createUpstreamAndClone(t)

    // Upstream commit
    await fs.writeFile(Path.join(seedRepoPath, 'upstream.txt'), 'upstream\n')
    await exec(['add', 'upstream.txt'], seedRepoPath)
    await exec(['commit', '-m', 'Upstream commit'], seedRepoPath)
    await exec(['push', 'origin', 'HEAD'], seedRepoPath)

    // Local diverging commit
    await fs.writeFile(Path.join(localRepo.path, 'local.txt'), 'local\n')
    await exec(['add', 'local.txt'], localRepo.path)
    await exec(['commit', '-m', 'Local commit'], localRepo.path)
    const headBefore = (
      await exec(['rev-parse', 'HEAD'], localRepo.path)
    ).stdout.trim()

    const finalState = await appStore._startBulkPull([localRepo])
    assert.equal(
      finalState.items[0].status,
      BulkRepositoryOperationStatus.NeedsManualAttention
    )
    assert.equal(
      finalState.items[0].reasonCode,
      BulkRepositoryOperationReasonCode.Diverged
    )

    const headAfter = (
      await exec(['rev-parse', 'HEAD'], localRepo.path)
    ).stdout.trim()
    assert.equal(headAfter, headBefore)
    appStore._clearAndDismissBulkOperation()
  })

  it('overrides user config pull.rebase=true so diverged branches never rebase or merge', async t => {
    const { seedRepoPath, localRepo } = await createUpstreamAndClone(t)
    await exec(['config', 'pull.rebase', 'true'], localRepo.path)

    await fs.writeFile(Path.join(seedRepoPath, 'upstream.txt'), 'upstream\n')
    await exec(['add', 'upstream.txt'], seedRepoPath)
    await exec(['commit', '-m', 'Upstream commit'], seedRepoPath)
    await exec(['push', 'origin', 'HEAD'], seedRepoPath)

    await fs.writeFile(Path.join(localRepo.path, 'local.txt'), 'local\n')
    await exec(['add', 'local.txt'], localRepo.path)
    await exec(['commit', '-m', 'Local commit'], localRepo.path)
    const headBefore = (
      await exec(['rev-parse', 'HEAD'], localRepo.path)
    ).stdout.trim()

    const finalState = await appStore._startBulkPull([localRepo])
    assert.equal(
      finalState.items[0].status,
      BulkRepositoryOperationStatus.NeedsManualAttention
    )
    assert.equal(
      finalState.items[0].reasonCode,
      BulkRepositoryOperationReasonCode.Diverged
    )
    assert.match(
      finalState.items[0].errorMessage ?? '',
      /Fetch succeeded, but the branch cannot be fast-forwarded/
    )

    const headAfter = (
      await exec(['rev-parse', 'HEAD'], localRepo.path)
    ).stdout.trim()
    assert.equal(headAfter, headBefore)
    assert.equal(await getHeadParentCount(localRepo.path), 1)
    assert.equal(
      await fs.readFile(Path.join(localRepo.path, 'local.txt'), 'utf8'),
      'local\n'
    )
    appStore._clearAndDismissBulkOperation()
  })

  it('overrides user config pull.ff=false so diverged branches never create merge commits', async t => {
    const { seedRepoPath, localRepo } = await createUpstreamAndClone(t)
    await exec(['config', 'pull.ff', 'false'], localRepo.path)

    await fs.writeFile(Path.join(seedRepoPath, 'upstream.txt'), 'upstream\n')
    await exec(['add', 'upstream.txt'], seedRepoPath)
    await exec(['commit', '-m', 'Upstream commit'], seedRepoPath)
    await exec(['push', 'origin', 'HEAD'], seedRepoPath)

    await fs.writeFile(Path.join(localRepo.path, 'local.txt'), 'local\n')
    await exec(['add', 'local.txt'], localRepo.path)
    await exec(['commit', '-m', 'Local commit'], localRepo.path)
    const headBefore = (
      await exec(['rev-parse', 'HEAD'], localRepo.path)
    ).stdout.trim()

    const finalState = await appStore._startBulkPull([localRepo])
    assert.equal(
      finalState.items[0].status,
      BulkRepositoryOperationStatus.NeedsManualAttention
    )
    assert.equal(
      finalState.items[0].reasonCode,
      BulkRepositoryOperationReasonCode.Diverged
    )
    assert.match(
      finalState.items[0].errorMessage ?? '',
      /Fetch succeeded, but the branch cannot be fast-forwarded/
    )

    const headAfter = (
      await exec(['rev-parse', 'HEAD'], localRepo.path)
    ).stdout.trim()
    assert.equal(headAfter, headBefore)
    assert.equal(await getHeadParentCount(localRepo.path), 1)
    assert.equal(
      await fs.readFile(Path.join(localRepo.path, 'local.txt'), 'utf8'),
      'local\n'
    )
    appStore._clearAndDismissBulkOperation()
  })

  it('marks uncommitted conflicting changes as LocalChangesBlock and leaves working tree untouched', async t => {
    const { seedRepoPath, localRepo } = await createUpstreamAndClone(t)

    await fs.writeFile(
      Path.join(seedRepoPath, 'README.md'),
      'upstream change\n'
    )
    await exec(['add', 'README.md'], seedRepoPath)
    await exec(['commit', '-m', 'Upstream README'], seedRepoPath)
    await exec(['push', 'origin', 'HEAD'], seedRepoPath)

    await fs.writeFile(Path.join(localRepo.path, 'README.md'), 'local dirty\n')
    const headBefore = (
      await exec(['rev-parse', 'HEAD'], localRepo.path)
    ).stdout.trim()

    const finalState = await appStore._startBulkPull([localRepo])
    assert.equal(
      finalState.items[0].status,
      BulkRepositoryOperationStatus.NeedsManualAttention
    )
    assert.equal(
      finalState.items[0].reasonCode,
      BulkRepositoryOperationReasonCode.LocalChangesBlock
    )
    assert.match(
      finalState.items[0].errorMessage ?? '',
      /Fetch succeeded, but uncommitted changes conflict/
    )

    const headAfter = (
      await exec(['rev-parse', 'HEAD'], localRepo.path)
    ).stdout.trim()
    assert.equal(headAfter, headBefore)
    assert.equal(await getHeadParentCount(localRepo.path), 0)
    const dirtyContent = await fs.readFile(
      Path.join(localRepo.path, 'README.md'),
      'utf8'
    )
    assert.equal(dirtyContent, 'local dirty\n')
    appStore._clearAndDismissBulkOperation()
  })

  it('fast-forwards safely when uncommitted changes do not conflict with incoming updates', async t => {
    const { seedRepoPath, localRepo } = await createUpstreamAndClone(t)

    await fs.writeFile(Path.join(seedRepoPath, 'incoming.txt'), 'new file\n')
    await exec(['add', 'incoming.txt'], seedRepoPath)
    await exec(['commit', '-m', 'Add incoming.txt'], seedRepoPath)
    await exec(['push', 'origin', 'HEAD'], seedRepoPath)
    const upstreamHead = (
      await exec(['rev-parse', 'HEAD'], seedRepoPath)
    ).stdout.trim()

    await fs.writeFile(Path.join(localRepo.path, 'dirty.txt'), 'keep me\n')
    const headBefore = (
      await exec(['rev-parse', 'HEAD'], localRepo.path)
    ).stdout.trim()

    const finalState = await appStore._startBulkPull([localRepo])
    assert.equal(
      finalState.items[0].status,
      BulkRepositoryOperationStatus.Completed
    )

    const headAfter = (
      await exec(['rev-parse', 'HEAD'], localRepo.path)
    ).stdout.trim()
    assert.notEqual(headAfter, headBefore)
    assert.equal(headAfter, upstreamHead)
    assert.equal(await getHeadParentCount(localRepo.path), 1)
    assert.equal(
      await fs.readFile(Path.join(localRepo.path, 'incoming.txt'), 'utf8'),
      'new file\n'
    )
    assert.equal(
      await fs.readFile(Path.join(localRepo.path, 'dirty.txt'), 'utf8'),
      'keep me\n'
    )
    appStore._clearAndDismissBulkOperation()
  })

  it('marks repository with existing merge conflicts as Conflict', async t => {
    const { localRepo } = await createUpstreamAndClone(t)

    // Create a conflicting merge state in localRepo
    await exec(['checkout', '-b', 'side'], localRepo.path)
    await fs.writeFile(Path.join(localRepo.path, 'README.md'), 'side\n')
    await exec(['add', 'README.md'], localRepo.path)
    await exec(['commit', '-m', 'Side change'], localRepo.path)
    await exec(['checkout', '-'], localRepo.path)
    await fs.writeFile(Path.join(localRepo.path, 'README.md'), 'main\n')
    await exec(['add', 'README.md'], localRepo.path)
    await exec(['commit', '-m', 'Main change'], localRepo.path)
    await exec(['merge', 'side'], localRepo.path)

    const finalState = await appStore._startBulkPull([localRepo])
    assert.equal(
      finalState.items[0].status,
      BulkRepositoryOperationStatus.Conflict
    )
    assert.equal(
      finalState.items[0].reasonCode,
      BulkRepositoryOperationReasonCode.Conflict
    )
    appStore._clearAndDismissBulkOperation()
  })

  it('marks repository with no upstream branch as NoUpstream', async t => {
    const { localRepo } = await createUpstreamAndClone(t)
    await exec(['checkout', '-b', 'local-only'], localRepo.path)

    const finalState = await appStore._startBulkPull([localRepo])
    assert.equal(
      finalState.items[0].status,
      BulkRepositoryOperationStatus.NeedsManualAttention
    )
    assert.equal(
      finalState.items[0].reasonCode,
      BulkRepositoryOperationReasonCode.NoUpstream
    )
    appStore._clearAndDismissBulkOperation()
  })

  it('marks detached HEAD repository as DetachedHead', async t => {
    const { localRepo } = await createUpstreamAndClone(t)
    const sha = (
      await exec(['rev-parse', 'HEAD'], localRepo.path)
    ).stdout.trim()
    await exec(['checkout', sha], localRepo.path)

    const finalState = await appStore._startBulkPull([localRepo])
    assert.equal(
      finalState.items[0].status,
      BulkRepositoryOperationStatus.NeedsManualAttention
    )
    assert.equal(
      finalState.items[0].reasonCode,
      BulkRepositoryOperationReasonCode.DetachedHead
    )
    appStore._clearAndDismissBulkOperation()
  })

  it('detects divergence at execution time even if repo diverges after pre-check', async t => {
    const { seedRepoPath, localRepo } = await createUpstreamAndClone(t)
    await appStore._refreshRepository(localRepo)

    // Commit locally after refresh, and push upstream right before pull runs.
    let headAtLateCommit = ''
    const origExecutePull =
      appStore['executePullCheckingExecution'].bind(appStore)
    t.mock.method(
      appStore as any,
      'executePullCheckingExecution',
      async (repo: Repository) => {
        await fs.writeFile(Path.join(seedRepoPath, 'u.txt'), 'u\n')
        await exec(['add', 'u.txt'], seedRepoPath)
        await exec(['commit', '-m', 'Late upstream'], seedRepoPath)
        await exec(['push', 'origin', 'HEAD'], seedRepoPath)

        await fs.writeFile(Path.join(repo.path, 'l.txt'), 'l\n')
        await exec(['add', 'l.txt'], repo.path)
        await exec(['commit', '-m', 'Late local'], repo.path)
        headAtLateCommit = (
          await exec(['rev-parse', 'HEAD'], repo.path)
        ).stdout.trim()
        return origExecutePull(repo)
      }
    )

    const finalState = await appStore._startBulkPull([localRepo])
    assert.equal(
      finalState.items[0].status,
      BulkRepositoryOperationStatus.NeedsManualAttention
    )
    assert.equal(
      finalState.items[0].reasonCode,
      BulkRepositoryOperationReasonCode.Diverged
    )
    assert.match(
      finalState.items[0].errorMessage ?? '',
      /Fetch succeeded, but the branch cannot be fast-forwarded/
    )
    assert.equal(
      (await exec(['rev-parse', 'HEAD'], localRepo.path)).stdout.trim(),
      headAtLateCommit
    )
    assert.equal(await getHeadParentCount(localRepo.path), 1)
    assert.equal(
      await fs.readFile(Path.join(localRepo.path, 'l.txt'), 'utf8'),
      'l\n'
    )
    appStore._clearAndDismissBulkOperation()
  })

  it('marks busy repository and assisted-commit-locked repository as NeedsManualAttention(Busy)', async t => {
    const { localRepo } = await createUpstreamAndClone(t)
    await appStore._refreshRepository(localRepo)

    // 1. Busy via isPushPullFetchInProgress
    repositoryStateCache.update(localRepo, () => ({
      isPushPullFetchInProgress: true,
    }))
    try {
      const busyState = await appStore._startBulkPull([localRepo])
      assert.equal(
        busyState.items[0].status,
        BulkRepositoryOperationStatus.NeedsManualAttention
      )
      assert.equal(
        busyState.items[0].reasonCode,
        BulkRepositoryOperationReasonCode.Busy
      )
    } finally {
      repositoryStateCache.update(localRepo, () => ({
        isPushPullFetchInProgress: false,
      }))
      appStore._clearAndDismissBulkOperation()
    }

    // 2. Assisted commit assertAvailable throwing AssistedCommitError('busy', ...)
    t.mock.method(appStore['assistedCommits'].state, 'assertAvailable', () => {
      throw new AssistedCommitError(
        'busy',
        'Finish or cancel the assisted commit run before changing this repository'
      )
    })
    const assistedBusyState = await appStore._startBulkPull([localRepo])
    assert.equal(
      assistedBusyState.items[0].status,
      BulkRepositoryOperationStatus.NeedsManualAttention
    )
    assert.equal(
      assistedBusyState.items[0].reasonCode,
      BulkRepositoryOperationReasonCode.Busy
    )
    appStore._clearAndDismissBulkOperation()
  })

  it('marks missing folder as MissingFolder', async () => {
    const missingRepo = new Repository(
      '/tmp/nonexistent-bulk-pull-repo',
      999205,
      null,
      false
    )

    const finalState = await appStore._startBulkPull([missingRepo])
    assert.equal(
      finalState.items[0].status,
      BulkRepositoryOperationStatus.NeedsManualAttention
    )
    assert.equal(
      finalState.items[0].reasonCode,
      BulkRepositoryOperationReasonCode.MissingFolder
    )
    appStore._clearAndDismissBulkOperation()
  })

  it('marks authentication failure as AuthRequired without opening popups', async t => {
    const { localRepo } = await createUpstreamAndClone(t)
    await appStore._refreshRepository(localRepo)

    t.mock.method(
      appStore as any,
      'executeFetchCheckingExecution',
      async () => {
        throw new GitError(
          {
            exitCode: 128,
            stdout: '',
            stderr: 'fatal: Authentication failed',
            gitError: DugiteError.HTTPSAuthenticationFailed,
            gitErrorDescription: 'Authentication failed',
            path: localRepo.path,
          },
          ['fetch'],
          'Authentication failed'
        )
      }
    )

    const emittedErrors: Error[] = []
    const sub = appStore.onDidError(e => emittedErrors.push(e))
    try {
      const finalState = await appStore._startBulkPull([localRepo])
      assert.equal(emittedErrors.length, 0)
      assert.equal(
        finalState.items[0].status,
        BulkRepositoryOperationStatus.NeedsManualAttention
      )
      assert.equal(
        finalState.items[0].reasonCode,
        BulkRepositoryOperationReasonCode.AuthRequired
      )
    } finally {
      sub.dispose()
      appStore._clearAndDismissBulkOperation()
    }
  })

  it('never opens PopupType.HookFailed during bulk pull even when a hook fails', async t => {
    const { seedRepoPath, localRepo } = await createUpstreamAndClone(t)
    await fs.writeFile(Path.join(seedRepoPath, 'README.md'), 'hook test\n')
    await exec(['add', 'README.md'], seedRepoPath)
    await exec(['commit', '-m', 'Hook test commit'], seedRepoPath)
    await exec(['push', 'origin', 'HEAD'], seedRepoPath)

    const hookMarkerPath = Path.join(localRepo.path, '.post-merge-hook-ran')
    const hookPath = Path.join(localRepo.path, '.git', 'hooks', 'post-merge')
    await fs.mkdir(Path.dirname(hookPath), { recursive: true })
    await fs.writeFile(
      hookPath,
      `#!/bin/sh\necho "ran" > "${hookMarkerPath}"\nexit 1\n`,
      { mode: 0o755 }
    )
    await fs.chmod(hookPath, 0o755)

    const hookFailureSpy = t.mock.method(
      appStore['assistedCommits'].dialogs,
      'ordinaryHookFailure'
    )

    const finalState = await appStore._startBulkPull([localRepo])
    const markerContent = await fs.readFile(hookMarkerPath, 'utf8')
    assert.equal(markerContent.trim(), 'ran')
    assert.equal(hookFailureSpy.mock.callCount(), 0)
    assert.notEqual(
      appStore.getState().currentPopup?.type,
      PopupType.HookFailed
    )
    assert.equal(
      finalState.items[0].status,
      BulkRepositoryOperationStatus.Completed
    )
    appStore._clearAndDismissBulkOperation()
  })

  it('isolates one failing/diverged repository from other repositories in the same bulk pull', async t => {
    const good = await createUpstreamAndClone(t)
    await fs.writeFile(Path.join(good.seedRepoPath, 'README.md'), 'good\n')
    await exec(['add', 'README.md'], good.seedRepoPath)
    await exec(['commit', '-m', 'Good upstream'], good.seedRepoPath)
    await exec(['push', 'origin', 'HEAD'], good.seedRepoPath)

    const diverged = await createUpstreamAndClone(t)
    await fs.writeFile(Path.join(diverged.seedRepoPath, 'u.txt'), 'u\n')
    await exec(['add', 'u.txt'], diverged.seedRepoPath)
    await exec(['commit', '-m', 'Upstream'], diverged.seedRepoPath)
    await exec(['push', 'origin', 'HEAD'], diverged.seedRepoPath)
    await fs.writeFile(Path.join(diverged.localRepo.path, 'l.txt'), 'l\n')
    await exec(['add', 'l.txt'], diverged.localRepo.path)
    await exec(['commit', '-m', 'Local'], diverged.localRepo.path)

    const finalState = await appStore._startBulkPull([
      diverged.localRepo,
      good.localRepo,
    ])
    assert.equal(
      finalState.items[0].status,
      BulkRepositoryOperationStatus.NeedsManualAttention
    )
    assert.equal(
      finalState.items[1].status,
      BulkRepositoryOperationStatus.Completed
    )
    appStore._clearAndDismissBulkOperation()
  })

  it('supports per-row Retry with isRunning=true, preserves state on dismiss while retrying, and preserves other rows', async t => {
    const repo1Setup = await createUpstreamAndClone(t)
    const repo2Setup = await createUpstreamAndClone(t)

    await fs.writeFile(Path.join(repo2Setup.seedRepoPath, 'README.md'), 'ok\n')
    await exec(['add', 'README.md'], repo2Setup.seedRepoPath)
    await exec(['commit', '-m', 'Repo2 upstream'], repo2Setup.seedRepoPath)
    await exec(['push', 'origin', 'HEAD'], repo2Setup.seedRepoPath)

    // Block repo1 with local dirty conflict initially
    await fs.writeFile(Path.join(repo1Setup.seedRepoPath, 'README.md'), 'new\n')
    await exec(['add', 'README.md'], repo1Setup.seedRepoPath)
    await exec(['commit', '-m', 'Repo1 upstream'], repo1Setup.seedRepoPath)
    await exec(['push', 'origin', 'HEAD'], repo1Setup.seedRepoPath)
    await fs.writeFile(
      Path.join(repo1Setup.localRepo.path, 'README.md'),
      'dirty\n'
    )

    const initial = await appStore._startBulkPull([
      repo1Setup.localRepo,
      repo2Setup.localRepo,
    ])
    assert.equal(
      initial.items[0].reasonCode,
      BulkRepositoryOperationReasonCode.LocalChangesBlock
    )
    assert.equal(
      initial.items[1].status,
      BulkRepositoryOperationStatus.Completed
    )

    // Clean repo1 so retry succeeds, but gate execution to inspect mid-retry state
    await exec(['checkout', '--', 'README.md'], repo1Setup.localRepo.path)

    let releaseRetry!: () => void
    const retryGate = new Promise<void>(resolve => {
      releaseRetry = resolve
    })
    const origExec = appStore['executeBulkPullForRepository'].bind(appStore)
    t.mock.method(
      appStore as any,
      'executeBulkPullForRepository',
      async (
        repo: Repository,
        updateStatus: (s: BulkRepositoryOperationStatus) => void
      ) => {
        await retryGate
        return origExec(repo, updateStatus)
      }
    )

    const retryPromise = appStore._retryBulkRepositoryOperationItem(
      repo1Setup.localRepo.id
    )
    const midRetryState = appStore.getState().bulkOperationState
    assert.equal(midRetryState?.isRunning, true)
    assert.deepEqual(midRetryState?.retryingRepositoryIds, [
      repo1Setup.localRepo.id,
    ])
    assert.equal(
      midRetryState?.items[1].status,
      BulkRepositoryOperationStatus.Completed
    )

    // Closing/dismissing while retry is in flight must NOT clear bulkOperationState
    appStore._closePopup(PopupType.BulkRepositoryOperation)
    assert.ok(appStore.getState().bulkOperationState !== null)

    // Starting a new Fetch/Pull Selected while retry is in flight stores pendingStartRequest and does not queue
    const concurrentStart = await appStore._startBulkPull([
      repo2Setup.localRepo,
    ])
    assert.equal(concurrentStart.pendingStartRequest?.kind, 'pull')
    assert.deepEqual(
      concurrentStart.pendingStartRequest?.repositories.map(r => r.id),
      [repo2Setup.localRepo.id]
    )
    assert.equal(concurrentStart.items.length, 2)
    assert.equal(
      appStore.getState().currentPopup?.type,
      PopupType.BulkRepositoryOperation
    )
    appStore._keepWaitingBulkRepositoryOperation()
    assert.equal(
      appStore.getState().bulkOperationState?.pendingStartRequest,
      undefined
    )

    releaseRetry()
    await retryPromise

    const postRetryState = appStore.getState().bulkOperationState
    assert.equal(postRetryState?.isRunning, false)
    assert.deepEqual(postRetryState?.retryingRepositoryIds, [])
    assert.equal(
      postRetryState?.items[0].status,
      BulkRepositoryOperationStatus.Completed
    )
    assert.equal(
      postRetryState?.items[1].status,
      BulkRepositoryOperationStatus.Completed
    )
    appStore._clearAndDismissBulkOperation()
  })

  it('preserves bulkOperationState on Open repository and restores it on View last results until Done', async t => {
    const { localRepo } = await createUpstreamAndClone(t)
    t.mock.method(appStore as any, '_refreshRepository', async () => {})
    await appStore._startBulkPull([localRepo])
    assert.equal(
      appStore.getState().currentPopup?.type,
      PopupType.BulkRepositoryOperation
    )

    await appStore._openRepositoryFromBulkOperation(localRepo)
    assert.equal(appStore.getState().currentPopup, null)
    assert.ok(appStore.getState().bulkOperationState !== null)
    assert.equal(appStore.getState().selectedState?.repository.id, localRepo.id)

    appStore._openBulkOperationDialog()
    assert.equal(
      appStore.getState().currentPopup?.type,
      PopupType.BulkRepositoryOperation
    )

    appStore._clearAndDismissBulkOperation()
    assert.equal(appStore.getState().currentPopup, null)
    assert.equal(appStore.getState().bulkOperationState, null)
  })

  it('loads remotes before concluding a repository has no remotes configured during bulk pull', async t => {
    const { localRepo } = await createUpstreamAndClone(t)
    await appStore._refreshRepository(localRepo)

    const gitStoreCache = appStore['gitStoreCache']
    gitStoreCache.remove(localRepo)
    gitStoreCache.get(localRepo)

    const finalState = await appStore._startBulkPull([localRepo])
    assert.equal(finalState.isRunning, false)
    assert.equal(finalState.items.length, 1)
    assert.equal(
      finalState.items[0].status,
      BulkRepositoryOperationStatus.Completed,
      `Expected Completed, got ${finalState.items[0].status} (${finalState.items[0].errorMessage})`
    )
    appStore._clearAndDismissBulkOperation()
  })

  it('disables merge.autoStash during bulk pull so dirty worktrees report LocalChangesBlock without stashing', async t => {
    const { localRepo, seedRepoPath } = await createUpstreamAndClone(t)
    await exec(['config', 'merge.autoStash', 'true'], localRepo.path)
    await exec(['config', 'rebase.autoStash', 'true'], localRepo.path)

    // Advance upstream on the same file
    await fs.writeFile(
      Path.join(seedRepoPath, 'README.md'),
      'upstream content\n'
    )
    await exec(['add', 'README.md'], seedRepoPath)
    await exec(['commit', '-m', 'upstream update'], seedRepoPath)
    await exec(['push', 'origin', 'HEAD'], seedRepoPath)

    const headBefore = (
      await exec(['rev-parse', 'HEAD'], localRepo.path)
    ).stdout.trim()
    await fs.writeFile(Path.join(localRepo.path, 'README.md'), 'dirty local\n')

    const finalState = await appStore._startBulkPull([localRepo])
    assert.equal(finalState.isRunning, false)
    assert.equal(
      finalState.items[0].status,
      BulkRepositoryOperationStatus.NeedsManualAttention
    )
    assert.equal(
      finalState.items[0].reasonCode,
      BulkRepositoryOperationReasonCode.LocalChangesBlock
    )
    const headAfter = (
      await exec(['rev-parse', 'HEAD'], localRepo.path)
    ).stdout.trim()
    assert.equal(headAfter, headBefore)
    const localContent = await fs.readFile(
      Path.join(localRepo.path, 'README.md'),
      'utf8'
    )
    assert.equal(localContent, 'dirty local\n')
    appStore._clearAndDismissBulkOperation()
  })

  it('refreshes stale cached state on Retry after fixing detached HEAD externally', async t => {
    const { seedRepoPath, localRepo } = await createUpstreamAndClone(t)
    const defaultBranch = (
      await exec(['rev-parse', '--abbrev-ref', 'HEAD'], localRepo.path)
    ).stdout.trim()

    await exec(['checkout', '--detach', 'HEAD'], localRepo.path)

    const firstState = await appStore._startBulkPull([localRepo])
    assert.equal(
      firstState.items[0].reasonCode,
      BulkRepositoryOperationReasonCode.DetachedHead
    )

    // Fix detached HEAD externally and push a new upstream commit
    await exec(['checkout', defaultBranch], localRepo.path)
    await fs.writeFile(Path.join(seedRepoPath, 'README.md'), 'after fix\n')
    await exec(['add', 'README.md'], seedRepoPath)
    await exec(['commit', '-m', 'After detached fix'], seedRepoPath)
    await exec(['push', 'origin', 'HEAD'], seedRepoPath)

    await appStore._retryBulkRepositoryOperationItem(localRepo.id)
    const retryState = appStore.getState().bulkOperationState
    assert.equal(retryState?.isRunning, false)
    assert.equal(
      retryState?.items[0].status,
      BulkRepositoryOperationStatus.Completed
    )
    appStore._clearAndDismissBulkOperation()
  })
})
