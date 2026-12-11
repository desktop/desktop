import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert'
import { PullRequestStore } from '../../src/lib/stores/pull-request-store'
import { RepositoriesStore } from '../../src/lib/stores/repositories-store'
import {
  TestPullRequestDatabase,
  TestRepositoriesDatabase,
} from '../helpers/databases'
import {
  API,
  getDotComAPIEndpoint,
  IAPIFullRepository,
  IAPIPullRequest,
  MaxResultsError,
} from '../../src/lib/api'
import { APIError } from '../../src/lib/http'
import { Account } from '../../src/models/account'
import { GitHubRepository } from '../../src/models/github-repository'
import { PullRequest } from '../../src/models/pull-request'

const endpoint = getDotComAPIEndpoint()

const apiRepository: IAPIFullRepository = {
  clone_url: 'https://github.com/octocat/hello-world.git',
  ssh_url: 'git@github.com:octocat/hello-world.git',
  html_url: 'https://github.com/octocat/hello-world',
  name: 'hello-world',
  owner: {
    id: 1,
    html_url: 'https://github.com/octocat',
    login: 'octocat',
    avatar_url: 'https://github.com/octocat.png',
    type: 'User',
  },
  private: false,
  fork: false,
  default_branch: 'main',
  pushed_at: '2026-12-01T00:00:00Z',
  has_issues: true,
  archived: false,
  permissions: {
    pull: true,
    push: true,
    admin: false,
  },
  parent: undefined,
}

function createAPIPullRequest(
  prNumber: number,
  updatedAt: string,
  state: 'open' | 'closed' = 'open'
): IAPIPullRequest {
  return {
    number: prNumber,
    title: `PR #${prNumber}`,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: updatedAt,
    state,
    draft: false,
    body: `Body for PR #${prNumber}`,
    user: {
      id: 1,
      html_url: 'https://github.com/octocat',
      login: 'octocat',
      avatar_url: 'https://github.com/octocat.png',
      type: 'User',
    },
    head: {
      ref: `feature-${prNumber}`,
      sha: `${prNumber}`.padStart(40, 'a'),
      repo: apiRepository,
    },
    base: {
      ref: 'main',
      sha: 'b'.repeat(40),
      repo: apiRepository,
    },
  }
}

function createAPIError(status: number, message: string): APIError {
  return new APIError(
    new Response(JSON.stringify({ message }), {
      status,
      statusText: message,
    }),
    { message }
  )
}

