import { afterEach, beforeEach, describe, it, mock } from 'node:test'
import assert from 'node:assert'
import { ipcRenderer } from 'electron'
import { TestStatsDatabase } from '../helpers/databases'
import { mockNotification } from '../helpers/mock-notification'

import { StatsStore } from '../../src/lib/stats'
import { TestActivityMonitor } from '../helpers/test-activity-monitor'
import { fakePost } from '../fake-stats-post'
import { TokenRefreshEvent } from '../../src/lib/credential-sessions'
import { TokenRefreshFailureKind } from '../../src/lib/oauth-token'
import { IDailyMeasures } from '../../src/lib/stats/stats-database'
import { buildStatsPayload } from '../../src/lib/stats/stats-store'
import { markWelcomeFlowComplete } from '../../src/lib/welcome'

function createDeferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(r => {
    resolve = r
  })
  return { promise, resolve }
}

const transientFailureMeasures = {
  timeout: 'tokenRefreshTransientFailureTimeoutCount',
  network: 'tokenRefreshTransientFailureNetworkCount',
  rateLimited: 'tokenRefreshTransientFailureRateLimitedCount',
  server: 'tokenRefreshTransientFailureServerCount',
  otherHttp: 'tokenRefreshTransientFailureOtherHttpCount',
  otherOAuth: 'tokenRefreshTransientFailureOtherOAuthCount',
  unknown: 'tokenRefreshTransientFailureUnknownCount',
} as const

const assistedCommitMeasures = [
  'commitModeDropdownOpenedCount',
  'commitModeSwitchedToCopilotCount',
  'commitModeSwitchedToManualCount',
  'copilotAssistedCommitStartedCount',
  'copilotAssistedCommitPlanningStartedCount',
  'copilotAssistedCommitPlanValidatedCount',
  'copilotAssistedCommitExecutionStartedCount',
  'copilotAssistedCommitAcceptedCount',
  'copilotAssistedCommitCancelledCount',
  'copilotAssistedCommitConsentDeclinedCount',
  'copilotAssistedCommitErrorCount',
  'copilotAssistedCommitErrorAuthorizationCount',
  'copilotAssistedCommitErrorQuotaOrBillingCount',
  'copilotAssistedCommitErrorTimeoutCount',
  'copilotAssistedCommitErrorInvalidPlanCount',
  'copilotAssistedCommitErrorInvalidRequestCount',
  'copilotAssistedCommitErrorInputChangedCount',
  'copilotAssistedCommitErrorCommitCount',
  'copilotAssistedCommitErrorRecoveryCount',
  'copilotAssistedCommitErrorOtherCount',
  'copilotAssistedCommitErrorBeforePlanningCount',
  'copilotAssistedCommitErrorPlanningCount',
  'copilotAssistedCommitErrorValidationCount',
  'copilotAssistedCommitErrorExecutionCount',
  'copilotAssistedCommitInvalidRequestPromptTooLargeCount',
  'copilotAssistedCommitInvalidRequestNoCommitDeltaCount',
  'copilotAssistedCommitInvalidRequestPartialConversionCount',
  'copilotAssistedCommitInvalidRequestSubmoduleOrConflictCount',
  'copilotAssistedCommitInvalidRequestRepoOrConfigCount',
  'copilotAssistedCommitInvalidRequestSelectionOrFileCount',
  'copilotAssistedCommitOtherRateLimitCount',
  'copilotAssistedCommitOtherHttp4xxCount',
  'copilotAssistedCommitOtherHttp5xxCount',
  'copilotAssistedCommitOtherSessionErrorCount',
  'copilotAssistedCommitOtherUnknownCount',
  'copilotAssistedCommitEmptyCommitCount',
  'copilotAssistedCommitCreatedCommitCount',
  'copilotAssistedCommitMultiCommitRunCount',
  'copilotAssistedCommitFallbackCount',
  'copilotAssistedCommitSelectionChangedCount',
  'copilotAssistedCommitRepositoryChangedCount',
  'copilotAssistedCommitPlanRejectedCount',
  'copilotAssistedCommitCommitVerificationFailedCount',
  'copilotAssistedCommitRecoveryRequiredCount',
  'copilotAssistedCommitRecoveryAttemptCount',
  'copilotAssistedCommitRecoverySuccessCount',
  'copilotAssistedCommitRecoveryErrorCount',
  'copilotAssistedCommitOver15sCount',
  'copilotAssistedCommitOver30sCount',
  'copilotAssistedCommitOver60sCount',
  'copilotAssistedCommitOver120sCount',
  'manualCommitWorkflowCount',
] as const

