import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { Account } from '../../src/models/account'
import {
  AccountRequiresSignInError,
  CredentialSessions,
  TokenRefreshEvent,
} from '../../src/lib/credential-sessions'
import {
  IOAuthToken,
  OAuthRefreshRejectedError,
  OAuthTokenResponseError,
  OAuthTokenRequestError,
  TokenRefreshFailureKind,
} from '../../src/lib/oauth-token'
import { deserializeAccountCredential } from '../../src/lib/account-credential'
import { getKeyForAccount } from '../../src/lib/auth'
import { AsyncInMemoryStore } from '../helpers/stores'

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
const expiring: IOAuthToken = {
  accessToken: account.token,
  refreshToken: 'old-refresh',
  expiresAt: now + 1_000,
  refreshTokenExpiresAt: now + 100_000_000,
}
const renewed: IOAuthToken = {
  accessToken: 'new-access',
  refreshToken: 'new-refresh',
  expiresAt: now + 28_800_000,
  refreshTokenExpiresAt: now + 200_000_000,
}

function setup(
  renew: (endpoint: string, token: string) => Promise<IOAuthToken> = async () =>
    renewed,
  clock = () => now
) {
  const secure = new AsyncInMemoryStore()
  const signedOut: Account[] = []
  const renewals: Array<[string, string]> = []
  const revoked: string[] = []
  const refreshEvents: TokenRefreshEvent[] = []
  const sessions: CredentialSessions = new CredentialSessions(
    secure,
    {
      requireSignIn: async a => {
        sessions.retire(a)
        signedOut.push(a)
        return a
      },
      onTokenRenewed: (a, token) => renewals.push([a.login, token]),
      onSignedIn: () => {},
      onTokenRefreshEvent: event => refreshEvents.push(event),
    },
    renew,
    clock,
    async a => {
      revoked.push(a.token)
      return true
    }
  )
  return { sessions, secure, signedOut, renewals, revoked, refreshEvents }
}

