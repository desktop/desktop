import assert from 'node:assert'
import { describe, it, TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import {
  API,
  getDotComAPIEndpoint,
  getOAuthAuthorizationURL,
  getHTMLURL,
} from '../../src/lib/api'
import { updateEndpointVersion } from '../../src/lib/endpoint-capabilities'
import { exchangeOAuthToken } from '../../src/lib/oauth-token'
import { shell } from '../../src/lib/app-shell'
import { AccountsStore } from '../../src/lib/stores/accounts-store'
import {
  SignInResult,
  SignInStep,
  SignInStore,
} from '../../src/lib/stores/sign-in-store'
import { Account } from '../../src/models/account'
import { InMemoryStore, AsyncInMemoryStore } from '../helpers/stores'

const endpoint = getDotComAPIEndpoint()
const oauthResponse = {
  access_token: 'oauth-access-secret',
  refresh_token: 'oauth-refresh-secret',
  expires_in: 28_800,
  refresh_token_expires_in: 15_897_600,
}
const userResponse = {
  login: 'octocat',
  id: 1,
  name: 'Octocat',
  avatar_url: 'https://avatars.githubusercontent.com/u/1',
  plan: { name: 'free' },
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {
    throw new Error('Deferred promise is not initialized')
  }
  const promise = new Promise<T>(resolver => {
    resolve = resolver
  })
  return { promise, resolve }
}

interface IAuthenticationResponses {
  readonly featureFlag?: () => Promise<Response>
  readonly exchange?: () => Promise<Response>
  readonly user?: () => Promise<Response>
  readonly revoke?: (init?: RequestInit) => Promise<Response>
  /** Reauthenticate this login instead of starting a new sign-in. */
  readonly expectedLogin?: string
}

async function createAuthentication(
  t: TestContext,
  responses: IAuthenticationResponses = {}
) {
  const dataStore = new InMemoryStore()
  const secureStore = new AsyncInMemoryStore()
  const accountsStore = new AccountsStore(dataStore, secureStore)
  await accountsStore.getAll()
  t.after(API.setTokenProvider(accountsStore.resolveToken))
  const signInStore = new SignInStore(accountsStore)
  const results: SignInResult[] = []
  const authenticated: Account[] = []
  const stateSnapshots: string[] = []
  const revoked: string[] = []
  const disposeAuthentication = signInStore.onDidAuthenticate(account =>
    authenticated.push(account)
  )
  const disposeUpdates = signInStore.onDidUpdate(state =>
    stateSnapshots.push(JSON.stringify(state))
  )
  t.after(() => {
    disposeAuthentication.dispose()
    disposeUpdates.dispose()
    signInStore.reset()
  })
  const openInBrowser = t.mock.method(shell, 'openInBrowser', async () => true)
  const fetchMock = t.mock.method(
    globalThis,
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      assert.ok(typeof input === 'string')
      const url = new URL(input)
      if (url.hostname === 'central.github.com') {
        return responses.featureFlag?.() ?? Response.json({ enabled: true })
      }
      if (url.pathname === '/login/oauth/access_token') {
        return responses.exchange?.() ?? Response.json(oauthResponse)
      }
      if (init?.method === 'DELETE') {
        assert.strictEqual(input, `${endpoint}/applications//token`)
        assert.ok(typeof init.body === 'string')
        assert.deepStrictEqual(JSON.parse(init.body), {
          access_token: oauthResponse.access_token,
        })
        revoked.push(oauthResponse.access_token)
        return responses.revoke?.(init) ?? new Response(null, { status: 204 })
      }
      assert.strictEqual(
        new Headers(init?.headers).get('Authorization'),
        `Bearer ${oauthResponse.access_token}`
      )
      switch (url.pathname) {
        case '/user':
          return responses.user?.() ?? Response.json(userResponse)
        case '/user/emails':
          return Response.json([
            {
              email: 'octocat@example.com',
              primary: true,
              verified: true,
              visibility: null,
            },
          ])
        case '/desktop_internal/features':
          return Response.json({ features: [] })
        case '/graphql':
          return Response.json({
            data: {
              viewer: {
                copilotEndpoints: { api: 'https://api.githubcopilot.com' },
                copilotLicenseType: 'none',
                isCopilotDesktopEnabled: false,
              },
            },
          })
        default:
          throw new Error(`Unexpected test request: ${url.pathname}`)
      }
    }
  )

  const onResult = (result: SignInResult) => results.push(result)
  if (responses.expectedLogin === undefined) {
    signInStore.beginDotComSignIn(onResult)
  } else {
    signInStore.beginSignInForAccount(
      endpoint,
      responses.expectedLogin,
      onResult
    )
  }
  await signInStore.authenticateWithBrowser()
  fetchMock.mock.resetCalls()
  const state = signInStore.getState()
  assert.ok(state?.kind === SignInStep.Authentication)
  assert.ok(state.oauthState)
  const action = {
    name: 'oauth' as const,
    code: 'browser-authorization-code',
    state: state.oauthState.state,
  }
  return {
    accountsStore,
    dataStore,
    secureStore,
    signInStore,
    results,
    authenticated,
    stateSnapshots,
    revoked,
    action,
    fetchMock,
    openInBrowser,
  }
}

