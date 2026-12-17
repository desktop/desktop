import assert from 'node:assert/strict'
import { after, before, describe, it, mock } from 'node:test'
import type { TestContext } from 'node:test'
import { setImmediate, setTimeout } from 'node:timers/promises'
import type { AppStore } from '../../../src/lib/stores/app-store'
import type { SignInResult } from '../../../src/lib/stores/sign-in-store'
import { Account } from '../../../src/models/account'
import { PopupType } from '../../../src/models/popup'
import type { Popup } from '../../../src/models/popup'
import {
  isRepositoryWithGitHubRepository,
  Repository,
} from '../../../src/models/repository'
import { createMockAPIRepository } from '../../helpers/mock-api'
import type { ITestStores } from '../../helpers/app-store-test-harness'
import type { TestStatsDatabase } from '../../helpers/databases/test-stats-database'
import { exec } from 'dugite'

describe('AppStore repository accounts', () => {
  let appStore: AppStore
  let statsDb: TestStatsDatabase
  let stores: ITestStores
  const endpoint = 'https://api.github.com'
  const alice = new Account(
    'alice',
    endpoint,
    'alice-token',
    [],
    '',
    1,
    'Alice'
  )
  const bob = new Account('bob', endpoint, 'bob-token', [], '', 2, 'Bob')
  const popups: Popup[] = []

  before(async () => {
    mock.module('../../../src/lib/api', {
      namedExports: {
        ...(await import('../../../src/lib/api')),
        deleteToken: async () => true,
      },
    })
    mock.module('../../../src/ui/main-process-proxy', {
      namedExports: {
        ...(await import('../../../src/ui/main-process-proxy')),
        getAppMenu: () => {},
        updateAccounts: () => {},
      },
    })
    const { AppStore } = await import('../../../src/lib/stores/app-store')
    const { createTestStores } = await import(
      '../../helpers/app-store-test-harness'
    )
    stores = createTestStores()
    const { AliveStore } = await import('../../../src/lib/stores/alive-store')
    mock.method(AliveStore.prototype, 'setEnabled', () => {})
    const { CopilotStore } = await import(
      '../../../src/lib/stores/copilot-store'
    )
    const { NotificationsStore } = await import(
      '../../../src/lib/stores/notifications-store'
    )
    const { PullRequestCoordinator } = await import(
      '../../../src/lib/stores/pull-request-coordinator'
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
    statsDb = new TestStatsDatabase()
    await statsDb.reset()
    const stats = new StatsStore(statsDb, new TestActivityMonitor(), fakePost)
    const coordinator = new PullRequestCoordinator(
      stores.pullRequestStore,
      stores.repositoriesStore
    )
    appStore = new AppStore(
      stores.gitHubUserStore,
      stores.cloningRepositoriesStore,
      stores.issuesStore,
      stats,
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
        stats,
        stores.repositoriesStore
      ),
      new CopilotStore(stores.accountsStore)
    )
    mock.method(appStore, '_showPopup', async (popup: Popup) => {
      popups.push(popup)
    })
    const popupManager = appStore['popupManager']
    const addPopup = popupManager.addPopup.bind(popupManager)
    mock.method(popupManager, 'addPopup', (popup: Popup) => {
      const added = addPopup(popup)
      popups.push(added)
      return added
    })
    mock.method(appStore, '_selectRepository', async () => null)
    await stores.accountsStore.getAll()
    await stores.accountsStore.addAccount(alice)
    await stores.accountsStore.addAccount(bob)
  })

  after(async () => {
    stores.repositoriesStore['emitter'].dispose()
    stores.accountsStore['emitter'].dispose()
    await setImmediate()
    statsDb?.close()
    mock.restoreAll()
  })

  async function addRepository(path: string, login: string | null) {
    const gh = await stores.repositoriesStore.upsertGitHubRepository(endpoint, {
      ...createMockAPIRepository(),
      parent: undefined,
    })
    const repo = await stores.repositoriesStore.setGitHubRepository(
      await stores.repositoriesStore.addRepository(path, undefined),
      gh
    )
    return stores.repositoriesStore.updateRepositoryAccount(repo, login)
  }

  async function nextPopup(type: PopupType) {
    for (let attempts = 0; attempts < 100; attempts++) {
      const popup = popups.find(p => p.type === type)
      if (popup !== undefined) {
        popups.splice(popups.indexOf(popup), 1)
        return popup
      }

      await setImmediate()
    }
    assert.fail(`No ${type} popup`)
  }

  async function waitForRepositorySnapshot(
    repository: Pick<Repository, 'id' | 'path' | 'login' | 'mainWorktreePath'>
  ) {
    for (let attempts = 0; attempts < 100; attempts++) {
      const current = appStore['repositories'].find(r => r.id === repository.id)
      if (
        current?.path === repository.path &&
        current.login === repository.login &&
        current.mainWorktreePath === repository.mainWorktreePath
      ) {
        return
      }
      await setTimeout(10)
    }
    assert.fail('Repository snapshot was not published')
  }

  it('resolves managed authorship by repository assignment, not signed-in credentials', async () => {
    const repository = await addRepository('/managed-authorship', 'bob')
    const unassigned = await addRepository('/unmanaged-authorship', null)
    assert.equal(
      appStore.getManagedCommitIdentityForPath(repository.path),
      undefined
    )
    await appStore._updateCommitIdentitySettings('desktop', [
      {
        endpoint,
        login: 'bob',
        name: 'Managed Bob',
        email: 'bob@example.com',
      },
    ])
    assert.equal(
      appStore.getManagedCommitIdentityForPath(repository.path)?.email,
      'bob@example.com'
    )
    assert.equal(
      appStore.getManagedCommitIdentityForPath(unassigned.path),
      undefined
    )
    await stores.accountsStore.removeAccount(bob)
    assert.equal(
      appStore.getManagedCommitIdentityForPath(repository.path)?.name,
      'Managed Bob'
    )
    await stores.accountsStore.addAccount(bob)
    await appStore._updateRepositoryAccount(repository, 'alice')
    assert.equal(
      appStore.getManagedCommitIdentityForPath(repository.path)?.name,
      'Alice'
    )
    await appStore._updateCommitIdentitySettings('git', [])
    assert.equal(
      appStore.getManagedCommitIdentityForPath(repository.path),
      undefined
    )
  })

  it('deduplicates prompts and persists the selected account', async () => {
    const repository = await addRepository('/unassigned', null)
    const first = appStore._ensureRepositoryAccount(repository)
    const second = appStore._ensureRepositoryAccount(repository)
    const popup = await nextPopup(PopupType.RepositoryAccount)
    assert.equal(popup.type, PopupType.RepositoryAccount)
    if (popup.type !== PopupType.RepositoryAccount) {
      assert.fail('Expected account picker')
    }
    popup.onComplete(bob)
    appStore._closePopup(PopupType.RepositoryAccount)
    assert.equal((await first)?.login, 'bob')
    assert.equal((await second)?.login, 'bob')
    assert.equal(
      popups.filter(p => p.type === PopupType.RepositoryAccount).length,
      0
    )
    const persisted = (await stores.repositoriesStore.getAll()).find(
      r => r.id === repository.id
    )
    assert.equal(persisted?.login, 'bob')
  })

  it('prefers an exact registered worktree assignment over another checkout’s cached worktree list', async () => {
    const main = await addRepository('/identity-priority/main', 'alice')
    const linked = await addRepository('/identity-priority/linked', 'bob')
    await waitForRepositorySnapshot(linked)
    const unregisteredPath = '/identity-priority/unregistered'
    stores.repositoryStateCache.update(main, () => ({
      worktrees: [linked.path, unregisteredPath].map(path => ({
        path,
        head: 'a'.repeat(40),
        branch: null,
        isDetached: true,
        type: 'linked',
        isLocked: false,
        isPrunable: false,
      })),
    }))
    await appStore._updateCommitIdentitySettings('desktop', [])
    try {
      assert.equal(
        appStore.getManagedCommitIdentityForPath(linked.path)?.login,
        'bob'
      )
      assert.equal(
        appStore.getManagedCommitIdentityForPath(unregisteredPath)?.login,
        'alice'
      )
      await waitForRepositorySnapshot(
        await stores.repositoriesStore.updateRepositoryAccount(linked, null)
      )
      assert.equal(
        appStore.getManagedCommitIdentityForPath(linked.path),
        undefined
      )
      await waitForRepositorySnapshot(
        await stores.repositoriesStore.updateRepositoryAccount(linked, 'alice')
      )
      assert.equal(
        appStore.getManagedCommitIdentityForPath(linked.path)?.login,
        'alice'
      )
      await waitForRepositorySnapshot(
        await stores.repositoriesStore.updateRepositoryAccount(linked, 'bob')
      )
      assert.equal(
        appStore.getManagedCommitIdentityForPath(linked.path)?.login,
        'bob'
      )
    } finally {
      await appStore._updateCommitIdentitySettings('git', [])
    }
  })

  it('prefers an exact main checkout over a previously registered linked checkout’s main path', async () => {
    const linked = await addRepository(
      '/reverse-identity-priority/linked',
      'bob'
    )
    const mainPath = '/reverse-identity-priority/main'
    await stores.repositoriesStore.updateRepositoryPath(
      linked,
      linked.path,
      undefined,
      mainPath
    )
    const main = await addRepository(mainPath, 'alice')
    await waitForRepositorySnapshot(main)
    await appStore._updateCommitIdentitySettings('desktop', [])
    try {
      assert.equal(
        appStore.getManagedCommitIdentityForPath(main.path)?.login,
        'alice'
      )
      await waitForRepositorySnapshot(
        await stores.repositoriesStore.updateRepositoryAccount(main, null)
      )
      assert.equal(
        appStore.getManagedCommitIdentityForPath(main.path),
        undefined
      )
    } finally {
      await appStore._updateCommitIdentitySettings('git', [])
    }
  })

  describe('refreshing pull requests', () => {
    function mockRefresh(t: TestContext) {
      return t.mock.method(
        appStore['pullRequestCoordinator'],
        'refreshPullRequests',
        async () => {}
      )
    }

    it('refreshes with the account the repository is assigned to', async t => {
      const repository = await addRepository('/refresh-assigned', 'bob')
      const refresh = mockRefresh(t)
      await appStore._refreshPullRequests(repository)
      assert.equal(refresh.mock.callCount(), 1)
      assert.equal(refresh.mock.calls[0].arguments[1]?.login, 'bob')
    })

    it('skips the refresh when the repository is reassigned meanwhile', async t => {
      const repository = await addRepository('/refresh-reassigned', 'bob')
      const refresh = mockRefresh(t)
      t.mock.method(appStore, '_ensureRepositoryAccount', async () => {
        await stores.repositoriesStore.updateRepositoryAccount(
          repository,
          'alice'
        )
        return bob
      })
      await appStore._refreshPullRequests(repository)
      assert.equal(refresh.mock.callCount(), 0)
    })
  })

  describe('when the account picker closes without completing', () => {
    it('resolves the prompt when the picker is closed another way', async () => {
      const repository = await addRepository('/closed-picker', null)
      const prompt = appStore._ensureRepositoryAccount(repository)
      await nextPopup(PopupType.RepositoryAccount)
      appStore._closePopup()
      assert.equal(await prompt, undefined)

      const next = appStore._ensureRepositoryAccount(repository)
      const popup = await nextPopup(PopupType.RepositoryAccount)
      if (popup.type !== PopupType.RepositoryAccount) {
        assert.fail('Expected account picker')
      }
      popup.onComplete(alice)
      appStore._closePopup(PopupType.RepositoryAccount)
      assert.equal((await next)?.login, 'alice')
    })

    it('resolves the prompt when the picker is already open', async () => {
      const repository = await addRepository('/picker-open', null)
      if (!isRepositoryWithGitHubRepository(repository)) {
        assert.fail('Expected a GitHub repository')
      }
      const popupManager = appStore['popupManager']
      const existing = popupManager.addPopup({
        type: PopupType.RepositoryAccount,
        repository,
        onComplete: () => {},
      })
      try {
        assert.equal(
          await appStore._ensureRepositoryAccount(repository),
          undefined
        )
      } finally {
        if (existing.id !== undefined) {
          appStore._closePopupById(existing.id)
        }
        popups.length = 0
      }
    })
  })

  describe('when no account is signed in for the endpoint', () => {
    const gheEndpoint = 'https://api.company.ghe.com/'

    async function addGHERepository(path: string) {
      const gh = await stores.repositoriesStore.upsertGitHubRepository(
        gheEndpoint,
        { ...createMockAPIRepository(), parent: undefined }
      )
      return stores.repositoriesStore.setGitHubRepository(
        await stores.repositoriesStore.addRepository(path, undefined),
        gh
      )
    }

    function captureSignIn(t: TestContext) {
      const signIn: {
        endpoint?: string
        callback?: (result: SignInResult) => void
      } = {}
      t.mock.method(
        appStore,
        '_beginEnterpriseSignIn',
        (callback: (result: SignInResult) => void) => {
          signIn.callback = callback
        }
      )
      t.mock.method(appStore, '_setSignInEndpoint', async (url: string) => {
        signIn.endpoint = url
      })
      return signIn
    }

    it('shows sign-in instead of an empty account choice and saves the new account', async t => {
      const signIn = captureSignIn(t)
      const repository = await addGHERepository('/ghe-unassigned')
      const carol = new Account(
        'carol',
        gheEndpoint,
        'carol-token',
        [],
        '',
        3,
        'Carol'
      )
      const prompt = appStore._ensureRepositoryAccount(repository)

      await nextPopup(PopupType.SignIn)
      assert.equal(signIn.endpoint, 'https://company.ghe.com/')
      await stores.accountsStore.addAccount(carol)
      t.after(() => stores.accountsStore.removeAccount(carol))
      signIn.callback?.({ kind: 'success', account: carol })

      assert.equal((await prompt)?.login, 'carol')
      assert.deepEqual(
        popups.filter(p => p.type === PopupType.RepositoryAccount),
        []
      )
      const persisted = (await stores.repositoriesStore.getAll()).find(
        r => r.id === repository.id
      )
      assert.equal(persisted?.login, 'carol')
    })

    it('leaves the repository unassigned when sign-in is cancelled', async t => {
      const signIn = captureSignIn(t)
      const repository = await addGHERepository('/ghe-cancelled')
      const prompt = appStore._ensureRepositoryAccount(repository)

      await nextPopup(PopupType.SignIn)
      signIn.callback?.({ kind: 'cancelled' })

      assert.equal(await prompt, undefined)
      const persisted = (await stores.repositoriesStore.getAll()).find(
        r => r.id === repository.id
      )
      assert.equal(persisted?.login, null)
    })
  })

  it('keeps the stored login when reauthentication is cancelled', async () => {
    const repository = await addRepository('/signed-out', 'missing')
    const result = appStore._ensureRepositoryAccount(repository)
    const popup = await nextPopup(PopupType.RepositoryAccount)
    if (popup.type !== PopupType.RepositoryAccount) {
      assert.fail('Expected reauthentication prompt')
    }
    assert.equal(popup.repository.login, 'missing')
    popup.onComplete(undefined)
    appStore._closePopup(PopupType.RepositoryAccount)
    assert.equal(await result, undefined)
    assert.equal(
      (await stores.repositoriesStore.getAll()).find(
        r => r.id === repository.id
      )?.login,
      'missing'
    )
  })

  it('preserves assignments when an account is removed without interaction', async () => {
    const repository = await addRepository('/automatic-removal', 'alice')
    await appStore._removeAccount(alice)
    assert.equal(
      (await stores.repositoriesStore.getAll()).find(
        r => r.id === repository.id
      )?.login,
      'alice'
    )
    await stores.accountsStore.addAccount(alice)
  })

  it('offers keep or clear on explicit sign-out, and allows cancellation', async t => {
    const repository = await addRepository('/explicit-sign-out', 'alice')
    const removed = t.mock.method(appStore, '_removeAccount', async () => {})
    const cancelled = appStore._signOutAccount(alice)
    const cancelPopup = await nextPopup(PopupType.ConfirmAccountSignOut)
    if (cancelPopup.type !== PopupType.ConfirmAccountSignOut) {
      assert.fail('Expected sign-out confirmation')
    }
    assert.ok(cancelPopup.repositoryCount > 0)
    cancelPopup.onComplete(undefined)
    await cancelled
    assert.equal(removed.mock.callCount(), 0)

    const keep = appStore._signOutAccount(alice)
    const keepPopup = await nextPopup(PopupType.ConfirmAccountSignOut)
    if (keepPopup.type !== PopupType.ConfirmAccountSignOut) {
      assert.fail('Expected sign-out confirmation')
    }
    keepPopup.onComplete(false)
    await keep
    assert.equal(
      (await stores.repositoriesStore.getAll()).find(
        r => r.id === repository.id
      )?.login,
      'alice'
    )
    const clear = appStore._signOutAccount(alice)
    const clearPopup = await nextPopup(PopupType.ConfirmAccountSignOut)
    if (clearPopup.type !== PopupType.ConfirmAccountSignOut) {
      assert.fail('Expected sign-out confirmation')
    }
    clearPopup.onComplete(true)
    await clear
    assert.equal(
      (await stores.repositoriesStore.getAll()).find(
        r => r.id === repository.id
      )?.login,
      null
    )
    assert.equal(removed.mock.callCount(), 2)
  })

  it('signs out only the account whose token is rejected and keeps its assignments', async () => {
    const repository = await addRepository('/invalidated', 'bob')
    const popupCount = popups.length
    try {
      await stores.accountsStore.invalidateToken(endpoint, 'stale-token')
      assert.deepEqual(
        (await stores.accountsStore.getAll()).map(a => a.login).sort(),
        ['alice', 'bob']
      )

      await stores.accountsStore.invalidateToken(endpoint, bob.token)
      assert.deepEqual(
        (await stores.accountsStore.getAll()).map(a => a.login),
        ['alice']
      )
      assert.equal(
        (await stores.repositoriesStore.getAll()).find(
          r => r.id === repository.id
        )?.login,
        'bob'
      )
      const shown = popups.slice(popupCount)
      assert.equal(shown.length, 1)
      assert.equal(shown[0].type, PopupType.InvalidatedToken)
      assert.equal(
        shown[0].type === PopupType.InvalidatedToken && shown[0].account.login,
        'bob'
      )
    } finally {
      await stores.accountsStore.addAccount(bob)
    }
  })

  it('clears assignments and discovers the new endpoint when changing a remote', async t => {
    const { setupEmptyRepository } = await import('../../helpers/repositories')
    const local = await setupEmptyRepository(t)
    const repository = await addRepository(local.path, 'alice')
    const result = await exec(
      ['remote', 'add', 'origin', 'https://github.com/owner/repo.git'],
      local.path
    )
    assert.equal(result.exitCode, 0)
    await appStore['gitStoreCache'].get(repository).loadRemotes()
    await appStore._setRemoteURL(
      repository,
      'origin',
      'https://company.ghe.com/owner/repo.git'
    )
    const updated = (await stores.repositoriesStore.getAll()).find(
      r => r.id === repository.id
    )
    assert.equal(updated?.login, null)
    assert.equal(
      updated?.gitHubRepository?.endpoint,
      'https://api.company.ghe.com/'
    )
  })

  it('synchronizes external authorship after settings, profile, and repository changes', async t => {
    const calls: string[] = []
    const retries: Array<boolean | undefined> = []
    const applications: Array<boolean | undefined> = []
    t.mock.method(
      appStore['externalAuthorship'],
      'synchronize',
      async (options?: {
        readonly retry?: boolean
        readonly applyGlobalConfig?: boolean
      }) => {
        calls.push(stores.accountsStore.getCommitIdentitySettings().mode)
        retries.push(options?.retry)
        applications.push(options?.applyGlobalConfig)
      }
    )
    appStore['externalAuthorshipReady'] = true
    t.after(() => {
      appStore['externalAuthorshipReady'] = false
      stores.accountsStore.updateCommitIdentitySettings('git', [], false)
    })
    await appStore._updateCommitIdentitySettings('desktop', [], true)
    assert.deepEqual(calls, ['desktop'])
    assert.deepEqual(retries, [true])
    assert.deepEqual(applications, [true])
    await appStore._updateCommitIdentitySettings('desktop', [], true)
    assert.deepEqual(applications, [true, false])
    await stores.accountsStore.addAccount(alice)
    assert.equal(calls.length, 3)
    assert.deepEqual(retries, [true, true, false])
    assert.deepEqual(applications, [true, false, false])
    const { setupEmptyRepository } = await import('../../helpers/repositories')
    const local = await setupEmptyRepository(t)
    const repository = await addRepository(local.path, 'alice')
    const before = calls.length
    await appStore._updateRepositoryAccount(repository, 'bob')
    assert.ok(calls.length > before)
    assert.ok(applications.slice(before).every(apply => apply === false))
  })

  for (const change of [
    'switching to Git mode',
    'unassigning the repository',
  ]) {
    it(`refreshes the author after external synchronization when ${change}`, async t => {
      const repository = await addRepository(
        `/external-author-order-${change}`,
        'alice'
      )
      await waitForRepositorySnapshot(repository)
      const selected = appStore['selectedRepository']
      appStore['selectedRepository'] = repository
      stores.accountsStore.updateCommitIdentitySettings('desktop', [], true)
      t.after(() => {
        appStore['selectedRepository'] = selected
        stores.accountsStore.updateCommitIdentitySettings('git', [], false)
      })
      const events: string[] = []
      let finishSynchronization = () => {}
      const synchronization = new Promise<void>(resolve => {
        finishSynchronization = resolve
      })
      let synchronizationStarted = () => {}
      const started = new Promise<void>(resolve => {
        synchronizationStarted = resolve
      })
      t.mock.method(appStore['externalAuthorship'], 'synchronize', async () => {
        synchronizationStarted()
        await synchronization
        events.push('synchronized')
      })
      t.mock.method(
        appStore,
        '_refreshAuthor',
        async (_repository: Repository) => {
          events.push('refreshed')
        }
      )

      const update =
        change === 'switching to Git mode'
          ? appStore._updateCommitIdentitySettings('git', [], true)
          : appStore._updateRepositoryAccount(repository, null)
      await started
      await setImmediate()
      finishSynchronization()
      await update

      assert.deepEqual(events, ['synchronized', 'refreshed'])
    })
  }

  it('reports failed external synchronization without rejecting saved identity preferences or skipping author refresh', async t => {
    const repository = await addRepository(
      '/external-identity-failure',
      'alice'
    )
    await waitForRepositorySnapshot(repository)
    const selected = appStore['selectedRepository']
    appStore['selectedRepository'] = repository
    t.after(() => {
      appStore['selectedRepository'] = selected
      stores.accountsStore.updateCommitIdentitySettings('git', [], false)
    })
    const error = new Error('External config is locked')
    const errors: Error[] = []
    const subscription = appStore.onDidError(error => errors.push(error))
    t.after(() => subscription.dispose())
    const logger = t.mock.method(log, 'error')
    const refreshed = t.mock.method(
      appStore,
      '_refreshAuthor',
      async (_repository: Repository) => {}
    )
    t.mock.method(appStore['externalAuthorship'], 'synchronize', async () => {
      throw error
    })

    await appStore._updateCommitIdentitySettings(
      'desktop',
      [{ endpoint, login: 'alice', name: 'Updated Alice' }],
      true
    )

    assert.equal(
      stores.accountsStore.getCommitIdentitySettings().mode,
      'desktop'
    )
    assert.equal(
      appStore.getManagedCommitIdentityForPath(repository.path)?.name,
      'Updated Alice'
    )
    assert.deepEqual(
      refreshed.mock.calls.map(call => call.arguments),
      [[repository]]
    )
    assert.deepEqual(errors, [error])
    assert.equal(logger.mock.callCount(), 1)

    await appStore._updateCommitEmail(repository, 'updated@example.com')
    assert.equal(
      appStore.getManagedCommitIdentityForPath(repository.path)?.email,
      'updated@example.com'
    )
    assert.equal(refreshed.mock.callCount(), 2)
    assert.deepEqual(errors, [error, error])
  })

  it('reports shared synchronization failures once and completes repository account reassignment', async t => {
    const repository = await addRepository(
      '/external-assignment-failure',
      'alice'
    )
    await waitForRepositorySnapshot(repository)
    const selected = appStore['selectedRepository']
    appStore['selectedRepository'] = repository
    appStore['externalAuthorshipReady'] = true
    t.after(() => {
      appStore['selectedRepository'] = selected
      appStore['externalAuthorshipReady'] = false
    })
    const error = new Error('External config is locked')
    let reject = (_error: Error) => {}
    const synchronization = new Promise<void>((_resolve, fail) => {
      reject = fail
    })
    const synchronize = t.mock.method(
      appStore['externalAuthorship'],
      'synchronize',
      () => synchronization
    )
    const errors: Error[] = []
    const subscription = appStore.onDidError(error => errors.push(error))
    t.after(() => subscription.dispose())
    t.mock.method(log, 'error')
    const refreshed = t.mock.method(
      appStore,
      '_refreshAuthor',
      async (_repository: Repository) => {}
    )
    const reassignment = appStore._updateRepositoryAccount(repository, 'bob')
    await waitForRepositorySnapshot({ ...repository, login: 'bob' })
    reject(error)
    const updated = await reassignment
    await setImmediate()

    assert.equal(updated.login, 'bob')
    assert.equal(
      (await stores.repositoriesStore.getAll()).find(
        r => r.id === repository.id
      )?.login,
      'bob'
    )
    assert.equal(appStore['selectedRepository']?.id, repository.id)
    assert.ok(
      refreshed.mock.calls.some(call => call.arguments[0].login === 'bob')
    )
    assert.ok(synchronize.mock.callCount() > 1)
    assert.deepEqual(errors, [error])
  })

  it('does not synchronize external authorship when worktrees are refreshed or added', async t => {
    const { setupEmptyRepository } = await import('../../helpers/repositories')
    const local = await setupEmptyRepository(t)
    const repository = await addRepository(local.path, 'alice')
    await waitForRepositorySnapshot(repository)
    const synchronize = t.mock.method(
      appStore['externalAuthorship'],
      'synchronize',
      async () => {}
    )
    appStore['externalAuthorshipReady'] = true
    t.after(() => {
      appStore['externalAuthorshipReady'] = false
    })
    await appStore['_refreshWorktrees'](repository)
    await appStore['_refreshWorktrees'](repository)
    const commit = await exec(
      ['commit', '--allow-empty', '-m', 'Initial commit'],
      local.path
    )
    assert.equal(commit.exitCode, 0, commit.stderr)
    const result = await exec(
      ['worktree', 'add', '--detach', `${local.path}/linked`, 'HEAD'],
      local.path
    )
    assert.equal(result.exitCode, 0, result.stderr)
    await appStore['_refreshWorktrees'](repository)
    assert.equal(
      stores.repositoryStateCache.get(repository).worktrees.length,
      2
    )
    assert.equal(synchronize.mock.callCount(), 0)
  })

  for (const [description, login, fetchType] of [
    ['an unassigned repository', null, 'user'],
    ['a signed-out assigned account', 'carol', 'user'],
    ['an unassigned repository in the background', null, 'background'],
  ] as const) {
    it(`fetches ${description} without asking for an account when Git needs no credentials`, async t => {
      const { setupEmptyRepository } = await import(
        '../../helpers/repositories'
      )
      const { makeCommit } = await import(
        '../../helpers/repository-scaffolding'
      )
      const { FetchType } = await import('../../../src/models/fetch')
      const upstream = await setupEmptyRepository(t)
      await makeCommit(upstream, {
        commitMessage: 'first',
        entries: [{ path: 'README.md', contents: 'first' }],
      })
      const local = await setupEmptyRepository(t)
      const remote = await exec(
        ['remote', 'add', 'origin', upstream.path],
        local.path
      )
      assert.equal(remote.exitCode, 0)
      const repository = await addRepository(local.path, login)
      await appStore['gitStoreCache'].get(repository).loadRemotes()
      t.mock.method(appStore, '_refreshRepository', async () => {})
      // The local remote path never matches a GitHub repository, so keep the
      // repository as-is rather than clearing its association.
      const refresh = appStore['repositoryWithRefreshedGitHubRepository']
      appStore['repositoryWithRefreshedGitHubRepository'] = async r => r
      t.after(() => {
        appStore['repositoryWithRefreshedGitHubRepository'] = refresh
      })
      popups.length = 0

      await appStore._fetch(
        repository,
        fetchType === 'user'
          ? FetchType.UserInitiatedTask
          : FetchType.BackgroundTask
      )

      const refs = await exec(
        ['for-each-ref', '--format=%(refname)', 'refs/remotes/origin/'],
        local.path
      )
      assert.notEqual(
        refs.stdout.trim(),
        '',
        'Expected origin refs to be fetched'
      )
      assert.deepEqual(
        popups.filter(p => p.type === PopupType.RepositoryAccount),
        []
      )
    })
  }

  describe('managing repositories after signing in from Account settings', () => {
    function captureSignIn(t: TestContext) {
      const signIn: { callback?: (result: SignInResult) => void } = {}
      t.mock.method(
        appStore,
        '_beginDotComSignIn',
        (callback: (result: SignInResult) => void) => {
          signIn.callback = callback
        }
      )
      t.mock.method(
        appStore,
        '_beginEnterpriseSignIn',
        (callback: (result: SignInResult) => void) => {
          signIn.callback = callback
        }
      )
      return signIn
    }

    async function signIn(
      t: TestContext,
      kind: 'dotcom' | 'enterprise',
      account: Account
    ) {
      const captured = captureSignIn(t)
      await appStore._showAccountSettingsSignIn(kind)
      await nextPopup(PopupType.SignIn)
      await stores.accountsStore.addAccount(account)
      captured.callback?.({ kind: 'success', account })
      // Give the asynchronous offer as long as nextPopup allows to settle.
      for (let i = 0; i < 100; i++) {
        await setImmediate()
      }
    }

    function managePopups() {
      return popups.filter(p => p.type === PopupType.ManageAccountRepositories)
    }

    it('offers repositories on the host to a previously unknown account', async t => {
      await addRepository('/manage-new-account', null)
      const dave = new Account('dave', endpoint, 'dave-token', [], '', 4, '')
      t.after(() => stores.accountsStore.removeAccount(dave))

      await signIn(t, 'dotcom', dave)

      const popup = await nextPopup(PopupType.ManageAccountRepositories)
      assert.equal(
        popup.type === PopupType.ManageAccountRepositories &&
          popup.account.login,
        'dave'
      )
    })

    it('does not offer repositories when an existing account refreshes credentials', async t => {
      const refreshed = new Account(
        'alice',
        endpoint,
        'alice-token',
        [],
        '',
        1,
        'Alice'
      )
      await signIn(t, 'dotcom', refreshed)
      assert.deepEqual(managePopups(), [])
    })

    it('does not offer repositories when the host has none', async t => {
      const erin = new Account(
        'erin',
        'https://empty.example.com/api/v3',
        'erin-token',
        [],
        '',
        5,
        ''
      )
      t.after(() => stores.accountsStore.removeAccount(erin))
      await signIn(t, 'enterprise', erin)
      assert.deepEqual(managePopups(), [])
    })

    it('assigns selected repositories and keeps unselected associations', async () => {
      const unassigned = await addRepository('/bulk-unassigned', null)
      const onBob = await addRepository('/bulk-bob', 'bob')
      const onAlice = await addRepository('/bulk-alice', 'alice')
      const untouched = await addRepository('/bulk-untouched', 'bob')
      const openGitStore = appStore['gitStoreCache'].get(onBob)

      await appStore._updateAccountRepositories(
        alice,
        new Set([unassigned.id, onBob.id, onAlice.id]),
        new Set([unassigned.id, onBob.id])
      )

      const logins = new Map(
        (await stores.repositoriesStore.getAll()).map(r => [r.id, r.login])
      )
      assert.equal(logins.get(unassigned.id), 'alice')
      assert.equal(logins.get(onBob.id), 'alice')
      assert.equal(logins.get(onAlice.id), null)
      assert.equal(logins.get(untouched.id), 'bob')
      assert.equal(openGitStore.repository.login, 'alice')
    })

    it('refuses to assign repositories to a signed-out account', async () => {
      const repository = await addRepository('/bulk-signed-out', null)
      const ghost = new Account('ghost', endpoint, 'token', [], '', 9, '')
      await assert.rejects(
        appStore._updateAccountRepositories(
          ghost,
          new Set([repository.id]),
          new Set([repository.id])
        ),
        /@ghost is no longer signed in/
      )
    })

    it('migrates repository assignments and commit identity on ID-verified recovery of a renamed account', async t => {
      const { getAccountForRepository } = await import(
        '../../../src/lib/get-account-for-repository'
      )
      const oldAccount = new Account(
        'rename-old',
        endpoint,
        'old-token',
        [],
        '',
        420,
        'Rename Old'
      )
      const renamedAccount = new Account(
        'rename-new',
        endpoint,
        'new-token',
        [],
        '',
        420,
        'Rename New'
      )
      t.after(async () => {
        await stores.accountsStore.removeAccount(oldAccount)
        await stores.accountsStore.removeAccount(renamedAccount)
      })

      await stores.accountsStore.addAccount(oldAccount)
      stores.accountsStore.updateCommitIdentitySettings('desktop', [
        {
          endpoint,
          login: 'rename-old',
          name: 'Custom Rename Author',
          email: 'custom-rename@example.com',
        },
      ])
      const repository = await addRepository('/rename-recovery', 'rename-old')
      const openGitStore = appStore['gitStoreCache'].get(repository)

      // Simulate token invalidation sign-out before ID-verified recovery
      await stores.accountsStore.removeAccount(oldAccount)

      const { SignInStep } = await import(
        '../../../src/lib/stores/sign-in-store'
      )
      t.mock.method(
        stores.signInStore as unknown as {
          exchangeToken: () => Promise<{ accessToken: string }>
        },
        'exchangeToken',
        async () => ({ accessToken: 'new-token' })
      )
      t.mock.method(
        stores.signInStore as unknown as {
          fetchAccount: () => Promise<Account>
        },
        'fetchAccount',
        async () => renamedAccount
      )

      appStore._beginSignInForAccount(endpoint, 'rename-old', undefined, 420)
      await stores.signInStore.authenticateWithBrowser()
      const state = stores.signInStore.getState()
      assert.ok(state?.kind === SignInStep.Authentication && state.oauthState)

      await stores.signInStore.resolveOAuthRequest({
        name: 'oauth',
        state: state.oauthState.state,
        code: 'oauth-code',
      })

      const accounts = await stores.accountsStore.getAll()
      const updated = (await stores.repositoriesStore.getAll()).find(
        r => r.id === repository.id
      )
      assert.ok(updated !== undefined)
      assert.equal(updated.login, 'rename-new')
      assert.equal(
        getAccountForRepository(accounts, updated)?.login,
        'rename-new'
      )
      assert.equal(openGitStore.repository.login, 'rename-new')
      const migratedIdentity = stores.accountsStore
        .getCommitIdentitySettings()
        .identities.find(
          i => i.endpoint === endpoint && i.login === 'rename-new'
        )
      assert.deepEqual(migratedIdentity, {
        endpoint,
        login: 'rename-new',
        name: 'Custom Rename Author',
        email: 'custom-rename@example.com',
        nameOverridden: true,
        emailOverridden: true,
      })
      assert.deepEqual(
        stores.accountsStore
          .getCommitIdentitySettings()
          .identities.some(
            i => i.endpoint === endpoint && i.login === 'rename-old'
          ),
        false
      )
    })

    it('migrates a selected repository in Desktop commit-identity mode without emitting errors', async t => {
      const oldAccount = new Account(
        'desktop-rename-old',
        endpoint,
        'old-token',
        [],
        '',
        422,
        'Desktop Rename Old'
      )
      const renamedAccount = new Account(
        'desktop-rename-new',
        endpoint,
        'new-token',
        [],
        '',
        422,
        'Desktop Rename New'
      )
      const previousSettings = stores.accountsStore.getCommitIdentitySettings()

      await stores.accountsStore.addAccount(oldAccount)
      stores.accountsStore.updateCommitIdentitySettings('desktop', [
        {
          endpoint,
          login: 'desktop-rename-old',
          name: 'Selected Author',
          email: 'selected@example.com',
        },
      ])
      const { setupEmptyRepository } = await import(
        '../../helpers/repositories'
      )
      const local = await setupEmptyRepository(t)

      const repository = await addRepository(local.path, 'desktop-rename-old')
      await waitForRepositorySnapshot(repository)
      const openGitStore = appStore['gitStoreCache'].get(repository)
      const previousSelected = appStore['selectedRepository']
      appStore['selectedRepository'] = repository

      const errors: Array<Error> = []
      const errorSub = appStore.onDidError(error => errors.push(error))
      const pendingRefreshes: Array<Promise<void>> = []
      const originalRefreshAfterAccountChange =
        appStore['refreshSelectedRepositoryAfterAccountChange']
      appStore['refreshSelectedRepositoryAfterAccountChange'] = () => {
        const promise = originalRefreshAfterAccountChange.call(appStore)
        pendingRefreshes.push(promise)
        return promise
      }

      const drainRefreshes = async () => {
        while (pendingRefreshes.length > 0) {
          const batch = pendingRefreshes.splice(0, pendingRefreshes.length)
          await Promise.all(batch)
        }
      }

      try {
        await stores.accountsStore.addAccount(renamedAccount)
        await drainRefreshes()

        assert.deepEqual(errors, [])
        assert.equal(openGitStore.repository.login, 'desktop-rename-new')
        assert.equal(
          stores.accountsStore
            .getCommitIdentitySettings()
            .identities.some(
              i => i.endpoint === endpoint && i.login === 'desktop-rename-old'
            ),
          false
        )
      } finally {
        errorSub.dispose()
        appStore['selectedRepository'] = previousSelected
        appStore['stopPullRequestUpdater']()
        await drainRefreshes()
        stores.accountsStore.updateCommitIdentitySettings(
          previousSettings.mode,
          previousSettings.identities
        )
        await stores.accountsStore.removeAccount(oldAccount)
        await stores.accountsStore.removeAccount(renamedAccount)
        await stores.repositoriesStore.removeRepository(repository)
        await drainRefreshes()
        appStore['refreshSelectedRepositoryAfterAccountChange'] =
          originalRefreshAfterAccountChange
      }
    })

    it('deduplicates and migrates assignments without offering manage-repositories when adding a renamed account while signed in', async t => {
      const { getAccountForRepository } = await import(
        '../../../src/lib/get-account-for-repository'
      )
      const oldAccount = new Account(
        'add-rename-old',
        endpoint,
        'old-token',
        [],
        '',
        421,
        'Add Rename Old'
      )
      const renamedAccount = new Account(
        'add-rename-new',
        endpoint,
        'new-token',
        [],
        '',
        421,
        'Add Rename New'
      )
      t.after(async () => {
        await stores.accountsStore.removeAccount(oldAccount)
        await stores.accountsStore.removeAccount(renamedAccount)
      })

      await stores.accountsStore.addAccount(oldAccount)
      const repository = await addRepository(
        '/add-rename-repo',
        'add-rename-old'
      )

      await signIn(t, 'dotcom', renamedAccount)

      assert.deepEqual(managePopups(), [])
      const accounts = await stores.accountsStore.getAll()
      assert.equal(
        accounts.some(a => a.login === 'add-rename-old'),
        false
      )
      assert.equal(
        accounts.some(a => a.login === 'add-rename-new'),
        true
      )
      const updated = (await stores.repositoriesStore.getAll()).find(
        r => r.id === repository.id
      )
      assert.ok(updated !== undefined)
      assert.equal(updated.login, 'add-rename-new')
      assert.equal(
        getAccountForRepository(accounts, updated)?.login,
        'add-rename-new'
      )
    })
  })
})