describe('CredentialSessions token refresh lifecycle events', () => {
  const failureKinds: ReadonlyArray<TokenRefreshFailureKind> = [
    'timeout',
    'network',
    'rateLimited',
    'server',
    'otherHttp',
    'otherOAuth',
    'unknown',
  ]

  for (const failureKind of failureKinds) {
    it(`notifies one ${failureKind} transient failure for concurrent token requests`, async () => {
      const { sessions, refreshEvents, signedOut } = setup(async () => {
        throw new OAuthTokenRequestError(failureKind)
      })
      sessions.restore(account, expiring)
      const results = await Promise.allSettled([
        sessions.getFreshToken(account),
        sessions.getFreshToken(account),
      ])
      assert.ok(
        results.every(
          result =>
            result.status === 'rejected' &&
            result.reason instanceof Error &&
            result.reason.message ===
              'Unable to renew your GitHub session. Check your connection and try again shortly.'
        )
      )
      assert.deepEqual(refreshEvents, [
        { kind: 'attempt' },
        { kind: 'transient-failure', failureKind },
      ])
      assert.deepEqual(signedOut, [])
      assert.equal(sessions.trackToken(account)(), expiring.accessToken)
    })
  }

  it('counts one attempt and success for concurrent callers only after installation', async () => {
    let complete: (credential: IOAuthToken) => void = () => {
      throw new Error('Renewal not started')
    }
    const pending = new Promise<IOAuthToken>(resolve => {
      complete = resolve
    })
    const { sessions, refreshEvents } = setup(() => pending)
    sessions.restore(account, expiring)
    const tokens = Promise.all([
      sessions.getFreshToken(account),
      sessions.resolveToken(account.endpoint, account.token),
      sessions.createTokenGetter(account)(),
    ])
    assert.deepEqual(refreshEvents, [{ kind: 'attempt' }])
    complete(renewed)
    await tokens
    assert.deepEqual(refreshEvents, [{ kind: 'attempt' }, { kind: 'success' }])
    assert.equal(sessions.trackToken(account)(), renewed.accessToken)
  })

  it('does not record token lookups, plain tokens, or still-valid credentials', async () => {
    const { sessions, refreshEvents } = setup()
    sessions.restore(account, renewed)
    await sessions.getFreshToken(account)
    sessions.restore(account, { accessToken: account.token })
    await sessions.getFreshToken(account)
    assert.deepEqual(refreshEvents, [])
  })

  it('counts transient failures and subsequent successful retries separately', async () => {
    let attempts = 0
    const { sessions, refreshEvents, signedOut } = setup(async () => {
      if (attempts++ === 0) {
        throw new Error('offline')
      }
      return renewed
    })
    sessions.restore(account, expiring)
    await assert.rejects(sessions.getFreshToken(account), /Unable to renew/)
    assert.deepEqual(refreshEvents, [
      { kind: 'attempt' },
      { kind: 'transient-failure', failureKind: 'unknown' },
    ])
    assert.deepEqual(signedOut, [])
    await sessions.getFreshToken(account)
    assert.deepEqual(refreshEvents, [
      { kind: 'attempt' },
      { kind: 'transient-failure', failureKind: 'unknown' },
      { kind: 'attempt' },
      { kind: 'success' },
    ])
  })

  for (const error of [
    new OAuthRefreshRejectedError(),
    new OAuthTokenResponseError(),
  ]) {
    it(`groups ${error.name} as a non-transient failure with one required sign-in`, async () => {
      const { sessions, refreshEvents } = setup(async () => {
        throw error
      })
      sessions.restore(account, expiring)
      const results = await Promise.allSettled([
        sessions.getFreshToken(account),
        sessions.getFreshToken(account),
      ])
      assert.ok(results.every(result => result.status === 'rejected'))
      assert.deepEqual(refreshEvents, [
        { kind: 'attempt' },
        { kind: 'non-transient-failure' },
        { kind: 'required-sign-in' },
      ])
    })
  }

  for (const rejected of [false, true]) {
    it(`counts only abandonment when a retired session's exchange ${
      rejected ? 'fails' : 'succeeds'
    }`, async () => {
      let complete: () => void = () => {
        throw new Error('Renewal not started')
      }
      const pending = new Promise<IOAuthToken>((resolve, reject) => {
        complete = () =>
          rejected ? reject(new OAuthRefreshRejectedError()) : resolve(renewed)
      })
      const { sessions, refreshEvents } = setup(() => pending)
      sessions.restore(account, expiring)
      const failure = assert.rejects(sessions.getFreshToken(account))
      sessions.retire(account)
      complete()
      await failure
      assert.deepEqual(refreshEvents, [
        { kind: 'attempt' },
        { kind: 'abandoned' },
      ])
    })
  }

  it('counts abandonment after sign-in replacement instead of attributing success to the new session', async () => {
    let complete: (credential: IOAuthToken) => void = () => {
      throw new Error('Renewal not started')
    }
    const pending = new Promise<IOAuthToken>(resolve => {
      complete = resolve
    })
    const { sessions, refreshEvents } = setup(() => pending)
    sessions.restore(account, expiring)
    const failure = assert.rejects(
      sessions.getFreshToken(account),
      AccountRequiresSignInError
    )
    const replacement = await sessions.add(account, {
      ...renewed,
      accessToken: 'replacement-access',
    })
    complete(renewed)
    await failure
    assert.deepEqual(refreshEvents, [
      { kind: 'attempt' },
      { kind: 'abandoned' },
    ])
    assert.equal(await sessions.getFreshToken(replacement), replacement.token)
  })

  it('does not count success before a renewed credential is saved', async t => {
    const { sessions, secure, refreshEvents } = setup()
    sessions.restore(account, expiring)
    let finish: () => void = () => {
      throw new Error('Save not started')
    }
    const started = new Promise<void>(resolve => {
      t.mock.method(secure, 'setItem', () => {
        resolve()
        return new Promise<void>(complete => {
          finish = complete
        })
      })
    })
    const token = sessions.getFreshToken(account)
    await started
    assert.deepEqual(refreshEvents, [{ kind: 'attempt' }])
    sessions.retire(account)
    finish()
    await assert.rejects(token, AccountRequiresSignInError)
    assert.deepEqual(refreshEvents, [
      { kind: 'attempt' },
      { kind: 'abandoned' },
    ])
  })

  it('counts required sign-in but no success or persistence-failure metric when secure storage fails', async t => {
    const { sessions, secure, refreshEvents } = setup()
    sessions.restore(account, expiring)
    t.mock.method(secure, 'setItem', async () => {
      throw new Error('storage unavailable')
    })
    await assert.rejects(sessions.getFreshToken(account), /Unable to save/)
    assert.deepEqual(refreshEvents, [
      { kind: 'attempt' },
      { kind: 'required-sign-in' },
    ])
  })

  it('does not count debug override renewals, but resumes reporting after renewal', async t => {
    const previous = process.env.GITHUB_DESKTOP_PREVIEW_FEATURES
    process.env.GITHUB_DESKTOP_PREVIEW_FEATURES = '1'
    t.after(() => {
      if (previous === undefined) {
        delete process.env.GITHUB_DESKTOP_PREVIEW_FEATURES
      } else {
        process.env.GITHUB_DESKTOP_PREVIEW_FEATURES = previous
      }
    })
    let clock = now
    const { sessions, refreshEvents } = setup(
      async () => renewed,
      () => clock
    )
    sessions.restore(account, renewed)
    sessions.setTokenExpirationForTesting(account, now - 1)
    await sessions.getFreshToken(account)
    assert.deepEqual(refreshEvents, [])
    clock = renewed.expiresAt ?? now
    await sessions.getFreshToken(account)
    assert.deepEqual(refreshEvents, [{ kind: 'attempt' }, { kind: 'success' }])
  })

  it('records normal renewals after resetting an override', async t => {
    const previous = process.env.GITHUB_DESKTOP_PREVIEW_FEATURES
    process.env.GITHUB_DESKTOP_PREVIEW_FEATURES = '1'
    t.after(() => {
      if (previous === undefined) {
        delete process.env.GITHUB_DESKTOP_PREVIEW_FEATURES
      } else {
        process.env.GITHUB_DESKTOP_PREVIEW_FEATURES = previous
      }
    })
    const { sessions, refreshEvents } = setup()
    sessions.restore(account, expiring)
    sessions.setTokenExpirationForTesting(account, now + 8 * 60 * 60_000)
    sessions.setTokenExpirationForTesting(account, undefined)
    await sessions.getFreshToken(account)
    assert.deepEqual(refreshEvents, [{ kind: 'attempt' }, { kind: 'success' }])
  })

  it('excludes non-transient failures and forced sign-ins during debug override testing', async t => {
    const previous = process.env.GITHUB_DESKTOP_PREVIEW_FEATURES
    process.env.GITHUB_DESKTOP_PREVIEW_FEATURES = '1'
    t.after(() => {
      if (previous === undefined) {
        delete process.env.GITHUB_DESKTOP_PREVIEW_FEATURES
      } else {
        process.env.GITHUB_DESKTOP_PREVIEW_FEATURES = previous
      }
    })
    const { sessions, signedOut, refreshEvents } = setup(async () => {
      throw new OAuthRefreshRejectedError()
    })
    sessions.restore(account, renewed)
    sessions.setTokenExpirationForTesting(account, now - 1)
    await assert.rejects(
      sessions.getFreshToken(account),
      OAuthRefreshRejectedError
    )
    assert.deepEqual(refreshEvents, [])
    assert.equal(signedOut.length, 1)
  })

  it('does not notify a transient subtype for a retired session', async () => {
    let fail: (error: Error) => void = () => {
      throw new Error('Refresh not started')
    }
    const pending = new Promise<IOAuthToken>((_resolve, reject) => {
      fail = reject
    })
    const { sessions, refreshEvents } = setup(() => pending)
    sessions.restore(account, expiring)
    const request = assert.rejects(sessions.getFreshToken(account))
    sessions.retire(account)
    fail(new OAuthTokenRequestError('timeout'))
    await request
    assert.deepEqual(refreshEvents, [
      { kind: 'attempt' },
      { kind: 'abandoned' },
    ])
  })

  it('suppresses typed transient failure events from debug expiry overrides', async t => {
    const previous = process.env.GITHUB_DESKTOP_PREVIEW_FEATURES
    process.env.GITHUB_DESKTOP_PREVIEW_FEATURES = '1'
    t.after(() => {
      if (previous === undefined) {
        delete process.env.GITHUB_DESKTOP_PREVIEW_FEATURES
      } else {
        process.env.GITHUB_DESKTOP_PREVIEW_FEATURES = previous
      }
    })
    const { sessions, refreshEvents, signedOut } = setup(async () => {
      throw new OAuthTokenRequestError('network')
    })
    sessions.restore(account, renewed)
    sessions.setTokenExpirationForTesting(account, now - 1)
    await assert.rejects(sessions.getFreshToken(account), /Unable to renew/)
    assert.deepEqual(refreshEvents, [])
    assert.deepEqual(signedOut, [])
  })
})

