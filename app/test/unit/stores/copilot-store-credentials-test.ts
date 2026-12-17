import * as copilotSdk from '@github/copilot-sdk'
import type {
  CopilotClientOptions,
  CopilotSession,
  GitHubTokenProvider,
  SessionConfig,
} from '@github/copilot-sdk'
import assert from 'node:assert/strict'
import {
  after,
  before,
  beforeEach,
  describe,
  it,
  mock,
  TestContext,
} from 'node:test'
import { AccountsStore } from '../../../src/lib/stores/accounts-store'
import { AccountRequiresSignInError } from '../../../src/lib/credential-sessions'
import { CopilotConflictResolutionError } from '../../../src/lib/copilot-conflict-resolution-error'
import type {
  CopilotModelRequest,
  CopilotStore,
} from '../../../src/lib/stores/copilot-store'
import type { IOAuthToken } from '../../../src/lib/oauth-token'
import { Account } from '../../../src/models/account'
import { AsyncInMemoryStore, InMemoryStore } from '../../helpers/stores'
import type { ICopilotPlanningClient } from '../../../src/lib/copilot-operation'
import { setCommitIdentityProvider } from '../../../src/lib/managed-commit-identity'
import { useInProcessCopilotSdkHost } from '../../helpers/copilot-sdk-host'

const now = 1_800_000_000_000
const account = new Account(
  'octocat',
  'https://api.github.com',
  'old-access',
  [],
  '',
  1,
  'Octocat'
)
const clientOptions: CopilotClientOptions[] = []
interface IPlannerCredentialStore extends CopilotStore {
  createPlanningClient(account: Account): Promise<ICopilotPlanningClient>
}

let createStore: (accountsStore: AccountsStore) => IPlannerCredentialStore
let runtimePathExists: () => Promise<boolean> = async () => true
let assertGenerationCancelled: (error: unknown) => boolean
let assertConflictCancelled: (error: unknown) => boolean
let assistedFixtures: typeof import('../../helpers/copilot-assisted-commit')
let restoreCopilotSdkConnector = () => {}

function createDeferred<T>() {
  let resolveValue: ((value: T) => void) | undefined
  const promise = new Promise<T>(resolve => {
    resolveValue = resolve
  })
  const resolve = (value: T) => {
    assert.ok(resolveValue)
    resolveValue(value)
  }
  return { promise, resolve }
}

function enablePreviewFeatures(t: TestContext) {
  const previousPreview = process.env.GITHUB_DESKTOP_PREVIEW_FEATURES
  process.env.GITHUB_DESKTOP_PREVIEW_FEATURES = '1'
  t.after(() => {
    if (previousPreview === undefined) {
      delete process.env.GITHUB_DESKTOP_PREVIEW_FEATURES
    } else {
      process.env.GITHUB_DESKTOP_PREVIEW_FEATURES = previousPreview
    }
  })
}

function fakeSession(
  disconnect: () => Promise<void>
): Pick<CopilotSession, 'sessionId' | 'on' | 'disconnect'> {
  return { sessionId: 'session', on: () => () => {}, disconnect }
}

async function setup(
  t: TestContext,
  credential: IOAuthToken,
  sessionCreation?: (
    config: SessionConfig
  ) => Promise<Pick<CopilotSession, 'sessionId' | 'on' | 'disconnect'>>
) {
  let renewals = 0
  const accountsStore = new AccountsStore(
    new InMemoryStore(),
    new AsyncInMemoryStore(),
    async () => {
      renewals++
      return {
        accessToken: 'new-access',
        refreshToken: 'new-refresh',
        expiresAt: Date.now() + 8 * 60 * 60 * 1000,
      }
    }
  )
  await accountsStore.addAccount(account, credential)
  const store = createStore(accountsStore)
  const stopped = new Error('Session configuration captured')
  const activeSessions = new Set<Pick<CopilotSession, 'disconnect'>>()
  const createSession = t.mock.method(
    copilotSdk.CopilotClient.prototype,
    'createSession',
    async (config: SessionConfig) => {
      if (sessionCreation !== undefined) {
        const session = await sessionCreation(config)
        activeSessions.add(session)
        return session
      }
      throw stopped
    }
  )
  // Like the SDK, stopping the client disconnects its active sessions.
  const stop = t.mock.method(
    copilotSdk.CopilotClient.prototype,
    'stop',
    async () => {
      const sessions = [...activeSessions]
      activeSessions.clear()
      await Promise.all(sessions.map(session => session.disconnect()))
      return []
    }
  )
  const generate = (
    original = account,
    request: CopilotModelRequest = {
      kind: 'copilot',
      modelId: 'auto',
    },
    signal?: AbortSignal
  ) =>
    store.generateCommitMessage(
      original,
      'diff --git a/file b/file',
      '/repository',
      request,
      undefined,
      signal
    )

  return {
    accountsStore,
    store,
    createSession,
    generate,
    // Errors cross the SDK host as copies, so match by message.
    sessionCreationStopped: { message: stopped.message },
    stop,
    renewals: () => renewals,
  }
}

