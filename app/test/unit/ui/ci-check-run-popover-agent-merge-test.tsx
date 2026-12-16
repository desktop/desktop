import assert from 'node:assert'
import { it } from 'node:test'
import * as React from 'react'
import { Disposable } from 'event-kit'
import { API } from '../../../src/lib/api'
import { Account } from '../../../src/models/account'
import { GitHubRepository } from '../../../src/models/github-repository'
import { Owner } from '../../../src/models/owner'
import { PullRequest, PullRequestRef } from '../../../src/models/pull-request'
import { Repository } from '../../../src/models/repository'
import { CICheckRunPopover } from '../../../src/ui/check-runs/ci-check-run-popover'
import type { Dispatcher } from '../../../src/ui/dispatcher'
import { createMockAPI } from '../../helpers/mock-api'
import { fireEvent, render, screen, within } from '../../helpers/ui/render'

const endpoint = 'https://api.github.com'
const github = new GitHubRepository('repo', new Owner('owner', endpoint, 1), 1)
const local = new Repository('/repo', 1, github, false)
const ref = new PullRequestRef('branch', 'abc123', github)
const pullRequest = new PullRequest(
  new Date(),
  'PR',
  42,
  ref,
  ref,
  'owner',
  false,
  ''
)
const settings = { name: 'Agent merge settings' }

function renderChecks(copilotEnabled: boolean, closePopover: () => void) {
  const account = new Account(
    'owner',
    endpoint,
    'fake-token',
    [],
    '',
    1,
    '',
    undefined,
    undefined,
    copilotEnabled
  )
  const dispatcher: Pick<
    Dispatcher,
    'tryGetCommitStatus' | 'subscribeToCommitStatus'
  > = {
    tryGetCommitStatus: () => null,
    subscribeToCommitStatus: () => new Disposable(),
  }

  render(
    <CICheckRunPopover
      dispatcher={dispatcher as Dispatcher}
      repository={github}
      localRepository={local}
      branchName={ref.ref}
      prNumber={pullRequest.pullRequestNumber}
      pullRequest={pullRequest}
      account={account}
      anchor={null}
      closePopover={closePopover}
    />
  )
}

it('toggles a named settings region without closing Checks or changing saved actions', async t => {
  t.mock.method(document, 'hasFocus', () => true)
  const fetchEnrollment = t.mock.fn<API['fetchAgentMergeEnrollment']>(
    async () => ({
      allowed_actions: ['fix_ci', 'future_action'],
      created_at: '',
      updated_at: '',
      user: { id: 1 },
    })
  )
  const updateEnrollment = t.mock.fn<API['updateAgentMergeEnrollment']>()
  const disableEnrollment = t.mock.fn<API['disableAgentMergeEnrollment']>()
  t.mock.method(API, 'fromAccount', () =>
    createMockAPI({
      fetchAgentMergeEnrollment: fetchEnrollment,
      updateAgentMergeEnrollment: updateEnrollment,
      disableAgentMergeEnrollment: disableEnrollment,
    })
  )
  const closePopover = t.mock.fn()
  renderChecks(true, closePopover)

  const savedActions = await screen.findByText(/Saved actions:/)
  const savedSummary =
    "Saved actions: Fix failed Actions workflows and actions GitHub Desktop can't show"
  assert.strictEqual(savedActions.textContent, savedSummary)
  const toggle = screen.getByRole('button', { ...settings, expanded: false })
  assert.ok(toggle instanceof HTMLButtonElement)
  toggle.focus()
  assert.strictEqual(document.activeElement, toggle)
  const controlledId = toggle.getAttribute('aria-controls')
  assert.ok(controlledId)
  assert.ok(document.getElementById(controlledId)?.hidden)
  assert.strictEqual(screen.queryByRole('region', settings), null)

  fireEvent.click(toggle)
  assert.strictEqual(
    screen.getByRole('button', { ...settings, expanded: true }),
    toggle
  )
  const region = screen.getByRole('region', settings)
  assert.strictEqual(region.id, controlledId)
  assert.ok(within(region).getByText(/Copilot can help fix failing checks/))
  assert.strictEqual(within(region).queryByRole('checkbox'), null)
  assert.strictEqual(
    screen.getByText(/Saved actions:/).textContent,
    savedSummary
  )

  fireEvent.click(toggle)
  assert.strictEqual(toggle.getAttribute('aria-expanded'), 'false')
  assert.strictEqual(screen.queryByRole('region', settings), null)
  assert.strictEqual(document.getElementById(controlledId), region)
  assert.strictEqual(document.activeElement, toggle)
  assert.strictEqual(
    screen.getByText(/Saved actions:/).textContent,
    savedSummary
  )
  assert.deepStrictEqual(
    fetchEnrollment.mock.calls.map(call => call.arguments),
    [['owner', 'repo', 42]]
  )
  assert.strictEqual(updateEnrollment.mock.callCount(), 0)
  assert.strictEqual(disableEnrollment.mock.callCount(), 0)
  assert.strictEqual(closePopover.mock.callCount(), 0)
})

it('does not render agent merge or make agent merge requests with Copilot off', t => {
  t.mock.method(document, 'hasFocus', () => true)
  const fromAccount = t.mock.method(API, 'fromAccount', () => createMockAPI())
  renderChecks(false, () => {})

  assert.strictEqual(screen.queryByRole('button', settings), null)
  assert.strictEqual(fromAccount.mock.callCount(), 0)
})
