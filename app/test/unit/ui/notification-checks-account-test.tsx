import assert from 'node:assert'
import { before, beforeEach, describe, it, mock } from 'node:test'
import * as React from 'react'
import {
  API,
  APICheckConclusion,
  APICheckStatus,
  IAPIPullRequest,
} from '../../../src/lib/api'
import * as checksModule from '../../../src/lib/ci-checks/ci-checks'
import { Account } from '../../../src/models/account'
import { GitHubRepository } from '../../../src/models/github-repository'
import { Owner } from '../../../src/models/owner'
import { PopupType } from '../../../src/models/popup'
import { PullRequest, PullRequestRef } from '../../../src/models/pull-request'
import {
  Repository,
  assertIsRepositoryWithGitHubRepository,
} from '../../../src/models/repository'
import type { Dispatcher } from '../../../src/ui/dispatcher'
import { createMockAPI, createMockAPIIdentity } from '../../helpers/mock-api'
import { fireEvent, render, screen, waitFor } from '../../helpers/ui/render'

const endpoint = 'https://api.github.com'
const first = new Account('first', endpoint, 'first-token', [], '', 1, '')
const second = new Account('second', endpoint, 'second-token', [], '', 2, '')
const github = new GitHubRepository('repo', new Owner('owner', endpoint, 1), 1)
const ref = new PullRequestRef('branch', 'abc123', github)
const pullRequest = new PullRequest(
  new Date(),
  'PR',
  1,
  ref,
  ref,
  'second',
  false,
  ''
)
const checks: ReadonlyArray<checksModule.IRefCheck> = [
  {
    id: 1,
    name: 'Build',
    description: '',
    status: APICheckStatus.Completed,
    conclusion: APICheckConclusion.Failure,
    appName: '',
    htmlUrl: null,
    checkSuiteId: 1,
  },
]
const workflows = mock.fn<typeof checksModule.getCheckRunActionsWorkflowRuns>(
  async (_account, _owner, _name, _ref, original) => original
)
const logs = mock.fn<
  typeof checksModule.getLatestPRWorkflowRunsLogsForCheckRun
>(async (_api, _owner, _name, original) => original)

before(() => {
  mock.module('../../../src/ui/main-process-proxy.ts', {
    namedExports: { sendDialogDidOpen: () => {} },
  })
  mock.module('../../../src/lib/ci-checks/ci-checks.ts', {
    namedExports: {
      ...checksModule,
      getCheckRunActionsWorkflowRuns: workflows,
      getLatestPRWorkflowRunsLogsForCheckRun: logs,
    },
  })
})

beforeEach(() => {
  workflows.mock.resetCalls()
  workflows.mock.mockImplementation(
    async (_account, _owner, _name, _ref, original) => original
  )
  logs.mock.resetCalls()
})

function local(login: string | null) {
  const repository = new Repository(
    '/repo',
    1,
    github,
    false,
    null,
    {},
    false,
    undefined,
    undefined,
    login
  )
  assertIsRepositoryWithGitHubRepository(repository)
  return repository
}

async function renderChecks(
  login: string | null,
  accounts: ReadonlyArray<Account> = [first, second],
  closeChecksIfOpen = () => true,
  notifiedPR = pullRequest
) {
  const { PullRequestChecksFailed } = await import(
    '../../../src/ui/notifications/pull-request-checks-failed'
  )
  const showPopup = mock.fn<Dispatcher['showPopup']>(async () => {})
  const dispatcher: Pick<Dispatcher, 'incrementMetric' | 'showPopup'> = {
    incrementMetric: async () => {},
    showPopup,
  }
  const props = {
    dispatcher: dispatcher as Dispatcher,
    shouldChangeRepository: false,
    repository: local(login),
    accounts,
    pullRequest: notifiedPR,
    checks,
    closeChecksIfOpen,
    onSubmit: () => {},
    onDismissed: () => {},
  }
  const view = render(<PullRequestChecksFailed {...props} />)
  return {
    ...view,
    showPopup,
    update: (assigned: string | null, updatedAccounts = accounts) =>
      view.rerender(
        <PullRequestChecksFailed
          {...props}
          repository={local(assigned)}
          accounts={updatedAccounts}
        />
      ),
  }
}