describe('CredentialSessions test expiration overrides', () => {
  let previousPreview: string | undefined

  beforeEach(() => {
    previousPreview = process.env.GITHUB_DESKTOP_PREVIEW_FEATURES
    process.env.GITHUB_DESKTOP_PREVIEW_FEATURES = '1'
  })

  afterEach(() => {
    if (previousPreview === undefined) {
      delete process.env.GITHUB_DESKTOP_PREVIEW_FEATURES
    } else {
      process.env.GITHUB_DESKTOP_PREVIEW_FEATURES = previousPreview
    }
  })

  it('changes local expiry without renewing, exposing tokens, or writing storage', async () => {
    const { sessions, secure, renewals } = setup()
    await sessions.add(account, renewed)
    const saved = await secure.getItem(getKeyForAccount(account), account.login)
    const getter = sessions.createTokenGetter(account, 0)
    const expiration = sessions.setTokenExpirationForTesting(
      account,
      now + 300_000
    )

    assert.deepEqual(expiration, {
      isRefreshable: true,
      expiresAt: now + 300_000,
      originalExpiresAt: renewed.expiresAt,
      isOverridden: true,
    })
    assert.deepEqual(await getter(), {
      accessToken: renewed.accessToken,
      expiresAt: now + 300_000,
    })
    assert.deepEqual(renewals, [])
    assert.equal(
      await secure.getItem(getKeyForAccount(account), account.login),
      saved
    )
  })

  it('restores the original expiry after several overrides', () => {
    const { sessions } = setup()
    sessions.restore(account, renewed)
    sessions.setTokenExpirationForTesting(account, now + 600_000)
    sessions.setTokenExpirationForTesting(account, now + 3_600_000)

    assert.deepEqual(
      sessions.setTokenExpirationForTesting(account, undefined),
      {
        isRefreshable: true,
        expiresAt: renewed.expiresAt,
        originalExpiresAt: renewed.expiresAt,
        isOverridden: false,
      }
    )
  })

  it('restores an originally unknown expiry', () => {
    const { sessions } = setup()
    sessions.restore(account, {
      accessToken: account.token,
      refreshToken: 'refresh',
    })
    sessions.setTokenExpirationForTesting(account, now + 600_000)
    assert.equal(
      sessions.setTokenExpirationForTesting(account, undefined).expiresAt,
      undefined
    )
  })

  it('clears the override when ordinary authenticated work renews the token', async () => {
    const { sessions, secure } = setup()
    sessions.restore(account, { ...expiring, expiresAt: renewed.expiresAt })
    sessions.setTokenExpirationForTesting(account, now - 1)
    assert.equal(await sessions.getFreshToken(account), renewed.accessToken)
    assert.deepEqual(sessions.getTokenExpirationForTesting(account), {
      isRefreshable: true,
      expiresAt: renewed.expiresAt,
      originalExpiresAt: renewed.expiresAt,
      isOverridden: false,
    })
    assert.deepEqual(
      deserializeAccountCredential(
        await secure.getItem(getKeyForAccount(account), account.login)
      ),
      renewed
    )
  })

  it('does not restore overrides from secure storage after a restart', async () => {
    const { sessions, secure } = setup()
    await sessions.add(account, renewed)
    sessions.setTokenExpirationForTesting(account, now - 1)
    const persisted = deserializeAccountCredential(
      await secure.getItem(getKeyForAccount(account), account.login)
    )
    const restarted = setup().sessions
    const restored = restarted.restore(account, persisted)
    assert.equal(
      restarted.getTokenExpirationForTesting(restored).isOverridden,
      false
    )
    assert.equal(
      restarted.getTokenExpirationForTesting(restored).expiresAt,
      renewed.expiresAt
    )
  })

  it('wakes leased-token waiters when the override reaches the renewal deadline', async t => {
    const { sessions } = setup()
    sessions.restore(account, { ...expiring, expiresAt: renewed.expiresAt })
    const lease = await sessions.leaseToken(account, 'git')
    t.after(lease.release)
    sessions.setTokenExpirationForTesting(account, now + 30 * 60_000)
    const waiting = sessions.getFreshToken(account, 61 * 60_000)
    sessions.setTokenExpirationForTesting(account, now + 30_000)
    assert.equal(await waiting, renewed.accessToken)
    assert.equal(
      sessions.getTokenExpirationForTesting(account).isOverridden,
      false
    )
  })

  it('rejects changes while renewal is in flight', async () => {
    let complete: (credential: IOAuthToken) => void = () => {
      throw new Error('Renewal has not started.')
    }
    const pending = new Promise<IOAuthToken>(resolve => {
      complete = resolve
    })
    const { sessions } = setup(() => pending)
    sessions.restore(account, expiring)
    const renewal = sessions.getFreshToken(account)
    try {
      assert.throws(
        () => sessions.setTokenExpirationForTesting(account, now + 600_000),
        /renewal is in progress/
      )
    } finally {
      complete(renewed)
      await renewal
    }
    assert.equal(
      sessions.getTokenExpirationForTesting(account).isOverridden,
      false
    )
  })

  it('never lets an old dialog edit a replacement sign-in, even when its token is reused', async () => {
    const { sessions } = setup()
    const original = sessions.restore(account, expiring)
    sessions.setTokenExpirationForTesting(original, now + 600_000)
    const replacement = await sessions.add(original, {
      ...renewed,
      accessToken: original.token,
    })
    assert.throws(
      () => sessions.setTokenExpirationForTesting(original, now - 1),
      AccountRequiresSignInError
    )
    assert.equal(
      sessions.getTokenExpirationForTesting(replacement).isOverridden,
      false
    )
    sessions.retire(account)
    assert.throws(
      () => sessions.getTokenExpirationForTesting(replacement),
      AccountRequiresSignInError
    )
  })

  it('rejects non-refreshable credentials and invalid dates without changing state', () => {
    const { sessions } = setup()
    sessions.restore(account, { accessToken: account.token })
    assert.equal(
      sessions.getTokenExpirationForTesting(account).isRefreshable,
      false
    )
    assert.throws(
      () => sessions.setTokenExpirationForTesting(account, now),
      /does not have a refreshable token/
    )
    const restored = sessions.restore(account, renewed)
    for (const expiration of [
      NaN,
      Infinity,
      -1,
      1.5,
      Number.MAX_SAFE_INTEGER,
    ]) {
      assert.throws(
        () => sessions.setTokenExpirationForTesting(restored, expiration),
        /valid token expiration/
      )
    }
    assert.equal(
      sessions.getTokenExpirationForTesting(restored).isOverridden,
      false
    )
  })

  it('rejects reads and writes when the test menu is disabled', () => {
    const { sessions } = setup()
    sessions.restore(account, renewed)
    delete process.env.GITHUB_DESKTOP_PREVIEW_FEATURES
    assert.throws(
      () => sessions.getTokenExpirationForTesting(account),
      /only available/
    )
    assert.throws(
      () => sessions.setTokenExpirationForTesting(account, now),
      /only available/
    )
  })
})