describe('OAuth API integration', () => {
  it('requests Copilot license information with the copilot_iap_max_sku GraphQL feature', async t => {
    const fetchMock = t.mock.method(
      globalThis,
      'fetch',
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        Response.json({
          data: {
            viewer: {
              copilotEndpoints: { api: 'https://api.githubcopilot.com' },
              copilotLicenseType: 'none',
              isCopilotDesktopEnabled: false,
            },
          },
        })
    )
    const api = new API(endpoint, 'test-token', undefined, false)

    await api.fetchUserCopilotInfo()

    assert.strictEqual(fetchMock.mock.callCount(), 1)
    const [url, init] = fetchMock.mock.calls[0].arguments
    assert.strictEqual(url, `${endpoint}/graphql`)
    const features = new Headers(init?.headers).get('GraphQL-Features')
    assert.deepStrictEqual(
      features
        ?.split(',')
        .map(feature => feature.trim())
        .sort(),
      ['copilot_iap_max_sku']
    )
  })

  for (const shortLived of [false, true]) {
    for (const [apiEndpoint, htmlHost, ghesVersion, supportsRefresh] of [
      [endpoint, 'github.com', undefined, true],
      [
        'https://enterprise-unknown.example.com/api/v3',
        'enterprise-unknown.example.com',
        undefined,
        false,
      ],
      [
        'https://enterprise-322.example.com/api/v3',
        'enterprise-322.example.com',
        '3.22.9',
        false,
      ],
      [
        'https://enterprise-323.example.com/api/v3',
        'enterprise-323.example.com',
        '3.23.0',
        true,
      ],
      ['https://api.customer.ghe.com', 'customer.ghe.com', undefined, true],
    ] as const) {
      it(`preserves scopes with short-lived tokens ${shortLived} at ${apiEndpoint}`, () => {
        if (ghesVersion !== undefined) {
          updateEndpointVersion(apiEndpoint, ghesVersion)
        }
        const url = new URL(
          getOAuthAuthorizationURL(
            apiEndpoint,
            'csrf-state',
            undefined,
            shortLived
          )
        )
        assert.strictEqual(url.pathname, '/login/oauth/authorize')
        assert.strictEqual(url.searchParams.get('state'), 'csrf-state')
        assert.deepStrictEqual(
          url.searchParams.get('scope')?.split(' '),
          shortLived && supportsRefresh
            ? ['repo', 'user', 'workflow', 'offline_access']
            : ['repo', 'user', 'workflow']
        )
        assert.strictEqual(url.hostname, htmlHost)
      })
    }
  }

  it('exchanges against the HTML endpoint and retains all credential metadata', async t => {
    const now = 1_700_000_000_000
    t.mock.timers.enable({ apis: ['Date'], now })
    t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
      assert.strictEqual(
        input,
        'https://enterprise.example.com/login/oauth/access_token'
      )
      return Response.json(oauthResponse)
    })
    assert.deepStrictEqual(
      await exchangeOAuthToken(
        getHTMLURL('https://enterprise.example.com/api/v3'),
        'browser-code'
      ),
      {
        accessToken: oauthResponse.access_token,
        refreshToken: oauthResponse.refresh_token,
        expiresAt: now + oauthResponse.expires_in * 1000,
        refreshTokenExpiresAt:
          now + oauthResponse.refresh_token_expires_in * 1000,
      }
    )
  })

  it('resolves the current token for every request made by a long-lived client', async t => {
    const suppliedTokens = ['first-current-token', 'second-current-token']
    const provider = t.mock.fn(
      async (actualEndpoint: string, token: string) => {
        assert.strictEqual(actualEndpoint, endpoint)
        assert.strictEqual(token, 'stale-snapshot')
        const resolved = suppliedTokens.shift()
        assert.ok(resolved)
        return resolved
      }
    )
    const cleanup = API.setTokenProvider(provider)
    t.after(cleanup)
    const authorization: Array<string | null> = []
    t.mock.method(
      globalThis,
      'fetch',
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        authorization.push(new Headers(init?.headers).get('Authorization'))
        return Response.json(userResponse)
      }
    )
    const api = new API(endpoint, 'stale-snapshot')
    await api.fetchAccount()
    await api.fetchAccount()
    assert.strictEqual(provider.mock.callCount(), 2)
    assert.deepStrictEqual(authorization, [
      'Bearer first-current-token',
      'Bearer second-current-token',
    ])
  })

  it('invalidates the token actually sent on 401 without replaying the request', async t => {
    const provider = t.mock.fn(async () => 'current-token')
    t.after(API.setTokenProvider(provider))
    const invalidated = t.mock.fn((_endpoint: string, _token: string) => {})
    t.after(API.onTokenInvalidated(invalidated))
    const fetchMock = t.mock.method(
      globalThis,
      'fetch',
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        assert.strictEqual(
          new Headers(init?.headers).get('Authorization'),
          'Bearer current-token'
        )
        return Response.json(
          { message: 'Bad credentials' },
          { status: 401, headers: { 'X-GitHub-Request-Id': 'test-request' } }
        )
      }
    )
    await assert.rejects(
      new API(endpoint, 'stale-snapshot').fetchAccount(),
      /Bad credentials/
    )
    assert.strictEqual(provider.mock.callCount(), 1)
    assert.strictEqual(fetchMock.mock.callCount(), 1)
    assert.strictEqual(invalidated.mock.callCount(), 1)
    assert.deepStrictEqual(invalidated.mock.calls[0].arguments, [
      endpoint,
      'current-token',
    ])
  })

  it('routes rejected API credentials to AccountsStore', async t => {
    const store = new AccountsStore(
      new InMemoryStore(),
      new AsyncInMemoryStore()
    )
    const account = new Account(
      'octocat',
      endpoint,
      'current-token',
      [],
      '',
      1,
      'Octocat'
    )
    await store.addAccount(account)
    t.after(API.setTokenProvider(store.resolveToken))
    t.after(API.onTokenInvalidated(store.handleTokenInvalidated))
    const invalidated = new Promise<Account>(resolve =>
      store.onTokenInvalidated(resolve)
    )
    t.mock.method(globalThis, 'fetch', async () =>
      Response.json(
        { message: 'Bad credentials' },
        { status: 401, headers: { 'X-GitHub-Request-Id': 'test-request' } }
      )
    )

    await assert.rejects(
      API.fromAccount(account).fetchAccount(),
      /Bad credentials/
    )
    assert.strictEqual((await invalidated).token, '')
    assert.deepStrictEqual(await store.getAll(), [])
  })

  it('does not send a request when credential resolution fails', async t => {
    t.after(
      API.setTokenProvider(async () => {
        throw new Error('Sign in required')
      })
    )
    const fetchMock = t.mock.method(globalThis, 'fetch', async () =>
      Response.json(userResponse)
    )
    await assert.rejects(
      new API(endpoint, 'stale-snapshot').fetchAccount(),
      /Sign in required/
    )
    assert.strictEqual(fetchMock.mock.callCount(), 0)
  })

  for (const headers of [
    new Headers(),
    new Headers({
      'X-GitHub-Request-Id': 'test-request',
      'X-GitHub-OTP': 'required; app',
    }),
  ]) {
    it('does not invalidate credentials for proxy or OTP-required 401 responses', async t => {
      t.after(API.setTokenProvider(async () => 'current-token'))
      const invalidated = t.mock.fn((_endpoint: string, _token: string) => {})
      t.after(API.onTokenInvalidated(invalidated))
      const fetchMock = t.mock.method(globalThis, 'fetch', async () =>
        Response.json({ message: 'Not authorized' }, { status: 401, headers })
      )
      await assert.rejects(
        new API(endpoint, 'stale-snapshot').fetchAccount(),
        /Not authorized/
      )
      assert.strictEqual(fetchMock.mock.callCount(), 1)
      assert.strictEqual(invalidated.mock.callCount(), 0)
    })
  }

  it('restores the previous token provider on cleanup', async t => {
    const restoreInitial = API.setTokenProvider(async () => 'original-provider')
    t.after(restoreInitial)
    const restorePrevious = API.setTokenProvider(
      async () => 'temporary-provider'
    )
    const authorization: Array<string | null> = []
    t.mock.method(
      globalThis,
      'fetch',
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        authorization.push(new Headers(init?.headers).get('Authorization'))
        return Response.json(userResponse)
      }
    )
    const api = new API(endpoint, 'snapshot')
    await api.fetchAccount()
    restorePrevious()
    await api.fetchAccount()
    assert.deepStrictEqual(authorization, [
      'Bearer temporary-provider',
      'Bearer original-provider',
    ])
  })
})