describe('PullRequestStore', () => {
  let prDb: TestPullRequestDatabase
  let repoDb: TestRepositoriesDatabase
  let repositoriesStore: RepositoriesStore
  let pullRequestStore: PullRequestStore
  let gitHubRepository: GitHubRepository
  const account = new Account('octocat', endpoint, 'test-token', [], '', 1, '')

  beforeEach(async () => {
    prDb = new TestPullRequestDatabase()
    await prDb.reset()

    repoDb = new TestRepositoriesDatabase()
    await repoDb.reset()

    repositoriesStore = new RepositoriesStore(repoDb)
    pullRequestStore = new PullRequestStore(prDb, repositoriesStore)

    gitHubRepository = await repositoriesStore.upsertGitHubRepository(
      endpoint,
      apiRepository
    )
  })

  afterEach(() => {
    prDb.close()
    repoDb.close()
  })

  for (const [status, label] of [
    [429, 'rate limit'],
    [529, 'load shedding'],
    [500, 'internal server error'],
    [503, 'service unavailable'],
    [403, 'forbidden'],
    [404, 'not found'],
  ] as const) {
    it(`preserves cached PRs and avoids open-PR fallback on HTTP ${status} (${label})`, async t => {
      const initialUpdatedAt = '2026-12-10T09:00:00Z'
      const initialPR = createAPIPullRequest(42, initialUpdatedAt)

      const fetchAllOpenPullRequests = t.mock.fn(async () => [initialPR])
      const fetchUpdatedPullRequests = t.mock.fn(
        async (): Promise<ReadonlyArray<IAPIPullRequest>> => {
          throw createAPIError(status, label)
        }
      )

      const mockApi = {
        fetchAllOpenPullRequests,
        fetchUpdatedPullRequests,
      } as unknown as API
      t.mock.method(API, 'fromAccount', () => mockApi)

      const emitted: Array<ReadonlyArray<PullRequest>> = []
      const disposable = pullRequestStore.onPullRequestsChanged(
        (_repo, prs) => {
          emitted.push(prs)
        }
      )
      t.after(() => disposable.dispose())

      // First refresh populates cache and lastUpdated via fetchAllOpenPullRequests.
      await pullRequestStore.refreshPullRequests(gitHubRepository, account)
      assert.equal(fetchAllOpenPullRequests.mock.callCount(), 1)
      assert.equal(fetchUpdatedPullRequests.mock.callCount(), 0)
      assert.equal(emitted.length, 1)

      const lastUpdatedBeforeFailure = await prDb.getLastUpdated(
        gitHubRepository
      )
      assert.deepEqual(lastUpdatedBeforeFailure, new Date(initialUpdatedAt))

      // Second refresh hits the APIError during incremental fetch.
      await pullRequestStore.refreshPullRequests(gitHubRepository, account)

      assert.equal(fetchUpdatedPullRequests.mock.callCount(), 1)
      assert.equal(
        fetchAllOpenPullRequests.mock.callCount(),
        1,
        'should not fall back to fetchAllOpenPullRequests on APIError'
      )
      assert.equal(
        emitted.length,
        1,
        'should not emit PR list changes when incremental refresh fails'
      )

      // Cached PRs and lastUpdated cursor remain intact.
      const cachedPRs = await pullRequestStore.getAll(gitHubRepository)
      assert.deepEqual(
        cachedPRs.map(pr => pr.pullRequestNumber),
        [42]
      )
      assert.deepEqual(
        await prDb.getLastUpdated(gitHubRepository),
        lastUpdatedBeforeFailure
      )

      // Subsequent refresh after API recovers still uses incremental fetch.
      const nextUpdatedAt = '2026-12-10T10:00:00Z'
      fetchUpdatedPullRequests.mock.mockImplementationOnce(async () => [
        createAPIPullRequest(43, nextUpdatedAt),
      ])

      await pullRequestStore.refreshPullRequests(gitHubRepository, account)
      assert.equal(fetchUpdatedPullRequests.mock.callCount(), 2)
      assert.equal(fetchAllOpenPullRequests.mock.callCount(), 1)

      const recoveredPRs = await pullRequestStore.getAll(gitHubRepository)
      assert.deepEqual(
        recoveredPRs.map(pr => pr.pullRequestNumber),
        [43, 42]
      )
      assert.deepEqual(
        await prDb.getLastUpdated(gitHubRepository),
        new Date(nextUpdatedAt)
      )
    })
  }

  it('falls back to replacing cached PRs with all open PRs on MaxResultsError', async t => {
    const initialPR = createAPIPullRequest(10, '2026-12-01T09:00:00Z')
    const refreshedOpenPR = createAPIPullRequest(99, '2026-12-10T09:00:00Z')

    let openCall = 0
    const fetchAllOpenPullRequests = t.mock.fn(async () => {
      openCall += 1
      return openCall === 1 ? [initialPR] : [refreshedOpenPR]
    })
    const fetchUpdatedPullRequests = t.mock.fn(async () => {
      throw new MaxResultsError('got max pull requests, aborting')
    })

    const mockApi = {
      fetchAllOpenPullRequests,
      fetchUpdatedPullRequests,
    } as unknown as API
    t.mock.method(API, 'fromAccount', () => mockApi)

    // Initial load stores PR #10.
    await pullRequestStore.refreshPullRequests(gitHubRepository, account)
    assert.deepEqual(
      (await pullRequestStore.getAll(gitHubRepository)).map(
        pr => pr.pullRequestNumber
      ),
      [10]
    )

    // Incremental refresh hits MaxResultsError -> clears stale PR #10 and loads PR #99.
    await pullRequestStore.refreshPullRequests(gitHubRepository, account)

    assert.equal(fetchUpdatedPullRequests.mock.callCount(), 1)
    assert.equal(fetchAllOpenPullRequests.mock.callCount(), 2)
    assert.deepEqual(
      (await pullRequestStore.getAll(gitHubRepository)).map(
        pr => pr.pullRequestNumber
      ),
      [99]
    )
    assert.deepEqual(
      await prDb.getLastUpdated(gitHubRepository),
      new Date('2026-12-10T09:00:00Z')
    )
  })

  it('preserves cached PRs and avoids open-PR fallback on network errors', async t => {
    const initialPR = createAPIPullRequest(7, '2026-12-10T09:00:00Z')

    const fetchAllOpenPullRequests = t.mock.fn(async () => [initialPR])
    const fetchUpdatedPullRequests = t.mock.fn(async () => {
      throw new TypeError('Failed to fetch')
    })

    const mockApi = {
      fetchAllOpenPullRequests,
      fetchUpdatedPullRequests,
    } as unknown as API
    t.mock.method(API, 'fromAccount', () => mockApi)

    await pullRequestStore.refreshPullRequests(gitHubRepository, account)
    await pullRequestStore.refreshPullRequests(gitHubRepository, account)

    assert.equal(fetchUpdatedPullRequests.mock.callCount(), 1)
    assert.equal(fetchAllOpenPullRequests.mock.callCount(), 1)
    assert.deepEqual(
      (await pullRequestStore.getAll(gitHubRepository)).map(
        pr => pr.pullRequestNumber
      ),
      [7]
    )
    assert.deepEqual(
      await prDb.getLastUpdated(gitHubRepository),
      new Date('2026-12-10T09:00:00Z')
    )
  })
})
