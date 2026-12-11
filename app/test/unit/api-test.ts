import { describe, it } from 'node:test'
import assert from 'node:assert'
import {
  API,
  getHTMLURL,
  getNextPagePathWithIncreasingPageSize,
  getOAuthAuthorizationURL,
} from '../../src/lib/api'
import { CopilotError } from '../../src/lib/copilot-error'
import * as URL from 'url'

interface IPageInfo {
  per_page: number
  page: number
}

function createHeadersWithNextLink(url: string) {
  return new Headers({
    Link: `<${url}>; rel="next"`,
  })
}

function assertNext(current: IPageInfo, expected: IPageInfo) {
  const headers = createHeadersWithNextLink(
    `/items?per_page=${current.per_page}&page=${current.page}`
  )

  const nextPath = getNextPagePathWithIncreasingPageSize(
    new Response(null, { headers })
  )

  assert(nextPath !== null)
  const { pathname, query } = URL.parse(nextPath, true)

  assert.equal(pathname, '/items')

  const per_page = parseInt(
    typeof query.per_page === 'string' ? query.per_page : '',
    10
  )
  const page = parseInt(typeof query.page === 'string' ? query.page : '', 10)

  assert.equal(per_page, expected.per_page)
  assert.equal(page, expected.page)

  // If getNextPagePathWithIncreasingPageSize has fiddled with the
  // page size or page number we want to ensure that the next page will
  // get us more items than what we've gotten thus far.
  if (current.per_page !== per_page || current.page !== page) {
    const receivedCurrent = current.per_page * current.page
    const receivedNext = per_page * page

    assert(receivedNext > receivedCurrent)
  }
}