describe('StatsStore', () => {
  async function createStatsDb() {
    const statsDb = new TestStatsDatabase()
    await statsDb.reset()
    return statsDb
  }
  let statsDb: TestStatsDatabase

  beforeEach(() => {
    const invoke = ipcRenderer.invoke
    mock.method(
      ipcRenderer,
      'invoke',
      async (channel: string, ...args: unknown[]) =>
        channel === 'get-notifications-permission'
          ? 'granted'
          : invoke(channel, ...args)
    )
  })

  afterEach(() => {
    mock.restoreAll()
    statsDb.close()
    localStorage.removeItem('has-sent-stats-opt-in-ping')
    localStorage.removeItem('has-shown-welcome-flow')
    localStorage.removeItem('last-daily-stats-report')
    localStorage.removeItem('repositories-committed-in-without-write-access')
  })

  it("unsubscribes from the activity monitor when it's no longer needed", async () => {
    statsDb = await createStatsDb()
    const activityMonitor = new TestActivityMonitor()

    new StatsStore(statsDb, activityMonitor, fakePost)

    assert.equal(activityMonitor.subscriptionCount, 1)

    activityMonitor.fakeMouseActivity()

    assert.equal(activityMonitor.subscriptionCount, 0)

    // Use a read-write transaction to ensure that the write operation
    // from the StatsStore has completed before we try reading the table.
    await statsDb.transaction('rw!', statsDb.dailyMeasures, async () => {
      const statsEntry = await statsDb.dailyMeasures.limit(1).first()
      assert(statsEntry?.active === true)
    })
  })

  it('resubscribes to the activity monitor after submitting', async () => {
    statsDb = await createStatsDb()
    const activityMonitor = new TestActivityMonitor()

    const store = new StatsStore(statsDb, activityMonitor, fakePost)

    assert.equal(activityMonitor.subscriptionCount, 1)

    activityMonitor.fakeMouseActivity()

    assert.equal(activityMonitor.subscriptionCount, 0)

    // HACK: The stats store is hard coded to bail out of the
    // reporting method if running in a test-environment so
    // we'll have to pull an ugly workaround here and call
    // the instance member that we know for sure gets called
    // after stats submission
    await store.clearDailyStats()
    assert.equal(activityMonitor.subscriptionCount, 1)
  })

  it('tracks GitHub Copilot app handoffs', async () => {
    statsDb = await createStatsDb()
    const store = new StatsStore(statsDb, new TestActivityMonitor(), fakePost)

    await store.increment('openInCopilotAppCount')

    const statsEntry = await statsDb.dailyMeasures.limit(1).first()
    assert.strictEqual(statsEntry?.openInCopilotAppCount, 1)
  })

  it('defaults old records and serializes exactly the 28 numeric assisted workflow measures', async () => {
    statsDb = await createStatsDb()
    localStorage.setItem('has-sent-stats-opt-in-ping', '1')
    const payloads: ReturnType<typeof buildStatsPayload>[] = []
    const store = new StatsStore(
      statsDb,
      new TestActivityMonitor(),
      async body => {
        payloads.push(buildStatsPayload(body))
        return new Response(null, { status: 200 })
      }
    )
    await store.increment('commits')
    await statsDb.dailyMeasures.toCollection().modify(record => {
      for (const field of assistedCommitMeasures) {
        Reflect.deleteProperty(record, field)
      }
    })
    await store.sendStats([], [])
    for (const field of assistedCommitMeasures) {
      assert.strictEqual(payloads[0].events[0].measures?.[field], 0)
    }
    await Promise.all(
      assistedCommitMeasures.map(field => store.increment(field))
    )
    await store.sendStats([], [])
    const measures = payloads[1].events[0].measures ?? {}
    const expectedFields = [...assistedCommitMeasures].sort()
    assert.deepStrictEqual(
      Object.keys(measures)
        .filter(field =>
          /^(commitMode|copilotAssistedCommit|manualCommitWorkflow)/.test(field)
        )
        .sort(),
      expectedFields
    )
    for (const field of assistedCommitMeasures) {
      assert.strictEqual(measures[field], 1)
      assert.strictEqual(field in payloads[1].events[0].dimensions, false)
    }
    await store.clearDailyStats()
    await store.sendStats([], [])
    for (const field of assistedCommitMeasures) {
      assert.strictEqual(payloads[2].events[0].measures?.[field], 0)
    }
    assert.strictEqual(
      'commitModeEnabled' in payloads[2].events[0].dimensions,
      false
    )
  })

  it('persists token refresh counters and serializes short-lived usage as a dimension', async () => {
    statsDb = await createStatsDb()
    localStorage.setItem('has-sent-stats-opt-in-ping', '1')
    const payloads: ReturnType<typeof buildStatsPayload>[] = []
    const store = new StatsStore(
      statsDb,
      new TestActivityMonitor(),
      async body => {
        payloads.push(buildStatsPayload(body))
        return new Response(null, { status: 200 })
      }
    )
    const events: ReadonlyArray<TokenRefreshEvent> = [
      { kind: 'attempt' },
      { kind: 'success' },
      { kind: 'transient-failure', failureKind: 'network' },
      { kind: 'non-transient-failure' },
      { kind: 'abandoned' },
      { kind: 'required-sign-in' },
    ]
    await Promise.all(events.map(event => store.recordTokenRefreshEvent(event)))
    store.setUsesShortLivedToken(true)
    await store.sendStats([], [])
    const entry = await statsDb.dailyMeasures.limit(1).first()
    const fields = [
      'tokenRefreshAttemptCount',
      'tokenRefreshSuccessCount',
      'tokenRefreshTransientFailureCount',
      'tokenRefreshNonTransientFailureCount',
      'tokenRefreshAbandonedCount',
      'tokenRefreshRequiredSignInCount',
    ] as const
    for (const field of fields) {
      assert.strictEqual(entry?.[field], 1)
      assert.strictEqual(payloads[0].events[0].measures?.[field], 1)
    }
    assert.strictEqual(
      payloads[0].events[0].dimensions.usesShortLivedToken,
      'true'
    )
    assert.strictEqual(
      'usesShortLivedToken' in (payloads[0].events[0].measures ?? {}),
      false
    )
    store.setUsesShortLivedToken(false)
    await store.sendStats([], [])
    assert.strictEqual(
      payloads[1].events[0].dimensions.usesShortLivedToken,
      'false'
    )
    await store.clearDailyStats()
    await store.sendStats([], [])
    for (const field of fields) {
      assert.strictEqual(payloads[2].events[0].measures?.[field], 0)
    }
  })

  it('includes zero token refresh counters when reading existing daily records', async () => {
    statsDb = await createStatsDb()
    localStorage.setItem('has-sent-stats-opt-in-ping', '1')
    const store = new StatsStore(
      statsDb,
      new TestActivityMonitor(),
      async body => {
        if (body.eventType === 'usage') {
          assert.strictEqual(body.tokenRefreshAttemptCount, 0)
          assert.strictEqual(body.tokenRefreshSuccessCount, 0)
          assert.strictEqual(body.tokenRefreshTransientFailureCount, 0)
          assert.strictEqual(body.tokenRefreshNonTransientFailureCount, 0)
          assert.strictEqual(body.tokenRefreshAbandonedCount, 0)
          assert.strictEqual(body.tokenRefreshRequiredSignInCount, 0)
          assert.strictEqual(body.usesShortLivedToken, false)
          for (const measure of Object.values(transientFailureMeasures)) {
            assert.strictEqual(body[measure], 0)
          }
        }
        return new Response(null, { status: 200 })
      }
    )
    await store.increment('commits')
    await statsDb.dailyMeasures.toCollection().modify(record => {
      Reflect.deleteProperty(record, 'tokenRefreshAttemptCount')
      Reflect.deleteProperty(record, 'tokenRefreshSuccessCount')
      Reflect.deleteProperty(record, 'tokenRefreshTransientFailureCount')
      Reflect.deleteProperty(record, 'tokenRefreshNonTransientFailureCount')
      Reflect.deleteProperty(record, 'tokenRefreshAbandonedCount')
      Reflect.deleteProperty(record, 'tokenRefreshRequiredSignInCount')
      for (const measure of Object.values(transientFailureMeasures)) {
        Reflect.deleteProperty(record, measure)
      }
    })
    assert.strictEqual(await store.sendStats([], []), true)
  })

  it('increments the total and exactly one subtype together for each concurrent failure', async () => {
    statsDb = await createStatsDb()
    localStorage.setItem('has-sent-stats-opt-in-ping', '1')
    const payloads: ReturnType<typeof buildStatsPayload>[] = []
    const store = new StatsStore(
      statsDb,
      new TestActivityMonitor(),
      async body => {
        payloads.push(buildStatsPayload(body))
        return new Response(null, { status: 200 })
      }
    )
    const kinds: ReadonlyArray<TokenRefreshFailureKind> = [
      'timeout',
      'network',
      'rateLimited',
      'server',
      'otherHttp',
      'otherOAuth',
      'unknown',
    ]
    // Every committed update must already include both the total and subtype.
    const put = statsDb.dailyMeasures.put.bind(statsDb.dailyMeasures)
    const committed = mock.method(
      statsDb.dailyMeasures,
      'put',
      async (measures: IDailyMeasures) => {
        assert.strictEqual(
          measures.tokenRefreshTransientFailureCount,
          Object.values(transientFailureMeasures).reduce(
            (sum, measure) => sum + measures[measure],
            0
          )
        )
        return put(measures)
      }
    )
    await Promise.all(
      kinds.map((failureKind, index) =>
        Promise.all(
          Array.from({ length: index + 1 }, () =>
            store.recordTokenRefreshEvent({
              kind: 'transient-failure',
              failureKind,
            })
          )
        )
      )
    )
    assert.strictEqual(committed.mock.callCount(), 28)
    const measures = await statsDb.dailyMeasures.limit(1).first()
    assert.ok(measures)
    assert.strictEqual(measures.tokenRefreshTransientFailureCount, 28)
    kinds.forEach((kind, index) =>
      assert.strictEqual(measures[transientFailureMeasures[kind]], index + 1)
    )
    await store.sendStats([], [])
    kinds.forEach((kind, index) => {
      const measure = transientFailureMeasures[kind]
      assert.strictEqual(payloads[0].events[0].measures?.[measure], index + 1)
      assert.strictEqual(measure in payloads[0].events[0].dimensions, false)
    })
    await store.clearDailyStats()
    await store.sendStats([], [])
    assert.strictEqual(
      payloads[1].events[0].measures?.tokenRefreshTransientFailureCount,
      0
    )
    for (const measure of Object.values(transientFailureMeasures)) {
      assert.strictEqual(payloads[1].events[0].measures?.[measure], 0)
    }
  })

  it('does not submit token refresh counters or usage dimensions when opted out', async () => {
    statsDb = await createStatsDb()
    localStorage.setItem('has-sent-stats-opt-in-ping', '1')
    localStorage.setItem('stats-opt-out', '1')
    try {
      let posted = 0
      const store = new StatsStore(
        statsDb,
        new TestActivityMonitor(),
        async () => {
          posted++
          return new Response(null, { status: 200 })
        }
      )
      store.setUsesShortLivedToken(true)
      await store.recordTokenRefreshEvent({ kind: 'attempt' })
      assert.strictEqual(await store.sendStats([], []), false)
      assert.strictEqual(posted, 0)
    } finally {
      localStorage.removeItem('stats-opt-out')
    }
  })

  it('persists eligible and shown notification counts separately', async () => {
    statsDb = await createStatsDb()
    const store = new StatsStore(statsDb, new TestActivityMonitor(), fakePost)

    await store.increment('checksFailedNotificationCount', 2)
    await store.increment('checksFailedNotificationShownCount')
    await store.increment('pullRequestCommentNotificationCount', 2)
    await store.increment('pullRequestCommentNotificationShownCount')
    for (const state of [
      'APPROVED',
      'COMMENTED',
      'CHANGES_REQUESTED',
    ] as const) {
      await store.recordPullRequestReviewNotification(state)
      await store.recordPullRequestReviewNotification(state)
      await store.recordPullRequestReviewNotificationShown(state)
    }

    const statsEntry = await statsDb.dailyMeasures.limit(1).first()
    assert.strictEqual(statsEntry?.checksFailedNotificationCount, 2)
    assert.strictEqual(statsEntry?.checksFailedNotificationShownCount, 1)
    assert.strictEqual(statsEntry?.pullRequestCommentNotificationCount, 2)
    assert.strictEqual(statsEntry?.pullRequestCommentNotificationShownCount, 1)
    assert.strictEqual(
      statsEntry?.pullRequestReviewApprovedNotificationCount,
      2
    )
    assert.strictEqual(
      statsEntry?.pullRequestReviewApprovedNotificationShownCount,
      1
    )
    assert.strictEqual(
      statsEntry?.pullRequestReviewCommentedNotificationCount,
      2
    )
    assert.strictEqual(
      statsEntry?.pullRequestReviewCommentedNotificationShownCount,
      1
    )
    assert.strictEqual(
      statsEntry?.pullRequestReviewChangesRequestedNotificationCount,
      2
    )
    assert.strictEqual(
      statsEntry?.pullRequestReviewChangesRequestedNotificationShownCount,
      1
    )
  })

  it('reports stats on demand in a test environment', async () => {
    statsDb = await createStatsDb()
    const activityMonitor = new TestActivityMonitor()
    const postedBodies: Array<Record<string, any>> = []
    localStorage.setItem('has-sent-stats-opt-in-ping', '1')

    const store = new StatsStore(statsDb, activityMonitor, async body => {
      postedBodies.push(body)
      return new Response(null, { status: 200 })
    })

    await store.increment('commits')
    await store.sendStats([], [])

    assert.strictEqual(postedBodies.length, 1)
    assert.strictEqual(postedBodies[0].eventType, 'usage')
    assert.strictEqual(postedBodies[0].commits, 1)
    assert.strictEqual(localStorage.getItem('last-daily-stats-report'), null)
    assert.strictEqual(await statsDb.dailyMeasures.count(), 1)
  })

  for (const permission of ['denied', null] as const) {
    it(`reports ${
      permission === null
        ? 'null after lookup failure'
        : 'false for denied permission'
    } to the new endpoint`, async t => {
      statsDb = await createStatsDb()
      localStorage.setItem('has-sent-stats-opt-in-ping', '1')
      mockNotification(t, {
        get permission() {
          if (permission !== null) {
            return permission
          }
          throw new Error('Permission lookup failed')
        },
      })
      const invoke = ipcRenderer.invoke
      t.mock.method(
        ipcRenderer,
        'invoke',
        async (channel: string, ...args: unknown[]) => {
          if (channel === 'get-notifications-permission') {
            if (permission !== null) {
              return permission
            }
            throw new Error('Permission lookup failed')
          }
          return invoke(channel, ...args)
        }
      )
      const warn = t.mock.method(log, 'warn')
      let requestBody: string | undefined
      t.mock.method(
        globalThis,
        'fetch',
        async (_input: string | URL | Request, init?: RequestInit) => {
          requestBody = typeof init?.body === 'string' ? init.body : undefined
          return new Response(null, { status: 200 })
        }
      )
      const store = new StatsStore(statsDb, new TestActivityMonitor())
      await store.increment('commits')

      assert.strictEqual(await store.sendStats([], []), true)
      assert.strictEqual(warn.mock.callCount(), permission === null ? 1 : 0)
      assert.ok(requestBody)
      const payload = JSON.parse(requestBody)
      assert.strictEqual(
        payload.events[0].dimensions.notificationsPermission,
        String(permission === null ? null : false)
      )
      assert.strictEqual(payload.events[0].measures.commits, 1)
      assert.strictEqual(
        'notificationsPermission' in payload.events[0].measures,
        false
      )
    })
  }
  it('posts structured stats to the new endpoint by default', async t => {
    statsDb = await createStatsDb()
    const activityMonitor = new TestActivityMonitor()
    let requestUrl: string | undefined
    let requestBody: string | undefined
    const previousPreviewFeatures = process.env.GITHUB_DESKTOP_PREVIEW_FEATURES
    localStorage.setItem('has-sent-stats-opt-in-ping', '1')
    delete process.env.GITHUB_DESKTOP_PREVIEW_FEATURES
    t.after(() => {
      if (previousPreviewFeatures !== undefined) {
        process.env.GITHUB_DESKTOP_PREVIEW_FEATURES = previousPreviewFeatures
      }
    })

    t.mock.method(
      globalThis,
      'fetch',
      async (input: string | URL | Request, init?: RequestInit) => {
        requestUrl = String(input)
        requestBody = typeof init?.body === 'string' ? init.body : undefined
        return new Response(null, { status: 200 })
      }
    )

    const store = new StatsStore(statsDb, activityMonitor)
    await store.increment('commits')
    await store.increment('checksFailedNotificationShownCount')
    await store.recordLaunchStats({
      mainReadyTime: 112.29,
      loadTime: 15481.89,
      rendererReadyTime: 7216.25,
    })

    assert.strictEqual(await store.sendStats([], []), true)
    assert.strictEqual(
      requestUrl,
      'https://cafe.github.com/twirp/clientappsfe.observability.v1.TelemetryAPI/RecordEvents'
    )
    assert.notStrictEqual(requestBody, undefined)

    const payload = JSON.parse(requestBody ?? '')
    assert.strictEqual(payload.events[0].app, 'desktop')
    assert.strictEqual(payload.events[0].event_type, 'usage')
    assert.strictEqual(payload.events[0].measures.commits, 1)
    assert.strictEqual(
      payload.events[0].measures.checksFailedNotificationShownCount,
      1
    )
    assert.strictEqual(payload.events[0].measures.mainReadyTime, 112)
    assert.strictEqual(payload.events[0].measures.loadTime, 15482)
    assert.strictEqual(payload.events[0].measures.rendererReadyTime, 7216)
    assert.strictEqual(payload.events[0].dimensions.version, 'dev')
    assert.strictEqual(
      payload.events[0].dimensions.notificationsPermission,
      __DARWIN__ || __WIN32__ ? 'true' : 'null'
    )
    assert.strictEqual(
      'notificationsPermission' in payload.events[0].measures,
      false
    )
    assert.strictEqual(
      typeof payload.events[0].dimensions.gitHooksEnvEnabled,
      'string'
    )
    assert.strictEqual(typeof payload.events[0].dimensions.active, 'string')
    assert.strictEqual(payload.events[0].measures.repositoryCount, 0)
    assert.ok(Buffer.byteLength(requestBody ?? '') < 16 * 1024)
  })

  it('posts structured opt-in pings to the new endpoint', async t => {
    statsDb = await createStatsDb()
    const activityMonitor = new TestActivityMonitor()
    let requestBody: string | undefined
    let resolveRequest: (() => void) | undefined
    const requestReceived = new Promise<void>(resolve => {
      resolveRequest = resolve
    })
    const previousPreviewFeatures = process.env.GITHUB_DESKTOP_PREVIEW_FEATURES
    process.env.GITHUB_DESKTOP_PREVIEW_FEATURES = '1'
    localStorage.removeItem('has-sent-stats-opt-in-ping')
    localStorage.removeItem('stats-opt-out')
    t.after(() => {
      localStorage.removeItem('stats-opt-out')
      if (previousPreviewFeatures === undefined) {
        delete process.env.GITHUB_DESKTOP_PREVIEW_FEATURES
      } else {
        process.env.GITHUB_DESKTOP_PREVIEW_FEATURES = previousPreviewFeatures
      }
    })

    t.mock.method(
      globalThis,
      'fetch',
      async (_input: string | URL | Request, init?: RequestInit) => {
        requestBody = typeof init?.body === 'string' ? init.body : undefined
        resolveRequest?.()
        return new Response(null, { status: 200 })
      }
    )

    new StatsStore(statsDb, activityMonitor)
    await requestReceived

    const payload = JSON.parse(requestBody ?? '')
    assert.deepStrictEqual(payload.events[0], {
      app: 'desktop',
      event_type: 'ping',
      dimensions: {
        optIn: 'true',
        previousOptInValue: 'null',
      },
    })
  })

  describe('reportStats concurrency', () => {
    let originalTestEnv: string | undefined

    beforeEach(() => {
      originalTestEnv = process.env.TEST_ENV
      delete process.env.TEST_ENV
      markWelcomeFlowComplete()
      localStorage.setItem('has-sent-stats-opt-in-ping', '1')
    })

    afterEach(() => {
      if (originalTestEnv === undefined) {
        delete process.env.TEST_ENV
      } else {
        process.env.TEST_ENV = originalTestEnv
      }
    })

    it('preserves token refresh outcomes recorded while reportStats post is in flight', async () => {
      statsDb = await createStatsDb()
      const payloads: Array<Record<string, any>> = []
      const postStarted = createDeferred<void>()
      const releasePost = createDeferred<Response>()

      const store = new StatsStore(
        statsDb,
        new TestActivityMonitor(),
        async body => {
          payloads.push(body)
          if (payloads.length === 1) {
            postStarted.resolve()
            return releasePost.promise
          }
          return new Response(null, { status: 200 })
        }
      )

      await store.recordTokenRefreshEvent({ kind: 'attempt' })

      const reportPromise = store.reportStats([], [])
      await postStarted.promise

      await store.recordTokenRefreshEvent({ kind: 'success' })
      await store.recordTokenRefreshEvent({
        kind: 'transient-failure',
        failureKind: 'timeout',
      })

      releasePost.resolve(new Response(null, { status: 200 }))
      await reportPromise

      localStorage.removeItem('last-daily-stats-report')
      await store.reportStats([], [])

      assert.strictEqual(payloads.length, 2)
      assert.strictEqual(payloads[0].tokenRefreshAttemptCount, 1)
      assert.strictEqual(payloads[0].tokenRefreshSuccessCount, 0)
      assert.strictEqual(payloads[0].tokenRefreshTransientFailureCount, 0)
      assert.strictEqual(payloads[1].tokenRefreshAttemptCount, 0)
      assert.strictEqual(payloads[1].tokenRefreshSuccessCount, 1)
      assert.strictEqual(payloads[1].tokenRefreshTransientFailureCount, 1)
      assert.strictEqual(
        payloads[1].tokenRefreshTransientFailureTimeoutCount,
        1
      )
    })

    it('preserves concurrent counters, booleans, high-water marks, launches, and repo IDs during post', async () => {
      statsDb = await createStatsDb()
      const payloads: Array<Record<string, any>> = []
      const postStarted = createDeferred<void>()
      const releasePost = createDeferred<Response>()
      const activityMonitor = new TestActivityMonitor()

      const store = new StatsStore(statsDb, activityMonitor, async body => {
        payloads.push(body)
        if (payloads.length === 1) {
          postStarted.resolve()
          return releasePost.promise
        }
        return new Response(null, { status: 200 })
      })

      await store.increment('commits', 2)
      await store.recordWorktreeCount(3)
      await store.recordHighestTutorialStepCompleted(0)
      await store.recordLaunchStats({
        mainReadyTime: 100,
        loadTime: 200,
        rendererReadyTime: 300,
      })
      store.recordRepositoryCommitedInWithoutWriteAccess(10)

      const reportPromise = store.reportStats([], [])
      await postStarted.promise

      await store.increment('commits', 1)
      activityMonitor.fakeMouseActivity()
      await store.recordTutorialStarted()
      await store.recordWorktreeCount(5)
      await store.recordHighestTutorialStepCompleted(2)
      await store.recordLaunchStats({
        mainReadyTime: 400,
        loadTime: 500,
        rendererReadyTime: 600,
      })
      store.recordRepositoryCommitedInWithoutWriteAccess(20)

      releasePost.resolve(new Response(null, { status: 200 }))
      await reportPromise

      // Activity happened while post was in flight, so monitoring stays disabled
      // until that new active flag is reported.
      assert.strictEqual(activityMonitor.subscriptionCount, 0)

      localStorage.removeItem('last-daily-stats-report')
      await store.reportStats([], [])

      assert.strictEqual(payloads.length, 2)
      assert.strictEqual(payloads[0].commits, 2)
      assert.strictEqual(payloads[0].active, false)
      assert.strictEqual(payloads[0].tutorialStarted, false)
      assert.strictEqual(payloads[0].worktreeMaxCount, 3)
      assert.strictEqual(payloads[0].highestTutorialStepCompleted, 0)
      assert.strictEqual(payloads[0].mainReadyTime, 100)
      assert.strictEqual(
        payloads[0].repositoriesCommittedInWithoutWriteAccess,
        1
      )

      assert.strictEqual(payloads[1].commits, 1)
      assert.strictEqual(payloads[1].active, true)
      assert.strictEqual(payloads[1].tutorialStarted, true)
      assert.strictEqual(payloads[1].worktreeMaxCount, 5)
      assert.strictEqual(payloads[1].highestTutorialStepCompleted, 2)
      assert.strictEqual(payloads[1].mainReadyTime, 400)
      assert.strictEqual(
        payloads[1].repositoriesCommittedInWithoutWriteAccess,
        1
      )

      // Day 2 reported active=true with no concurrent writes, so monitor is
      // re-enabled and tables are empty.
      assert.strictEqual(activityMonitor.subscriptionCount, 1)
      assert.strictEqual(await statsDb.dailyMeasures.count(), 0)
      assert.strictEqual(await statsDb.launches.count(), 0)
      assert.strictEqual(
        localStorage.getItem('repositories-committed-in-without-write-access'),
        null
      )
    })

    it('preserves tutorial step 0 recorded during post and resets unchanged high-water marks to defaults', async () => {
      statsDb = await createStatsDb()
      const payloads: Array<Record<string, any>> = []
      const postStarted = createDeferred<void>()
      const releasePost = createDeferred<Response>()

      const store = new StatsStore(
        statsDb,
        new TestActivityMonitor(),
        async body => {
          payloads.push(body)
          if (payloads.length === 1) {
            postStarted.resolve()
            return releasePost.promise
          }
          return new Response(null, { status: 200 })
        }
      )

      await store.recordWorktreeCount(3)

      const reportPromise = store.reportStats([], [])
      await postStarted.promise

      // Step 0 means "tutorial created" and exceeds default -1.
      await store.recordHighestTutorialStepCompleted(0)

      releasePost.resolve(new Response(null, { status: 200 }))
      await reportPromise

      localStorage.removeItem('last-daily-stats-report')
      await store.reportStats([], [])

      assert.strictEqual(payloads[0].worktreeMaxCount, 3)
      assert.strictEqual(payloads[0].highestTutorialStepCompleted, -1)
      assert.strictEqual(payloads[1].worktreeMaxCount, 0)
      assert.strictEqual(payloads[1].highestTutorialStepCompleted, 0)

      localStorage.removeItem('last-daily-stats-report')
      await store.reportStats([], [])
      assert.strictEqual(payloads[2].highestTutorialStepCompleted, -1)
    })

    it('preserves pre-existing and concurrent writes when post fails', async () => {
      statsDb = await createStatsDb()
      const payloads: Array<Record<string, any>> = []
      const postStarted = createDeferred<void>()
      const releasePost = createDeferred<Response>()

      const store = new StatsStore(
        statsDb,
        new TestActivityMonitor(),
        async body => {
          payloads.push(body)
          if (payloads.length === 1) {
            postStarted.resolve()
            return releasePost.promise
          }
          return new Response(null, { status: 200 })
        }
      )

      await store.recordTokenRefreshEvent({ kind: 'attempt' })
      await store.recordLaunchStats({
        mainReadyTime: 100,
        loadTime: 200,
        rendererReadyTime: 300,
      })

      const reportPromise = store.reportStats([], [])
      await postStarted.promise

      await store.recordTokenRefreshEvent({ kind: 'success' })

      releasePost.resolve(new Response(null, { status: 500 }))
      await reportPromise

      assert.strictEqual(localStorage.getItem('last-daily-stats-report'), null)

      await store.reportStats([], [])

      assert.strictEqual(payloads.length, 2)
      assert.strictEqual(payloads[1].tokenRefreshAttemptCount, 1)
      assert.strictEqual(payloads[1].tokenRefreshSuccessCount, 1)
      assert.strictEqual(payloads[1].mainReadyTime, 100)
    })

    it('ignores overlapping reportStats calls while a report is in flight', async () => {
      statsDb = await createStatsDb()
      let posts = 0
      const postStarted = createDeferred<void>()
      const releasePost = createDeferred<Response>()

      const store = new StatsStore(
        statsDb,
        new TestActivityMonitor(),
        async () => {
          posts++
          if (posts === 1) {
            postStarted.resolve()
            return releasePost.promise
          }
          return new Response(null, { status: 200 })
        }
      )

      await store.increment('commits', 2)

      const first = store.reportStats([], [])
      await postStarted.promise
      const second = store.reportStats([], [])

      await store.increment('commits', 1)

      releasePost.resolve(new Response(null, { status: 200 }))
      await Promise.all([first, second])

      assert.strictEqual(posts, 1)
      const remaining = await statsDb.dailyMeasures.limit(1).first()
      assert.strictEqual(remaining?.commits, 1)
    })

    it('preserves repeated commits in the same write-access repo during post', async () => {
      statsDb = await createStatsDb()
      const payloads: Array<Record<string, any>> = []
      const postStarted = createDeferred<void>()
      const releasePost = createDeferred<Response>()

      const store = new StatsStore(
        statsDb,
        new TestActivityMonitor(),
        async body => {
          payloads.push(body)
          if (payloads.length === 1) {
            postStarted.resolve()
            return releasePost.promise
          }
          return new Response(null, { status: 200 })
        }
      )

      await store.increment('commitsToRepositoryWithoutWriteAccess', 1)
      store.recordRepositoryCommitedInWithoutWriteAccess(10)

      const reportPromise = store.reportStats([], [])
      await postStarted.promise

      await store.increment('commitsToRepositoryWithoutWriteAccess', 1)
      store.recordRepositoryCommitedInWithoutWriteAccess(10)

      releasePost.resolve(new Response(null, { status: 200 }))
      await reportPromise

      localStorage.removeItem('last-daily-stats-report')
      await store.reportStats([], [])

      assert.strictEqual(payloads.length, 2)
      assert.strictEqual(payloads[0].commitsToRepositoryWithoutWriteAccess, 1)
      assert.strictEqual(
        payloads[0].repositoriesCommittedInWithoutWriteAccess,
        1
      )
      assert.strictEqual(payloads[1].commitsToRepositoryWithoutWriteAccess, 1)
      assert.strictEqual(
        payloads[1].repositoriesCommittedInWithoutWriteAccess,
        1
      )
    })

    it('clears dailyMeasures completely when no concurrent writes occur', async () => {
      statsDb = await createStatsDb()
      const activityMonitor = new TestActivityMonitor()
      const store = new StatsStore(
        statsDb,
        activityMonitor,
        async () => new Response(null, { status: 200 })
      )

      await store.increment('commits', 3)
      activityMonitor.fakeMouseActivity()
      await statsDb.transaction('rw!', statsDb.dailyMeasures, async () => {
        const entry = await statsDb.dailyMeasures.limit(1).first()
        assert.strictEqual(entry?.active, true)
      })

      await store.reportStats([], [])

      assert.strictEqual(await statsDb.dailyMeasures.count(), 0)
      assert.strictEqual(activityMonitor.subscriptionCount, 1)
      assert.notStrictEqual(
        localStorage.getItem('last-daily-stats-report'),
        null
      )
    })
  })
})