describe('OAuth sign-in integration', { timeout: 10_000 }, () => {
  for (const enabled of [false, true]) {
    it(`requests offline_access only when Central enables it (${enabled})`, async t => {
      const harness = await createAuthentication(t, {
        featureFlag: async () => Response.json({ enabled }),
      })
      const path = harness.openInBrowser.mock.calls[0].arguments[0]
      assert.ok(path)
      const url = new URL(path)
      assert.strictEqual(
        url.searchParams.get('scope')?.split(' ').includes('offline_access'),
        enabled
      )
    })
  }

  it('opens legacy sign-in when Central is unavailable', async t => {
    const harness = await createAuthentication(t, {
      featureFlag: async () => {
        throw new Error('Central unavailable')
      },
    })
    const path = harness.openInBrowser.mock.calls[0].arguments[0]
    assert.ok(path)
    const url = new URL(path)
    assert.deepStrictEqual(url.searchParams.get('scope')?.split(' '), [
      'repo',
      'user',
      'workflow',
    ])
  })

  for (const restart of [false, true]) {
    it(`does not open a stale browser after ${
      restart ? 'restarting' : 'cancelling'
    } during the rollout check`, async t => {
      const accounts = new AccountsStore(
        new InMemoryStore(),
        new AsyncInMemoryStore()
      )
      const store = new SignInStore(accounts)
      t.after(() => store.reset())
      const response = deferred<Response>()
      const started = deferred<void>()
      t.mock.method(globalThis, 'fetch', async () => {
        started.resolve()
        return response.promise
      })
      const openInBrowser = t.mock.method(
        shell,
        'openInBrowser',
        async () => true
      )
      store.beginDotComSignIn()
      const pending = store.authenticateWithBrowser()
      await started.promise
      if (restart) {
        store.beginDotComSignIn()
      } else {
        store.reset()
      }
      const state = store.getState()
      response.resolve(Response.json({ enabled: true }))
      await pending
      assert.strictEqual(store.getState(), state)
      assert.strictEqual(openInBrowser.mock.callCount(), 0)
    })
  }

  it('emits success only after saving credentials and keeps refresh secrets out of public state', async t => {
    const harness = await createAuthentication(t)
    const started = deferred<void>()
    const release = deferred<void>()
    const save = harness.secureStore.setItem.bind(harness.secureStore)
    const storage = t.mock.method(
      harness.secureStore,
      'setItem',
      async (key: string, login: string, value: string) => {
        started.resolve()
        await release.promise
        await save(key, login, value)
      }
    )
    const completion = harness.signInStore.resolveOAuthRequest(harness.action)
    await started.promise
    assert.strictEqual(harness.authenticated.length, 0)
    assert.strictEqual(harness.results.length, 0)
    assert.deepStrictEqual(await harness.accountsStore.getAll(), [])
    assert.strictEqual(
      harness.signInStore.getState()?.kind,
      SignInStep.Authentication
    )
    release.resolve()
    await completion
    await setImmediate()

    assert.strictEqual(harness.authenticated.length, 1)
    assert.strictEqual(harness.results.length, 1)
    assert.strictEqual(harness.results[0].kind, 'success')
    assert.strictEqual(harness.signInStore.getState()?.kind, SignInStep.Success)
    assert.strictEqual(storage.mock.callCount(), 1)
    const [key, login, value] = storage.mock.calls[0].arguments
    assert.ok(value !== undefined)
    assert.strictEqual(await harness.secureStore.getItem(key, login), value)
    assert.ok(value.includes(oauthResponse.refresh_token))
    assert.ok(value.includes(oauthResponse.access_token))
    assert.strictEqual(harness.fetchMock.mock.callCount(), 5)
    assert.deepStrictEqual(harness.revoked, [])

    for (const publicState of [
      ...harness.stateSnapshots,
      JSON.stringify(harness.authenticated),
      JSON.stringify(harness.results),
      JSON.stringify(await harness.accountsStore.getAll()),
      harness.dataStore.getItem('users'),
    ]) {
      assert.ok(!publicState.includes(oauthResponse.refresh_token))
      assert.ok(!publicState.includes('refreshToken'))
      assert.ok(!publicState.includes('browser-authorization-code'))
    }
    assert.ok(
      !harness.dataStore.getItem('users').includes(oauthResponse.access_token)
    )
  })

  it('reports storage failure without emitting authentication success', async t => {
    const harness = await createAuthentication(t)
    t.mock.method(harness.secureStore, 'setItem', async () => {
      throw new Error(
        `Secure storage unavailable: ${oauthResponse.refresh_token}`
      )
    })
    await harness.signInStore.resolveOAuthRequest(harness.action)
    await setImmediate()
    const state = harness.signInStore.getState()
    assert.ok(state?.kind === SignInStep.Authentication)
    assert.ok(state.error)
    assert.strictEqual(state.loading, false)
    assert.deepStrictEqual(harness.authenticated, [])
    assert.deepStrictEqual(harness.results, [])
    assert.deepStrictEqual(await harness.accountsStore.getAll(), [])
    assert.ok(!state.error.message.includes(oauthResponse.refresh_token))
    assert.deepStrictEqual(harness.revoked, [oauthResponse.access_token])
  })

  it('rejects a different identity during reauthentication before saving it', async t => {
    const harness = await createAuthentication(t, { expectedLogin: 'mona' })
    await harness.signInStore.resolveOAuthRequest(harness.action)
    await setImmediate()

    const state = harness.signInStore.getState()
    assert.ok(state?.kind === SignInStep.Authentication)
    assert.match(
      state.error?.message ?? '',
      /Please sign in as mona on github\.com/
    )
    assert.strictEqual(state.loading, false)
    assert.strictEqual(state.expectedLogin, 'mona')
    assert.deepStrictEqual(harness.authenticated, [])
    assert.deepStrictEqual(harness.results, [])
    assert.deepStrictEqual(await harness.accountsStore.getAll(), [])
    assert.deepStrictEqual(harness.revoked, [oauthResponse.access_token])
  })

  it('accepts the expected identity case-insensitively', async t => {
    const harness = await createAuthentication(t, { expectedLogin: 'OCTOCAT' })
    await harness.signInStore.resolveOAuthRequest(harness.action)
    await setImmediate()

    assert.strictEqual(harness.signInStore.getState()?.kind, SignInStep.Success)
    assert.strictEqual(harness.results.length, 1)
    assert.strictEqual(harness.results[0].kind, 'success')
    assert.deepStrictEqual(
      (await harness.accountsStore.getAll()).map(a => a.login),
      ['octocat']
    )
    assert.deepStrictEqual(harness.revoked, [])
  })

  it('ignores duplicate OAuth callbacks while exchange is in flight', async t => {
    const response = deferred<Response>()
    const harness = await createAuthentication(t, {
      exchange: () => response.promise,
    })
    const first = harness.signInStore.resolveOAuthRequest(harness.action)
    await harness.signInStore.resolveOAuthRequest(harness.action)
    assert.strictEqual(harness.fetchMock.mock.callCount(), 1)
    response.resolve(Response.json(oauthResponse))
    await first
    await setImmediate()
    await harness.signInStore.resolveOAuthRequest(harness.action)
    assert.strictEqual(harness.authenticated.length, 1)
    assert.strictEqual(harness.results.length, 1)
    assert.strictEqual(harness.fetchMock.mock.callCount(), 5)
  })

  it('does not save or authenticate after cancellation during code exchange', async t => {
    const response = deferred<Response>()
    const harness = await createAuthentication(t, {
      exchange: () => response.promise,
    })
    const storage = t.mock.method(harness.secureStore, 'setItem')
    const completion = harness.signInStore.resolveOAuthRequest(harness.action)
    harness.signInStore.reset()
    response.resolve(Response.json(oauthResponse))
    await completion
    await setImmediate()
    assert.strictEqual(harness.signInStore.getState(), null)
    assert.deepStrictEqual(harness.results, [{ kind: 'cancelled' }])
    assert.deepStrictEqual(harness.authenticated, [])
    assert.strictEqual(storage.mock.callCount(), 0)
    assert.strictEqual(harness.fetchMock.mock.callCount(), 2)
    assert.deepStrictEqual(harness.revoked, [oauthResponse.access_token])
  })

  it('keeps credentials whose save began before cancellation', async t => {
    const harness = await createAuthentication(t)
    const started = deferred<void>()
    const release = deferred<void>()
    const save = harness.secureStore.setItem.bind(harness.secureStore)
    const storage = t.mock.method(
      harness.secureStore,
      'setItem',
      async (key: string, login: string, value: string) => {
        started.resolve()
        await release.promise
        await save(key, login, value)
      }
    )
    const completion = harness.signInStore.resolveOAuthRequest(harness.action)
    await started.promise
    harness.signInStore.reset()
    release.resolve()
    await completion
    await setImmediate()
    const [key, login] = storage.mock.calls[0].arguments
    assert.notStrictEqual(await harness.secureStore.getItem(key, login), null)
    assert.deepStrictEqual(
      (await harness.accountsStore.getAll()).map(a => a.token),
      [oauthResponse.access_token]
    )
    assert.deepStrictEqual(harness.authenticated, [])
    assert.deepStrictEqual(harness.results, [{ kind: 'cancelled' }])
    assert.strictEqual(harness.signInStore.getState(), null)
    assert.deepStrictEqual(harness.revoked, [])
  })

  it('revokes credentials after cancellation during profile lookup', async t => {
    const started = deferred<void>()
    const response = deferred<Response>()
    const harness = await createAuthentication(t, {
      user: () => {
        started.resolve()
        return response.promise
      },
    })
    const completion = harness.signInStore.resolveOAuthRequest(harness.action)
    await started.promise
    harness.signInStore.reset()
    response.resolve(Response.json(userResponse))
    await completion
    await setImmediate()
    assert.deepStrictEqual(harness.revoked, [oauthResponse.access_token])
    assert.deepStrictEqual(await harness.accountsStore.getAll(), [])
    assert.deepStrictEqual(harness.results, [{ kind: 'cancelled' }])
    assert.deepStrictEqual(harness.authenticated, [])
  })

  it('revokes credentials when profile lookup fails', async t => {
    const harness = await createAuthentication(t, {
      user: async () =>
        Response.json({ message: 'Profile unavailable' }, { status: 500 }),
    })
    await harness.signInStore.resolveOAuthRequest(harness.action)
    await setImmediate()
    const state = harness.signInStore.getState()
    assert.ok(state?.kind === SignInStep.Authentication)
    assert.match(state.error?.message ?? '', /Profile unavailable/)
    assert.strictEqual(state.loading, false)
    assert.deepStrictEqual(harness.revoked, [oauthResponse.access_token])
    assert.deepStrictEqual(await harness.accountsStore.getAll(), [])
    assert.deepStrictEqual(harness.authenticated, [])
  })

  it('does not revoke credentials when the code exchange fails', async t => {
    const harness = await createAuthentication(t, {
      exchange: async () => new Response('Unavailable', { status: 502 }),
    })
    await harness.signInStore.resolveOAuthRequest(harness.action)
    await setImmediate()
    const state = harness.signInStore.getState()
    assert.ok(state?.kind === SignInStep.Authentication)
    assert.ok(state.error)
    assert.strictEqual(state.loading, false)
    assert.deepStrictEqual(harness.revoked, [])
    assert.strictEqual(harness.fetchMock.mock.callCount(), 1)
  })

  for (const { errorCode, expectedMessage } of [
    {
      errorCode: 'unverified_user_email',
      expectedMessage:
        'Your GitHub account must have a verified primary email address. Please verify your primary email address in your GitHub settings and try again.',
    },
    {
      errorCode: 'bad_verification_code',
      expectedMessage:
        'The sign-in authorization code is invalid or has expired. Please try signing in again.',
    },
  ]) {
    it(`surfaces actionable sign-in error for ${errorCode} without leaking server description`, async t => {
      const harness = await createAuthentication(t, {
        exchange: async () =>
          Response.json({
            error: errorCode,
            error_description: 'secret-server-description',
          }),
      })
      await harness.signInStore.resolveOAuthRequest(harness.action)
      await setImmediate()
      const state = harness.signInStore.getState()
      assert.ok(state?.kind === SignInStep.Authentication)
      assert.strictEqual(state.error?.message, expectedMessage)
      assert.ok(!state.error?.message.includes('secret-server-description'))
      assert.strictEqual(state.loading, false)
      assert.deepStrictEqual(harness.authenticated, [])
      assert.deepStrictEqual(harness.results, [])
      assert.deepStrictEqual(await harness.accountsStore.getAll(), [])
      assert.deepStrictEqual(harness.revoked, [])
    })
  }

  it('does not revoke installed credentials when publication cancels the sign-in flow', async t => {
    const harness = await createAuthentication(t)
    const subscription = harness.accountsStore.onDidUpdate(accounts => {
      if (accounts.length > 0) {
        harness.signInStore.reset()
      }
    })
    t.after(() => subscription.dispose())
    await harness.signInStore.resolveOAuthRequest(harness.action)
    await setImmediate()
    assert.deepStrictEqual(harness.results, [{ kind: 'cancelled' }])
    assert.deepStrictEqual(harness.authenticated, [])
    assert.strictEqual(
      (await harness.accountsStore.getAll())[0].token,
      oauthResponse.access_token
    )
    assert.deepStrictEqual(harness.revoked, [])
  })

  it('revokes only the abandoned credential when another account is installed', async t => {
    const response = deferred<Response>()
    const harness = await createAuthentication(t, {
      exchange: () => response.promise,
    })
    const completion = harness.signInStore.resolveOAuthRequest(harness.action)
    harness.signInStore.reset()
    const replacement = new Account(
      'other',
      endpoint,
      'replacement-token',
      [],
      '',
      2,
      'Other'
    )
    await harness.accountsStore.addAccount(replacement)
    response.resolve(Response.json(oauthResponse))
    await completion
    await setImmediate()
    assert.deepStrictEqual(harness.revoked, [oauthResponse.access_token])
    assert.deepStrictEqual(await harness.accountsStore.getAll(), [replacement])
    assert.strictEqual(
      (await harness.accountsStore.getAccountWithFreshToken(replacement)).token,
      replacement.token
    )
  })

  it('finishes a failed sign-in without waiting for stalled cleanup and aborts cleanup at its deadline', async t => {
    const stalled = deferred<Response>()
    t.after(() => stalled.resolve(new Response(null, { status: 204 })))
    let signal: AbortSignal | null | undefined
    const harness = await createAuthentication(t, {
      user: async () =>
        Response.json({ message: 'Profile unavailable' }, { status: 500 }),
      revoke: init => {
        signal = init?.signal
        return stalled.promise
      },
    })
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const warnings = t.mock.method(log, 'warn')
    await harness.signInStore.resolveOAuthRequest(harness.action)
    await setImmediate()
    const state = harness.signInStore.getState()
    assert.ok(state?.kind === SignInStep.Authentication)
    assert.strictEqual(state.loading, false)
    assert.match(state.error?.message ?? '', /Profile unavailable/)
    assert.deepStrictEqual(harness.revoked, [oauthResponse.access_token])
    t.mock.timers.tick(29_999)
    assert.strictEqual(signal?.aborted, false)
    t.mock.timers.tick(1)
    await setImmediate()
    assert.strictEqual(signal?.aborted, true)
    assert.strictEqual(harness.signInStore.getState(), state)
    assert.strictEqual(
      warnings.mock.calls.filter(
        call =>
          call.arguments[0] === 'Unable to revoke unused OAuth credentials.'
      ).length,
      1
    )
  })

  for (const rejects of [false, true]) {
    it(`keeps storage failure actionable when cleanup fails (rejects: ${rejects})`, async t => {
      const harness = await createAuthentication(t, {
        revoke: async () => {
          if (rejects) {
            throw new Error('Cleanup unavailable')
          }
          return new Response(null, { status: 503 })
        },
      })
      const warnings = t.mock.method(log, 'warn')
      t.mock.method(harness.secureStore, 'setItem', async () => {
        throw new Error('Keychain locked')
      })
      await harness.signInStore.resolveOAuthRequest(harness.action)
      await setImmediate()
      const state = harness.signInStore.getState()
      assert.ok(state?.kind === SignInStep.Authentication)
      assert.strictEqual(state.loading, false)
      assert.match(state.error?.message ?? '', /Unable to save/)
      assert.deepStrictEqual(harness.revoked, [oauthResponse.access_token])
      assert.deepStrictEqual(harness.authenticated, [])
      assert.deepStrictEqual(
        warnings.mock.calls.map(call => call.arguments),
        [['Unable to revoke unused OAuth credentials.']]
      )
    })
  }

  it('rejects mismatched OAuth state without issuing requests', async t => {
    const harness = await createAuthentication(t)
    await harness.signInStore.resolveOAuthRequest({
      ...harness.action,
      state: 'another-session',
    })
    assert.strictEqual(harness.fetchMock.mock.callCount(), 0)
    assert.deepStrictEqual(harness.results, [])
    assert.deepStrictEqual(harness.authenticated, [])
  })

  it('requests offline_access and signs in with refreshable credentials on GHES >= 3.23', async t => {
    const ghesEndpoint = 'https://ghes-323-signin.example.com/api/v3'
    const dataStore = new InMemoryStore()
    const secureStore = new AsyncInMemoryStore()
    const accountsStore = new AccountsStore(dataStore, secureStore)
    await accountsStore.getAll()
    t.after(API.setTokenProvider(accountsStore.resolveToken))
    const signInStore = new SignInStore(accountsStore)
    const results: SignInResult[] = []
    t.after(() => signInStore.reset())

    const openInBrowser = t.mock.method(
      shell,
      'openInBrowser',
      async () => true
    )
    t.mock.method(
      globalThis,
      'fetch',
      async (input: RequestInfo | URL, init?: RequestInit) => {
        assert.ok(typeof input === 'string')
        const url = new URL(input)
        if (url.hostname === 'central.github.com') {
          return Response.json({ enabled: true })
        }
        if (url.pathname === '/api/v3/meta') {
          assert.strictEqual(init?.method, 'HEAD')
          return new Response(null, {
            status: 200,
            headers: { 'x-github-enterprise-version': '3.23.0' },
          })
        }
        if (url.pathname === '/login/oauth/access_token') {
          return Response.json(oauthResponse)
        }
        switch (url.pathname) {
          case '/api/v3/user':
            return Response.json(userResponse)
          case '/api/v3/user/emails':
            return Response.json([
              {
                email: 'octocat@example.com',
                primary: true,
                verified: true,
                visibility: null,
              },
            ])
          case '/api/v3/desktop_internal/features':
            return Response.json({ features: [] })
          case '/api/v3/graphql':
            return Response.json({
              data: {
                viewer: {
                  copilotEndpoints: { api: 'https://api.githubcopilot.com' },
                  copilotLicenseType: 'none',
                  isCopilotDesktopEnabled: false,
                },
              },
            })
          default:
            throw new Error(`Unexpected test request: ${url.pathname}`)
        }
      }
    )

    signInStore.beginSignInForAccount(ghesEndpoint, 'octocat', result =>
      results.push(result)
    )
    await signInStore.authenticateWithBrowser()

    assert.strictEqual(openInBrowser.mock.callCount(), 1)
    const rawAuthUrl = openInBrowser.mock.calls[0].arguments[0]
    assert.ok(typeof rawAuthUrl === 'string')
    const authUrl = new URL(rawAuthUrl)
    assert.deepStrictEqual(authUrl.searchParams.get('scope')?.split(' '), [
      'repo',
      'user',
      'workflow',
      'offline_access',
    ])

    const state = signInStore.getState()
    assert.ok(state?.kind === SignInStep.Authentication)
    assert.ok(state.oauthState)
    await signInStore.resolveOAuthRequest({
      name: 'oauth',
      code: 'browser-code',
      state: state.oauthState.state,
    })
    await setImmediate()

    assert.strictEqual(signInStore.getState()?.kind, SignInStep.Success)
    assert.strictEqual(results.length, 1)
    assert.strictEqual(results[0].kind, 'success')
    const [account] = await accountsStore.getAll()
    assert.strictEqual(account.endpoint, ghesEndpoint)
    assert.strictEqual(account.token, oauthResponse.access_token)
  })

  it('signs in to GHES < 3.23 without requesting offline_access or logging a warning', async t => {
    const ghesEndpoint = 'https://ghes-322-signin.example.com/api/v3'
    const dataStore = new InMemoryStore()
    const secureStore = new AsyncInMemoryStore()
    const accountsStore = new AccountsStore(dataStore, secureStore)
    await accountsStore.getAll()
    t.after(API.setTokenProvider(accountsStore.resolveToken))
    const signInStore = new SignInStore(accountsStore)
    const results: SignInResult[] = []
    t.after(() => signInStore.reset())

    const openInBrowser = t.mock.method(
      shell,
      'openInBrowser',
      async () => true
    )
    const warn = t.mock.method(log, 'warn')
    t.mock.method(
      globalThis,
      'fetch',
      async (input: RequestInfo | URL, init?: RequestInit) => {
        assert.ok(typeof input === 'string')
        const url = new URL(input)
        if (url.pathname === '/api/v3/meta') {
          assert.strictEqual(init?.method, 'HEAD')
          return new Response(null, {
            status: 200,
            headers: { 'x-github-enterprise-version': '3.22.9' },
          })
        }
        if (url.pathname === '/login/oauth/access_token') {
          return Response.json({ access_token: 'plain-ghes-token' })
        }
        switch (url.pathname) {
          case '/api/v3/user':
            return Response.json(userResponse)
          case '/api/v3/user/emails':
            return Response.json([
              {
                email: 'octocat@example.com',
                primary: true,
                verified: true,
                visibility: null,
              },
            ])
          case '/api/v3/desktop_internal/features':
            return Response.json({ features: [] })
          case '/api/v3/graphql':
            return Response.json({
              data: {
                viewer: {
                  copilotEndpoints: { api: 'https://api.githubcopilot.com' },
                  copilotLicenseType: 'none',
                  isCopilotDesktopEnabled: false,
                },
              },
            })
          default:
            throw new Error(`Unexpected test request: ${url.pathname}`)
        }
      }
    )

    signInStore.beginSignInForAccount(ghesEndpoint, 'octocat', result =>
      results.push(result)
    )
    await signInStore.authenticateWithBrowser()

    assert.strictEqual(openInBrowser.mock.callCount(), 1)
    const rawAuthUrl = openInBrowser.mock.calls[0].arguments[0]
    assert.ok(typeof rawAuthUrl === 'string')
    const authUrl = new URL(rawAuthUrl)
    assert.deepStrictEqual(authUrl.searchParams.get('scope')?.split(' '), [
      'repo',
      'user',
      'workflow',
    ])

    const state = signInStore.getState()
    assert.ok(state?.kind === SignInStep.Authentication)
    assert.ok(state.oauthState)
    await signInStore.resolveOAuthRequest({
      name: 'oauth',
      code: 'browser-code',
      state: state.oauthState.state,
    })
    await setImmediate()

    assert.strictEqual(signInStore.getState()?.kind, SignInStep.Success)
    assert.strictEqual(results.length, 1)
    assert.strictEqual(results[0].kind, 'success')
    assert.deepStrictEqual(
      warn.mock.calls.map(call => call.arguments),
      []
    )
  })

  it('does not open the browser if sign-in is cancelled during the GHES /meta probe', async t => {
    const ghesEndpoint = 'https://ghes-cancel-probe.example.com/api/v3'
    const dataStore = new InMemoryStore()
    const secureStore = new AsyncInMemoryStore()
    const accountsStore = new AccountsStore(dataStore, secureStore)
    await accountsStore.getAll()
    const signInStore = new SignInStore(accountsStore)
    t.after(() => signInStore.reset())

    const openInBrowser = t.mock.method(
      shell,
      'openInBrowser',
      async () => true
    )
    const probe = deferred<Response>()
    t.mock.method(globalThis, 'fetch', () => probe.promise)

    signInStore.beginSignInForAccount(ghesEndpoint, 'octocat')
    const pending = signInStore.authenticateWithBrowser()
    signInStore.reset()
    probe.resolve(
      new Response(null, {
        status: 200,
        headers: { 'x-github-enterprise-version': '3.23.0' },
      })
    )
    await pending

    assert.strictEqual(openInBrowser.mock.callCount(), 0)
    assert.strictEqual(signInStore.getState(), null)
  })
})