describe('CredentialSessions', () => {
  it('renews once, saves, and resolves the stale token copy to the new one', async () => {
    let calls = 0
    const { sessions, secure, renewals } = setup(async () => {
      calls++
      return renewed
    })
    sessions.restore(account, expiring)

    const tokens = await Promise.all([
      sessions.resolveToken(account.endpoint, account.token),
      sessions.getFreshToken(account),
    ])

    assert.deepEqual(tokens, ['new-access', 'new-access'])
    assert.equal(calls, 1)
    assert.deepEqual(renewals, [[account.login, 'new-access']])
    assert.deepEqual(
      deserializeAccountCredential(
        await secure.getItem(getKeyForAccount(account), account.login)
      ),
      renewed
    )
    assert.equal(
      await sessions.resolveToken(account.endpoint, account.token),
      'new-access'
    )
  })

  it('passes through tokens it did not issue', async () => {
    const { sessions } = setup()
    sessions.restore(account, expiring)
    assert.equal(
      await sessions.resolveToken(account.endpoint, 'foreign'),
      'foreign'
    )
  })

  it('asks the delegate to sign out when renewal is rejected', async () => {
    const { sessions, signedOut } = setup(async () => {
      throw new OAuthRefreshRejectedError()
    })
    sessions.restore(account, expiring)

    await assert.rejects(
      sessions.getFreshToken(account),
      OAuthRefreshRejectedError
    )
    assert.deepEqual(signedOut, [account])
    await assert.rejects(
      sessions.resolveToken(account.endpoint, account.token),
      AccountRequiresSignInError
    )
  })

  it('installs overlapping sign-ins in the order they are saved', async () => {
    const { sessions, secure } = setup()
    const first = sessions.add(account, expiring)
    const second = sessions.add(account.withToken('newer'), renewed)

    assert.equal((await first).token, expiring.accessToken)
    assert.equal((await second).token, 'new-access')
    await assert.rejects(
      sessions.resolveToken(account.endpoint, expiring.accessToken),
      AccountRequiresSignInError
    )
    assert.deepEqual(
      deserializeAccountCredential(
        await secure.getItem(getKeyForAccount(account), account.login)
      ),
      renewed
    )
  })

  it('stops tracking a session once it is retired', () => {
    const { sessions } = setup()
    sessions.restore(account, expiring)
    const token = sessions.trackToken(account)

    assert.equal(token(), account.token)
    sessions.retire(account)
    sessions.restore(account.withToken('other'), { accessToken: 'other' })
    assert.equal(token(), null)
  })

  it('gets a renewed access token and its expiry from the issuing session', async () => {
    const { sessions, renewals } = setup()
    sessions.restore(account, expiring)
    const getToken = sessions.createTokenGetter(account)
    const expected = {
      accessToken: renewed.accessToken,
      expiresAt: renewed.expiresAt,
    }

    assert.deepEqual(await getToken(), expected)
    assert.deepEqual(await getToken(), expected)
    assert.deepEqual(renewals, [[account.login, renewed.accessToken]])
  })

  it('rejects a late getter from a stale account after sign-in reuses its token', async () => {
    const { sessions } = setup()
    const original = await sessions.add(account, {
      ...renewed,
      accessToken: account.token,
    })
    const replacement = await sessions.add(original, {
      ...renewed,
      accessToken: original.token,
      refreshToken: 'replacement-refresh',
    })
    assert.notStrictEqual(original, replacement)
    assert.equal(original.token, replacement.token)

    assert.throws(
      () => sessions.createTokenGetter(original),
      AccountRequiresSignInError
    )
    assert.deepEqual(await sessions.createTokenGetter(replacement)(), {
      accessToken: replacement.token,
      expiresAt: renewed.expiresAt,
    })
  })

  it('never returns a token whose renewal started while it was handed out', async () => {
    const { sessions } = setup()
    sessions.restore(account, expiring)
    const getToken = sessions.createTokenGetter(account, 0)

    const getting = getToken()
    const renewing = sessions.getFreshToken(account)

    assert.deepEqual(await getting, {
      accessToken: renewed.accessToken,
      expiresAt: renewed.expiresAt,
    })
    assert.equal(await renewing, renewed.accessToken)
  })

  it('rejects retirement while handing out a token even if sign-in reuses it', async () => {
    const { sessions } = setup()
    sessions.restore(account, expiring)
    const getToken = sessions.createTokenGetter(account, 0)

    const getting = getToken()
    sessions.retire(account)
    const replacement = sessions.restore(account, {
      ...renewed,
      accessToken: account.token,
    })

    await assert.rejects(getting, AccountRequiresSignInError)
    await assert.rejects(getToken(), AccountRequiresSignInError)
    assert.equal(
      (await sessions.createTokenGetter(replacement)()).accessToken,
      account.token
    )
  })

  it('preserves a session through immutable account copies without relying on token text', async () => {
    const { sessions } = setup()
    sessions.restore(account, { ...renewed, accessToken: account.token })
    const copied = sessions.inheritSession(
      account,
      account.withToken('copied-token-snapshot')
    )

    assert.deepEqual(await sessions.createTokenGetter(copied)(), {
      accessToken: account.token,
      expiresAt: renewed.expiresAt,
    })
    assert.equal(sessions.isRefreshable(copied), true)
    sessions.retire(account)
    assert.equal(sessions.isRefreshable(copied), false)
    assert.throws(
      () => sessions.createTokenGetter(copied),
      AccountRequiresSignInError
    )
  })

  it('never reassigns an existing snapshot to a later issuing session', async () => {
    const { sessions } = setup()
    const original = await sessions.add(account, expiring)
    const replacement = await sessions.add(original, renewed)

    assert.throws(
      () => sessions.inheritSession(replacement, original),
      AccountRequiresSignInError
    )
  })

  it('rejects inheriting a session onto an account with a different key', () => {
    const { sessions } = setup()
    const original = sessions.restore(account, expiring)

    assert.throws(
      () =>
        sessions.inheritSession(original, original.withLogin('renamed-user')),
      AccountRequiresSignInError
    )
  })

  it('retires the session defensively if requireSignIn delegate returns null without retiring', async () => {
    let renewCalls = 0
    const refreshEvents: TokenRefreshEvent[] = []
    const sessions = new CredentialSessions(
      new AsyncInMemoryStore(),
      {
        requireSignIn: async () => null,
        onTokenRenewed: () => {},
        onSignedIn: () => {},
        onTokenRefreshEvent: event => refreshEvents.push(event),
      },
      async () => {
        renewCalls++
        throw new OAuthRefreshRejectedError()
      },
      () => now,
      async () => true
    )
    sessions.restore(account, expiring)

    await assert.rejects(
      sessions.resolveToken(account.endpoint, account.token),
      OAuthRefreshRejectedError
    )
    await assert.rejects(
      sessions.resolveToken(account.endpoint, account.token),
      AccountRequiresSignInError
    )
    assert.equal(renewCalls, 1)
    assert.deepEqual(refreshEvents, [
      { kind: 'attempt' },
      { kind: 'non-transient-failure' },
      { kind: 'required-sign-in' },
    ])
  })

  it('revokes and signs out when the current token is rejected', async () => {
    const { sessions, signedOut, revoked } = setup()
    sessions.restore(account, { accessToken: account.token })

    await sessions.invalidateToken(account.endpoint, 'obsolete')
    assert.deepEqual(signedOut, [])

    await sessions.invalidateToken(account.endpoint, account.token)
    assert.deepEqual(signedOut, [account])
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(revoked, [account.token])
  })

  describe('with multiple accounts on one endpoint', () => {
    const other = new Account(
      'hubot',
      account.endpoint,
      'hubot-access',
      [],
      '',
      2,
      'Hubot'
    )

    it('keeps a session for each account', async () => {
      const { sessions, secure } = setup()
      await sessions.add(account, { accessToken: account.token })
      await sessions.add(other, { accessToken: other.token })

      assert.equal(await sessions.getFreshToken(account), account.token)
      assert.equal(await sessions.getFreshToken(other), other.token)
      assert.equal(
        await secure.getItem(getKeyForAccount(account), account.login),
        account.token
      )
      assert.equal(
        await secure.getItem(getKeyForAccount(other), other.login),
        other.token
      )
    })

    it('renews only the account whose token expires', async () => {
      const { sessions, renewals } = setup()
      sessions.restore(account, expiring)
      sessions.restore(other, { accessToken: other.token })

      assert.equal(await sessions.getFreshToken(account), renewed.accessToken)
      assert.equal(await sessions.getFreshToken(other), other.token)
      assert.deepEqual(renewals, [[account.login, renewed.accessToken]])
    })

    it('signs out only the account whose token is rejected', async () => {
      const { sessions, signedOut } = setup()
      sessions.restore(account, { accessToken: account.token })
      sessions.restore(other, { accessToken: other.token })

      await sessions.invalidateToken(other.endpoint, other.token)
      assert.deepEqual(signedOut, [other])
      assert.equal(await sessions.getFreshToken(account), account.token)
      await assert.rejects(
        sessions.getFreshToken(other),
        AccountRequiresSignInError
      )
    })

    it('retiring one account leaves the other usable', async () => {
      const { sessions } = setup()
      sessions.restore(account, { accessToken: account.token })
      sessions.restore(other, { accessToken: other.token })

      sessions.retire(account)
      await assert.rejects(
        sessions.getFreshToken(account),
        AccountRequiresSignInError
      )
      assert.equal(
        await sessions.resolveToken(other.endpoint, other.token),
        other.token
      )
    })

    it('does not delete the stored credential of a different account', async () => {
      const { sessions, secure } = setup()
      await sessions.add(account, { accessToken: account.token })
      await sessions.add(other, { accessToken: other.token })

      sessions.retire(account)
      await sessions.delete(account)
      await sessions.delete(other)

      assert.equal(
        await secure.getItem(getKeyForAccount(account), account.login),
        null
      )
      assert.equal(
        await secure.getItem(getKeyForAccount(other), other.login),
        other.token
      )
    })
  })

  describe('Leases', () => {
    const minutes = (n: number) => n * 60_000
    const validFor = (ms: number): IOAuthToken => ({
      ...expiring,
      expiresAt: now + ms,
    })
    const tick = () => new Promise(resolve => setImmediate(resolve))

    it('waits for every holder to release a token before renewing it', async () => {
      let renewals = 0
      const { sessions } = setup(async () => {
        renewals++
        return renewed
      })
      sessions.restore(account, validFor(minutes(11)))

      const first = await sessions.leaseToken(account, 'first')
      const second = await sessions.leaseToken(account, 'second')
      assert.equal(first.token, account.token)
      assert.equal(second.token, account.token)

      let token: string | undefined
      const waiting = sessions
        .getFreshToken(account, minutes(12))
        .then(t => (token = t))
      first.release()
      first.release()
      await tick()
      assert.equal(token, undefined)
      assert.equal(renewals, 0)

      second.release()
      await waiting
      assert.equal(token, renewed.accessToken)
      assert.equal(renewals, 1)
    })

    it('gives a holder the token it already holds instead of renewing it', async () => {
      let renewals = 0
      const { sessions } = setup(async () => {
        renewals++
        return renewed
      })
      sessions.restore(account, validFor(minutes(5)))
      await sessions.leaseToken(account, 'git', 0)

      const again = await sessions.leaseToken(account, 'git')
      assert.equal(again.token, account.token)
      assert.equal(renewals, 0)
    })

    it('renews a leased token that is about to expire anyway', async () => {
      const { sessions } = setup()
      sessions.restore(account, validFor(30_000))
      await sessions.leaseToken(account, 'git', 0)

      assert.equal(await sessions.getFreshToken(account), renewed.accessToken)
    })

    it('stops waiting once the leased token is about to expire', async () => {
      const { sessions } = setup(undefined, Date.now)
      sessions.restore(account, {
        ...expiring,
        expiresAt: Date.now() + minutes(1) + 20,
      })
      await sessions.leaseToken(account, 'git', 0)

      assert.equal(await sessions.getFreshToken(account), renewed.accessToken)
    })

    it('stops waiting when the account signs out', async () => {
      const { sessions } = setup()
      sessions.restore(account, validFor(minutes(5)))
      await sessions.leaseToken(account, 'git', 0)

      const waiting = sessions.getFreshToken(account)
      sessions.retire(account)
      await assert.rejects(waiting, AccountRequiresSignInError)
    })

    it('never leases a token whose renewal started while it was handed out', async () => {
      const { sessions } = setup()
      sessions.restore(account, validFor(minutes(5)))

      const leasing = sessions.leaseToken(account, 'git', 0)
      const renewing = sessions.getFreshToken(account)

      assert.equal((await leasing).token, renewed.accessToken)
      assert.equal(await renewing, renewed.accessToken)
    })

    it('uses the current token when renewal fails transiently', async () => {
      const { sessions, signedOut } = setup(async () => {
        throw new Error('offline')
      })
      sessions.restore(account, validFor(minutes(5)))

      const lease = await sessions.leaseToken(account, 'git')
      assert.equal(lease.token, account.token)
      assert.deepEqual(signedOut, [])
    })

    it('does not use an expired token when renewal fails transiently', async () => {
      const { sessions, signedOut } = setup(async () => {
        throw new Error('offline')
      })
      sessions.restore(account, validFor(0))

      await assert.rejects(sessions.leaseToken(account, 'git'), {
        message:
          'Unable to renew your GitHub session. Check your connection and try again shortly.',
      })
      assert.deepEqual(signedOut, [])
    })

    it('requires sign-in when renewal is rejected', async () => {
      const { sessions, signedOut } = setup(async () => {
        throw new OAuthRefreshRejectedError()
      })
      sessions.restore(account, validFor(minutes(5)))

      await assert.rejects(
        sessions.leaseToken(account, 'git'),
        AccountRequiresSignInError
      )
      assert.deepEqual(signedOut, [account])
    })
  })
})
