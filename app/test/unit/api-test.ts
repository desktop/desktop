import { describe, it } from 'node:test'
import assert from 'node:assert'
import {
  API,
  getHTMLURL,
  getNextPagePathWithIncreasingPageSize,
  getOAuthAuthorizationURL,
} from '../../src/lib/api'
import { CopilotError } from '../../src/lib/copilot-error'
import { APIError } from '../../src/lib/http'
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

  describe('agent merge', () => {
    const createAPI = (response: Response) => {
      const api = new API('https://api.github.com', 'token')
      const requests = new Array<{
        method: string
        path: string
        body?: object
      }>()
      Reflect.set(
        api,
        'request',
        async (
          _endpoint: string,
          method: string,
          path: string,
          options: { body?: object }
        ) => {
          requests.push({ method, path, ...options })
          return response
        }
      )
      return { api, requests }
    }

    describe('fetchAgentMergeActivity', () => {
      const sessionURL = 'https://github.com/Octo/Repo/sessions/session-123'
      const status = {
        presentation: {
          message: 'Copilot is fixing a failing check.',
          kind: 'BUSY',
        },
        expiresAt: '2026-12-17T23:59:00Z',
        expiredPresentation: {
          message: 'Refreshing Copilot activity.',
          kind: 'A_NEWER_KIND',
        },
        activeSession: { id: 'session-123', url: sessionURL },
      }
      const activity = (
        viewerCanSeeAgentMerge: boolean | null,
        value: object | null = status
      ) => ({
        data: {
          repository: {
            pullRequest: {
              viewerCanSeeAgentMerge,
              agentMerge: { status: value },
            },
          },
        },
      })

      it('reads the scoped presentation, deadline, and authorized URL', async () => {
        const { api, requests } = createAPI(Response.json(activity(true)))
        assert.deepStrictEqual(
          await api.fetchAgentMergeActivity('octo', 'repo', 42),
          {
            message: status.presentation.message,
            kind: 'BUSY',
            expiresAt: Date.parse(status.expiresAt),
            expiredMessage: status.expiredPresentation.message,
            expiredKind: 'UNKNOWN',
            sessionURL,
          }
        )
        const [{ method, path, body }] = requests
        assert.strictEqual(method, 'POST')
        assert.strictEqual(path, '/graphql')
        assert.ok(body && 'query' in body && typeof body.query === 'string')
        assert.match(body.query, /pullRequest\(number: \$number\)/)
        assert.match(body.query, /activeSession\s*{\s*id url\s*}/)
        assert.match(body.query, /presentation\s*{\s*message kind\s*}/)
        assert.doesNotMatch(
          body.query,
          /\b(availableActions|activityChannel)\b/
        )
        assert.ok('variables' in body)
        assert.deepStrictEqual(body.variables, {
          owner: 'octo',
          name: 'repo',
          number: 42,
        })
      })

      it('withholds status without an explicit grant or backend activity', async () => {
        for (const body of [
          activity(false),
          activity(null),
          activity(true, null),
        ]) {
          const { api } = createAPI(Response.json(body))
          assert.strictEqual(
            await api.fetchAgentMergeActivity('octo', 'repo', 42),
            null
          )
        }
      })

      it('does not invent a link or deadline when the server omits them', async () => {
        const { api } = createAPI(
          Response.json(
            activity(true, {
              ...status,
              expiresAt: null,
              expiredPresentation: null,
              activeSession: null,
            })
          )
        )
        assert.deepStrictEqual(
          await api.fetchAgentMergeActivity('octo', 'repo', 42),
          {
            message: status.presentation.message,
            kind: 'BUSY',
            expiresAt: null,
            expiredMessage: null,
            expiredKind: 'UNKNOWN',
            sessionURL: null,
          }
        )
      })

      it('keeps the message but drops invalid or out-of-scope session URLs', async () => {
        for (const url of [
          sessionURL.replace('https:', 'http:'),
          sessionURL.replace('github.com', 'github.com.example.com'),
          sessionURL.replace('github.com', 'user@github.com'),
          sessionURL.replace('/Repo/', '/OtherRepo/'),
          sessionURL.replace('/sessions/', '/pull/'),
          sessionURL.replace('session-123', 'Session-123'),
          `${sessionURL}?redirect=elsewhere`,
          `${sessionURL}#fragment`,
        ]) {
          const { api } = createAPI(
            Response.json(
              activity(true, {
                ...status,
                activeSession: { id: 'session-123', url },
              })
            )
          )
          const result = await api.fetchAgentMergeActivity('octo', 'repo', 42)
          assert.strictEqual(result?.message, status.presentation.message)
          assert.strictEqual(result?.sessionURL, null)
        }
      })

      it('rejects GraphQL partial errors and malformed presentations', async () => {
        for (const body of [
          { ...activity(true), errors: [{ message: 'Service unavailable' }] },
          activity(true, { ...status, expiresAt: 'unknown' }),
          activity(true, { ...status, presentation: { message: [] } }),
        ]) {
          const { api } = createAPI(Response.json(body))
          await assert.rejects(
            api.fetchAgentMergeActivity('octo', 'repo', 42),
            APIError
          )
        }
      })
    })

    describe('fetchAgentMergeCapabilities', () => {
      const pullRequest = {
        state: 'CLOSED',
        viewerCanSeeAgentMerge: true,
        viewerCanEnableAgentMerge: true,
        viewerCanDisableAgentMerge: false,
        agentMerge: { availableActions: ['FIX_CI', 'FUTURE_ACTION'] },
      }
      const capabilitiesResponse = (capabilities: object | null) => ({
        data: { repository: { pullRequest: capabilities } },
      })

      it('reads viewer permissions separately from the REST enrollment', async () => {
        const { api, requests } = createAPI(
          Response.json(capabilitiesResponse(pullRequest))
        )

        assert.deepStrictEqual(
          await api.fetchAgentMergeCapabilities('octo', 'repo', 42),
          pullRequest
        )
        assert.equal(requests.length, 1)
        const [{ method, path, body }] = requests
        assert.equal(method, 'POST')
        assert.equal(path, '/graphql')
        assert.ok(body && 'query' in body && typeof body.query === 'string')
        assert.match(body.query, /pullRequest\(number: \$number\)/)
        assert.match(
          body.query,
          /pullRequest\(number: \$number\)\s*{\s*state\b/
        )
        assert.match(
          body.query,
          /agentMerge\s*{\s*availableActions\s*availableActionOptions\s*{\s*action\s*label\s*description\s*}\s*}/
        )
        assert.doesNotMatch(body.query, /\b(enrollment|status|mutation)\b/)
        assert.ok('variables' in body)
        assert.deepStrictEqual(body.variables, {
          owner: 'octo',
          name: 'repo',
          number: 42,
        })
      })

      it('keeps valid action options and drops malformed ones', async () => {
        const option = {
          action: 'ADDRESS_GHAS_COMMENTS',
          label: 'Address code scanning alerts',
          description: 'Fix issues detected by GitHub Advanced Security',
        }
        for (const [availableActionOptions, expected] of [
          [[option], [option]],
          [[option, { action: 'FIX_CI', label: '' }, null], [option]],
          ['not a list', null],
        ] as const) {
          const agentMerge = { availableActions: ['FIX_CI'] }
          const { api } = createAPI(
            Response.json(
              capabilitiesResponse({
                ...pullRequest,
                agentMerge: { ...agentMerge, availableActionOptions },
              })
            )
          )
          assert.deepStrictEqual(
            await api.fetchAgentMergeCapabilities('octo', 'repo', 42),
            {
              ...pullRequest,
              agentMerge: { ...agentMerge, availableActionOptions: expected },
            }
          )
        }
      })

      it('preserves explicit denials and null rather than inferring permission', async () => {
        for (const agentMerge of [
          null,
          { availableActions: null },
          { availableActions: [] },
        ]) {
          const denied = {
            state: 'OPEN',
            viewerCanSeeAgentMerge: false,
            viewerCanEnableAgentMerge: null,
            viewerCanDisableAgentMerge: false,
            agentMerge,
          }
          const { api } = createAPI(Response.json(capabilitiesResponse(denied)))
          assert.deepStrictEqual(
            await api.fetchAgentMergeCapabilities('octo', 'repo', 42),
            denied
          )
        }
      })

      it('rejects GraphQL errors with or without positive partial data', async () => {
        for (const data of [capabilitiesResponse(pullRequest).data, null]) {
          const { api } = createAPI(
            Response.json({
              data,
              errors: [
                {
                  message: 'Resource not accessible by integration',
                  path: ['repository', 'pullRequest', 'agentMerge'],
                },
              ],
            })
          )
          await assert.rejects(
            api.fetchAgentMergeCapabilities('octo', 'repo', 42),
            (e: unknown) =>
              e instanceof APIError &&
              e.responseStatus === 200 &&
              e.message === 'Resource not accessible by integration'
          )
        }
      })

      it('keeps an explicit denial beside sibling errors without any grants', async () => {
        const { api } = createAPI(
          Response.json({
            ...capabilitiesResponse({
              ...pullRequest,
              viewerCanSeeAgentMerge: false,
              agentMerge: null,
            }),
            errors: [
              {
                message: 'Something went wrong',
                path: ['repository', 'pullRequest', 'agentMerge'],
              },
            ],
          })
        )
        assert.deepStrictEqual(
          await api.fetchAgentMergeCapabilities('octo', 'repo', 42),
          {
            state: null,
            viewerCanSeeAgentMerge: false,
            viewerCanEnableAgentMerge: null,
            viewerCanDisableAgentMerge: null,
            agentMerge: null,
          }
        )
      })

      it('rejects a malformed GraphQL error envelope', async () => {
        const { api } = createAPI(
          Response.json({
            ...capabilitiesResponse(pullRequest),
            errors: [null],
          })
        )
        await assert.rejects(
          api.fetchAgentMergeCapabilities('octo', 'repo', 42),
          (e: unknown) =>
            e instanceof APIError &&
            e.message ===
              'GitHub returned an invalid Agent Merge error response.'
        )
      })

      it('rejects missing or malformed capability data', async () => {
        for (const capabilities of [
          null,
          {},
          { ...pullRequest, state: null },
          { ...pullRequest, state: 'UNKNOWN' },
          { ...pullRequest, viewerCanEnableAgentMerge: 'true' },
          { ...pullRequest, agentMerge: undefined },
          { ...pullRequest, agentMerge: {} },
          { ...pullRequest, agentMerge: { availableActions: [null] } },
        ]) {
          const { api } = createAPI(
            Response.json(capabilitiesResponse(capabilities))
          )
          await assert.rejects(
            api.fetchAgentMergeCapabilities('octo', 'repo', 42),
            (e: unknown) =>
              e instanceof APIError &&
              e.message === 'GitHub did not return Agent Merge capabilities.'
          )
        }
      })

      it('preserves the HTTP error when the request is denied', async () => {
        const { api } = createAPI(
          Response.json(
            { message: 'Forbidden', errors: [null] },
            { status: 403 }
          )
        )
        await assert.rejects(
          api.fetchAgentMergeCapabilities('octo', 'repo', 42),
          (e: unknown) =>
            e instanceof APIError &&
            e.responseStatus === 403 &&
            e.message === 'Forbidden'
        )
      })
    })

    it('returns the enabled enrollment', async () => {
      const enrollment = {
        allowed_actions: ['fix_ci'],
        created_at: '2026-12-15T18:09:51.741974534Z',
        updated_at: '2026-12-15T18:09:51.741974534Z',
        user: { id: 75402236 },
      }
      const { api, requests } = createAPI(
        new Response(JSON.stringify(enrollment), { status: 200 })
      )

      assert.deepStrictEqual(
        await api.fetchAgentMergeEnrollment('octo', 'repo', 1),
        enrollment
      )
      assert.deepStrictEqual(requests, [
        { method: 'GET', path: '/agents/repos/octo/repo/pulls/1/agent-merge' },
      ])
    })

    it('returns null when the enrollment is not found', async () => {
      const { api } = createAPI(
        new Response(
          JSON.stringify({
            documentation_url: 'https://docs.github.com/rest',
            message: 'Not found.',
          }),
          { status: 404 }
        )
      )

      assert.equal(await api.fetchAgentMergeEnrollment('octo', 'repo', 1), null)
    })

    it('throws an APIError for other failures', async () => {
      const { api } = createAPI(
        new Response(JSON.stringify({ message: 'Forbidden' }), { status: 403 })
      )

      await assert.rejects(
        () => api.fetchAgentMergeEnrollment('octo', 'repo', 1),
        (e: unknown) => e instanceof APIError && e.responseStatus === 403
      )
    })

    for (const [status, description, actions] of [
      [201, 'enabling enrollment', ['fix_ci', 'resolve_merge_conflicts']],
      [200, 'replacing enrollment', ['fix_ci', 'future_action']],
    ] as const) {
      it(`sends the complete action list when ${description}`, async () => {
        const enrollment = {
          allowed_actions: actions,
          created_at: '2026-12-15T18:09:51Z',
          updated_at: '2026-12-15T18:10:51Z',
          user: { id: 123 },
        }
        const { api, requests } = createAPI(
          new Response(JSON.stringify(enrollment), { status })
        )

        assert.deepStrictEqual(
          await api.updateAgentMergeEnrollment('octo', 'repo', 1, actions),
          enrollment
        )
        assert.deepStrictEqual(requests, [
          {
            method: 'PUT',
            path: '/agents/repos/octo/repo/pulls/1/agent-merge',
            body: { allowed_actions: actions },
          },
        ])
      })
    }

    it('throws an APIError when the save returns 404', async () => {
      const { api } = createAPI(
        new Response(JSON.stringify({ message: 'Not found.' }), { status: 404 })
      )

      await assert.rejects(
        () => api.updateAgentMergeEnrollment('octo', 'repo', 1, ['fix_ci']),
        (e: unknown) => e instanceof APIError && e.responseStatus === 404
      )
    })

    it('disables enrollment without parsing a 204 response', async () => {
      const { api, requests } = createAPI(new Response(null, { status: 204 }))

      await api.disableAgentMergeEnrollment('octo', 'repo', 1)

      assert.deepStrictEqual(requests, [
        {
          method: 'DELETE',
          path: '/agents/repos/octo/repo/pulls/1/agent-merge',
        },
      ])
    })

    it('throws an APIError when disabling returns 404', async () => {
      const { api } = createAPI(
        new Response(JSON.stringify({ message: 'Not found.' }), { status: 404 })
      )

      await assert.rejects(
        () => api.disableAgentMergeEnrollment('octo', 'repo', 1),
        (e: unknown) =>
          e instanceof APIError &&
          e.responseStatus === 404 &&
          e.apiError?.message === 'Not found.'
      )
    })

    it('throws an APIError when disabling returns an empty 404', async () => {
      const { api } = createAPI(new Response(null, { status: 404 }))

      await assert.rejects(
        () => api.disableAgentMergeEnrollment('octo', 'repo', 1),
        (e: unknown) =>
          e instanceof APIError &&
          e.responseStatus === 404 &&
          e.apiError === null
      )
    })
  })
})