describe('Notification Agent merge action', () => {
  const copilotAccount = new Account(
    second.login,
    endpoint,
    'copilot-token',
    [],
    '',
    second.id,
    '',
    undefined,
    undefined,
    true
  )
  const label = { name: 'Agent merge…', hidden: true }

  function apiPullRequest(state: IAPIPullRequest['state']): IAPIPullRequest {
    const apiRef = { ref: ref.ref, sha: ref.sha, repo: null }
    return {
      state,
      number: pullRequest.pullRequestNumber,
      title: pullRequest.title,
      created_at: '',
      updated_at: '',
      user: createMockAPIIdentity(),
      head: apiRef,
      base: apiRef,
      body: '',
    }
  }

  it('uses the notification PR and waits until Checks allows dismissal', async t => {
    t.mock.property(process, 'env', {
      ...process.env,
      GITHUB_DESKTOP_PREVIEW_FEATURES: '1',
    })
    const fetch = t.mock.fn<API['fetchPullRequest']>(async () =>
      apiPullRequest('open')
    )
    t.mock.method(API, 'fromAccount', () =>
      createMockAPI({ fetchPullRequest: fetch })
    )
    const closeChecks = t.mock.fn(() => false)
    const view = await renderChecks('second', [copilotAccount], closeChecks)

    const button = await screen.findByRole('button', label)
    assert.deepStrictEqual(fetch.mock.calls[0].arguments, [
      'owner',
      'repo',
      '1',
    ])
    fireEvent.click(button)
    assert.strictEqual(closeChecks.mock.callCount(), 1)
    assert.strictEqual(view.showPopup.mock.callCount(), 0)

    closeChecks.mock.mockImplementation(() => true)
    fireEvent.click(button)
    const [popup] = view.showPopup.mock.calls[0].arguments
    assert.strictEqual(popup.type, PopupType.AgentMerge)
    assert.strictEqual(popup.pullRequest, pullRequest)
    assert.strictEqual(popup.repository.path, '/repo')

    view.update('second', [second])
    assert.strictEqual(screen.queryByRole('button', label), null)
    await waitFor(() => assert.strictEqual(logs.mock.callCount(), 2))
  })

  it('hides the action if the previously open PR is now closed', async t => {
    t.mock.property(process, 'env', {
      ...process.env,
      GITHUB_DESKTOP_PREVIEW_FEATURES: '1',
    })
    const fetch = t.mock.fn<API['fetchPullRequest']>(async () =>
      apiPullRequest('closed')
    )
    t.mock.method(API, 'fromAccount', () =>
      createMockAPI({ fetchPullRequest: fetch })
    )
    await renderChecks('second', [copilotAccount])
    await waitFor(() => assert.strictEqual(logs.mock.callCount(), 1))
    assert.strictEqual(fetch.mock.callCount(), 1)
    assert.strictEqual(screen.queryByRole('button', label), null)
  })

  for (const preview of ['0', '1']) {
    it(`does not verify PR state with ${
      preview === '0' ? 'the feature disabled' : 'an endpoint mismatch'
    }`, async t => {
      t.mock.property(process, 'env', {
        ...process.env,
        GITHUB_DESKTOP_PREVIEW_FEATURES: preview,
      })
      const fetch = t.mock.fn<API['fetchPullRequest']>(async () =>
        apiPullRequest('open')
      )
      t.mock.method(API, 'fromAccount', () =>
        createMockAPI({ fetchPullRequest: fetch })
      )
      const enterprise = new GitHubRepository(
        'repo',
        new Owner('owner', 'https://enterprise.example/api/v3', 1),
        1
      )
      const notifiedPR =
        preview === '0'
          ? pullRequest
          : new PullRequest(
              new Date(),
              'Enterprise PR',
              2,
              ref,
              new PullRequestRef('main', ref.sha, enterprise),
              second.login,
              false,
              ''
            )
      await renderChecks('second', [copilotAccount], undefined, notifiedPR)
      await waitFor(() => assert.strictEqual(logs.mock.callCount(), 1))
      assert.strictEqual(fetch.mock.callCount(), 0)
      assert.strictEqual(screen.queryByRole('button', label), null)
    })
  }
})

describe('Notification check log account selection', () => {
  it('uses the explicit assigned account for workflow and log enrichment', async t => {
    const used: Account[] = []
    const api = createMockAPI()
    t.mock.method(API, 'fromAccount', (account: Account) => {
      used.push(account)
      return api
    })
    await renderChecks('second')
    await waitFor(() => assert.strictEqual(logs.mock.callCount(), 1))
    assert.deepStrictEqual(used, [second])
    assert.strictEqual(workflows.mock.calls[0].arguments[0], second)
    assert.strictEqual(logs.mock.calls[0].arguments[0], api)
  })

  for (const login of [null, 'signed-out']) {
    it(`skips enrichment without prompting for ${login} assignment`, async t => {
      const api = t.mock.method(API, 'fromAccount', () => {
        throw new Error('Must not authenticate without an assigned account')
      })
      const view = await renderChecks(login)
      assert.strictEqual(api.mock.callCount(), 0)
      assert.strictEqual(workflows.mock.callCount(), 0)
      assert.strictEqual(
        view.container.querySelector('.loading-check-runs'),
        null
      )
    })
  }

  it('drops in-flight work when the assignment changes or the account signs out', async t => {
    t.mock.method(API, 'fromAccount', () => createMockAPI())
    let finish:
      | ((result: ReadonlyArray<checksModule.IRefCheck>) => void)
      | undefined
    workflows.mock.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve
        })
    )
    const view = await renderChecks('first')
    view.update('second')
    await waitFor(() => assert.strictEqual(logs.mock.callCount(), 1))
    assert.strictEqual(workflows.mock.calls[1].arguments[0], second)
    assert.ok(finish)
    finish([{ ...checks[0], name: 'Stale account result' }])
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.strictEqual(logs.mock.callCount(), 1)
    assert.strictEqual(
      view.container.textContent?.includes('Stale account result'),
      false
    )
    view.update('second', [first])
    assert.strictEqual(workflows.mock.callCount(), 2)
    assert.strictEqual(
      view.container.querySelector('.loading-check-runs'),
      null
    )
  })
})