function resolveConflicts(
  store: CopilotStore,
  signal: AbortSignal,
  request: CopilotModelRequest = { kind: 'copilot', modelId: 'auto' }
) {
  return store.resolveConflicts(
    account,
    {
      ourLabel: 'main',
      theirLabel: 'feature',
      files: [
        {
          path: 'conflicted.txt',
          hunks: [
            {
              oursContent: 'ours',
              theirsContent: 'theirs',
              baseContent: null,
              contextBefore: '',
              contextAfter: '',
            },
          ],
          rawContent: '<<<<<<< main\nours\n=======\ntheirs\n>>>>>>> feature\n',
        },
      ],
      pullRequests: [],
      ourCommits: [],
      theirCommits: [],
    },
    '/repository',
    request,
    undefined,
    signal
  )
}

describe('CopilotStore session credential wiring', () => {
  before(async () => {
    mock.module('@github/copilot-sdk', {
      namedExports: {
        ...copilotSdk,
        CopilotClient: function (options: CopilotClientOptions) {
          clientOptions.push(options)
          return new copilotSdk.CopilotClient(options)
        },
      },
    })
    restoreCopilotSdkConnector = useInProcessCopilotSdkHost()
    mock.module('../../../src/lib/path-exists', {
      namedExports: { pathExists: () => runtimePathExists() },
    })
    const {
      CopilotStore,
      CommitMessageGenerationCancelledError,
      isCopilotConflictResolutionAbortError,
    } = await import('../../../src/lib/stores/copilot-store')
    createStore = accountsStore =>
      new (class extends CopilotStore {
        public createPlanningClient(account: Account) {
          return this.createAssistedCommitClient(account, '/repository')
        }
      })(accountsStore)
    assertGenerationCancelled = error => {
      assert.ok(error instanceof CommitMessageGenerationCancelledError)
      return true
    }
    assertConflictCancelled = error => {
      assert.ok(isCopilotConflictResolutionAbortError(error))
      return true
    }
    assistedFixtures = await import('../../helpers/copilot-assisted-commit')
  })

  beforeEach(() => {
    clientOptions.length = 0
    runtimePathExists = async () => true
  })

  after(() => {
    restoreCopilotSdkConnector()
    mock.restoreAll()
  })

  it('passes repository authorship to isolated planning without broadening its environment', async t => {
    const identity = {
      name: 'Repository author',
      email: 'repository@example.com',
    }
    setCommitIdentityProvider(path =>
      path === '/repository' ? identity : undefined
    )
    t.after(() => setCommitIdentityProvider(() => undefined))
    const { store } = await setup(t, {
      accessToken: account.token,
      expiresAt: now + 2 * 60 * 60 * 1000,
    })
    const client = await store.createPlanningClient(account)
    // The host creates the SDK client once a call reaches it.
    assert.deepStrictEqual(await client.stop(), [])
    const env = clientOptions[0].env
    assert.ok(env)
    assert.equal(env.GIT_AUTHOR_NAME, identity.name)
    assert.equal(env.GIT_AUTHOR_EMAIL, identity.email)
    assert.equal(env.GIT_COMMITTER_NAME, identity.name)
    assert.equal(env.GIT_COMMITTER_EMAIL, identity.email)
    assert.equal(env.GIT_CONFIG_GLOBAL, undefined)
    assert.equal(env.GIT_CONFIG_PARAMETERS, undefined)
  })

  it('disables hook, configuration, and skill discovery for commit messages', async t => {
    const { createSession, generate, sessionCreationStopped } = await setup(t, {
      accessToken: account.token,
    })

    await assert.rejects(generate(), sessionCreationStopped)
    assert.equal(createSession.mock.callCount(), 1)
    const config = createSession.mock.calls[0].arguments[0]
    assert.ok(config)
    assert.equal(config.enableFileHooks, false)
    assert.equal(config.enableConfigDiscovery, false)
    assert.equal(config.enableSkills, false)
    assert.equal(config.systemMessage?.mode, 'append')
    assert.notEqual(config.skipCustomInstructions, true)
  })

  it('disables hook, configuration, and skill discovery for conflict resolution', async t => {
    const { store, createSession } = await setup(t, {
      accessToken: account.token,
    })

    await assert.rejects(resolveConflicts(store, new AbortController().signal))
    assert.equal(createSession.mock.callCount(), 1)
    const config = createSession.mock.calls[0].arguments[0]
    assert.ok(config)
    assert.equal(config.enableFileHooks, false)
    assert.equal(config.enableConfigDiscovery, false)
    assert.equal(config.enableSkills, false)
    assert.equal(config.systemMessage?.mode, 'append')
    assert.notEqual(config.skipCustomInstructions, true)
  })

  it('rejects already-aborted conflict resolution before credential preparation', async () => {
    const accountsStore = new AccountsStore(
      new InMemoryStore(),
      new AsyncInMemoryStore()
    )
    const controller = new AbortController()
    controller.abort()

    await assert.rejects(
      resolveConflicts(createStore(accountsStore), controller.signal),
      assertConflictCancelled
    )
    assert.equal(clientOptions.length, 0)
  })

  it('cancels conflict client preparation and stops a late client once', async t => {
    const { store, createSession, stop } = await setup(t, {
      accessToken: account.token,
    })
    const started = createDeferred<void>()
    const runtime = createDeferred<boolean>()
    runtimePathExists = () => {
      started.resolve()
      return runtime.promise
    }
    const controller = new AbortController()
    let cancelled = false
    const cancellation = assert
      .rejects(
        resolveConflicts(store, controller.signal),
        assertConflictCancelled
      )
      .then(() => {
        cancelled = true
      })
    await started.promise
    controller.abort()
    try {
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(cancelled, true)
      assert.equal(clientOptions.length, 0)
    } finally {
      runtime.resolve(true)
      await cancellation
    }
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(clientOptions.length, 1)
    assert.equal(createSession.mock.callCount(), 0)
    assert.equal(stop.mock.callCount(), 1)
  })

  it('cancels conflict session preflight while a token lease remains held', async t => {
    let clock = now
    t.mock.method(Date, 'now', () => clock)
    const started = createDeferred<void>()
    const disconnect = t.mock.fn(async () => {})
    const { accountsStore, store, createSession, stop, renewals } = await setup(
      t,
      {
        accessToken: account.token,
        refreshToken: 'old-refresh',
        expiresAt: now + 2 * 60 * 60 * 1000,
      },
      async config => {
        const provider = config.gitHubTokenProvider
        assert.ok(provider)
        started.resolve()
        // The provider rejects once the cancelled client disconnects from the
        // SDK host; the session still resolves late and must be disconnected.
        await Promise.resolve(
          provider({ host: 'github.com', reason: 'initial' })
        ).catch(() => {})
        return fakeSession(disconnect)
      }
    )
    const lease = await accountsStore.leaseAccountToken(account, 'git')
    t.after(lease.release)
    clock += 75 * 60 * 1000
    const controller = new AbortController()
    let cancelled = false
    const cancellation = assert
      .rejects(
        resolveConflicts(store, controller.signal),
        assertConflictCancelled
      )
      .then(() => {
        cancelled = true
      })
    await started.promise
    const otherConsumer = accountsStore.getAccountWithFreshToken(
      account,
      61 * 60 * 1000
    )
    controller.abort()
    try {
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(cancelled, true)
      assert.equal(clientOptions.length, 1)
      assert.equal(stop.mock.callCount(), 1)
      assert.equal(renewals(), 0)
    } finally {
      lease.release()
      await cancellation
      assert.equal((await otherConsumer).token, 'new-access')
    }
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(createSession.mock.callCount(), 1)
    assert.equal(stop.mock.callCount(), 1)
    assert.equal(disconnect.mock.callCount(), 1)
    assert.equal(renewals(), 1)
  })

  it('disconnects a conflict session once when completion races cancellation', async t => {
    const controller = new AbortController()
    const disconnect = t.mock.fn(async () => {})
    const { store, createSession, stop } = await setup(
      t,
      { accessToken: account.token },
      async () => {
        controller.abort()
        return fakeSession(disconnect)
      }
    )

    await assert.rejects(
      resolveConflicts(store, controller.signal),
      assertConflictCancelled
    )
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(createSession.mock.callCount(), 1)
    assert.equal(disconnect.mock.callCount(), 1)
    assert.equal(stop.mock.callCount(), 1)
  })

  it('cancels a leased-token wait promptly without cancelling another consumer', async t => {
    let clock = now
    t.mock.method(Date, 'now', () => clock)
    const { accountsStore, createSession, generate, stop, renewals } =
      await setup(t, {
        accessToken: account.token,
        refreshToken: 'old-refresh',
        expiresAt: now + 20 * 60 * 1000,
      })
    const lease = await accountsStore.leaseAccountToken(account, 'git')
    t.after(lease.release)
    clock += 11 * 60 * 1000
    const started = createDeferred<void>()
    const originalFactory = accountsStore.createTokenGetter.bind(accountsStore)
    t.mock.method(
      accountsStore,
      'createTokenGetter',
      (original: Account, margin?: number) => {
        const getToken = originalFactory(original, margin)
        return () => {
          started.resolve()
          return getToken()
        }
      }
    )
    const controller = new AbortController()
    let cancelled = false
    const cancellation = assert
      .rejects(
        generate(account, undefined, controller.signal),
        assertGenerationCancelled
      )
      .then(() => {
        cancelled = true
      })
    await started.promise
    const otherConsumer = accountsStore.getAccountWithFreshToken(account)
    controller.abort()
    try {
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(cancelled, true)
      assert.equal(clientOptions.length, 0)
      assert.equal(stop.mock.callCount(), 0)
      assert.equal(renewals(), 0)
    } finally {
      lease.release()
      await cancellation
      assert.equal((await otherConsumer).token, 'new-access')
    }
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(clientOptions.length, 1)
    assert.equal(clientOptions[0].gitHubToken, 'new-access')
    assert.equal(stop.mock.callCount(), 1)
    assert.equal(createSession.mock.callCount(), 0)
    assert.equal(renewals(), 1)
  })

  it('handles runtime preparation failure returned after cancellation', async t => {
    const { generate, createSession, stop } = await setup(t, {
      accessToken: account.token,
    })
    const started = createDeferred<void>()
    const runtime = createDeferred<boolean>()
    runtimePathExists = () => {
      started.resolve()
      return runtime.promise
    }
    const controller = new AbortController()
    let cancelled = false
    const cancellation = assert
      .rejects(
        generate(account, undefined, controller.signal),
        assertGenerationCancelled
      )
      .then(() => {
        cancelled = true
      })
    await started.promise
    controller.abort()
    try {
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(cancelled, true)
    } finally {
      runtime.resolve(false)
      await cancellation
    }
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(clientOptions.length, 0)
    assert.equal(createSession.mock.callCount(), 0)
    assert.equal(stop.mock.callCount(), 0)
  })

  it('passes an invokable, rotating token provider to the SDK session', async t => {
    let clock = now
    t.mock.method(Date, 'now', () => clock)
    const tokens: Array<Awaited<ReturnType<GitHubTokenProvider>>> = []
    const captured = new Error('Token provider exercised')
    // The provider only works while its client runs, so call it from inside
    // session creation.
    const { createSession, generate, stop, renewals } = await setup(
      t,
      {
        accessToken: account.token,
        refreshToken: 'old-refresh',
        expiresAt: now + 2 * 60 * 60 * 1000,
      },
      async config => {
        const provider = config.gitHubTokenProvider
        assert.ok(provider)
        tokens.push(await provider({ host: 'github.com', reason: 'initial' }))
        clock += 60 * 60 * 1000
        tokens.push(await provider({ host: 'github.com', reason: 'refresh' }))
        throw captured
      }
    )

    await assert.rejects(generate(), { message: captured.message })
    assert.equal(clientOptions.length, 1)
    assert.equal(clientOptions[0].gitHubToken, account.token)
    assert.equal(createSession.mock.callCount(), 1)
    assert.equal(stop.mock.callCount(), 1)
    const config = createSession.mock.calls[0].arguments[0]
    assert.ok(config)
    assert.equal(config.gitHubToken, undefined)

    const [initial, refreshed] = tokens
    assert.ok(initial.kind === 'token')
    assert.equal(initial.accessToken, account.token)
    assert.equal(initial.expiresIn, 2 * 60 * 60 - 60)
    assert.equal('refreshToken' in initial, false)

    assert.ok(refreshed.kind === 'token')
    assert.equal(refreshed.accessToken, 'new-access')
    assert.equal(refreshed.expiresIn, 8 * 60 * 60 - 60)
    assert.equal('refreshToken' in refreshed, false)
    assert.equal(renewals(), 1)
  })

  it('uses the same rotating session-bound provider for isolated assisted planning clients', async t => {
    let clock = now
    t.mock.method(Date, 'now', () => clock)
    const {
      accountsStore,
      store,
      createSession,
      sessionCreationStopped,
      renewals,
    } = await setup(t, {
      accessToken: account.token,
      refreshToken: 'old-refresh',
      expiresAt: now + 2 * 60 * 60 * 1000,
    })
    const client = await store.createPlanningClient(account)
    await assert.rejects(
      client.createSession({ model: 'auto', availableTools: [] }),
      error =>
        error instanceof Error &&
        error.message === sessionCreationStopped.message
    )
    assert.equal(clientOptions.length, 1)
    assert.equal(clientOptions[0].gitHubToken, account.token)
    assert.equal(clientOptions[0].workingDirectory, '/repository')
    assert.equal(clientOptions[0].logLevel, 'none')
    assert.equal(createSession.mock.callCount(), 1)
    const config = createSession.mock.calls[0].arguments[0]
    assert.equal(config.gitHubToken, undefined)
    const provider = config.gitHubTokenProvider
    assert.ok(provider)
    const initial = await provider({ host: 'github.com', reason: 'initial' })
    assert.deepEqual(initial, {
      kind: 'token',
      accessToken: account.token,
      expiresIn: 2 * 60 * 60 - 60,
    })
    clock += 60 * 60 * 1000
    const refreshed = await provider({ host: 'github.com', reason: 'refresh' })
    assert.deepEqual(refreshed, {
      kind: 'token',
      accessToken: 'new-access',
      expiresIn: 8 * 60 * 60 - 60,
    })
    assert.equal(renewals(), 1)
    await assert.rejects(
      async () =>
        provider({ host: 'unexpected.example.com', reason: 'refresh' }),
      /unexpected GitHub host/
    )
    await accountsStore.removeAccount(account)
    await accountsStore.addAccount(account, {
      accessToken: 'new-access',
      refreshToken: 'replacement-refresh',
      expiresAt: now + 8 * 60 * 60 * 1000,
    })
    await assert.rejects(
      async () => provider({ host: 'github.com', reason: 'refresh' }),
      { message: new AccountRequiresSignInError().message }
    )
    await client.stop()
  })

  for (const kind of ['legacy', 'byok'] as const) {
    it(`omits the assisted session token provider for ${kind} authentication`, async t => {
      const { store, createSession, sessionCreationStopped, renewals } =
        await setup(
          t,
          kind === 'legacy'
            ? { accessToken: account.token }
            : {
                accessToken: account.token,
                refreshToken: 'old-refresh',
                expiresAt: Date.now() + 8 * 60 * 60 * 1000,
              }
        )
      const client = await store.createPlanningClient(account)
      const provider =
        kind === 'byok'
          ? ({ type: 'openai', baseUrl: 'http://127.0.0.1:1' } as const)
          : undefined
      await assert.rejects(
        client.createSession({
          model: 'synthetic-model',
          availableTools: [],
          provider,
        }),
        error =>
          error instanceof Error &&
          error.message === sessionCreationStopped.message
      )
      const config = createSession.mock.calls[0].arguments[0]
      assert.equal(config.gitHubTokenProvider, undefined)
      assert.equal(config.gitHubToken, undefined)
      assert.deepEqual(config.provider, provider)
      assert.equal(clientOptions[0].gitHubToken, account.token)
      assert.equal(renewals(), 0)
      await client.stop()
    })
  }

  it('cancels assisted client renewal promptly without retiring shared renewal or leaking a late client', async t => {
    let clock = now
    t.mock.method(Date, 'now', () => clock)
    const { accountsStore, store, createSession, renewals } = await setup(t, {
      accessToken: account.token,
      refreshToken: 'old-refresh',
      expiresAt: now + 20 * 60 * 1000,
    })
    const forceStop = t.mock.method(
      copilotSdk.CopilotClient.prototype,
      'forceStop',
      async () => {}
    )
    const lease = await accountsStore.leaseAccountToken(account, 'git')
    t.after(lease.release)
    clock += 11 * 60 * 1000
    const started = createDeferred<void>()
    const originalFactory = accountsStore.createTokenGetter.bind(accountsStore)
    t.mock.method(
      accountsStore,
      'createTokenGetter',
      (original: Account, margin?: number) => {
        const getToken = originalFactory(original, margin)
        return () => {
          started.resolve()
          return getToken()
        }
      }
    )
    const controller = new AbortController()
    let cancelled = false
    const cancellation = assert
      .rejects(
        store.proposeAssistedCommitPlan(
          account,
          assistedFixtures.syntheticAnalysis,
          '/repository',
          {
            request: assistedFixtures.syntheticBYOKRequest(),
            signal: controller.signal,
          }
        ),
        assistedFixtures.assertPlanningError('cancelled')
      )
      .then(() => {
        cancelled = true
      })
    await started.promise
    const otherConsumer = accountsStore.getAccountWithFreshToken(account)
    controller.abort()
    try {
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(cancelled, true)
      assert.equal(clientOptions.length, 0)
      assert.equal(renewals(), 0)
    } finally {
      lease.release()
      await cancellation
      assert.equal((await otherConsumer).token, 'new-access')
    }
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(clientOptions.length, 1)
    assert.equal(clientOptions[0].gitHubToken, 'new-access')
    assert.equal(createSession.mock.callCount(), 0)
    assert.equal(forceStop.mock.callCount(), 1)
    assert.equal(renewals(), 1)
  })

  for (const refreshable of [false, true]) {
    it(`rejects assisted ${
      refreshable ? 'refreshable' : 'legacy'
    } client setup after sign-in replacement with the same access token`, async t => {
      t.mock.method(Date, 'now', () => now)
      const { accountsStore, store, createSession, renewals } = await setup(
        t,
        refreshable
          ? {
              accessToken: account.token,
              refreshToken: 'old-refresh',
              expiresAt: now + 2 * 60 * 60 * 1000,
            }
          : { accessToken: account.token }
      )
      runtimePathExists = async () => {
        await accountsStore.removeAccount(account)
        await accountsStore.addAccount(account, {
          accessToken: account.token,
          refreshToken: 'replacement-refresh',
          expiresAt: now + 8 * 60 * 60 * 1000,
        })
        return true
      }
      await assert.rejects(
        store.proposeAssistedCommitPlan(
          account,
          assistedFixtures.syntheticAnalysis,
          '/repository',
          {
            request: assistedFixtures.syntheticBYOKRequest(),
          }
        ),
        AccountRequiresSignInError
      )
      assert.equal(clientOptions.length, 0)
      assert.equal(createSession.mock.callCount(), 0)
      assert.equal(renewals(), 0)
    })
  }

  it('keeps static client authentication and omits the provider for legacy tokens', async t => {
    const { createSession, generate, sessionCreationStopped, renewals } =
      await setup(t, { accessToken: account.token })

    await assert.rejects(generate(), sessionCreationStopped)
    assert.equal(clientOptions.length, 1)
    assert.equal(clientOptions[0].gitHubToken, account.token)
    assert.equal(createSession.mock.callCount(), 1)
    const config = createSession.mock.calls[0].arguments[0]
    assert.ok(config)
    assert.equal(config.gitHubTokenProvider, undefined)
    assert.equal(config.gitHubToken, undefined)
    assert.equal(renewals(), 0)
  })

  it('omits GitHub token providers for BYOK sessions with refreshable credentials', async t => {
    const { createSession, generate, sessionCreationStopped, renewals } =
      await setup(t, {
        accessToken: account.token,
        refreshToken: 'old-refresh',
        expiresAt: Date.now() + 8 * 60 * 60 * 1000,
      })
    const request: CopilotModelRequest = {
      kind: 'byok',
      modelId: 'test-model',
      provider: { type: 'openai', baseUrl: 'https://example.com' },
    }

    await assert.rejects(generate(account, request), sessionCreationStopped)
    assert.equal(createSession.mock.callCount(), 1)
    const config = createSession.mock.calls[0].arguments[0]
    assert.ok(config)
    assert.deepEqual(config.provider, request.provider)
    assert.equal(config.gitHubTokenProvider, undefined)
    assert.equal(config.gitHubToken, undefined)
    assert.equal(renewals(), 0)
  })

  const provider: NonNullable<SessionConfig['provider']> = {
    type: 'openai',
    baseUrl: 'https://example.com',
  }
  const modelCases: ReadonlyArray<{
    readonly name: string
    readonly request: CopilotModelRequest
    readonly expectedModel: string
    readonly expectedProvider: SessionConfig['provider']
  }> = [
    {
      name: 'escapes a literal BYOK auto model at the SDK boundary',
      request: { kind: 'byok', modelId: 'auto', provider },
      expectedModel: 'byok-auto',
      expectedProvider: { ...provider, wireModel: 'auto' },
    },
    {
      name: 'preserves an explicit BYOK wire model when escaping auto',
      request: {
        kind: 'byok',
        modelId: 'auto',
        provider: { ...provider, wireModel: 'router-model' },
      },
      expectedModel: 'byok-auto',
      expectedProvider: { ...provider, wireModel: 'router-model' },
    },
    {
      name: 'leaves other BYOK models unchanged',
      request: { kind: 'byok', modelId: 'test-model', provider },
      expectedModel: 'test-model',
      expectedProvider: provider,
    },
    {
      name: 'preserves Copilot auto routing',
      request: { kind: 'copilot', modelId: 'auto' },
      expectedModel: 'auto',
      expectedProvider: undefined,
    },
  ]

  for (const feature of ['commit message generation', 'conflict resolution']) {
    for (const {
      name,
      request,
      expectedModel,
      expectedProvider,
    } of modelCases) {
      it(`${feature}: ${name}`, async t => {
        const { store, createSession, generate, sessionCreationStopped } =
          await setup(t, { accessToken: account.token })
        const originalRequest = structuredClone(request)
        const result =
          feature === 'commit message generation'
            ? generate(account, request)
            : resolveConflicts(store, new AbortController().signal, request)

        await assert.rejects(result, error => {
          const underlying =
            error instanceof CopilotConflictResolutionError
              ? error.underlyingError
              : error
          assert.ok(underlying instanceof Error)
          assert.equal(underlying.message, sessionCreationStopped.message)
          return true
        })
        assert.equal(createSession.mock.callCount(), 1)
        const config = createSession.mock.calls[0].arguments[0]
        assert.ok(config)
        assert.equal(config.model, expectedModel)
        assert.deepEqual(config.provider, expectedProvider)
        assert.deepEqual(request, originalRequest)
      })
    }
  }

  for (const refreshable of [false, true]) {
    it(`rejects a pending ${
      refreshable ? 'refreshable' : 'legacy'
    } client when sign-in reuses its token`, async t => {
      t.mock.method(Date, 'now', () => now)
      const {
        accountsStore,
        createSession,
        generate,
        sessionCreationStopped,
        renewals,
      } = await setup(
        t,
        refreshable
          ? {
              accessToken: account.token,
              refreshToken: 'old-refresh',
              expiresAt: now + 2 * 60 * 60 * 1000,
            }
          : { accessToken: account.token }
      )
      runtimePathExists = async () => {
        await accountsStore.removeAccount(account)
        await accountsStore.addAccount(account, {
          accessToken: account.token,
          refreshToken: 'replacement-refresh',
          expiresAt: now + 8 * 60 * 60 * 1000,
        })
        return true
      }

      await assert.rejects(generate(), AccountRequiresSignInError)
      assert.equal(clientOptions.length, 0)
      assert.equal(createSession.mock.callCount(), 0)
      assert.equal(renewals(), 0)

      runtimePathExists = async () => true
      const [current] = await accountsStore.getAll()
      assert.ok(current)
      await assert.rejects(generate(current), sessionCreationStopped)
      assert.equal(createSession.mock.callCount(), 1)
      const newProvider =
        createSession.mock.calls[0].arguments[0]?.gitHubTokenProvider
      assert.ok(newProvider)
      const result = await newProvider({
        host: 'github.com',
        reason: 'initial',
      })
      assert.ok(result.kind === 'token')
      assert.equal(result.accessToken, account.token)
    })
  }

  it('keeps the ordinary refresh margin for model metadata clients', async t => {
    enablePreviewFeatures(t)
    t.mock.method(Date, 'now', () => now)
    const { store, createSession, stop, renewals } = await setup(t, {
      accessToken: account.token,
      refreshToken: 'old-refresh',
      expiresAt: now + 45 * 60 * 1000,
    })
    await new Promise(resolve => setImmediate(resolve))
    t.mock.method(copilotSdk.CopilotClient.prototype, 'start', async () => {})
    t.mock.method(
      copilotSdk.CopilotClient.prototype,
      'listModels',
      async () => []
    )

    assert.deepEqual(await store.listModels(account), [])
    assert.equal(clientOptions.length, 1)
    assert.equal(clientOptions[0].gitHubToken, account.token)
    assert.equal(createSession.mock.callCount(), 0)
    assert.equal(stop.mock.callCount(), 1)
    assert.equal(renewals(), 0)
  })

  it('rejects sign-in replacement while built-in model discovery is pending', async t => {
    enablePreviewFeatures(t)
    t.mock.method(Date, 'now', () => now)
    const { accountsStore, store, createSession, generate, renewals } =
      await setup(t, {
        accessToken: account.token,
        refreshToken: 'old-refresh',
        expiresAt: now + 2 * 60 * 60 * 1000,
      })
    const [original] = await accountsStore.getAll()
    assert.ok(original)
    await new Promise(resolve => setImmediate(resolve))
    const tokenGetters = t.mock.method(accountsStore, 'createTokenGetter')
    const listModels = store.listModels.bind(store)
    let gettersBeforeDiscovery = 0
    t.mock.method(store, 'listModels', async (original: Account) => {
      gettersBeforeDiscovery = tokenGetters.mock.callCount()
      return listModels(original)
    })
    t.mock.method(copilotSdk.CopilotClient.prototype, 'start', async () => {})
    const discovery = t.mock.method(
      copilotSdk.CopilotClient.prototype,
      'listModels',
      async () => {
        await accountsStore.removeAccount(original)
        await accountsStore.addAccount(original, {
          accessToken: original.token,
          refreshToken: 'replacement-refresh',
          expiresAt: now + 45 * 60 * 1000,
        })
        return []
      }
    )

    await assert.rejects(
      generate(original, { kind: 'copilot', modelId: 'auto' }),
      AccountRequiresSignInError
    )
    assert.equal(gettersBeforeDiscovery, 2)
    assert.equal(discovery.mock.callCount(), 1)
    assert.equal(createSession.mock.callCount(), 0)
    assert.equal(clientOptions.length, 1)
    assert.equal(renewals(), 0)
  })
})
