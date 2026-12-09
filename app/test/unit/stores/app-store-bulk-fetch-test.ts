import assert from 'node:assert'
import * as http from 'node:http'
import * as fs from 'node:fs/promises'
import * as Path from 'node:path'
import { after, before, describe, it, mock } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { exec } from 'dugite'
import type { AppStore } from '../../../src/lib/stores/app-store'
import type { TestStatsDatabase } from '../../helpers/databases/test-stats-database'
import type { RepositoryStateCache } from '../../../src/lib/stores/repository-state-cache'
import { Repository } from '../../../src/models/repository'
import {
  BulkRepositoryOperationReasonCode,
  BulkRepositoryOperationStatus,
} from '../../../src/models/bulk-operation'
import { FetchType } from '../../../src/models/fetch'
import { PopupType } from '../../../src/models/popup'
import { setupEmptyRepository } from '../../helpers/repositories'
import { makeCommit } from '../../helpers/repository-scaffolding'
import { createTempDirectory } from '../../helpers/temp'

describe('AppStore bulk fetch', () => {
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

  it('fetches an unloaded repository by pre-refreshing it first', async t => {
    const remotePath = await createTempDirectory(t)
    await exec(['init', '--bare'], remotePath)

    const sourceRepo = await setupEmptyRepository(t)
    await makeCommit(sourceRepo, {
      entries: [{ path: 'README.md', contents: 'hello' }],
    })
    await exec(['remote', 'add', 'origin', remotePath], sourceRepo.path)
    await exec(['push', 'origin', 'HEAD'], sourceRepo.path)

    const unloadedRepoRaw = await setupEmptyRepository(t)
    await exec(['remote', 'add', 'origin', remotePath], unloadedRepoRaw.path)
    const unloadedRepo = await repositoriesStore.addRepository(
      unloadedRepoRaw.path,
      undefined
    )

    const emittedErrors: Error[] = []
    const errorSub = appStore.onDidError(err => emittedErrors.push(err))

    try {
      const finalState = await appStore._startBulkFetch([unloadedRepo])

      assert.equal(emittedErrors.length, 0)
      assert.equal(finalState.isRunning, false)
      assert.equal(finalState.items.length, 1)
      assert.equal(
        finalState.items[0].status,
        BulkRepositoryOperationStatus.Completed
      )
      assert.deepEqual(appStore.getState().bulkOperationState, finalState)
    } finally {
      errorSub.dispose()
    }
  })

  it('marks a busy repository as NeedsManualAttention', async t => {
    const busyRepoRaw = await setupEmptyRepository(t)
    const busyRepo = await repositoriesStore.addRepository(
      busyRepoRaw.path,
      undefined
    )
    repositoryStateCache.update(busyRepo, () => ({
      isPushPullFetchInProgress: true,
    }))

    try {
      const finalState = await appStore._startBulkFetch([busyRepo])

      assert.equal(finalState.items.length, 1)
      assert.equal(
        finalState.items[0].status,
        BulkRepositoryOperationStatus.NeedsManualAttention
      )
      assert.match(finalState.items[0].errorMessage ?? '', /in progress/i)
    } finally {
      repositoryStateCache.update(busyRepo, () => ({
        isPushPullFetchInProgress: false,
      }))
    }
  })

  it('marks a repository as NeedsManualAttention if it becomes busy before withPushPullFetch runs', async t => {
    const remotePath = await createTempDirectory(t)
    await exec(['init', '--bare'], remotePath)

    const raceRepoRaw = await setupEmptyRepository(t)
    await exec(['remote', 'add', 'origin', remotePath], raceRepoRaw.path)
    const raceRepo = await repositoriesStore.addRepository(
      raceRepoRaw.path,
      undefined
    )
    await appStore._refreshRepository(raceRepo)

    // Simulate another operation acquiring the per-repo lock right as
    // withRefreshedGitHubRepository yields control before withPushPullFetch.
    const origWithRefreshed =
      appStore['withRefreshedGitHubRepository'].bind(appStore)
    const refreshedMock = t.mock.method(
      appStore as any,
      'withRefreshedGitHubRepository',
      async (repo: Repository, fn: (r: Repository) => Promise<void>) => {
        repositoryStateCache.update(repo, () => ({
          isPushPullFetchInProgress: true,
        }))
        return origWithRefreshed(repo, fn)
      }
    )

    try {
      const finalState = await appStore._startBulkFetch([raceRepo])

      assert.equal(refreshedMock.mock.callCount(), 1)
      assert.equal(finalState.items.length, 1)
      assert.equal(
        finalState.items[0].status,
        BulkRepositoryOperationStatus.NeedsManualAttention
      )
      assert.match(finalState.items[0].errorMessage ?? '', /in progress/i)
    } finally {
      repositoryStateCache.update(raceRepo, () => ({
        isPushPullFetchInProgress: false,
      }))
    }
  })

  it('collects failing remote errors into bulkOperationState without emitting popups', async t => {
    const failingRepoRaw = await setupEmptyRepository(t)
    await exec(
      ['remote', 'add', 'origin', 'https://127.0.0.1:1/nonexistent.git'],
      failingRepoRaw.path
    )
    const failingRepo = await repositoriesStore.addRepository(
      failingRepoRaw.path,
      undefined
    )

    const emittedErrors: Error[] = []
    const errorSub = appStore.onDidError(err => emittedErrors.push(err))

    try {
      const finalState = await appStore._startBulkFetch([failingRepo])

      assert.equal(emittedErrors.length, 0)
      assert.equal(finalState.items.length, 1)
      assert.equal(
        finalState.items[0].status,
        BulkRepositoryOperationStatus.Failed
      )
      assert.ok((finalState.items[0].errorMessage ?? '').length > 0)
    } finally {
      errorSub.dispose()
    }
  })

  it('marks a repository with a missing folder on disk as NeedsManualAttention', async () => {
    const missingRepo = new Repository(
      '/tmp/nonexistent-repo-folder-for-bulk-fetch',
      999104,
      null,
      false
    )

    const finalState = await appStore._startBulkFetch([missingRepo])

    assert.equal(finalState.items.length, 1)
    assert.equal(
      finalState.items[0].status,
      BulkRepositoryOperationStatus.NeedsManualAttention
    )
    assert.match(finalState.items[0].errorMessage ?? '', /not be found/i)
  })

  it('does not suppress errors for concurrent non-bulk fetch operations', async t => {
    const bulkFailingRaw = await setupEmptyRepository(t)
    await exec(
      ['remote', 'add', 'origin', 'https://127.0.0.1:1/bulk-fail.git'],
      bulkFailingRaw.path
    )
    const bulkFailingRepo = await repositoriesStore.addRepository(
      bulkFailingRaw.path,
      undefined
    )

    const normalFailingRaw = await setupEmptyRepository(t)
    await exec(
      ['remote', 'add', 'origin', 'https://127.0.0.1:1/normal-fail.git'],
      normalFailingRaw.path
    )
    const normalFailingRepo = await repositoriesStore.addRepository(
      normalFailingRaw.path,
      undefined
    )
    await appStore._refreshRepository(normalFailingRepo)

    const emittedErrors: Error[] = []
    const errorSub = appStore.onDidError(err => emittedErrors.push(err))

    try {
      const [bulkState] = await Promise.all([
        appStore._startBulkFetch([bulkFailingRepo]),
        appStore._fetch(normalFailingRepo, FetchType.UserInitiatedTask),
      ])

      assert.equal(
        bulkState.items[0].status,
        BulkRepositoryOperationStatus.Failed
      )
      assert.equal(emittedErrors.length, 1)
    } finally {
      errorSub.dispose()
    }
  })

  it('reopens the dialog with a notice and does not queue new repositories when _startBulkFetch is called while already running', async t => {
    const repoARaw = await setupEmptyRepository(t)
    const repoA = await repositoriesStore.addRepository(
      repoARaw.path,
      undefined
    )
    const repoBRaw = await setupEmptyRepository(t)
    const repoB = await repositoriesStore.addRepository(
      repoBRaw.path,
      undefined
    )

    let releaseFirst!: () => void
    const firstBlocked = new Promise<void>(resolve => {
      releaseFirst = resolve
    })

    t.mock.method(
      appStore as any,
      'executeBulkFetchForRepository',
      async () => {
        await firstBlocked
        return { status: BulkRepositoryOperationStatus.Completed }
      }
    )

    const firstRunPromise = appStore._startBulkFetch([repoA])
    // Let the runner enter executeBulkFetchForRepository and mark isRunning = true.
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(
      appStore.getState().currentPopup?.type,
      PopupType.BulkRepositoryOperation
    )

    // Simulate closing the dialog mid-run.
    appStore._closePopup(PopupType.BulkRepositoryOperation)
    assert.equal(appStore.getState().currentPopup, null)

    const secondResult = await appStore._startBulkFetch([repoB])
    assert.equal(secondResult.isRunning, true)
    assert.equal(secondResult.items.length, 1)
    assert.equal(secondResult.items[0].repository.id, repoA.id)
    assert.equal(secondResult.pendingStartRequest?.kind, 'fetch')
    assert.deepEqual(
      secondResult.pendingStartRequest?.repositories.map(r => r.id),
      [repoB.id]
    )
    assert.equal(
      appStore.getState().currentPopup?.type,
      PopupType.BulkRepositoryOperation
    )

    releaseFirst()
    const firstResult = await firstRunPromise
    assert.equal(firstResult.isRunning, false)
    assert.equal(firstResult.id, secondResult.id)
    assert.equal(
      appStore.getState().bulkOperationState?.pendingStartRequest,
      undefined
    )
    appStore._closePopup(PopupType.BulkRepositoryOperation)
  })

  it('stops in-flight rows, releases the run, and starts a new Fetch or Pull with only the newly selected repos', async t => {
    const repoARaw = await setupEmptyRepository(t)
    const repoA = await repositoriesStore.addRepository(
      repoARaw.path,
      undefined
    )
    const repoBRaw = await setupEmptyRepository(t)
    const repoB = await repositoriesStore.addRepository(
      repoBRaw.path,
      undefined
    )

    t.mock.method(
      appStore as any,
      'executeBulkFetchForRepository',
      async (repo: Repository, context?: { signal?: AbortSignal }) => {
        if (repo.id === repoA.id) {
          return await new Promise((_, reject) => {
            context?.signal?.addEventListener(
              'abort',
              () => reject(context?.signal?.reason),
              { once: true }
            )
          })
        }
        return { status: BulkRepositoryOperationStatus.Completed }
      }
    )

    t.mock.method(
      appStore as any,
      'executeBulkPullForRepository',
      async () => ({ status: BulkRepositoryOperationStatus.Completed })
    )

    // 1. Start a stuck Fetch run on repoA
    const stuckPromise = appStore._startBulkFetch([repoA])
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(appStore.getState().bulkOperationState?.isRunning, true)

    // 2. Deselect repoA, select repoB, and click Fetch Selected -> offers choice
    const pendingState = await appStore._startBulkFetch([repoB])
    assert.equal(pendingState.pendingStartRequest?.kind, 'fetch')

    // 3. Choose Stop & Start New -> old repoA is never in the new run
    const restartedState = await appStore._stopAndStartPendingBulkOperation()
    assert.ok(restartedState !== undefined)
    assert.equal(restartedState.kind, 'fetch')
    assert.deepEqual(
      restartedState.items.map(i => i.repository.id),
      [repoB.id]
    )
    assert.equal(
      restartedState.items[0].status,
      BulkRepositoryOperationStatus.Completed
    )
    await stuckPromise
    appStore._clearAndDismissBulkOperation()

    // 4. Start another stuck Fetch run on repoA, then trigger Pull Selected on repoB
    const stuckFetch2 = appStore._startBulkFetch([repoA])
    await new Promise(resolve => setTimeout(resolve, 10))
    const pendingPull = await appStore._startBulkPull([repoB])
    assert.equal(pendingPull.pendingStartRequest?.kind, 'pull')

    const pullState = await appStore._stopAndStartPendingBulkOperation()
    assert.ok(pullState !== undefined)
    assert.equal(pullState.kind, 'pull')
    assert.deepEqual(
      pullState.items.map(i => i.repository.id),
      [repoB.id]
    )
    assert.equal(
      pullState.items[0].status,
      BulkRepositoryOperationStatus.Completed
    )
    await stuckFetch2
    appStore._clearAndDismissBulkOperation()
  })

  it('kills a real hanging git fetch process tree on Stop and releases the run', async t => {
    const sockets = new Set<import('node:net').Socket>()
    const server = http.createServer((_req, res) => {
      // Intentionally hang the HTTP response so git-remote-http blocks
      void res
    })
    server.on('connection', socket => {
      sockets.add(socket)
      socket.on('close', () => sockets.delete(socket))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    t.after(() => {
      for (const s of sockets) {
        s.destroy()
      }
      server.close()
    })
    const address = server.address()
    assert.ok(address && typeof address !== 'string')

    const repoRaw = await setupEmptyRepository(t)
    await exec(
      ['remote', 'add', 'origin', `http://127.0.0.1:${address.port}/hung.git`],
      repoRaw.path
    )
    const repo = await repositoriesStore.addRepository(repoRaw.path, undefined)
    await appStore._refreshRepository(repo)

    const runPromise = appStore._startBulkFetch([repo])
    // Wait for git fetch -> git-remote-http to connect to the hanging server
    const waitDeadline = Date.now() + 5000
    while (sockets.size === 0 && Date.now() < waitDeadline) {
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    assert.ok(sockets.size > 0, 'Expected git-remote-http to connect')

    appStore._stopBulkRepositoryOperation()
    const afterStop = appStore.getState().bulkOperationState
    assert.equal(afterStop?.isRunning, false)
    assert.equal(
      afterStop?.items[0].status,
      BulkRepositoryOperationStatus.Cancelled
    )

    const finalState = await runPromise
    assert.equal(finalState.isRunning, false)
    assert.equal(
      finalState.items[0].status,
      BulkRepositoryOperationStatus.Cancelled
    )

    // Wait for SIGTERM / SIGKILL grace period to close all child sockets
    const closeDeadline = Date.now() + 4000
    while (sockets.size > 0 && Date.now() < closeDeadline) {
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    assert.equal(sockets.size, 0)
    appStore._clearAndDismissBulkOperation()
  })

  it('resolves without rejecting even if an unexpected error is thrown during bulk fetch', async t => {
    const repoRaw = await setupEmptyRepository(t)
    const repo = await repositoriesStore.addRepository(repoRaw.path, undefined)

    t.mock.method(
      appStore as any,
      'executeBulkFetchForRepository',
      async () => {
        throw new Error('Unexpected worker crash')
      }
    )

    const finalState = await appStore._startBulkFetch([repo])
    assert.equal(finalState.isRunning, false)
    assert.equal(finalState.items.length, 1)
    assert.equal(
      finalState.items[0].status,
      BulkRepositoryOperationStatus.Failed
    )
    assert.equal(finalState.items[0].errorMessage, 'Unexpected worker crash')
    appStore._closePopup(PopupType.BulkRepositoryOperation)
  })

  it('clears bulkOperationState when the dialog is closed after finishing and starts clean on the next run', async t => {
    const repo1Raw = await setupEmptyRepository(t)
    const repo1 = await repositoriesStore.addRepository(
      repo1Raw.path,
      undefined
    )
    const repo2Raw = await setupEmptyRepository(t)
    const repo2 = await repositoriesStore.addRepository(
      repo2Raw.path,
      undefined
    )

    t.mock.method(
      appStore as any,
      'executeBulkFetchForRepository',
      async () => ({ status: BulkRepositoryOperationStatus.Completed })
    )

    // 1. Finish first run and close via programmatic _closePopup(PopupType)
    await appStore._startBulkFetch([repo1])
    assert.ok(appStore.getState().bulkOperationState !== null)
    appStore._closePopup(PopupType.BulkRepositoryOperation)
    assert.equal(appStore.getState().bulkOperationState, null)

    // 2. Finish second run and close via _closePopup() (no type / Escape path)
    const secondState = await appStore._startBulkFetch([repo2])
    assert.equal(secondState.notice, undefined)
    assert.equal(secondState.items.length, 1)
    assert.equal(secondState.items[0].repository.id, repo2.id)
    appStore._closePopup()
    assert.equal(appStore.getState().bulkOperationState, null)

    // 3. Finish third run and close via _closePopupById()
    await appStore._startBulkFetch([repo1])
    const popupId = appStore.getState().currentPopup?.id
    assert.ok(popupId !== undefined)
    appStore._closePopupById(popupId)
    assert.equal(appStore.getState().bulkOperationState, null)
  })

  it('completes bulk fetch of 3 healthy local repos through BulkRepositoryOperationRunner, executeBulkRowWithGuard, and processCallback (renderer numeric setTimeout)', async t => {
    // Electron's renderer process uses Chromium's window.setTimeout, which
    // returns a numeric timer ID (no .unref() method), unlike Node's Timeout.
    const realSetTimeout = globalThis.setTimeout
    const realClearTimeout = globalThis.clearTimeout
    const timers = new Map<number, ReturnType<typeof realSetTimeout>>()
    let nextTimerId = 1
    t.mock.method(globalThis, 'setTimeout', ((
      cb: (...args: unknown[]) => void,
      ms?: number,
      ...args: unknown[]
    ) => {
      const id = nextTimerId++
      const handle = realSetTimeout(() => {
        timers.delete(id)
        cb(...args)
      }, ms)
      timers.set(id, handle)
      return id
    }) as unknown as typeof globalThis.setTimeout)
    t.mock.method(globalThis, 'clearTimeout', ((id?: number) => {
      if (id !== undefined) {
        const handle = timers.get(id)
        if (handle !== undefined) {
          realClearTimeout(handle)
          timers.delete(id)
        }
      }
    }) as unknown as typeof globalThis.clearTimeout)

    const createRepoWithRemote = async (name: string) => {
      const remotePath = await createTempDirectory(t)
      await exec(['init', '--bare'], remotePath)

      const sourceRepo = await setupEmptyRepository(t)
      await makeCommit(sourceRepo, {
        entries: [{ path: 'README.md', contents: `hello ${name}` }],
      })
      await exec(['remote', 'add', 'origin', remotePath], sourceRepo.path)
      await exec(['push', 'origin', 'HEAD'], sourceRepo.path)

      const localRaw = await setupEmptyRepository(t)
      await exec(['remote', 'add', 'origin', remotePath], localRaw.path)
      const localRepo = await repositoriesStore.addRepository(
        localRaw.path,
        undefined
      )
      await appStore._refreshRepository(localRepo)
      return localRepo
    }

    const repos = await Promise.all([
      createRepoWithRemote('one'),
      createRepoWithRemote('two'),
      createRepoWithRemote('three'),
    ])

    const emittedErrors: Error[] = []
    const errorSub = appStore.onDidError(err => emittedErrors.push(err))

    try {
      const finalState = await appStore._startBulkFetch(repos)

      assert.equal(emittedErrors.length, 0)
      assert.equal(finalState.isRunning, false)
      assert.equal(finalState.items.length, 3)
      for (const item of finalState.items) {
        assert.equal(
          item.status,
          BulkRepositoryOperationStatus.Completed,
          `Expected ${item.repository.name} to be Completed, got ${item.status} (${item.errorMessage})`
        )
        assert.equal(item.errorMessage, undefined)
      }
      appStore._closePopup(PopupType.BulkRepositoryOperation)
    } finally {
      errorSub.dispose()
    }
  })

  it('loads remotes before concluding a repository has no remotes configured', async t => {
    const remotePath = await createTempDirectory(t)
    await exec(['init', '--bare'], remotePath)

    const sourceRepo = await setupEmptyRepository(t)
    await makeCommit(sourceRepo, {
      entries: [{ path: 'README.md', contents: 'hello' }],
    })
    await exec(['remote', 'add', 'origin', remotePath], sourceRepo.path)
    await exec(['push', 'origin', 'HEAD'], sourceRepo.path)

    const localRaw = await setupEmptyRepository(t)
    await exec(['remote', 'add', 'origin', remotePath], localRaw.path)
    const localRepo = await repositoriesStore.addRepository(
      localRaw.path,
      undefined
    )
    await appStore._refreshRepository(localRepo)

    // Simulate a GitStore that exists in cache (with valid tip state in
    // repositoryStateCache) but has not had loadRemotes() called yet.
    const gitStoreCache = appStore['gitStoreCache']
    gitStoreCache.remove(localRepo)
    gitStoreCache.get(localRepo)

    const finalState = await appStore._startBulkFetch([localRepo])
    assert.equal(finalState.isRunning, false)
    assert.equal(finalState.items.length, 1)
    assert.equal(
      finalState.items[0].status,
      BulkRepositoryOperationStatus.Completed,
      `Expected Completed, got ${finalState.items[0].status} (${finalState.items[0].errorMessage})`
    )
    appStore._closePopup(PopupType.BulkRepositoryOperation)
  })

  it('waits for aborted worker lock cleanup before starting replacement run on overlapping repository', async t => {
    const repoRaw = await setupEmptyRepository(t)
    const repo = await repositoriesStore.addRepository(repoRaw.path, undefined)

    let releaseFirstWorker!: () => void
    const firstWorkerStarted = new Promise<void>(resolveStarted => {
      let callCount = 0
      t.mock.method(
        appStore as any,
        'executeBulkFetchForRepository',
        async () => {
          callCount++
          if (callCount === 1) {
            repositoryStateCache.update(repo, () => ({
              isPushPullFetchInProgress: true,
            }))
            resolveStarted()
            await new Promise<void>(resolve => {
              releaseFirstWorker = () => {
                // Simulate delayed finally cleanup after abort
                setTimeout(() => {
                  repositoryStateCache.update(repo, () => ({
                    isPushPullFetchInProgress: false,
                  }))
                  resolve()
                }, 40)
              }
            })
            return { status: BulkRepositoryOperationStatus.Completed }
          }
          if (repositoryStateCache.get(repo).isPushPullFetchInProgress) {
            return {
              status: BulkRepositoryOperationStatus.NeedsManualAttention,
              errorMessage:
                'Another Git operation is already in progress for this repository.',
            }
          }
          return { status: BulkRepositoryOperationStatus.Completed }
        }
      )
    })

    const firstRunPromise = appStore._startBulkFetch([repo])
    await firstWorkerStarted

    // Request replacement run with the same repository while first is locked
    await appStore._startBulkFetch([repo])
    releaseFirstWorker()

    const replacementState = await appStore._stopAndStartPendingBulkOperation()
    assert.ok(replacementState !== undefined)
    assert.equal(replacementState.items.length, 1)
    assert.equal(
      replacementState.items[0].status,
      BulkRepositoryOperationStatus.Completed,
      `Expected Completed, got ${replacementState.items[0].status} (${replacementState.items[0].errorMessage})`
    )
    await firstRunPromise
    appStore._closePopup(PopupType.BulkRepositoryOperation)
  })

  it('kills a hanging updateRemoteHEAD (git remote set-head -a) process on Stop and releases the lock', async t => {
    const sockets = new Set<import('node:net').Socket>()
    let requestCount = 0
    let setHeadStartedResolve!: () => void
    const setHeadStarted = new Promise<void>(resolve => {
      setHeadStartedResolve = resolve
    })

    const server = http.createServer((_req, res) => {
      requestCount++
      if (requestCount === 1) {
        // First request is `git fetch`: respond with an empty valid pkt-line so fetch completes
        res.writeHead(200, {
          'Content-Type': 'application/x-git-upload-pack-advertisement',
        })
        res.end('001e# service=git-upload-pack\n00000000')
        return
      }
      // Second request is `git remote set-head -a`: intentionally hang
      setHeadStartedResolve()
      void res
    })
    server.on('connection', socket => {
      sockets.add(socket)
      socket.on('close', () => sockets.delete(socket))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    t.after(() => {
      for (const s of sockets) {
        s.destroy()
      }
      server.close()
    })
    const address = server.address()
    assert.ok(address && typeof address !== 'string')

    const repoRaw = await setupEmptyRepository(t)
    await exec(
      ['remote', 'add', 'origin', `http://127.0.0.1:${address.port}/hung.git`],
      repoRaw.path
    )
    const repo = await repositoriesStore.addRepository(repoRaw.path, undefined)
    await appStore._refreshRepository(repo)

    const runPromise = appStore._startBulkFetch([repo])
    await setHeadStarted

    appStore._stopBulkRepositoryOperation()
    const finalState = await runPromise
    assert.equal(finalState.isRunning, false)
    assert.equal(
      finalState.items[0].status,
      BulkRepositoryOperationStatus.Cancelled
    )

    const closeDeadline = Date.now() + 4000
    while (
      (sockets.size > 0 ||
        repositoryStateCache.get(repo).isPushPullFetchInProgress) &&
      Date.now() < closeDeadline
    ) {
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    assert.equal(sockets.size, 0)
    assert.equal(
      repositoryStateCache.get(repo).isPushPullFetchInProgress,
      false
    )
    appStore._clearAndDismissBulkOperation()
  })

  it('does not open conflict resolution or popups during bulk fetch when a selected repository has an in-progress conflicted merge', async t => {
    const barePath = await createTempDirectory(t)
    await exec(['init', '--bare'], barePath)

    const seedPath = await createTempDirectory(t)
    await exec(['init'], seedPath)
    await exec(['config', 'user.email', 'test@example.com'], seedPath)
    await exec(['config', 'user.name', 'Test'], seedPath)
    await fs.writeFile(Path.join(seedPath, 'conflict.txt'), 'base\n')
    await exec(['add', 'conflict.txt'], seedPath)
    await exec(['commit', '-m', 'base'], seedPath)
    await exec(['remote', 'add', 'origin', barePath], seedPath)
    await exec(['push', '-u', 'origin', 'HEAD'], seedPath)

    const cloneParent = await createTempDirectory(t)
    const localPath = Path.join(cloneParent, 'local')
    await exec(['clone', barePath, localPath], cloneParent)
    await exec(['config', 'user.email', 'test@example.com'], localPath)
    await exec(['config', 'user.name', 'Test'], localPath)

    // Create a second branch with a conflicting change and merge it to leave MERGE_HEAD + conflict
    await exec(['checkout', '-b', 'side'], localPath)
    await fs.writeFile(Path.join(localPath, 'conflict.txt'), 'side\n')
    await exec(['add', 'conflict.txt'], localPath)
    await exec(['commit', '-m', 'side'], localPath)
    await exec(['checkout', '-'], localPath)
    await fs.writeFile(Path.join(localPath, 'conflict.txt'), 'main\n')
    await exec(['add', 'conflict.txt'], localPath)
    await exec(['commit', '-m', 'main'], localPath)
    const repo = await repositoriesStore.addRepository(localPath, undefined)
    await appStore._selectRepository(repo)
    await appStore._refreshRepository(repo)

    // Create an external conflicted merge after initial selection/refresh settles
    const mergeResult = await exec(['merge', 'side'], localPath)
    assert.notEqual(mergeResult.exitCode, 0)

    const triggerConflictsSpy = t.mock.method(
      appStore as any,
      '_triggerConflictsFlow'
    )
    const openPopupSpy = t.mock.method(appStore as any, '_showPopup')

    const finalState = await appStore._startBulkFetch([repo])
    assert.equal(triggerConflictsSpy.mock.callCount(), 0)
    // Only the bulk operation popup itself (if opened) may appear, never a conflict popup
    for (const call of openPopupSpy.mock.calls) {
      assert.equal(
        (call.arguments[0] as any)?.type,
        PopupType.BulkRepositoryOperation
      )
    }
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

  it('waits for stopped workers to release locks before starting a new run after standalone Stop', async t => {
    const repoRaw = await setupEmptyRepository(t)
    const repo = await repositoriesStore.addRepository(repoRaw.path, undefined)
    await appStore._refreshRepository(repo)

    let resolveStarted!: () => void
    const firstWorkerStarted = new Promise<void>(resolve => {
      resolveStarted = resolve
    })
    let releaseFirstWorker!: () => void
    let callCount = 0

    await new Promise<void>(resolve => {
      resolve()
      t.mock.method(
        appStore as any,
        'executeBulkFetchForRepository',
        async () => {
          callCount++
          if (callCount === 1) {
            repositoryStateCache.update(repo, () => ({
              isPushPullFetchInProgress: true,
            }))
            resolveStarted()
            await new Promise<void>(resolveInner => {
              releaseFirstWorker = () => {
                setTimeout(() => {
                  repositoryStateCache.update(repo, () => ({
                    isPushPullFetchInProgress: false,
                  }))
                  resolveInner()
                }, 40)
              }
            })
            return { status: BulkRepositoryOperationStatus.Completed }
          }
          if (repositoryStateCache.get(repo).isPushPullFetchInProgress) {
            return {
              status: BulkRepositoryOperationStatus.NeedsManualAttention,
              errorMessage:
                'Another Git operation is already in progress for this repository.',
            }
          }
          return { status: BulkRepositoryOperationStatus.Completed }
        }
      )
    })

    const firstRunPromise = appStore._startBulkFetch([repo])
    await firstWorkerStarted

    // Standalone Stop (not Stop & Start New), then immediately start a new run
    appStore._stopBulkRepositoryOperation()
    releaseFirstWorker()

    const secondState = await appStore._startBulkFetch([repo])
    assert.equal(secondState.items.length, 1)
    assert.equal(
      secondState.items[0].status,
      BulkRepositoryOperationStatus.Completed,
      `Expected Completed, got ${secondState.items[0].status} (${secondState.items[0].errorMessage})`
    )
    await firstRunPromise
    appStore._clearAndDismissBulkOperation()
  })
})