describe('API', () => {
  describe('getOAuthAuthorizationURL', () => {
    it('asks which account to use when no login is expected', () => {
      const url = new globalThis.URL(
        getOAuthAuthorizationURL(
          'https://api.github.com',
          'csrf-state',
          undefined,
          false
        )
      )
      assert.strictEqual(url.origin, 'https://github.com')
      assert.strictEqual(url.searchParams.get('state'), 'csrf-state')
      assert.strictEqual(url.searchParams.has('client_id'), true)
      assert.ok(url.searchParams.get('scope'))
      assert.strictEqual(url.searchParams.has('login'), false)
      assert.strictEqual(url.searchParams.has('allow_signup'), false)
      assert.strictEqual(url.searchParams.get('prompt'), 'select_account')
    })

    it('encodes the expected login and disables signup for targeted authentication', () => {
      const url = new globalThis.URL(
        getOAuthAuthorizationURL(
          'https://enterprise.example.com/api/v3',
          'csrf-state',
          'mona+work&scope=admin',
          false
        )
      )
      assert.strictEqual(url.origin, 'https://enterprise.example.com')
      assert.strictEqual(url.searchParams.get('login'), 'mona+work&scope=admin')
      assert.strictEqual(url.searchParams.get('allow_signup'), 'false')
      assert.strictEqual(url.searchParams.get('state'), 'csrf-state')
      assert.notStrictEqual(url.searchParams.get('scope'), 'admin')
      assert.strictEqual(url.searchParams.has('prompt'), false)
    })
  })
  describe('getHTMLURL', () => {
    it('maps the GitHub.com API endpoint to github.com', () => {
      assert.equal(getHTMLURL('https://api.github.com'), 'https://github.com')
    })

    it('strips the API path from GitHub Enterprise Server endpoints', () => {
      assert.equal(
        getHTMLURL('https://ghe.example.com/api/v3'),
        'https://ghe.example.com'
      )
      assert.equal(
        getHTMLURL('http://ghe.example.com/api'),
        'http://ghe.example.com'
      )
    })

    it('preserves non-default ports for GitHub Enterprise Server', () => {
      assert.equal(
        getHTMLURL('https://ghe.example.com:8443/api/v3'),
        'https://ghe.example.com:8443'
      )
      assert.equal(
        getHTMLURL('http://ghe.example.com:8080/api/v3'),
        'http://ghe.example.com:8080'
      )
    })

    it('omits default ports for GitHub Enterprise Server', () => {
      assert.equal(
        getHTMLURL('https://ghe.example.com:443/api/v3'),
        'https://ghe.example.com'
      )
    })

    it('strips the api subdomain from ghe.com endpoints', () => {
      assert.equal(
        getHTMLURL('https://api.my-company.ghe.com/'),
        'https://my-company.ghe.com/'
      )
    })

    it('preserves non-default ports for ghe.com endpoints', () => {
      assert.equal(
        getHTMLURL('https://api.my-company.ghe.com:8443/'),
        'https://my-company.ghe.com:8443/'
      )
    })

    it('works when window is not defined (main process)', t => {
      const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'window')
      Reflect.deleteProperty(globalThis, 'window')
      t.after(() => {
        if (descriptor !== undefined) {
          Object.defineProperty(globalThis, 'window', descriptor)
        }
      })

      assert.equal(typeof window, 'undefined')
      assert.equal(
        getHTMLURL('https://ghe.example.com:8443/api/v3'),
        'https://ghe.example.com:8443'
      )
      assert.equal(
        getHTMLURL('https://api.my-company.ghe.com/'),
        'https://my-company.ghe.com/'
      )
    })
  })

  describe('getNextPagePathWithIncreasingPageSize', () => {
    it("returns null when there's no link header", () => {
      assert(getNextPagePathWithIncreasingPageSize(new Response()) === null)
    })

    it('returns raw link when missing page size', () => {
      const nextPath = getNextPagePathWithIncreasingPageSize(
        new Response(null, {
          headers: createHeadersWithNextLink('/items?page=2'),
        })
      )

      assert.equal(nextPath, '/items?page=2')
    })

    it('returns raw link when missing page number', () => {
      const nextPath = getNextPagePathWithIncreasingPageSize(
        new Response(null, {
          headers: createHeadersWithNextLink('/items?per_page=10'),
        })
      )

      assert.equal(nextPath, '/items?per_page=10')
    })

    it('does not increase page size when not aligned', () => {
      const nextPath = getNextPagePathWithIncreasingPageSize(
        new Response(null, {
          headers: createHeadersWithNextLink('/items?per_page=10&page=2'),
        })
      )

      assert.equal(nextPath, '/items?per_page=10&page=2')
    })

    it('increases page size on alignment with an initial page size of 10', () => {
      assertNext({ per_page: 10, page: 2 }, { per_page: 10, page: 2 })
      assertNext({ per_page: 10, page: 3 }, { per_page: 20, page: 2 })
      assertNext({ per_page: 20, page: 2 }, { per_page: 20, page: 2 })
      assertNext({ per_page: 20, page: 3 }, { per_page: 40, page: 2 })
      assertNext({ per_page: 40, page: 2 }, { per_page: 40, page: 2 })
      assertNext({ per_page: 40, page: 3 }, { per_page: 80, page: 2 })
      assertNext({ per_page: 80, page: 3 }, { per_page: 80, page: 3 })
      assertNext({ per_page: 80, page: 4 }, { per_page: 80, page: 4 })
      assertNext({ per_page: 80, page: 5 }, { per_page: 80, page: 5 })
      assertNext({ per_page: 80, page: 6 }, { per_page: 100, page: 5 })
    })

    it('increases page size on alignment with an initial page size of 5', () => {
      assertNext({ per_page: 5, page: 2 }, { per_page: 5, page: 2 })
      assertNext({ per_page: 5, page: 3 }, { per_page: 10, page: 2 })
    })

    it('increases page size on alignment with an initial page size of 1', () => {
      assertNext({ per_page: 1, page: 2 }, { per_page: 1, page: 2 })
      assertNext({ per_page: 1, page: 3 }, { per_page: 2, page: 2 })
      assertNext({ per_page: 2, page: 3 }, { per_page: 4, page: 2 })
      assertNext({ per_page: 4, page: 2 }, { per_page: 4, page: 2 })
      assertNext({ per_page: 4, page: 3 }, { per_page: 8, page: 2 })
      assertNext({ per_page: 8, page: 2 }, { per_page: 8, page: 2 })
      assertNext({ per_page: 8, page: 3 }, { per_page: 16, page: 2 })
      assertNext({ per_page: 16, page: 2 }, { per_page: 16, page: 2 })
      assertNext({ per_page: 16, page: 3 }, { per_page: 32, page: 2 })
      assertNext({ per_page: 32, page: 2 }, { per_page: 32, page: 2 })
      assertNext({ per_page: 32, page: 3 }, { per_page: 64, page: 2 })
    })

    it("doesn't increase page size when page size is 100", () => {
      assertNext({ per_page: 100, page: 2 }, { per_page: 100, page: 2 })
      assertNext({ per_page: 100, page: 3 }, { per_page: 100, page: 3 })
      assertNext({ per_page: 100, page: 4 }, { per_page: 100, page: 4 })
      assertNext({ per_page: 100, page: 5 }, { per_page: 100, page: 5 })
      assertNext({ per_page: 100, page: 6 }, { per_page: 100, page: 6 })
      assertNext({ per_page: 100, page: 7 }, { per_page: 100, page: 7 })
      assertNext({ per_page: 100, page: 8 }, { per_page: 100, page: 8 })
      assertNext({ per_page: 100, page: 9 }, { per_page: 100, page: 9 })
      assertNext({ per_page: 100, page: 10 }, { per_page: 100, page: 10 })
    })
  })

  describe('getDiffChangesCommitMessage', () => {
    it('preserves structured payment required errors for the legacy Copilot API path', async () => {
      const api = new API(
        'https://api.github.com',
        'token',
        'https://copilot.example.com'
      )

      Reflect.set(
        api,
        'request',
        async () =>
          new Response(
            JSON.stringify({
              error: {
                code: 'quota_exceeded',
                message:
                  'You have used all available Copilot premium requests.',
              },
            }),
            {
              status: 402,
              headers: {
                'Retry-After': '300',
              },
            }
          )
      )

      await assert.rejects(
        () => api.getDiffChangesCommitMessage('diff --git a/file b/file'),
        error => {
          assert(error instanceof CopilotError)
          assert.equal(error.code, 'quota_exceeded')
          assert.equal(
            error.message,
            'You have used all available Copilot premium requests.'
          )
          assert.equal(error.retryAfter, '300')
          return true
        }
      )
    })
  })

  describe('fetchAgentMergeCapabilities', () => {
    interface IRecordedRequest {
      readonly method: string
      readonly path: string
      readonly body:
        | {
            readonly query: string
            readonly variables: {
              readonly owner: string
              readonly name: string
              readonly number: number
              readonly lookupEnrollment: boolean
            }
          }
        | undefined
    }

    const enabledEnrollment = {
      allowed_actions: ['fix_ci', 'future_action'],
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-02T00:00:00Z',
      user: { id: 42 },
    }

    const capabilities = {
      viewerCanSeeAgentMerge: true,
      viewerCanEnableAgentMerge: false,
      viewerCanDisableAgentMerge: true,
      agentMerge: {
        availableActions: ['FIX_CI', 'RESOLVE_MERGE_CONFLICTS'],
        viewerEligibility: {
          decision: 'DENIED',
          reason: 'UNSUPPORTED_CONFIGURATION',
        },
      },
    }

    function createAPI(
      restResponse: Response,
      graphqlResponse: object,
      requests: IRecordedRequest[] = []
    ) {
      const api = new API('https://api.github.com', 'token')
      Reflect.set(
        api,
        'request',
        async (
          _endpoint: string,
          method: string,
          path: string,
          options?: { body?: IRecordedRequest['body'] }
        ) => {
          requests.push({ method, path, body: options?.body })
          return path === '/graphql'
            ? Response.json(graphqlResponse)
            : restResponse
        }
      )
      return api
    }

    it('keeps the complete REST action list and reads capabilities from GraphQL', async () => {
      const requests: IRecordedRequest[] = []
      const api = createAPI(
        Response.json(enabledEnrollment),
        { data: { repository: { pullRequest: capabilities } } },
        requests
      )

      assert.deepStrictEqual(
        await api.fetchAgentMergeCapabilities('desktop', 'desktop', 123),
        { enabledEnrollment, capabilities, errors: [] }
      )
      assert.deepStrictEqual(
        requests.map(({ method, path }) => [method, path]),
        [
          ['GET', '/agents/repos/desktop/desktop/pulls/123/agent-merge'],
          ['POST', '/graphql'],
        ]
      )
      const query = requests[1].body?.query ?? ''
      assert.deepStrictEqual(requests[1].body?.variables, {
        owner: 'desktop',
        name: 'desktop',
        number: 123,
        lookupEnrollment: false,
      })
      assert.doesNotMatch(query, /\ballowedActions\b/)
      assert.match(query, /\bavailableActions\b/)
      assert.match(query, /\bviewerEligibility\b/)
      assert.match(query, /enrollment @include\(if: \$lookupEnrollment\)/)
    })

    it('checks enrollment state in GraphQL after an ambiguous REST 404', async () => {
      for (const enrollmentState of [
        null,
        { enabled: false, disabledReason: 'MANUAL' },
        { enabled: true, disabledReason: null },
      ]) {
        const requests: IRecordedRequest[] = []
        const pullRequest = {
          ...capabilities,
          agentMerge: { ...capabilities.agentMerge, enrollmentState },
        }
        const api = createAPI(
          new Response(null, { status: 404 }),
          { data: { repository: { pullRequest } } },
          requests
        )
        assert.deepStrictEqual(
          await api.fetchAgentMergeCapabilities('desktop', 'desktop', 1),
          { enabledEnrollment: null, capabilities: pullRequest, errors: [] }
        )
        assert.strictEqual(requests[1].body?.variables.lookupEnrollment, true)
      }
    })

    it('leaves enrollment unknown when the pull request is unavailable', async () => {
      const api = createAPI(new Response(null, { status: 404 }), {
        data: { repository: { pullRequest: null } },
      })
      assert.deepStrictEqual(
        await api.fetchAgentMergeCapabilities('desktop', 'desktop', 1),
        { enabledEnrollment: null, capabilities: null, errors: [] }
      )
    })

    it('returns GraphQL field errors without discarding REST settings', async () => {
      const partial = {
        ...capabilities,
        viewerCanEnableAgentMerge: null,
      }
      const errors = [
        {
          message: 'Cannot determine whether the viewer can enable Agent Merge',
          path: ['repository', 'pullRequest', 'viewerCanEnableAgentMerge'],
        },
      ]
      const api = createAPI(Response.json(enabledEnrollment), {
        data: { repository: { pullRequest: partial } },
        errors,
      })

      assert.deepStrictEqual(
        await api.fetchAgentMergeCapabilities('desktop', 'desktop', 1),
        { enabledEnrollment, capabilities: partial, errors }
      )
    })

    it('throws when GraphQL returns no data', async () => {
      const api = createAPI(Response.json(enabledEnrollment), {
        data: null,
        errors: [{ message: 'Query is unavailable' }],
      })

      await assert.rejects(
        () => api.fetchAgentMergeCapabilities('desktop', 'desktop', 1),
        /Query is unavailable/
      )
    })

    it('throws when GraphQL omits requested fields', async () => {
      for (const data of [{}, { repository: {} }]) {
        const api = createAPI(Response.json(enabledEnrollment), { data })
        await assert.rejects(
          () => api.fetchAgentMergeCapabilities('desktop', 'desktop', 1),
          /GraphQL returned incomplete data/
        )
      }
    })

    it('throws for non-404 REST errors without falling back to GraphQL', async () => {
      const requests: IRecordedRequest[] = []
      const api = createAPI(
        Response.json({ message: 'Service unavailable' }, { status: 503 }),
        {},
        requests
      )

      await assert.rejects(
        () => api.fetchAgentMergeCapabilities('desktop', 'desktop', 1),
        /Service unavailable/
      )
      assert.strictEqual(requests.length, 1)
    })
  })

  describe('fetchProtectedBranches', () => {
    const createAPI = (request: () => Promise<Response>) => {
      const api = new API('https://api.github.com', 'token')
      Reflect.set(api, 'request', request)
      return api
    }

    it('returns the protected branches from a successful request', async () => {
      const branches = [
        { name: 'main', protected: true },
        { name: 'release', protected: true },
      ]
      const api = createAPI(
        async () => new Response(JSON.stringify(branches), { status: 200 })
      )

      assert.deepEqual(
        await api.fetchProtectedBranches('desktop', 'desktop'),
        branches
      )
    })

    it('returns an empty array when the request succeeds without protected branches', async () => {
      const api = createAPI(
        async () => new Response(JSON.stringify([]), { status: 200 })
      )

      assert.deepEqual(
        await api.fetchProtectedBranches('desktop', 'desktop'),
        []
      )
    })

    it('returns null when the request fails', async () => {
      const api = createAPI(async () => {
        throw new Error('Network request failed')
      })

      assert.equal(await api.fetchProtectedBranches('desktop', 'desktop'), null)
    })

    it('returns null when the repository is not found', async () => {
      const api = createAPI(
        async () =>
          new Response(JSON.stringify({ message: 'Not Found' }), {
            status: 404,
          })
      )

      assert.equal(await api.fetchProtectedBranches('desktop', 'desktop'), null)
    })
  })
})
