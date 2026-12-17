import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert'
import { Account } from '../../src/models/account'
import { AccountsStore } from '../../src/lib/stores'
import { InMemoryStore, AsyncInMemoryStore } from '../helpers/stores'
import {
  AccountRequiresSignInError,
  TokenRefreshEvent,
} from '../../src/lib/credential-sessions'
import { OAuthRefreshRejectedError } from '../../src/lib/oauth-token'

describe('AccountsStore', () => {
  let accountsStore: AccountsStore

  beforeEach(() => {
    accountsStore = new AccountsStore(
      new InMemoryStore(),
      new AsyncInMemoryStore()
    )
  })

  describe('adding a new user', () => {
    for (const endpoint of [
      'https://api.github.com',
      'https://enterprise.example.com/api/v3',
    ]) {
      it(`retains multiple users and their tokens at ${endpoint}`, async () => {
        const dataStore = new InMemoryStore()
        const secureStore = new AsyncInMemoryStore()
        const store = new AccountsStore(dataStore, secureStore)
        const first = new Account(
          'first',
          endpoint,
          'first-token',
          [],
          '',
          1,
          ''
        )
        const second = new Account(
          'second',
          endpoint,
          'second-token',
          [],
          '',
          2,
          ''
        )
        await store.addAccount(first)
        await store.addAccount(second)

        assert.deepStrictEqual(await store.getAll(), [first, second])
        const reloaded = new AccountsStore(dataStore, secureStore)
        assert.deepStrictEqual(await reloaded.getAll(), [first, second])
        await reloaded.removeAccount(first)
        assert.deepStrictEqual(await reloaded.getAll(), [second])
      })
    }

    it('refreshes the same endpoint and login case-insensitively without changing order', async () => {
      const first = new Account(
        'first',
        'https://enterprise.example.com/api/v3',
        'old-token',
        [],
        '',
        1,
        ''
      )
      const second = new Account(
        'second',
        'https://enterprise.example.com/api/v3',
        'second-token',
        [],
        '',
        2,
        ''
      )
      const refreshed = new Account(
        'FIRST',
        'https://ENTERPRISE.EXAMPLE.COM/API/V3',
        'new-token',
        [],
        '',
        1,
        ''
      )
      await accountsStore.addAccount(first)
      await accountsStore.addAccount(second)
      await accountsStore.addAccount(refreshed)

      assert.deepStrictEqual(await accountsStore.getAll(), [refreshed, second])
    })

    it('contains the added user', async () => {
      const newAccountLogin = 'joan'
      await accountsStore.addAccount(
        new Account(
          newAccountLogin,
          'https://api.github.com',
          'deadbeef',
          [],
          '',
          1,
          '',
          'free'
        )
      )

      const users = await accountsStore.getAll()
      assert.equal(users[0].login, newAccountLogin)
    })
  })

  it('publishes credential-free renewal events and supports unsubscribing', async t => {
    const account = new Account(
      'octocat',
      'https://api.github.com',
      'old-access',
      [],
      '',
      1,
      'Octocat'
    )
    const store = new AccountsStore(
      new InMemoryStore(),
      new AsyncInMemoryStore(),
      async () => ({
        accessToken: 'new-access',
        refreshToken: 'new-refresh',
        expiresAt: Date.now() + 8 * 60 * 60_000,
      })
    )
    await store.addAccount(account, {
      accessToken: account.token,
      refreshToken: 'old-refresh',
      expiresAt: 0,
    })
    const events: TokenRefreshEvent[] = []
    const subscription = store.onTokenRefreshEvent(event => events.push(event))
    t.after(() => subscription.dispose())
    await store.getAccountWithFreshToken(account)
    assert.deepEqual(events, [{ kind: 'attempt' }, { kind: 'success' }])
    subscription.dispose()
    await store.addAccount(account, {
      accessToken: account.token,
      refreshToken: 'another-refresh',
      expiresAt: 0,
    })
    await store.getAccountWithFreshToken(account)
    assert.deepEqual(events, [{ kind: 'attempt' }, { kind: 'success' }])
  })

  it('counts actual renewal sign-outs even if deleting secure storage fails', async t => {
    const secure = new AsyncInMemoryStore()
    const store = new AccountsStore(new InMemoryStore(), secure, async () => {
      throw new OAuthRefreshRejectedError()
    })
    const account = new Account(
      'octocat',
      'https://api.github.com',
      'old-access',
      [],
      '',
      1,
      'Octocat'
    )
    await store.addAccount(account, {
      accessToken: account.token,
      refreshToken: 'old-refresh',
      expiresAt: 0,
    })
    const events: TokenRefreshEvent[] = []
    const subscription = store.onTokenRefreshEvent(event => events.push(event))
    t.after(() => subscription.dispose())
    const deletion = t.mock.method(secure, 'deleteItem', async () => {
      throw new Error('Secure deletion failed')
    })
    await assert.rejects(
      store.getAccountWithFreshToken(account),
      OAuthRefreshRejectedError
    )
    assert.equal(deletion.mock.callCount(), 1)
    assert.deepEqual(await store.getAll(), [])
    assert.deepEqual(events, [
      { kind: 'attempt' },
      { kind: 'non-transient-failure' },
      { kind: 'required-sign-in' },
    ])
  })

  it('edits expiry without publishing an account change or triggering renewal', async t => {
    const previousPreview = process.env.GITHUB_DESKTOP_PREVIEW_FEATURES
    process.env.GITHUB_DESKTOP_PREVIEW_FEATURES = '1'
    t.after(() => {
      if (previousPreview === undefined) {
        delete process.env.GITHUB_DESKTOP_PREVIEW_FEATURES
      } else {
        process.env.GITHUB_DESKTOP_PREVIEW_FEATURES = previousPreview
      }
    })
    const now = Date.now()
    const account = new Account(
      'octocat',
      'https://api.github.com',
      'test-access',
      [],
      '',
      1,
      'Octocat'
    )
    await accountsStore.addAccount(account, {
      accessToken: account.token,
      refreshToken: 'test-refresh',
      expiresAt: now + 8 * 60 * 60_000,
    })
    const [current] = await accountsStore.getAll()
    assert.ok(current)
    const getter = accountsStore.createTokenGetter(current, 0)
    let updates = 0
    const subscription = accountsStore.onDidUpdate(() => {
      updates++
    })
    t.after(() => subscription.dispose())

    await accountsStore.setTokenExpirationForTesting(current, now + 5 * 60_000)
    assert.equal((await getter()).expiresAt, now + 5 * 60_000)
    assert.equal(
      (await accountsStore.getTokenExpirationForTesting(current)).isOverridden,
      true
    )
    await accountsStore.setTokenExpirationForTesting(current, undefined)
    assert.equal((await getter()).expiresAt, now + 8 * 60 * 60_000)
    assert.equal(updates, 0)
    assert.equal((await accountsStore.getAll())[0], current)
  })

  describe('loading persisted users', () => {
    it('migrates .ghe.com users still using /api/v3 to api. subdomain', async () => {
      const dataStore = new InMemoryStore()
      dataStore.setItem(
        'users',
        JSON.stringify([
          {
            login: 'joan',
            endpoint: 'https://whatever.ghe.com/api/v3',
            token: 'deadbeef',
            emails: [],
            avatarURL: '',
            id: 1,
            name: '',
            plan: 'free',
          },
        ])
      )
      accountsStore = new AccountsStore(dataStore, new AsyncInMemoryStore())

      const users = await accountsStore.getAll()
      assert.equal(users[0].login, 'joan')
      assert.equal(users[0].endpoint, 'https://api.whatever.ghe.com/')

      const persistedUsers = JSON.parse(dataStore.getItem('users'))
      assert.equal(persistedUsers[0].login, 'joan')
      assert.equal(persistedUsers[0].endpoint, 'https://api.whatever.ghe.com/')
    })

    it('does NOT migrate GHE users already using the api. subdomain', async () => {
      const dataStore = new InMemoryStore()
      dataStore.setItem(
        'users',
        JSON.stringify([
          {
            login: 'joan',
            endpoint: 'https://api.whatever.ghe.com/',
            token: 'deadbeef',
            emails: [],
            avatarURL: '',
            id: 1,
            name: '',
            plan: 'free',
          },
        ])
      )
      accountsStore = new AccountsStore(dataStore, new AsyncInMemoryStore())

      const users = await accountsStore.getAll()
      assert.equal(users[0].login, 'joan')
      assert.equal(users[0].endpoint, 'https://api.whatever.ghe.com/')

      const persistedUsers = JSON.parse(dataStore.getItem('users'))
      assert.equal(persistedUsers[0].login, 'joan')
      assert.equal(persistedUsers[0].endpoint, 'https://api.whatever.ghe.com/')
    })

    it('does NOT migrate GHES users still using /api/v3 to api. subdomain', async () => {
      const dataStore = new InMemoryStore()
      dataStore.setItem(
        'users',
        JSON.stringify([
          {
            login: 'joan',
            endpoint: 'https://my-company-repos.com/api/v3',
            token: 'deadbeef',
            emails: [],
            avatarURL: '',
            id: 1,
            name: '',
            plan: 'free',
          },
        ])
      )
      accountsStore = new AccountsStore(dataStore, new AsyncInMemoryStore())

      const users = await accountsStore.getAll()
      assert.equal(users[0].login, 'joan')
      assert.equal(users[0].endpoint, 'https://my-company-repos.com/api/v3')

      const persistedUsers = JSON.parse(dataStore.getItem('users'))
      assert.equal(persistedUsers[0].login, 'joan')
      assert.equal(
        persistedUsers[0].endpoint,
        'https://my-company-repos.com/api/v3'
      )
    })
  })

  describe('persisted identities', () => {
    const persisted = (login: string, endpoint: string) => ({
      login,
      endpoint,
      token: '',
      emails: [],
      avatarURL: '',
      id: 1,
      name: '',
    })

    it('includes accounts whose credentials could not be read', async () => {
      const dataStore = new InMemoryStore()
      dataStore.setItem(
        'users',
        JSON.stringify([
          persisted('alice', 'https://api.github.com'),
          persisted('bob', 'https://enterprise.example.com/api/v3'),
        ])
      )
      const secureStore = new AsyncInMemoryStore()
      secureStore.getItem = async (key: string, login?: string) => {
        if (login === 'bob') {
          throw new Error('The keychain is locked')
        }
        return login === 'alice' ? 'alice-token' : null
      }
      const store = new AccountsStore(dataStore, secureStore)
      store.onDidError(() => {})

      assert.deepStrictEqual(
        (await store.getAll()).map(a => a.login),
        ['alice']
      )
      assert.deepStrictEqual(await store.getPersistedIdentities(), [
        { endpoint: 'https://api.github.com', login: 'alice' },
        { endpoint: 'https://enterprise.example.com/api/v3', login: 'bob' },
      ])
    })

    it('includes accounts whose stored credentials were unusable', async () => {
      const dataStore = new InMemoryStore()
      dataStore.setItem(
        'users',
        JSON.stringify([persisted('alice', 'https://api.github.com')])
      )
      const secureStore = new AsyncInMemoryStore()
      secureStore.getItem = async () => 'github-desktop-oauth:not json'
      const store = new AccountsStore(dataStore, secureStore)
      store.onDidError(() => {})

      assert.deepStrictEqual(await store.getAll(), [])
      assert.deepStrictEqual(await store.getPersistedIdentities(), [
        { endpoint: 'https://api.github.com', login: 'alice' },
      ])
    })

    it('uses migrated endpoints', async () => {
      const dataStore = new InMemoryStore()
      dataStore.setItem(
        'users',
        JSON.stringify([persisted('joan', 'https://whatever.ghe.com/api/v3')])
      )
      const store = new AccountsStore(dataStore, new AsyncInMemoryStore())
      assert.deepStrictEqual(await store.getPersistedIdentities(), [
        { endpoint: 'https://api.whatever.ghe.com/', login: 'joan' },
      ])
    })
  })

  describe('refreshing profile after a login change', () => {
    it('keeps the session key aligned and retires once on non-transient refresh failure', async () => {
      const now = 1_800_000_000_000
      let clock = now
      let renewCalls = 0
      const refreshEvents: TokenRefreshEvent[] = []
      const invalidated: Account[] = []
      const dataStore = new InMemoryStore()
      const secureStore = new AsyncInMemoryStore()

      const store = new AccountsStore(
        dataStore,
        secureStore,
        async () => {
          renewCalls++
          throw new OAuthRefreshRejectedError()
        },
        () => clock,
        async () => true,
        async (endpoint, token) =>
          new Account(
            'renamed-octocat',
            endpoint,
            token,
            [],
            '',
            42,
            'Octocat Renamed',
            'pro'
          )
      )
      store.onTokenRefreshEvent(e => refreshEvents.push(e))
      store.onTokenInvalidated(a => invalidated.push(a))

      const initial = new Account(
        'old-octocat',
        'https://api.github.com',
        'access-1',
        [],
        '',
        42,
        'Octocat',
        'free'
      )
      const signedIn = await store.addAccount(initial, {
        accessToken: 'access-1',
        refreshToken: 'refresh-1',
        expiresAt: now + 60 * 60 * 1000,
        refreshTokenExpiresAt: now + 100_000_000,
      })
      assert.ok(signedIn !== null)

      await store.refresh()

      const afterRefresh = await store.getAll()
      assert.equal(afterRefresh.length, 1)
      assert.equal(afterRefresh[0].login, 'old-octocat')
      assert.equal(afterRefresh[0].name, 'Octocat Renamed')
      assert.equal(afterRefresh[0].plan, 'pro')

      const getToken = store.createTokenGetter(afterRefresh[0])
      clock = now + 2 * 60 * 60 * 1000

      await assert.rejects(
        store.resolveToken('https://api.github.com', 'access-1'),
        OAuthRefreshRejectedError
      )
      await assert.rejects(
        store.resolveToken('https://api.github.com', 'access-1'),
        AccountRequiresSignInError
      )
      await assert.rejects(getToken(), AccountRequiresSignInError)

      assert.equal(renewCalls, 1)
      assert.deepStrictEqual(refreshEvents, [
        { kind: 'attempt' },
        { kind: 'non-transient-failure' },
        { kind: 'required-sign-in' },
      ])
      assert.equal(invalidated.length, 1)
      assert.deepStrictEqual(await store.getAll(), [])
    })

    it('allows signing out cleanly after a login change during refresh', async () => {
      const dataStore = new InMemoryStore()
      const secureStore = new AsyncInMemoryStore()
      const store = new AccountsStore(
        dataStore,
        secureStore,
        undefined,
        undefined,
        async () => true,
        async (endpoint, token) =>
          new Account('renamed-octocat', endpoint, token, [], '', 42, 'Renamed')
      )

      await store.addAccount(
        new Account(
          'old-octocat',
          'https://api.github.com',
          'access-1',
          [],
          '',
          42,
          'Octocat'
        ),
        { accessToken: 'access-1' }
      )

      await store.refresh()
      const [current] = await store.getAll()
      assert.equal(current.login, 'old-octocat')

      const removed = await store.removeAccount(current)
      assert.ok(removed !== null)
      assert.deepStrictEqual(await store.getAll(), [])
      await assert.rejects(
        store.resolveToken('https://api.github.com', 'access-1'),
        AccountRequiresSignInError
      )
    })
  })

  describe('deduplicating renamed accounts on addAccount', () => {
    it('retires and removes a stale login with the same (endpoint, id) while preserving order and notifying handlers', async () => {
      const dataStore = new InMemoryStore()
      const secureStore = new AsyncInMemoryStore()
      const store = new AccountsStore(dataStore, secureStore)

      const oldAccount = new Account(
        'old-octocat',
        'https://api.github.com',
        'old-token',
        [],
        '',
        42,
        'Old Octocat'
      )
      const otherAccount = new Account(
        'bob',
        'https://api.github.com',
        'bob-token',
        [],
        '',
        99,
        'Bob'
      )
      const sameIdOtherEndpoint = new Account(
        'old-octocat',
        'https://enterprise.example.com/api/v3',
        'ent-token',
        [],
        '',
        42,
        'Enterprise Octocat'
      )

      const addedOld = await store.addAccount(oldAccount)
      assert.ok(addedOld !== null)
      await store.addAccount(otherAccount)
      await store.addAccount(sameIdOtherEndpoint)

      const oldTokenGetter = store.createTokenGetter(addedOld)
      const migrations: Array<{
        endpoint: string
        previousLogin: string
        nextLogin: string
      }> = []
      store.onAccountLoginMigrated(migration => {
        migrations.push({
          endpoint: migration.endpoint,
          previousLogin: migration.previousLogin,
          nextLogin: migration.account.login,
        })
      })

      const renamedAccount = new Account(
        'new-octocat',
        'https://api.github.com',
        'new-token',
        [],
        '',
        42,
        'New Octocat'
      )
      const addedNew = await store.addAccount(renamedAccount)
      assert.ok(addedNew !== null)

      assert.deepStrictEqual(
        (await store.getAll()).map(a => `${a.endpoint}:${a.login}`),
        [
          'https://api.github.com:new-octocat',
          'https://api.github.com:bob',
          'https://enterprise.example.com/api/v3:old-octocat',
        ]
      )
      await assert.rejects(oldTokenGetter(), AccountRequiresSignInError)
      await assert.rejects(
        store.resolveToken('https://api.github.com', 'old-token'),
        AccountRequiresSignInError
      )
      assert.equal(
        await secureStore.getItem(
          'GitHub - https://api.github.com',
          'old-octocat'
        ),
        null
      )
      assert.deepStrictEqual(migrations, [
        {
          endpoint: 'https://api.github.com',
          previousLogin: 'old-octocat',
          nextLogin: 'new-octocat',
        },
      ])

      const reloaded = new AccountsStore(dataStore, secureStore)
      assert.deepStrictEqual(
        (await reloaded.getAll()).map(a => `${a.endpoint}:${a.login}`),
        [
          'https://api.github.com:new-octocat',
          'https://api.github.com:bob',
          'https://enterprise.example.com/api/v3:old-octocat',
        ]
      )
    })

    it('keeps the existing account intact if saving the renamed credential fails', async () => {
      const dataStore = new InMemoryStore()
      const secureStore = new AsyncInMemoryStore()
      const store = new AccountsStore(dataStore, secureStore)
      store.onDidError(() => {})

      const oldAccount = new Account(
        'old-octocat',
        'https://api.github.com',
        'old-token',
        [],
        '',
        42,
        'Old Octocat'
      )
      await store.addAccount(oldAccount)

      const originalSetItem = secureStore.setItem.bind(secureStore)
      secureStore.setItem = async (key, login, value) => {
        if (login === 'new-octocat') {
          throw new Error('keychain locked')
        }
        return originalSetItem(key, login, value)
      }

      const renamedAccount = new Account(
        'new-octocat',
        'https://api.github.com',
        'new-token',
        [],
        '',
        42,
        'New Octocat'
      )
      const result = await store.addAccount(renamedAccount)
      assert.equal(result, null)
      assert.deepStrictEqual(
        (await store.getAll()).map(a => a.login),
        ['old-octocat']
      )
      assert.equal(
        await store.resolveToken('https://api.github.com', 'old-token'),
        'old-token'
      )
    })
  })
})
