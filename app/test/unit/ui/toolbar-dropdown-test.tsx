import assert from 'node:assert'
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test'
import * as React from 'react'
import { act } from 'react-dom/test-utils'
import { ToolbarDropdown } from '../../../src/ui/toolbar/dropdown'
import {
  AgentMergeRow,
  clearCopilotRowChoices,
} from '../../../src/ui/check-runs/ci-check-run-popover'
import { AgentMergeDialog } from '../../../src/ui/check-runs/agent-merge-dialog'
import { DialogStackContext } from '../../../src/ui/dialog/dialog'
import { BranchDropdown } from '../../../src/ui/toolbar/branch-dropdown'
import { WorktreeDropdown } from '../../../src/ui/toolbar/worktree-dropdown'
import { Repository } from '../../../src/models/repository'
import { GitHubRepository } from '../../../src/models/github-repository'
import { Owner } from '../../../src/models/owner'
import { PullRequest, PullRequestRef } from '../../../src/models/pull-request'
import { Disposable } from 'event-kit'
import { createMockDispatcher } from '../../helpers/mock-dispatcher'
import { TipState } from '../../../src/models/tip'
import { Branch, BranchType } from '../../../src/models/branch'
import { BranchesTab } from '../../../src/models/branches-tab'
import { IRepositoryState, SelectionType } from '../../../src/lib/app-state'
import { App } from '../../../src/ui/app'
import { Dispatcher } from '../../../src/ui/dispatcher'
import { fireEvent, render, waitFor, within } from '../../helpers/ui/render'
import {
  API,
  APICheckConclusion,
  APICheckStatus,
  IAPIAgentMergeActivity,
  IAPIAgentMergeCapabilities,
  IAPIAgentMergeEnrollment,
} from '../../../src/lib/api'
import { Account } from '../../../src/models/account'
import { APIError } from '../../../src/lib/http'
import { createMockAPI } from '../../helpers/mock-api'
import { deferred } from '../../helpers/copilot-assisted-commit'
import {
  ICombinedRefCheck,
  IRefCheck,
} from '../../../src/lib/ci-checks/ci-checks'
import { CIChecksUnit } from '../../../src/ui/check-runs/ci-checks-unit'
import { dragAndDropManager } from '../../../src/lib/drag-and-drop-manager'
import { DragType } from '../../../src/models/drag-drop'
import { Foldout, FoldoutType } from '../../../src/lib/app-state'
import { PopupType } from '../../../src/models/popup'
import { updateMenuState } from '../../../src/lib/menu-update'
import { MockIPC } from '../../helpers/mock-ipc'
import {
  advanceTimersBy,
  enableTestTimers,
  resetTestTimers,
} from '../../helpers/ui/timers'

function createTestBranch(name = 'main'): Branch {
  return new Branch(
    name,
    null,
    {
      sha: '0123456789abcdef0123456789abcdef01234567',
    },
    BranchType.Local,
    `refs/heads/${name}`
  )
}

function createMinimalRepositoryState(
  assistedCommit: IRepositoryState['changesState']['assistedCommit']
): IRepositoryState {
  const branch = createTestBranch()
  return {
    branchesState: {
      tip: { kind: TipState.Valid, branch },
      defaultBranch: branch,
      allBranches: [branch],
      recentBranches: [branch],
      openPullRequests: [],
      currentPullRequest: null,
      isLoadingPullRequests: false,
      rebasedBranches: new Map(),
    },
    changesState: {
      workingDirectory: {
        files: [],
        includeAll: true,
      },
      selection: {
        kind: 0,
        selectedFileIDs: [],
        diff: null,
      },
      commitMessage: null,
      coAuthors: [],
      showCoAuthoredBy: false,
      conflictState: null,
      stashEntry: null,
      currentBranchProtected: false,
      currentRepoRulesInfo: {
        basicCommitAuthorEmail: false,
        basicCommitCommitterEmail: false,
        basicCommitMessagePatterns: false,
        basicSignedCommits: false,
        basicMaxFilePathLength: false,
        basicMaxFileSize: false,
        basicFilePathRestriction: false,
        basicFileExtensionRestriction: false,
        creationRestricted: false,
        signedCommits: false,
        pullRequestRequired: false,
        statusChecks: false,
        repoRuleBypassAllowed: false,
        rules: [],
      },
      fileListFilter: {
        filterText: '',
        isIncludedInCommit: false,
        isNewFile: false,
        isModifiedFile: false,
        isDeletedFile: false,
      },
      assistedCommit,
    },
    checkoutProgress: null,
  } as unknown as IRepositoryState
}

describe('Current branch pull request button', () => {
  const remote = new GitHubRepository(
    'repo',
    new Owner('owner', 'https://api.github.com', 1),
    1,
    false,
    'https://github.com/owner/repo'
  )
  const pr = new PullRequest(
    new Date(),
    'Update docs',
    42,
    new PullRequestRef('feature', 'abc', remote),
    new PullRequestRef('main', 'def', remote),
    'author',
    false,
    ''
  )
  const status = APICheckStatus.Completed
  const conclusion = APICheckConclusion.Success
  const successfulChecks = {
    status,
    conclusion,
    checks: [
      {
        id: 1,
        name: 'CI',
        description: '',
        status,
        conclusion,
        appName: '',
        htmlUrl: null,
        checkSuiteId: null,
      },
    ],
  }

  function toolbar(
    currentPullRequest: PullRequest | null,
    checks: ICombinedRefCheck | null = null,
    {
      initiallyOpen = false,
      account = disabledAccount,
      branchRef = React.createRef<BranchDropdown>(),
    } = {}
  ) {
    const repository = new Repository('/tmp/test-repo', 1, remote, false)
    const repositoryState = createMinimalRepositoryState({ kind: 'idle' })
    function Toolbar({
      currentPullRequest,
      account,
      enableFocusTrap = true,
      isOpen = false,
    }: {
      readonly currentPullRequest: PullRequest | null
      readonly account: Account
      readonly enableFocusTrap?: boolean
      readonly isOpen?: boolean
    }) {
      const [open, setOpen] = React.useState(initiallyOpen)
      return (
        <BranchDropdown
          ref={branchRef}
          dispatcher={createMockDispatcher({
            closeFoldout: async () => {},
            showFoldout: async foldout => {
              foldouts.push(foldout)
            },
            tryGetCommitStatus: () => checks,
            subscribeToCommitStatus: () => new Disposable(),
            setShowCIStatusPopover: setOpen,
            updateAgentMergeEnrollment: (...args) =>
              rowProps.dispatcher.updateAgentMergeEnrollment(...args),
          })}
          repository={repository}
          repositoryState={repositoryState}
          branchDropdownWidth={{ value: 250, min: 150, max: 400 }}
          isOpen={isOpen}
          onDropDownStateChanged={() => {}}
          selectedTab={BranchesTab.Branches}
          pullRequests={[pr]}
          currentPullRequest={currentPullRequest}
          isLoadingPullRequests={false}
          shouldNudge={false}
          showCIStatusPopover={open}
          account={account}
          emoji={new Map()}
          enableFocusTrap={enableFocusTrap}
          underlineLinks={false}
        />
      )
    }
    const view = render(
      <Toolbar currentPullRequest={currentPullRequest} account={account} />
    )
    return {
      ...view,
      branchRef,
      update: (nextPR: PullRequest, nextAccount = account) =>
        view.rerender(
          <Toolbar currentPullRequest={nextPR} account={nextAccount} />
        ),
      setBehindDialog: (behindDialog: boolean, branchesOpen = false) =>
        view.rerender(
          <Toolbar
            currentPullRequest={currentPullRequest}
            account={account}
            enableFocusTrap={!behindDialog}
            isOpen={branchesOpen}
          />
        ),
    }
  }

  const name = 'Show checks for pull request #42 Update docs'
  // jsdom 31 omits the space between the number and the status icon's label.
  const badgeName = /^#42 ?Checks: Successful$/
  const loading = 'Checking agent merge status…'
  const watching = 'Copilot is watching this pull request'
  const notFound = 'Agent merge is not enabled or not available'
  const canWatch = 'Copilot can watch this pull request'
  const cannotWatch = 'Copilot cannot watch this pull request'
  const permissionsLoading = 'Checking agent merge permissions…'
  const permissionsUnavailable = 'Agent merge permissions unavailable'
  const permissions = "You can't change Copilot's actions on this pull request."
  const cannotUnassign = "You can't unassign Copilot from this pull request."
  const cannotChangeOrUnassign =
    "You can't change or unassign Copilot on this pull request."
  const savedActions = /Copilot can remotely|Copilot has no actions selected/
  const disclosure = {
    name: /^(Copilot|Checking agent merge|Could not load agent merge|Agent merge)/,
  }
  const checklist = { name: 'Actions (read-only)' }
  const unavailableActions = 'Available actions could not be determined.'
  const noAvailableActions = 'No actions are available for this pull request.'
  const disabledAccount = new Account(
    'viewer',
    remote.endpoint,
    '',
    [],
    '',
    1,
    '',
    undefined,
    undefined,
    false
  )
  const enabledAccount = new Account(
    'viewer',
    remote.endpoint,
    '',
    [],
    '',
    1,
    '',
    undefined,
    undefined,
    true
  )
  const otherAccount = new Account(
    'viewer',
    remote.endpoint,
    '',
    [],
    '',
    2,
    '',
    undefined,
    undefined,
    true
  )
  const enrollment: IAPIAgentMergeEnrollment = {
    allowed_actions: ['fix_ci'],
    created_at: '',
    updated_at: '',
    user: { id: 1 },
  }
  const requests: Array<readonly [Account, string, string, number]> = []
  const capabilityRequests: typeof requests = []
  const activityRequests: typeof requests = []
  const activity: IAPIAgentMergeActivity = {
    message: 'Copilot is fixing a check.',
    kind: 'BUSY',
    expiresAt: null,
    expiredMessage: 'Copilot activity expired.',
    expiredKind: 'NEUTRAL',
    sessionURL: 'https://github.com/owner/repo/sessions/session-42',
  }
  const capabilities: IAPIAgentMergeCapabilities = {
    state: 'OPEN',
    viewerCanSeeAgentMerge: true,
    viewerCanEnableAgentMerge: false,
    viewerCanDisableAgentMerge: false,
    agentMerge: {
      availableActions: ['RESPOND_TO_REVIEWERS', 'FIX_CI', 'FUTURE_ACTION'],
    },
  }
  let fetchEnrollment: () => Promise<IAPIAgentMergeEnrollment | null>
  const updates: Array<
    readonly [GitHubRepository, number, ReadonlyArray<string>]
  > = []
  let updateEnrollment: () => Promise<IAPIAgentMergeEnrollment | null>
  let disableEnrollment: () => Promise<boolean>
  const disables: Array<readonly [GitHubRepository, Repository, number]> = []
  const rowProps = {
    dispatcher: createMockDispatcher({
      disableAgentMergeEnrollment: (...args) => {
        disables.push(args)
        return disableEnrollment()
      },
      updateAgentMergeEnrollment: (repository, _local, prNumber, actions) => {
        updates.push([repository, prNumber, actions])
        return updateEnrollment()
      },
    }),
    localRepository: new Repository('/tmp/test-repo', 1, remote, false),
    onDiscard: () => {},
  }
  let fetchCapabilities: () => Promise<IAPIAgentMergeCapabilities>
  let fetchActivity: () => Promise<IAPIAgentMergeActivity | null>
  const foldouts: Array<Foldout> = []
  let focused = true
  let hidden = false

  function setFocus(value: boolean) {
    focused = value
    fireEvent(window, new Event(value ? 'focus' : 'blur'))
  }

  function setHidden(value: boolean) {
    hidden = value
    fireEvent(document, new Event('visibilitychange'))
  }

  const development = __DEV__
  beforeEach(() => {
    clearCopilotRowChoices()
    focused = true
    hidden = false
    mock.method(document, 'hasFocus', () => focused)
    mock.getter(document, 'hidden', () => hidden)
    Object.assign(globalThis, { __DEV__: true })
    requests.length = 0
    capabilityRequests.length = 0
    activityRequests.length = 0
    fetchEnrollment = async () => null
    updates.length = 0
    disables.length = 0
    foldouts.length = 0
    disableEnrollment = async () => true
    updateEnrollment = async () => {
      throw new Error('Unexpected agent merge write')
    }
    fetchCapabilities = async () => capabilities
    fetchActivity = async () => null
    mock.method(API, 'fromAccount', (account: Account) =>
      createMockAPI({
        fetchAgentMergeActivity: (owner, name, prNumber) => {
          activityRequests.push([account, owner, name, prNumber])
          return fetchActivity()
        },
        fetchAgentMergeEnrollment: (owner, name, prNumber) => {
          requests.push([account, owner, name, prNumber])
          return fetchEnrollment()
        },
        fetchAgentMergeCapabilities: (owner, name, prNumber) => {
          capabilityRequests.push([account, owner, name, prNumber])
          return fetchCapabilities()
        },
      })
    )
  })
  afterEach(() => {
    resetTestTimers()
    mock.restoreAll()
    Object.assign(globalThis, { __DEV__: development })
  })

  it('shows activity in collapsed Checks and switches to the expired presentation', async () => {
    const now = Date.UTC(2026, 11, 17)
    enableTestTimers(['Date', 'setTimeout'], now)
    fetchActivity = async () => ({ ...activity, expiresAt: now + 1000 })
    const view = toolbar(pr, null, { account: enabledAccount })
    fireEvent.click(view.getByRole('button', { name }))
    await new Promise(resolve => setImmediate(resolve))

    assert.deepStrictEqual(activityRequests, [
      [enabledAccount, 'owner', 'repo', 42],
    ])
    assert.strictEqual(
      view.getByRole('button', disclosure).getAttribute('aria-expanded'),
      'false'
    )
    const message = view.getByText('Copilot is fixing a check.')
    const link = view.getByRole('link', { name: 'View session' })
    assert.strictEqual(link.getAttribute('href'), activity.sessionURL)
    const line = message.closest('.agent-merge-activity')
    assert.ok(line !== null)
    assert.ok(line.contains(link), 'View session is inline in the status')
    assert.ok(line.querySelector('.agent-merge-activity-busy.spin'))
    assert.strictEqual(
      line.querySelector('svg')?.getAttribute('aria-hidden'),
      'true',
      'The icon is decorative'
    )
    assert.ok(!view.getByRole('button', disclosure).contains(link))
    const title = view.container.querySelector('.agent-merge-title')
    assert.ok(
      title &&
        title.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING,
      'The status line follows the title'
    )
    advanceTimersBy(999)
    assert.ok(view.getByText('Copilot is fixing a check.'))
    advanceTimersBy(1)
    assert.ok(view.getByText('Copilot activity expired.'))
    assert.ok(view.container.querySelector('.agent-merge-activity-neutral'))
    assert.strictEqual(view.queryByText('Copilot is fixing a check.'), null)
    assert.strictEqual(view.queryByRole('link', { name: 'View session' }), null)
  })

  it('shows the expired presentation when activity arrives past its deadline', async () => {
    const now = Date.UTC(2026, 11, 17)
    enableTestTimers(['Date', 'setTimeout'], now)
    fetchActivity = async () => ({ ...activity, expiresAt: now - 1 })
    const view = render(
      <AgentMergeRow {...rowProps} account={enabledAccount} pullRequest={pr} />
    )
    await new Promise(resolve => setImmediate(resolve))

    assert.ok(view.getByText('Copilot activity expired.'))
    assert.strictEqual(view.queryByText('Copilot is fixing a check.'), null)
    assert.strictEqual(view.queryByRole('link', { name: 'View session' }), null)
  })

  it('does not restore activity from an earlier deadline after a refresh', async () => {
    const now = Date.UTC(2026, 11, 17)
    enableTestTimers(['Date', 'setTimeout'], now)
    fetchActivity = async () => ({ ...activity, expiresAt: now + 1000 })
    const view = render(
      <AgentMergeRow {...rowProps} account={enabledAccount} pullRequest={pr} />
    )
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(view.getByText('Copilot is fixing a check.'))

    fetchActivity = async () => null
    setFocus(false)
    setFocus(true)
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(view.getByRole('button', disclosure))
    advanceTimersBy(1000)

    assert.strictEqual(view.queryByText('Copilot is fixing a check.'), null)
    assert.strictEqual(view.queryByText('Copilot activity expired.'), null)
    assert.strictEqual(view.queryByRole('link', { name: 'View session' }), null)
  })

  it('shows no status line or session link without a message', async () => {
    fetchActivity = async () => ({ ...activity, message: null })
    const view = render(
      <AgentMergeRow {...rowProps} account={enabledAccount} pullRequest={pr} />
    )
    await new Promise(resolve => setImmediate(resolve))

    assert.ok(view.getByRole('button', disclosure))
    assert.strictEqual(
      view.container.querySelector('.agent-merge-activity'),
      null
    )
    assert.strictEqual(view.queryByRole('link', { name: 'View session' }), null)
  })

  it('drops an old account activity response after switching accounts', async () => {
    const pending = deferred<IAPIAgentMergeActivity>()
    fetchActivity = () => pending.promise
    const view = render(
      <AgentMergeRow {...rowProps} account={enabledAccount} pullRequest={pr} />
    )
    fetchActivity = async () => ({
      ...activity,
      message: 'New viewer activity',
      sessionURL: null,
    })
    view.rerender(
      <AgentMergeRow {...rowProps} account={otherAccount} pullRequest={pr} />
    )
    assert.ok(await view.findByText('New viewer activity'))
    pending.resolve(activity)
    await new Promise(resolve => setImmediate(resolve))

    assert.deepStrictEqual(
      activityRequests.map(([account]) => account),
      [enabledAccount, otherAccount]
    )
    assert.ok(view.getByText('New viewer activity'))
    assert.strictEqual(view.queryByText('Copilot is fixing a check.'), null)
    assert.strictEqual(view.queryByRole('link', { name: 'View session' }), null)
  })

  it('clears activity on refresh and waits for a new explicit visibility grant', async () => {
    fetchActivity = async () => activity
    const view = render(
      <AgentMergeRow {...rowProps} account={enabledAccount} pullRequest={pr} />
    )
    assert.ok(await view.findByText('Copilot is fixing a check.'))
    const pending = deferred<IAPIAgentMergeCapabilities>()
    fetchCapabilities = () => pending.promise
    setFocus(false)
    setFocus(true)
    await new Promise(resolve => setImmediate(resolve))
    assert.strictEqual(view.queryByText('Copilot is fixing a check.'), null)
    pending.resolve({ ...capabilities, viewerCanSeeAgentMerge: null })
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(view.getByRole('button', disclosure))
    assert.strictEqual(view.queryByText('Copilot is fixing a check.'), null)
    assert.strictEqual(view.queryByRole('link', { name: 'View session' }), null)
  })

  it('leaves enrollment and settings usable if activity cannot be loaded', async () => {
    fetchActivity = async () => {
      throw new Error('Activity request failed')
    }
    const view = await openEnrolledRow()
    assert.ok(view.getByText(watching))
    assert.ok(
      view.getByRole('checkbox', { name: 'Fix failed Actions workflows' })
    )
    assert.strictEqual(view.queryByRole('link', { name: 'View session' }), null)
  })

  it('opens and closes Checks for the current pull request', () => {
    const view = toolbar(pr)
    const button = view.getByRole('button', { name })
    fireEvent.click(button)
    const panel = view.getByRole('dialog', {
      name: 'Checks for pull request #42 Update docs',
    })
    const dropdown = button.closest('.toolbar-dropdown.foldout-style')
    assert.ok(dropdown)
    assert.ok(dropdown.querySelector('.foldout')?.contains(panel))
    assert.strictEqual(dropdown.querySelector('.popover-tip'), null)
    const dialog = within(panel)
    assert.strictEqual(dialog.queryByText('feature'), null)
    assert.strictEqual(
      dialog.queryByRole('link', { name: 'View on GitHub' }),
      null
    )
    assert.ok(dialog.getByText('Checks Summary'))
    setFocus(false)
    setFocus(true)
    assert.strictEqual(requests.length, 0)
    assert.strictEqual(capabilityRequests.length, 0)
    assert.strictEqual(dialog.queryByRole('button', disclosure), null)
    assert.ok(dialog.getByText('Checks will appear here when available'))
    fireEvent.click(button)
    assert.strictEqual(view.queryByText('Checks Summary'), null)
  })

  it('positions the Checks foldout flush below the PR button after resize', () => {
    const view = toolbar(pr)
    const button = view.getByRole('button', { name })
    const dropdown = button.closest('.toolbar-dropdown')
    assert.ok(dropdown)
    const rect = mock.method(
      dropdown,
      'getBoundingClientRect',
      () => new DOMRect(200, 30, 260, 50)
    )
    fireEvent.click(button)
    const foldout = dropdown.querySelector('#foldout-container')
    assert.ok(foldout instanceof HTMLElement)
    assert.strictEqual(foldout.style.top, '80px')

    rect.mock.mockImplementation(() => new DOMRect(160, 20, 200, 50))
    fireEvent(window, new Event('resize'))
    assert.strictEqual(foldout.style.top, '70px')
  })

  it('reads enrollment only after opening Checks and keeps the explanation usable', async () => {
    const pending = deferred<IAPIAgentMergeEnrollment>()
    fetchEnrollment = () => pending.promise
    const view = toolbar(pr, successfulChecks, {
      account: enabledAccount,
    })
    assert.strictEqual(requests.length, 0)
    fireEvent.click(view.getByRole('button', { name }))
    const dialog = within(view.getByRole('dialog'))
    assert.deepStrictEqual(requests, [[enabledAccount, 'owner', 'repo', 42]])
    assert.deepStrictEqual(capabilityRequests, requests)
    assert.ok(dialog.getByText(loading))
    assert.strictEqual(dialog.queryByText(savedActions), null)
    const toggle = dialog.getByRole('button', disclosure)
    assert.strictEqual(toggle.tagName, 'BUTTON')
    assert.strictEqual(toggle.tabIndex, 0)
    assert.strictEqual(toggle.getAttribute('aria-expanded'), 'false')
    assert.strictEqual(toggle.getAttribute('aria-controls'), null)

    fireEvent.click(toggle)
    assert.strictEqual(toggle.getAttribute('aria-expanded'), 'true')
    assert.ok(
      document.getElementById(toggle.getAttribute('aria-controls') ?? '')
    )
    assert.strictEqual(dialog.queryByRole('group', checklist), null)
    assert.ok(dialog.getByRole('button', { name: /checks have passed/ }))

    fireEvent.click(toggle)
    assert.strictEqual(toggle.getAttribute('aria-expanded'), 'false')
    assert.strictEqual(toggle.getAttribute('aria-controls'), null)
    assert.strictEqual(dialog.queryByRole('group', checklist), null)
    assert.strictEqual(requests.length, 1)
    assert.ok(dialog.getByRole('button', { name: /checks have passed/ }))
    pending.resolve(enrollment)
    const status = dialog.getByRole('status')
    assert.ok(await within(status).findByText(watching))
    const summary = dialog.getByText(
      'Copilot can remotely fix failed Actions workflows.'
    )
    assert.strictEqual(toggle.getAttribute('aria-expanded'), 'false')
    assert.strictEqual(toggle.getAttribute('aria-controls'), null)
    assert.ok(status.closest('.ci-check-run-agent-merge')?.contains(summary))
    assert.strictEqual(status.contains(summary), false)
  })

  for (const [actions, summary] of [
    [
      ['respond_to_reviewers', 'future_action', 'fix_ci'],
      'Copilot can remotely fix failed Actions workflows, address review feedback, and take other actions.',
    ],
    [
      ['resolve_merge_conflicts'],
      'Copilot can remotely resolve merge conflicts.',
    ],
    [['future_action'], 'Copilot can remotely take other actions.'],
    [[], 'Copilot has no actions selected.'],
  ] as const) {
    it(`shows confirmed saved scope for ${
      actions.join(', ') || 'no actions'
    }`, async () => {
      fetchEnrollment = async () => ({
        ...enrollment,
        allowed_actions: actions,
      })
      const view = toolbar(pr, null, { account: enabledAccount })
      fireEvent.click(view.getByRole('button', { name }))
      assert.ok(await view.findByText(summary))
      const status = within(view.getByRole('status'))
      assert.ok(status.getByText(watching))
      assert.ok(await status.findByText(cannotChangeOrUnassign))
      fireEvent.click(view.getByRole('button', disclosure))
      const group = within(view.getByRole('group', checklist))
      const knownActions = [
        ['fix_ci', 'Fix failed Actions workflows'],
        ['respond_to_reviewers', 'Address review feedback'],
      ]
      const readOnly = actions.filter(
        saved => !knownActions.some(([action]) => action === saved)
      )
      assert.strictEqual(
        group.getAllByRole('checkbox').length,
        2 + readOnly.length
      )
      for (const [action, label] of knownActions) {
        const checkbox = group.getByRole('checkbox', {
          name: label,
          checked: actions.some(saved => saved === action),
        })
        assert.ok(checkbox.matches(':disabled'))
      }
      assert.strictEqual(
        group.queryByText(
          "Some available actions aren't shown in GitHub Desktop: future_action."
        ) !== null,
        !readOnly.some(action => action === 'future_action')
      )
      assert.ok(view.getByText(summary))
    })
  }

  it('distinguishes no available actions from missing action data without clearing saved selections', async () => {
    fetchEnrollment = async () => enrollment
    fetchCapabilities = async () => ({
      ...capabilities,
      agentMerge: { availableActions: [] },
    })
    const view = toolbar(pr, null, { account: enabledAccount })
    fireEvent.click(view.getByRole('button', { name }))
    await view.findByText(watching)
    fireEvent.click(view.getByRole('button', disclosure))
    const group = within(view.getByRole('group', checklist))
    assert.ok(await group.findByText(noAvailableActions))
    assert.ok(
      group
        .getByRole('checkbox', {
          name: 'Fix failed Actions workflows',
          checked: true,
        })
        .matches(':disabled')
    )
    assert.ok(
      view.getByText('Copilot can remotely fix failed Actions workflows.')
    )

    fetchCapabilities = async () => ({
      ...capabilities,
      agentMerge: { availableActions: null },
    })
    setFocus(false)
    setFocus(true)
    assert.ok(await view.findByText(cannotChangeOrUnassign))
    assert.ok(group.getByText(unavailableActions))
    assert.strictEqual(group.queryByText(noAvailableActions), null)
    assert.ok(
      group.getByRole('checkbox', { checked: true }).matches(':disabled')
    )
    assert.deepStrictEqual(capabilityRequests, requests)
  })

  it('keeps the Copilot row open when reopening a PR with no checks', () => {
    const view = toolbar(pr, null, { account: enabledAccount })
    const button = view.getByRole('button', { name })
    fireEvent.click(button)
    fireEvent.click(view.getByRole('button', disclosure))
    assert.ok(view.getByRole('button', { ...disclosure, expanded: true }))

    fireEvent.click(button)
    fireEvent.click(button)
    assert.ok(view.getByRole('button', { ...disclosure, expanded: true }))
    assert.ok(view.getByText('Checks will appear here when available'))
    assert.strictEqual(requests.length, 2)
  })

  it('stages only offered actions locally without changing saved or unknown actions', async () => {
    const saved = ['fix_ci', 'resolve_merge_conflicts', 'future_action']
    fetchEnrollment = async () => ({ ...enrollment, allowed_actions: saved })
    fetchCapabilities = async () => ({
      ...capabilities,
      viewerCanEnableAgentMerge: true,
    })
    const row = React.createRef<AgentMergeRow>()
    const view = render(
      <AgentMergeRow
        {...rowProps}
        ref={row}
        account={enabledAccount}
        pullRequest={pr}
      />
    )
    await view.findByText(watching)
    fireEvent.click(view.getByRole('button', disclosure))
    const group = await view.findByRole('group', {
      name: /^Actions(?! \(read-only\))/,
    })
    assert.ok(!group.matches(':disabled'))
    const fix = view.getByRole('checkbox', {
      name: 'Fix failed Actions workflows',
      checked: true,
    })
    const review = view.getByRole('checkbox', {
      name: 'Address review feedback',
      checked: false,
    })
    fireEvent.click(fix)
    fireEvent.click(review)
    assert.ok(
      view.getByRole('checkbox', {
        name: 'Address review feedback',
        checked: true,
      })
    )
    assert.ok(
      view.getByRole('checkbox', {
        name: 'Fix failed Actions workflows',
        checked: false,
      })
    )
    assert.deepStrictEqual(row.current?.state.selectedActions, [
      'resolve_merge_conflicts',
      'future_action',
      'respond_to_reviewers',
    ])
    assert.deepStrictEqual(saved, [
      'fix_ci',
      'resolve_merge_conflicts',
      'future_action',
    ])
    for (const label of ['Resolve merge conflicts', 'future_action']) {
      assert.ok(
        view
          .getByRole('checkbox', { name: label, checked: true })
          .matches(':disabled')
      )
    }
    assert.ok(
      view.getByText(
        'Copilot can remotely fix failed Actions workflows, resolve merge conflicts, and take other actions.'
      ),
      'The subtitle keeps the saved actions'
    )
    fireEvent.click(view.getByRole('button', disclosure))
    fireEvent.click(view.getByRole('button', disclosure))
    assert.ok(
      view.getByRole('checkbox', {
        name: 'Address review feedback',
        checked: true,
      })
    )
    assert.strictEqual(requests.length, 1)
    assert.strictEqual(capabilityRequests.length, 1)
  })

  for (const permission of [false, null] as const) {
    it(`resets drafts when enable permission becomes ${permission}`, async () => {
      fetchEnrollment = async () => enrollment
      fetchCapabilities = async () => ({
        ...capabilities,
        viewerCanEnableAgentMerge: true,
      })
      const view = render(
        <AgentMergeRow
          {...rowProps}
          account={enabledAccount}
          pullRequest={pr}
        />
      )
      await view.findByText(watching)
      fireEvent.click(view.getByRole('button', disclosure))
      fireEvent.click(
        await view.findByRole('checkbox', { name: 'Address review feedback' })
      )
      const pending = deferred<IAPIAgentMergeCapabilities>()
      fetchCapabilities = () => pending.promise
      setFocus(false)
      setFocus(true)
      assert.ok(view.getByRole('group', checklist).matches(':disabled'))
      assert.ok(
        view.getByRole('checkbox', {
          name: 'Address review feedback',
          checked: true,
        })
      )
      pending.resolve({
        ...capabilities,
        viewerCanEnableAgentMerge: permission,
      })
      await waitFor(() =>
        assert.strictEqual(view.queryByText(permissionsLoading) === null, true)
      )
      assert.ok(view.getByRole('group', checklist).matches(':disabled'))
      fetchCapabilities = async () => ({
        ...capabilities,
        viewerCanEnableAgentMerge: true,
      })
      setFocus(false)
      setFocus(true)
      await view.findByRole('group', { name: /^Actions(?! \(read-only\))/ })
      assert.ok(
        view.getByRole('checkbox', {
          name: 'Address review feedback',
          checked: false,
        })
      )
    })
  }

  it('resets drafts when offered scope changes and holds them through a failed read', async () => {
    fetchEnrollment = async () => enrollment
    fetchCapabilities = async () => ({
      ...capabilities,
      viewerCanEnableAgentMerge: true,
    })
    const view = render(
      <AgentMergeRow {...rowProps} account={enabledAccount} pullRequest={pr} />
    )
    await view.findByText(watching)
    fireEvent.click(view.getByRole('button', disclosure))
    fireEvent.click(
      await view.findByRole('checkbox', { name: 'Address review feedback' })
    )
    fetchCapabilities = async () => ({
      ...capabilities,
      viewerCanEnableAgentMerge: true,
      agentMerge: { availableActions: ['FIX_CI'] },
    })
    setFocus(false)
    setFocus(true)
    await view.findByRole('group', { name: /^Actions(?! \(read-only\))/ })
    assert.strictEqual(
      view.queryByRole('checkbox', { name: 'Address review feedback' }),
      null
    )
    assert.ok(
      view.getByRole('checkbox', {
        name: 'Fix failed Actions workflows',
        checked: true,
      })
    )
    const applyButton = view.getByRole('button', { name: 'Apply' })
    assert.strictEqual(applyButton.getAttribute('aria-disabled'), 'true')
    fireEvent.click(applyButton)
    assert.strictEqual(updates.length, 0)
    fireEvent.click(
      view.getByRole('checkbox', { name: 'Fix failed Actions workflows' })
    )
    fetchCapabilities = async () => {
      throw new TypeError('Capabilities unavailable')
    }
    setFocus(false)
    setFocus(true)
    await view.findByText(permissionsUnavailable)
    assert.ok(view.getByRole('group', checklist).matches(':disabled'))
    const fixCI = { name: 'Fix failed Actions workflows', checked: false }
    assert.ok(view.getByRole('checkbox', fixCI))
    fetchCapabilities = async () => ({
      ...capabilities,
      viewerCanEnableAgentMerge: true,
      agentMerge: { availableActions: ['FIX_CI'] },
    })
    fireEvent.click(view.getByRole('button', { name: 'Try again' }))
    await view.findByRole('group', { name: /^Actions(?! \(read-only\))/ })
    assert.ok(view.getByRole('checkbox', fixCI))
    assert.strictEqual(view.queryByRole('button', { name: 'Try again' }), null)
    assert.strictEqual(capabilityRequests.length, 4)
  })

  for (const change of ['PR', 'account'] as const) {
    it(`does not carry a local draft across ${change}`, async () => {
      fetchEnrollment = async () => enrollment
      fetchCapabilities = async () => ({
        ...capabilities,
        viewerCanEnableAgentMerge: true,
      })
      const view = render(
        <AgentMergeRow
          {...rowProps}
          account={enabledAccount}
          pullRequest={pr}
        />
      )
      await view.findByText(watching)
      fireEvent.click(view.getByRole('button', disclosure))
      fireEvent.click(
        await view.findByRole('checkbox', { name: 'Address review feedback' })
      )
      fireEvent.click(view.getByRole('button', disclosure))
      assert.match(
        view.getByRole('status').textContent ?? '',
        /Unsaved changes/
      )
      const nextPR = new PullRequest(
        pr.created,
        pr.title,
        43,
        pr.head,
        pr.base,
        pr.author,
        pr.draft,
        pr.body
      )
      view.rerender(
        <AgentMergeRow
          {...rowProps}
          account={change === 'account' ? otherAccount : enabledAccount}
          pullRequest={change === 'PR' ? nextPR : pr}
        />
      )
      await view.findByText(watching)
      assert.strictEqual(view.queryByText('Unsaved changes'), null)
      fireEvent.click(view.getByRole('button', disclosure))
      assert.ok(
        await view.findByRole('group', { name: /^Actions(?! \(read-only\))/ })
      )
      assert.ok(
        view.getByRole('checkbox', {
          name: 'Address review feedback',
          checked: false,
        })
      )
    })
  }

  it('returns to saved selections when a reused row loses its Copilot gate', async () => {
    fetchEnrollment = async () => enrollment
    fetchCapabilities = async () => ({
      ...capabilities,
      viewerCanEnableAgentMerge: true,
    })
    const view = render(
      <AgentMergeRow {...rowProps} account={enabledAccount} pullRequest={pr} />
    )
    await view.findByText(watching)
    fireEvent.click(view.getByRole('button', disclosure))
    fireEvent.click(
      await view.findByRole('checkbox', { name: 'Address review feedback' })
    )
    view.rerender(
      <AgentMergeRow {...rowProps} account={disabledAccount} pullRequest={pr} />
    )
    assert.ok(view.getByRole('group', checklist).matches(':disabled'))
    assert.ok(
      view.getByRole('checkbox', {
        name: 'Address review feedback',
        checked: false,
      })
    )
    view.rerender(
      <AgentMergeRow {...rowProps} account={enabledAccount} pullRequest={pr} />
    )
    assert.ok(
      view.getByRole('checkbox', {
        name: 'Address review feedback',
        checked: false,
      })
    )
  })

  it('discards a draft when a refresh returns changed saved actions', async () => {
    fetchEnrollment = async () => enrollment
    fetchCapabilities = async () => ({
      ...capabilities,
      viewerCanEnableAgentMerge: true,
    })
    const row = React.createRef<AgentMergeRow>()
    const view = render(
      <AgentMergeRow
        {...rowProps}
        ref={row}
        account={enabledAccount}
        pullRequest={pr}
      />
    )
    await view.findByText(watching)
    fireEvent.click(view.getByRole('button', disclosure))
    fireEvent.click(
      await view.findByRole('checkbox', { name: 'Address review feedback' })
    )
    const pending = deferred<IAPIAgentMergeEnrollment>()
    fetchEnrollment = () => pending.promise
    setFocus(false)
    setFocus(true)
    await waitFor(() =>
      assert.strictEqual(view.queryByText(permissionsLoading) === null, true)
    )
    assert.ok(view.getByRole('group', checklist).matches(':disabled'))
    assert.ok(
      view.getByRole('checkbox', {
        name: 'Address review feedback',
        checked: true,
      })
    )
    pending.resolve({
      ...enrollment,
      allowed_actions: ['resolve_merge_conflicts', 'new_saved_action'],
    })
    await view.findByText(
      'Copilot can remotely resolve merge conflicts and take other actions.'
    )
    assert.strictEqual(row.current?.state.selectedActions, null)
    assert.ok(
      view.getByRole('checkbox', {
        name: 'Address review feedback',
        checked: false,
      })
    )
    assert.ok(
      view.getByRole('checkbox', {
        name: 'Fix failed Actions workflows',
        checked: false,
      })
    )
  })

  for (const agentMerge of [null, { availableActions: null }] as const) {
    it(`does not edit with unknown scope ${JSON.stringify(
      agentMerge
    )}`, async () => {
      fetchEnrollment = async () => enrollment
      fetchCapabilities = async () => ({
        ...capabilities,
        viewerCanEnableAgentMerge: true,
        agentMerge,
      })
      const view = render(
        <AgentMergeRow
          {...rowProps}
          account={enabledAccount}
          pullRequest={pr}
        />
      )
      await view.findByText(watching)
      fireEvent.click(view.getByRole('button', disclosure))
      assert.ok(view.getByRole('group', checklist).matches(':disabled'))
      assert.ok(
        view.getByRole('checkbox', {
          name: 'Fix failed Actions workflows',
          checked: true,
        })
      )
      assert.ok(view.getByText(unavailableActions))
    })
  }

  it('discards a draft after visibility denial and does not restore it on recovery', async () => {
    fetchEnrollment = async () => enrollment
    const granted = { ...capabilities, viewerCanEnableAgentMerge: true }
    fetchCapabilities = async () => granted
    const view = render(
      <AgentMergeRow {...rowProps} account={enabledAccount} pullRequest={pr} />
    )
    await view.findByText(watching)
    fireEvent.click(view.getByRole('button', disclosure))
    fireEvent.click(
      await view.findByRole('checkbox', { name: 'Address review feedback' })
    )
    fetchCapabilities = async () => ({
      ...granted,
      viewerCanSeeAgentMerge: false,
    })
    setFocus(false)
    setFocus(true)
    await waitFor(() =>
      assert.strictEqual(view.queryByRole('button', disclosure) === null, true)
    )
    fetchCapabilities = async () => granted
    setFocus(false)
    setFocus(true)
    await view.findByRole('group', { name: /^Actions(?! \(read-only\))/ })
    assert.ok(
      view.getByRole('checkbox', {
        name: 'Address review feedback',
        checked: false,
      })
    )
  })

  it('discards a draft on a denial that arrives before enrollment, even if that read is dropped', async () => {
    fetchEnrollment = async () => enrollment
    const granted = { ...capabilities, viewerCanEnableAgentMerge: true }
    fetchCapabilities = async () => granted
    const view = render(
      <AgentMergeRow {...rowProps} account={enabledAccount} pullRequest={pr} />
    )
    await view.findByText(watching)
    fireEvent.click(view.getByRole('button', disclosure))
    fireEvent.click(
      await view.findByRole('checkbox', { name: 'Address review feedback' })
    )
    fetchEnrollment = () => deferred<IAPIAgentMergeEnrollment>().promise
    fetchCapabilities = async () => ({
      ...granted,
      viewerCanSeeAgentMerge: false,
    })
    setFocus(false)
    setFocus(true)
    await waitFor(() =>
      assert.strictEqual(view.queryByRole('button', disclosure) === null, true)
    )
    setFocus(false)
    fetchEnrollment = async () => enrollment
    fetchCapabilities = async () => granted
    setFocus(true)
    await view.findByRole('group', { name: /^Actions(?! \(read-only\))/ })
    assert.ok(
      view.getByRole('checkbox', {
        name: 'Address review feedback',
        checked: false,
      })
    )
  })

  it('distinguishes fork refs and reads the base repository enrollment', async () => {
    const fork = new GitHubRepository(
      'repo',
      new Owner('contributor', remote.endpoint, 2),
      2,
      false,
      'https://github.com/contributor/repo'
    )
    const forkPR = new PullRequest(
      pr.created,
      pr.title,
      pr.pullRequestNumber,
      new PullRequestRef('main', pr.head.sha, fork),
      pr.base,
      pr.author,
      pr.draft,
      pr.body
    )
    const view = toolbar(forkPR, null, { account: enabledAccount })
    fireEvent.click(view.getByRole('button', { name }))
    const dialog = within(
      view.getByRole('dialog', {
        name: 'Checks for pull request #42 Update docs',
      })
    )
    assert.deepStrictEqual(requests, [[enabledAccount, 'owner', 'repo', 42]])
    assert.deepStrictEqual(capabilityRequests, requests)
    assert.ok(await dialog.findByText(notFound))
    assert.strictEqual(dialog.queryByText(savedActions), null)
    fireEvent.click(dialog.getByRole('button', disclosure))
    assert.strictEqual(dialog.queryByRole('group', checklist), null)
  })

  it('clears saved scope after changing PR and ignores late enrollments after changing account', async () => {
    const second = deferred<IAPIAgentMergeEnrollment>()
    const third = deferred<IAPIAgentMergeEnrollment>()
    fetchEnrollment = async () => enrollment
    const view = toolbar(pr, null, { account: enabledAccount })
    fireEvent.click(view.getByRole('button', { name }))
    assert.ok(await view.findByText(savedActions))
    fireEvent.click(view.getByRole('button', disclosure))
    assert.ok(view.getByRole('group', checklist))
    const nextPR = new PullRequest(
      pr.created,
      pr.title,
      43,
      pr.head,
      pr.base,
      pr.author,
      pr.draft,
      pr.body
    )
    fetchEnrollment = () => second.promise
    view.update(nextPR)
    assert.ok(view.getByText(loading))
    assert.ok(view.getByRole('button', { ...disclosure, expanded: false }))
    fireEvent.click(view.getByRole('button', disclosure))
    assert.strictEqual(view.queryByRole('group', checklist), null)
    assert.strictEqual(view.queryByText(watching), null)
    assert.strictEqual(view.queryByText(savedActions), null)

    fetchEnrollment = () => third.promise
    view.update(pr)
    second.resolve(enrollment)
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(view.getByText(loading))
    assert.strictEqual(view.queryByText(savedActions), null)

    fetchEnrollment = async () => null
    view.update(pr, otherAccount)
    assert.deepStrictEqual(requests, [
      [enabledAccount, 'owner', 'repo', 42],
      [enabledAccount, 'owner', 'repo', 43],
      [enabledAccount, 'owner', 'repo', 42],
      [otherAccount, 'owner', 'repo', 42],
    ])
    assert.deepStrictEqual(capabilityRequests, requests)
    third.resolve(enrollment)
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(await view.findByText(notFound))
    assert.ok(view.getByRole('button', { ...disclosure, expanded: false }))
    fireEvent.click(view.getByRole('button', disclosure))
    assert.strictEqual(view.queryByRole('group', checklist), null)
    assert.strictEqual(view.queryByText(watching), null)
    assert.strictEqual(view.queryByText(savedActions), null)
  })

  it('refreshes once on return and ignores an older response for the same PR', async () => {
    const first = deferred<IAPIAgentMergeEnrollment>()
    fetchEnrollment = () => first.promise
    const view = toolbar(pr, null, { account: enabledAccount })
    const button = view.getByRole('button', { name })
    fireEvent.click(button)
    setFocus(false)
    setHidden(true)
    setFocus(true)
    assert.strictEqual(requests.length, 1)
    fetchEnrollment = async () => null
    setHidden(false)
    setFocus(true)
    assert.ok(await view.findByText(notFound))
    first.resolve(enrollment)
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(view.getByText(notFound))
    assert.strictEqual(view.queryByText(savedActions), null)
    fireEvent.click(button)
    setFocus(false)
    setFocus(true)
    assert.strictEqual(requests.length, 2)
    assert.deepStrictEqual(capabilityRequests, requests)
  })

  it('keeps confirmed REST scope while capabilities load or are unavailable', async () => {
    const pending = deferred<IAPIAgentMergeCapabilities>()
    fetchEnrollment = async () => enrollment
    fetchCapabilities = () => pending.promise
    const view = toolbar(pr, successfulChecks, { account: enabledAccount })
    fireEvent.click(view.getByRole('button', { name }))
    assert.ok(
      await view.findByText(
        'Copilot can remotely fix failed Actions workflows.'
      )
    )
    assert.ok(view.getByText(permissionsLoading))
    fireEvent.click(view.getByRole('button', disclosure))
    pending.reject(new Error('GraphQL access unavailable'))
    assert.ok(await view.findByText(permissionsUnavailable))
    assert.ok(view.getByText(unavailableActions))
    assert.ok(view.getByText(watching))
    assert.ok(view.getByRole('group', checklist).matches(':disabled'))
    assert.ok(
      view
        .getByRole('checkbox', {
          name: 'Fix failed Actions workflows',
          checked: true,
        })
        .matches(':disabled')
    )
    assert.ok(view.getByRole('button', { ...disclosure, expanded: true }))
    assert.ok(view.getByRole('button', { name: /checks have passed/ }))

    fetchCapabilities = async () => ({
      ...capabilities,
      viewerCanSeeAgentMerge: null,
    })
    setFocus(false)
    setFocus(true)
    assert.ok(await view.findByText(permissionsUnavailable))
    assert.ok(view.getByText(unavailableActions))
    assert.ok(view.getByText(watching))
    assert.ok(view.getByRole('group', checklist).matches(':disabled'))
  })

  it('hides confirmed scope on denial without hiding ordinary Checks or accepting a stale grant', async () => {
    const first = deferred<IAPIAgentMergeCapabilities>()
    fetchCapabilities = () => first.promise
    fetchEnrollment = async () => enrollment
    const view = toolbar(pr, successfulChecks, { account: enabledAccount })
    fireEvent.click(view.getByRole('button', { name }))
    assert.ok(await view.findByText(watching))
    fireEvent.click(view.getByRole('button', disclosure))

    fetchCapabilities = async () => ({
      ...capabilities,
      viewerCanSeeAgentMerge: false,
    })
    setFocus(false)
    setFocus(true)
    await waitFor(() =>
      assert.strictEqual(view.queryByText(watching) === null, true)
    )
    first.resolve(capabilities)
    await new Promise(resolve => setImmediate(resolve))
    assert.strictEqual(view.queryByText(savedActions), null)
    assert.strictEqual(view.queryByRole('button', disclosure), null)
    assert.ok(view.getByRole('button', { name: /checks have passed/ }))

    fetchCapabilities = async () => {
      throw new Error('GraphQL access unavailable')
    }
    setFocus(false)
    setFocus(true)
    assert.strictEqual(view.queryByRole('button', disclosure), null)
    await new Promise(resolve => setImmediate(resolve))
    assert.strictEqual(view.queryByRole('button', disclosure), null)

    const recovered = deferred<IAPIAgentMergeEnrollment>()
    fetchEnrollment = () => recovered.promise
    fetchCapabilities = async () => capabilities
    setFocus(false)
    setFocus(true)
    assert.ok(await view.findByText(permissions))
    assert.ok(view.getByText(loading))
    assert.strictEqual(view.queryByText(savedActions), null)
    assert.ok(view.getByRole('button', { ...disclosure, expanded: true }))
    recovered.resolve(enrollment)
    assert.ok(await view.findByText(savedActions))
    assert.ok(view.getByRole('group', checklist).matches(':disabled'))
  })

  const watchAndFix = { name: 'Watch and fix' }
  const selectionRequired = 'Select at least one action.'
  const canEnroll = { ...capabilities, viewerCanEnableAgentMerge: true }

  async function openUnenrolledRow(props = {}) {
    fetchCapabilities = async () => canEnroll
    const view = render(
      <AgentMergeRow
        {...rowProps}
        account={enabledAccount}
        pullRequest={pr}
        {...props}
      />
    )
    await view.findByText(canWatch)
    fireEvent.click(view.getByRole('button', disclosure))
    await view.findByRole('button', watchAndFix)
    return view
  }

  for (const state of ['CLOSED', 'MERGED'] as const) {
    it(`shows why Copilot cannot watch a ${state.toLowerCase()} PR in Checks`, async () => {
      fetchCapabilities = async () => ({ ...canEnroll, state })
      const view = toolbar(pr, successfulChecks, { account: enabledAccount })
      fireEvent.click(view.getByRole('button', { name }))
      const dialog = within(
        view.getByRole('dialog', {
          name: 'Checks for pull request #42 Update docs',
        })
      )
      assert.ok(await dialog.findByText(cannotWatch))
      fireEvent.click(dialog.getByRole('button', disclosure))
      assert.strictEqual(dialog.queryByRole('button', watchAndFix), null)
      assert.strictEqual(dialog.queryByRole('checkbox'), null)
    })
  }

  it('discards an edit when a refresh confirms closure but still permits cleanup', async () => {
    const granted = { ...canEnroll, viewerCanDisableAgentMerge: true }
    fetchCapabilities = async () => granted
    fetchEnrollment = async () => enrollment
    const view = render(
      <AgentMergeRow {...rowProps} account={enabledAccount} pullRequest={pr} />
    )
    await view.findByText(watching)
    fireEvent.click(view.getByRole('button', disclosure))
    const action = { name: 'Address review feedback' }
    fireEvent.click(await view.findByRole('checkbox', action))
    const footer = view
      .getByRole('button', { name: 'Apply' })
      .closest('.agent-merge-footer')
    assert.ok(footer !== null)
    assert.deepStrictEqual(
      [...footer.querySelectorAll('button')].map(b => b.textContent),
      ['Unassign Copilot', 'Apply']
    )
    assert.strictEqual(view.queryByText(/Changes are local/), null)

    fetchCapabilities = async () => ({ ...granted, state: 'CLOSED' })
    setFocus(false)
    setFocus(true)
    await view.findByText(cannotWatch)
    assert.strictEqual(view.queryByRole('button', { name: 'Apply' }), null)
    assert.ok(view.getByRole('group', checklist).matches(':disabled'))
    assert.strictEqual(
      view.getByRole('checkbox', action).matches(':checked'),
      false
    )
    assert.strictEqual(updates.length, 0)
    fetchEnrollment = async () => null
    fireEvent.click(view.getByRole('button', { name: 'Unassign Copilot' }))
    await view.findByText('Copilot unassigned')
    assert.ok(view.getByText(cannotWatch))
    assert.strictEqual(disables.length, 1)

    fetchCapabilities = async () => {
      throw new Error('Temporary refresh failure')
    }
    setFocus(false)
    setFocus(true)
    await view.findByText(permissionsUnavailable)
    assert.ok(view.getByText(cannotWatch))
    assert.strictEqual(view.queryByRole('button', watchAndFix), null)

    fetchCapabilities = async () => granted
    setFocus(false)
    setFocus(true)
    assert.ok(await view.findByRole('button', watchAndFix))
    assert.strictEqual(view.queryByText(cannotWatch), null)
  })

  it('keeps explicit visibility denial ahead of the closed status', async () => {
    fetchCapabilities = async () => ({
      ...canEnroll,
      state: 'CLOSED',
      viewerCanSeeAgentMerge: false,
    })
    const view = toolbar(pr, successfulChecks, { account: enabledAccount })
    fireEvent.click(view.getByRole('button', { name }))
    await waitFor(() => {
      assert.strictEqual(view.queryByRole('button', disclosure) === null, true)
    })
    assert.strictEqual(view.queryByText(cannotWatch), null)
  })

  for (const [offered, expected] of [
    [['RESPOND_TO_REVIEWERS', 'FIX_CI'], ['fix_ci']],
    [
      ['FUTURE_ACTION', 'RESPOND_TO_REVIEWERS', 'FIX_CI_LATER'],
      ['respond_to_reviewers'],
    ],
  ] as const) {
    it(`enrolls with one click using ${expected} when ${offered} are offered`, async () => {
      fetchCapabilities = async () => ({
        ...canEnroll,
        agentMerge: { availableActions: offered },
      })
      updateEnrollment = async () => enrollment
      const view = render(
        <AgentMergeRow
          {...rowProps}
          account={enabledAccount}
          pullRequest={pr}
        />
      )
      await view.findByText(canWatch)
      const toggle = view.getByRole('button', disclosure)
      assert.strictEqual(view.queryByRole('button', watchAndFix), null)
      fireEvent.click(toggle)
      const button = view.getByRole('button', watchAndFix)
      assert.strictEqual(toggle.contains(button), false)
      fetchEnrollment = async () => enrollment
      fireEvent.click(button)
      assert.ok(await view.findByText(watching))
      assert.deepStrictEqual(updates, [[remote, 42, expected]])
    })
  }

  it('remembers the Copilot row open or closed for each pull request', async () => {
    fetchCapabilities = async () => canEnroll
    const first = render(
      <AgentMergeRow {...rowProps} account={enabledAccount} pullRequest={pr} />
    )
    await first.findByText(canWatch)
    fireEvent.click(first.getByRole('button', disclosure))
    first.unmount()

    const again = render(
      <AgentMergeRow {...rowProps} account={enabledAccount} pullRequest={pr} />
    )
    await again.findByText(canWatch)
    assert.ok(again.getByRole('button', { ...disclosure, expanded: true }))
    const other = new PullRequest(
      pr.created,
      pr.title,
      43,
      pr.head,
      pr.base,
      pr.author,
      pr.draft,
      pr.body
    )
    again.rerender(
      <AgentMergeRow
        {...rowProps}
        account={enabledAccount}
        pullRequest={other}
      />
    )
    await again.findByText(canWatch)
    assert.ok(again.getByRole('button', { ...disclosure, expanded: false }))
  })

  it('guides focus to an action only for an empty selection and blocks enrollment', async () => {
    fetchCapabilities = async () => canEnroll
    const view = toolbar(pr, successfulChecks, { account: enabledAccount })
    fireEvent.click(view.getByRole('button', { name }))
    await view.findByText(canWatch)
    const toggle = view.getByRole('button', disclosure)
    toggle.focus()
    fireEvent.click(toggle)
    const button = view.getByRole('button', watchAndFix)
    assert.strictEqual(button.getAttribute('aria-disabled'), null)
    const first = view.getByRole('checkbox', {
      name: 'Fix failed Actions workflows',
      checked: true,
    })
    assert.ok(toggle === document.activeElement, 'expanding keeps focus')
    fireEvent.click(first)
    assert.strictEqual(button.getAttribute('aria-disabled'), 'true')
    assert.strictEqual(
      first.getAttribute('aria-describedby'),
      button.getAttribute('aria-describedby')
    )
    assert.strictEqual(
      document.getElementById(button.getAttribute('aria-describedby') ?? '')
        ?.textContent,
      selectionRequired
    )
    fireEvent.click(button)
    assert.strictEqual(updates.length, 0)

    fireEvent.click(toggle)
    fireEvent.click(toggle)
    const refocused = view.getByRole('checkbox', {
      name: 'Fix failed Actions workflows',
    })
    assert.ok(refocused === document.activeElement, 'first action has focus')
    fireEvent.click(refocused)
    assert.strictEqual(view.queryByText(selectionRequired), null)
    assert.strictEqual(
      view.getByRole('button', watchAndFix).getAttribute('aria-disabled'),
      null
    )
  })

  it('enrolls an unenrolled pull request once with the selected offered actions', async () => {
    const view = await openUnenrolledRow()
    const button = view.getByRole('button', watchAndFix)
    assert.strictEqual(
      view.getAllByRole('checkbox', { checked: false }).length,
      1
    )
    fireEvent.click(
      view.getByRole('checkbox', { name: 'Fix failed Actions workflows' })
    )
    assert.strictEqual(button.getAttribute('aria-disabled'), 'true')
    fireEvent.click(
      view.getByRole('checkbox', { name: 'Address review feedback' })
    )
    assert.strictEqual(button.getAttribute('aria-disabled'), null)

    const pending = deferred<IAPIAgentMergeEnrollment>()
    updateEnrollment = () => pending.promise
    fireEvent.click(button)
    fireEvent.click(button)
    const busy = view.getByRole('button', { name: 'Enabling agent merge…' })
    assert.strictEqual(busy.getAttribute('aria-disabled'), 'true')
    assert.ok(view.getByRole('group').matches(':disabled'))
    assert.deepStrictEqual(updates, [[remote, 42, ['respond_to_reviewers']]])
    assert.strictEqual(view.queryByText(watching), null)

    fetchEnrollment = async () => ({
      ...enrollment,
      allowed_actions: ['respond_to_reviewers'],
    })
    pending.resolve({
      ...enrollment,
      allowed_actions: ['respond_to_reviewers'],
    })
    assert.ok(await view.findByText(watching))
    assert.ok(view.getByText('Copilot can remotely address review feedback.'))
    assert.strictEqual(view.queryByRole('button', watchAndFix), null)
    await waitFor(() => assert.strictEqual(requests.length, 2))
    assert.strictEqual(capabilityRequests.length, 2)
    assert.strictEqual(updates.length, 1)
  })

  it("shows GitHub's labels with descriptions in a focus tooltip", async () => {
    fetchCapabilities = async () => ({
      ...canEnroll,
      agentMerge: {
        availableActions: ['FIX_CI', 'ADDRESS_GHAS_COMMENTS', 'NEW_ACTION'],
        availableActionOptions: [
          {
            action: 'FIX_CI',
            label: 'Fix failed Actions workflows',
            description: 'Identify the root cause and apply a fix.',
          },
          {
            action: 'ADDRESS_GHAS_COMMENTS',
            label: 'Address code scanning alerts',
            description: null,
          },
          { action: 'NEW_ACTION', label: 'Do something new', description: '' },
        ],
      },
    })
    const view = render(
      <AgentMergeRow {...rowProps} account={enabledAccount} pullRequest={pr} />
    )
    await view.findByText(canWatch)
    fireEvent.click(view.getByRole('button', disclosure))
    assert.deepStrictEqual(
      view.getAllByRole('checkbox').map(c => c.closest('div')?.textContent),
      [
        'Fix failed Actions workflows',
        'Address code scanning alerts',
        'Do something new',
      ]
    )
    assert.ok(
      view.getByRole('checkbox', {
        name: 'Address code scanning alerts',
        checked: false,
      })
    )
    assert.strictEqual(view.queryByText(/aren't shown/), null)

    const fix = view.getByRole('checkbox', {
      name: 'Fix failed Actions workflows',
    })
    fireEvent.focusIn(fix)
    const tooltip = await waitFor(
      () => {
        const shown = document.querySelector('[role="tooltip"]')
        assert.ok(shown?.textContent?.includes('Identify the root cause'))
        return shown
      },
      { timeout: 3000 }
    )
    assert.ok(
      (fix.getAttribute('aria-describedby') ?? '')
        .split(' ')
        .includes(tooltip?.id ?? '')
    )
    view.unmount()
    const enrolled = await openEnrolledRow(
      ['fix_ci', 'new_action'],
      await fetchCapabilities()
    )
    assert.ok(
      enrolled.getByText(
        'Copilot can remotely fix failed Actions workflows and do something new.'
      )
    )
  })

  it('mentions review feedback once and never preselects newer actions', async () => {
    fetchCapabilities = async () => ({
      ...canEnroll,
      agentMerge: {
        availableActions: [
          'RESPOND_TO_COPILOT_CODE_REVIEWS',
          'RESPOND_TO_REVIEWERS',
        ],
      },
    })
    const view = render(
      <AgentMergeRow {...rowProps} account={enabledAccount} pullRequest={pr} />
    )
    await view.findByText(canWatch)
    fireEvent.click(view.getByRole('button', disclosure))
    assert.ok(
      view.getByRole('checkbox', {
        name: 'Address Copilot code review feedback',
        checked: false,
      })
    )
    view.unmount()
    const granted = await fetchCapabilities()
    const both = await openEnrolledRow(
      ['respond_to_copilot_code_reviews', 'respond_to_reviewers'],
      granted
    )
    assert.ok(both.getByText('Copilot can remotely address review feedback.'))
    both.unmount()
    const copilotOnly = await openEnrolledRow(
      ['respond_to_copilot_code_reviews'],
      granted
    )
    assert.ok(
      copilotOnly.getByText(
        'Copilot can remotely address Copilot code review feedback.'
      )
    )
  })

  it('keeps the pre-enrollment subtitle while editing the checklist', async () => {
    fetchCapabilities = async () => ({
      ...canEnroll,
      agentMerge: {
        availableActions: [
          'FIX_CI',
          'RESOLVE_MERGE_CONFLICTS',
          'RESPOND_TO_REVIEWERS',
        ],
      },
    })
    const view = render(
      <AgentMergeRow {...rowProps} account={enabledAccount} pullRequest={pr} />
    )
    await view.findByText(canWatch)
    const subtitle = () =>
      view.container.querySelector('.agent-merge-saved-actions')?.textContent
    const initial = 'Choose what Copilot should handle.'
    assert.strictEqual(subtitle(), initial, 'Shown in the collapsed row')
    fireEvent.click(view.getByRole('button', disclosure))
    assert.strictEqual(subtitle(), initial)
    for (const name of [
      'Resolve merge conflicts',
      'Address review feedback',
      'Fix failed Actions workflows',
    ]) {
      fireEvent.click(view.getByRole('checkbox', { name }))
      assert.strictEqual(subtitle(), initial)
    }
  })

  for (const [label, result, message] of [
    [
      'a rejected request',
      () =>
        Promise.reject(new APIError(new Response(null, { status: 422 }), null)),
      "GitHub couldn't accept this agent merge request. Check the pull request on GitHub.",
    ],
    [
      'an unavailable account',
      async () => null,
      'Copilot agent merge is unavailable. Try again later.',
    ],
  ] as const) {
    it(`reports ${label} without implying enrollment and allows another attempt`, async () => {
      const view = await openUnenrolledRow()
      updateEnrollment = result
      fireEvent.click(view.getByRole('button', watchAndFix))
      assert.strictEqual((await view.findByRole('alert')).textContent, message)
      assert.ok(view.getByText(canWatch))
      assert.strictEqual(view.queryByText(watching), null)
      assert.strictEqual(requests.length, 1)
      assert.ok(
        view.getByRole('checkbox', {
          name: 'Fix failed Actions workflows',
          checked: true,
        })
      )
      updateEnrollment = async () => enrollment
      fireEvent.click(view.getByRole('button', watchAndFix))
      assert.ok(await view.findByText(watching))
      assert.strictEqual(view.queryByRole('alert'), null)
      assert.deepStrictEqual(
        updates.map(([, , actions]) => actions),
        [['fix_ci'], ['fix_ci']]
      )
    })
  }

  for (const [label, setup] of [
    ['enable is not allowed', () => ({ viewerCanEnableAgentMerge: false })],
    ['enable is unknown', () => ({ viewerCanEnableAgentMerge: null })],
    ['visibility is unknown', () => ({ viewerCanSeeAgentMerge: null })],
    ['actions are unknown', () => ({ agentMerge: { availableActions: null } })],
    [
      'no actions are offered',
      () => ({ agentMerge: { availableActions: [] } }),
    ],
    [
      'only unknown actions are offered',
      () => ({ agentMerge: { availableActions: ['FUTURE_ACTION'] } }),
    ],
  ] as const) {
    it(`offers no Watch and fix when ${label}`, async () => {
      fetchCapabilities = async () => ({ ...canEnroll, ...setup() })
      const view = render(
        <AgentMergeRow
          {...rowProps}
          account={enabledAccount}
          pullRequest={pr}
        />
      )
      await view.findByText(notFound)
      fireEvent.click(view.getByRole('button', disclosure))
      await waitFor(() =>
        assert.strictEqual(view.queryByText(permissionsLoading) === null, true)
      )
      assert.strictEqual(view.queryAllByRole('button', watchAndFix).length, 0)
      assert.strictEqual(view.queryAllByRole('checkbox').length, 0)
      assert.strictEqual(view.queryByText(selectionRequired), null)
      if (label === 'no actions are offered') {
        assert.ok(view.getByText(noAvailableActions))
      }
    })
  }

  it('offers no Watch and fix for an enrolled pull request or while permissions refresh', async () => {
    fetchEnrollment = async () => enrollment
    fetchCapabilities = async () => canEnroll
    const enrolled = render(
      <AgentMergeRow {...rowProps} account={enabledAccount} pullRequest={pr} />
    )
    await enrolled.findByText(watching)
    fireEvent.click(enrolled.getByRole('button', disclosure))
    await enrolled.findByRole('group', { name: /^Actions(?! \(read-only\))/ })
    assert.strictEqual(enrolled.queryByRole('button', watchAndFix), null)
    enrolled.unmount()
    clearCopilotRowChoices()

    fetchEnrollment = async () => null
    const view = await openUnenrolledRow()
    fireEvent.click(
      view.getByRole('checkbox', { name: 'Address review feedback' })
    )
    fetchCapabilities = () => new Promise(() => {})
    setFocus(false)
    setFocus(true)
    assert.strictEqual(view.queryByRole('button', watchAndFix), null)
    assert.strictEqual(updates.length, 0)
  })

  it('waits for a refresh to reconfirm the pull request is unenrolled', async () => {
    const view = await openUnenrolledRow()
    const pending = deferred<IAPIAgentMergeEnrollment | null>()
    fetchEnrollment = () => pending.promise
    setFocus(false)
    setFocus(true)
    // Everything is granted for an unenrolled PR, so no permission line shows.
    await waitFor(() =>
      assert.strictEqual(view.queryByText(permissionsLoading) === null, true)
    )
    assert.strictEqual(capabilityRequests.length, 2)
    assert.ok(view.getByText(loading))
    assert.strictEqual(view.queryAllByRole('button', watchAndFix).length, 0)

    pending.resolve(enrollment)
    assert.ok(await view.findByText(watching))
    assert.strictEqual(view.queryAllByRole('button', watchAndFix).length, 0)
    assert.strictEqual(updates.length, 0)
  })

  it('ignores a pending write after the row changes pull request', async () => {
    const pending = deferred<IAPIAgentMergeEnrollment>()
    updateEnrollment = () => pending.promise
    const view = await openUnenrolledRow()
    fireEvent.click(
      view.getByRole('checkbox', { name: 'Address review feedback' })
    )
    fireEvent.click(view.getByRole('button', watchAndFix))
    const nextPR = new PullRequest(
      new Date(),
      'Other',
      43,
      pr.head,
      pr.base,
      'author',
      false,
      ''
    )
    view.rerender(
      <AgentMergeRow
        {...rowProps}
        account={enabledAccount}
        pullRequest={nextPR}
      />
    )
    await view.findByText(canWatch)
    pending.resolve(enrollment)
    await pending.promise
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.strictEqual(view.queryByText(watching), null)
    assert.strictEqual(view.queryByRole('alert'), null)
    fireEvent.click(view.getByRole('button', disclosure))
    const button = await view.findByRole('button', watchAndFix)
    assert.strictEqual(button.getAttribute('aria-disabled'), null)
    assert.strictEqual(
      view.queryByRole('button', { name: 'Enabling agent merge…' }),
      null
    )
  })

  const apply = { name: 'Apply' }
  const noChanges = 'No changes to apply.'

  it('only shows unsaved changes while collapsed and clears them after a revert or save', async () => {
    const view = await openEnrolledRow(['fix_ci'])
    const details = view.getByRole('button', disclosure)
    const unsaved = 'Unsaved changes'
    const fix = { name: 'Fix failed Actions workflows' }
    const review = { name: 'Address review feedback' }

    // Removing the final action is dirty even though it cannot be applied.
    fireEvent.click(view.getByRole('checkbox', fix))
    assert.strictEqual(view.queryByText(unsaved), null)
    fireEvent.click(details)
    assert.match(view.getByRole('status').textContent ?? '', /Unsaved changes/)
    fireEvent.click(details)
    fireEvent.click(view.getByRole('checkbox', fix))
    fireEvent.click(details)
    assert.strictEqual(view.queryByText(unsaved), null)

    fireEvent.click(details)
    fireEvent.click(view.getByRole('checkbox', review))
    const pending = deferred<IAPIAgentMergeEnrollment>()
    updateEnrollment = () => pending.promise
    fireEvent.click(view.getByRole('button', apply))
    fireEvent.click(details)
    assert.ok(view.getByText(unsaved))

    const saved = {
      ...enrollment,
      allowed_actions: ['fix_ci', 'respond_to_reviewers'],
    }
    fetchEnrollment = async () => saved
    pending.resolve(saved)
    await view.findByText(/Copilot can remotely .*address review feedback/)
    assert.strictEqual(view.queryByText(unsaved), null)
  })

  it('keeps unsaved unenrolled changes while refreshing, then clears them when enrollment changes', async () => {
    const view = await openUnenrolledRow()
    fireEvent.click(
      view.getByRole('checkbox', { name: 'Address review feedback' })
    )
    fireEvent.click(view.getByRole('button', disclosure))
    const unsaved = 'Unsaved changes'
    assert.ok(view.getByText(unsaved))

    const pending = deferred<IAPIAgentMergeEnrollment>()
    fetchEnrollment = () => pending.promise
    setFocus(false)
    setFocus(true)
    assert.ok(view.getByText(loading))
    assert.ok(view.getByText(unsaved))

    pending.resolve(enrollment)
    await view.findByText(watching)
    assert.strictEqual(view.queryByText(unsaved), null)
  })

  async function openDraftInChecks() {
    fetchEnrollment = async () => ({
      ...enrollment,
      allowed_actions: ['fix_ci'],
    })
    fetchCapabilities = async () => canEnroll
    const view = toolbar(pr, successfulChecks, { account: enabledAccount })
    const trigger = view.getByRole('button', { name })
    fireEvent.click(trigger)
    await view.findByText(watching)
    await waitFor(() =>
      assert.strictEqual(view.queryByText(loading) === null, true)
    )
    fireEvent.click(view.getByRole('button', disclosure))
    const review = view.getByRole('checkbox', {
      name: 'Address review feedback',
    })
    await waitFor(() => assert.strictEqual(review.matches(':disabled'), false))
    return { view, trigger, review }
  }

  const checks = { name: 'Checks for pull request #42 Update docs' }
  const discardPrompt = { name: 'Discard unsaved agent merge changes?' }

  it('only opens Agent merge from the Branch menu for an eligible current PR', async t => {
    const { view, review } = await openDraftInChecks()
    const repository = new Repository(
      '/tmp/test-repo',
      1,
      remote,
      false,
      null,
      {},
      false,
      undefined,
      undefined,
      enabledAccount.login
    )
    const repositoryState = createMinimalRepositoryState({ kind: 'idle' })
    const selectPullRequest = (currentPullRequest: PullRequest | null) => ({
      type: SelectionType.Repository,
      repository,
      state: {
        ...repositoryState,
        branchesState: {
          ...repositoryState.branchesState,
          currentPullRequest,
        },
      },
    })
    const showPopup = mock.fn<Dispatcher['showPopup']>(async () => {})
    const state = {
      errorCount: 0,
      currentPopup: null,
      windowState: 'normal',
      showWelcomeFlow: false,
      accounts: [enabledAccount],
      repositories: [repository],
      selectedState: selectPullRequest(null),
    }
    const app = Object.assign(Object.create(App.prototype), {
      props: { dispatcher: createMockDispatcher({ showPopup }) },
      state,
      branchDropdown: view.branchRef,
    })
    const activate = () =>
      act(() => {
        App.prototype['onMenuEvent'].call(app, 'show-agent-merge')
      })
    const ipc = new MockIPC()
    const { ipcRenderer } = electron
    Object.assign(ipcRenderer, { send: ipc.send.bind(ipc) })
    t.after(() => Reflect.deleteProperty(ipcRenderer, 'send'))

    const assertMenuEnabled = (enabled: boolean) => {
      ipc.sends.length = 0
      updateMenuState(app.state, null)
      const items = ipc.sends.find(call => call.channel === 'update-menu-state')
        ?.args[0]
      assert.ok(Array.isArray(items))
      assert.deepStrictEqual(
        items.find(item => item.id === 'show-agent-merge'),
        { id: 'show-agent-merge', state: { enabled } }
      )
    }

    assertMenuEnabled(false)
    activate()
    assert.strictEqual(showPopup.mock.callCount(), 0)
    state.selectedState = selectPullRequest(pr)
    state.accounts = [disabledAccount]
    assertMenuEnabled(false)
    activate()
    assert.strictEqual(showPopup.mock.callCount(), 0)
    state.accounts = [enabledAccount]
    const otherRemote = new GitHubRepository(
      'repo',
      new Owner('owner', 'https://example.com/api/v3', 1),
      1
    )
    state.selectedState = selectPullRequest({
      ...pr,
      base: new PullRequestRef('main', 'def', otherRemote),
    })
    assertMenuEnabled(false)
    activate()
    assert.strictEqual(showPopup.mock.callCount(), 0)

    state.selectedState = selectPullRequest(pr)
    assertMenuEnabled(true)
    fireEvent.click(review)
    activate()
    assert.strictEqual(showPopup.mock.callCount(), 0)
    const prompt = within(view.getByRole('alertdialog', discardPrompt))
    fireEvent.click(prompt.getByRole('button', { name: 'Discard' }))
    assert.strictEqual(view.queryByRole('dialog', checks), null)
    activate()
    assert.deepStrictEqual(
      showPopup.mock.calls.map(call => call.arguments),
      [[{ type: PopupType.AgentMerge, repository, pullRequest: pr }]]
    )
    assert.deepStrictEqual(updates, [])
  })

  it('offers Agent merge in the pull request list only for eligible PRs', async t => {
    const { ipcRenderer } = electron
    let menu: ReadonlyArray<string | undefined> = []
    let choose: string | null = null
    Object.assign(ipcRenderer, {
      invoke: async (
        channel: string,
        items: ReadonlyArray<{ label?: string }>
      ) => {
        assert.strictEqual(channel, 'show-contextual-menu')
        menu = items.map(item => item.label)
        const index = choose === null ? -1 : menu.indexOf(choose)
        return index === -1 ? null : [index]
      },
    })
    t.after(() => Reflect.deleteProperty(ipcRenderer, 'invoke'))
    // Give the virtualized pull request list a size so its rows render.
    const { ResizeObserver } = window
    class SizedResizeObserver {
      public constructor(private readonly callback: ResizeObserverCallback) {}
      public observe(target: Element) {
        Object.defineProperty(target, 'offsetWidth', { value: 300 })
        Object.defineProperty(target, 'offsetHeight', { value: 300 })
        const contentRect = new DOMRectReadOnly(0, 0, 300, 300)
        this.callback([{ target, contentRect }] as never, this as never)
      }
      public unobserve() {}
      public disconnect() {}
    }
    Object.assign(window, { ResizeObserver: SizedResizeObserver })
    t.after(() => Object.assign(window, { ResizeObserver }))
    const otherRemote = new GitHubRepository(
      'repo',
      new Owner('owner', 'https://example.com/api/v3', 1),
      1
    )
    const otherPR = new PullRequest(
      new Date(),
      'Other endpoint',
      43,
      new PullRequestRef('other', 'abc', remote),
      new PullRequestRef('main', 'def', otherRemote),
      'author',
      false,
      ''
    )
    const repository = new Repository('/tmp/test-repo', 1, remote, false)
    const calls = new Array<unknown>()
    const dispatcher = createMockDispatcher({
      closeFoldout: async foldout => void calls.push(foldout),
      showPopup: async popup => void calls.push(popup),
      tryGetCommitStatus: () => null,
      subscribeToCommitStatus: () => new Disposable(),
    })
    const element = (account: Account | null, repo = repository) => (
      <BranchDropdown
        dispatcher={dispatcher}
        repository={repo}
        repositoryState={createMinimalRepositoryState({ kind: 'idle' })}
        branchDropdownWidth={{ value: 250, min: 150, max: 400 }}
        isOpen={true}
        onDropDownStateChanged={() => {}}
        selectedTab={BranchesTab.PullRequests}
        pullRequests={[pr, otherPR]}
        currentPullRequest={null}
        isLoadingPullRequests={false}
        shouldNudge={false}
        showCIStatusPopover={false}
        account={account}
        emoji={new Map()}
        enableFocusTrap={false}
        underlineLinks={false}
      />
    )
    const view = render(element(disabledAccount))
    const openMenu = async (title: string) => {
      fireEvent.contextMenu(await waitFor(() => view.getByText(title)))
      await new Promise(resolve => setImmediate(resolve))
      return menu
    }

    const hasAgentMerge = async (title: string) =>
      (await openMenu(title)).includes('Agent merge…')

    assert.strictEqual(await hasAgentMerge('Update docs'), false)
    view.rerender(element(enabledAccount))
    assert.strictEqual(await hasAgentMerge('Other endpoint'), false)
    assert.strictEqual(await hasAgentMerge('Update docs'), true)
    assert.deepStrictEqual(calls, [])

    choose = 'Agent merge…'
    await openMenu('Update docs')
    assert.deepStrictEqual(calls, [
      FoldoutType.Branch,
      { type: PopupType.AgentMerge, repository, pullRequest: pr },
    ])
  })

  it('closes Checks without asking when the draft is clean or reverted', async () => {
    const { view, trigger, review } = await openDraftInChecks()
    fireEvent.click(review)
    fireEvent.click(review)
    fireEvent.click(trigger)
    assert.ok(view.queryByRole('alertdialog') === null)
    assert.ok(view.queryByRole('dialog', checks) === null)
  })

  it('asks before an explicit dismissal discards unsaved actions', async () => {
    const { view, trigger, review } = await openDraftInChecks()
    fireEvent.click(review)

    // Toolbar trigger: Keep editing retains the draft and refocuses it.
    fireEvent.click(trigger)
    const keep = { name: 'Keep editing' }
    const prompt = within(view.getByRole('alertdialog', discardPrompt))
    assert.ok(view.getByRole('dialog', checks))
    assert.ok(document.activeElement === prompt.getByRole('button', keep))
    fireEvent.click(prompt.getByRole('button', keep))
    assert.ok(view.queryByRole('alertdialog') === null)
    assert.ok(
      view.getByRole('checkbox', {
        name: 'Address review feedback',
        checked: true,
      })
    )
    assert.strictEqual(document.activeElement?.tagName, 'INPUT')

    // Escape asks instead of closing; a second Escape keeps editing.
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: 'Escape',
    })
    assert.ok(view.getByRole('alertdialog', discardPrompt))
    assert.ok(view.getByRole('dialog', checks))
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: 'Escape',
    })
    assert.ok(view.queryByRole('alertdialog') === null)
    assert.ok(view.getByRole('dialog', checks))

    // Escape after focus falls to the body still asks without closing.
    view.getByRole('checkbox', { name: 'Address review feedback' }).blur()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    const fromBody = within(view.getByRole('alertdialog', discardPrompt))
    assert.ok(view.getByRole('dialog', checks))
    fireEvent.click(fromBody.getByRole('button', keep))

    // Opening the branch dropdown asks before closing Checks.
    const branch = view.container.querySelector('.branch-button button')
    assert.ok(branch !== null)
    fireEvent.click(branch)
    assert.ok(view.getByRole('alertdialog', discardPrompt))
    assert.ok(view.getByRole('dialog', checks))
    fireEvent.click(view.getByRole('button', keep))

    // The toolbar overlay asks; Discard closes and does not write.
    const overlay = trigger
      .closest('.toolbar-dropdown')
      ?.querySelector('.overlay')
    assert.ok(overlay)
    fireEvent.click(overlay)
    const discard = within(view.getByRole('alertdialog', discardPrompt))
    fireEvent.click(discard.getByRole('button', { name: 'Discard' }))
    assert.ok(view.queryByRole('dialog', checks) === null)
    assert.deepStrictEqual(updates, [])

    fireEvent.click(trigger)
    await view.findByText(watching)
    assert.ok(view.getByRole('button', { ...disclosure, expanded: true }))
    assert.ok(
      view.getByRole('checkbox', {
        name: 'Address review feedback',
        checked: false,
      })
    )
  })

  it('clears a discard prompt once the draft is clean and keeps focus while saving', async () => {
    const { view, trigger, review } = await openDraftInChecks()
    fireEvent.click(review)
    fireEvent.click(trigger)
    assert.ok(view.getByRole('alertdialog', discardPrompt))
    fireEvent.click(review)
    assert.ok(view.queryByRole('alertdialog') === null)
    fireEvent.click(review)
    assert.ok(view.queryByRole('alertdialog') === null)
    assert.strictEqual(document.activeElement?.tagName === 'BUTTON', false)

    updateEnrollment = () => deferred<IAPIAgentMergeEnrollment>().promise
    fireEvent.click(view.getByRole('button', apply))
    fireEvent.click(trigger)
    const prompt = within(view.getByRole('alertdialog', discardPrompt))
    fireEvent.click(prompt.getByRole('button', { name: 'Keep editing' }))
    assert.ok(document.activeElement === view.getByRole('button', disclosure))
  })

  it('asks before Branches opens from the menu and leaves clean Checks alone', async () => {
    const { view, review } = await openDraftInChecks()
    const showFoldout = mock.fn(async () => {})
    // The App's own menu handler, which Cmd/Ctrl+B reaches through
    // the native menu accelerator.
    const app = Object.assign(Object.create(App.prototype), {
      props: { dispatcher: createMockDispatcher({ showFoldout }) },
      state: {
        errorCount: 0,
        currentFoldout: null,
        selectedState: { type: SelectionType.Repository },
      },
      branchDropdown: view.branchRef,
    })
    const showBranchesFromMenu = () =>
      act(() => {
        App.prototype['onMenuEvent'].call(app, 'show-branches')
      })

    showBranchesFromMenu()
    assert.strictEqual(showFoldout.mock.callCount(), 1)
    assert.ok(view.queryByRole('alertdialog') === null)
    assert.ok(view.getByRole('dialog', checks))

    fireEvent.click(review)
    showBranchesFromMenu()
    assert.strictEqual(showFoldout.mock.callCount(), 1)
    const prompt = within(view.getByRole('alertdialog', discardPrompt))
    fireEvent.click(prompt.getByRole('button', { name: 'Keep editing' }))
    assert.ok(view.getByRole('dialog', checks))
    assert.ok(
      view.getByRole('checkbox', {
        name: 'Address review feedback',
        checked: true,
      })
    )
  })

  it('asks before a dragged commit opens Branches over unsaved Checks', async () => {
    const { view, review } = await openDraftInChecks()
    const branchButton = view.container.querySelector(
      '.branch-toolbar-button button'
    )
    assert.ok(branchButton !== null)
    dragAndDropManager.setDragData({ type: DragType.Commit, commits: [] })
    dragAndDropManager.dragStarted()
    try {
      fireEvent.click(review)
      fireEvent.mouseEnter(branchButton)
      assert.deepStrictEqual(foldouts, [])
      assert.ok(view.getByRole('alertdialog', discardPrompt))

      const prompt = within(view.getByRole('alertdialog', discardPrompt))
      fireEvent.click(prompt.getByRole('button', { name: 'Keep editing' }))
      fireEvent.click(review)
      fireEvent.mouseEnter(branchButton)
      assert.strictEqual(foldouts.length, 1)
      assert.ok(view.getByRole('dialog', checks))
    } finally {
      dragAndDropManager.dragEnded(undefined)
      dragAndDropManager.setDragData(null)
    }
  })

  it('asks about unsaved Checks once the dialog that asked for Branches closes', async () => {
    const { view, review } = await openDraftInChecks()
    const showFoldout = mock.fn(async () => {})
    // The commit message dialog's "switch branches" link.
    const app = Object.assign(Object.create(App.prototype), {
      props: { dispatcher: createMockDispatcher({ showFoldout }) },
      state: { currentPopup: { type: PopupType.CommitMessage } },
      branchDropdown: view.branchRef,
      showBranchesAfterPopup: false,
    })
    const switchBranchesFromDialog = () =>
      App.prototype['showFoldoutAfterPopup'].call(app, {
        type: FoldoutType.Branch,
      })
    // A dialog closes, then leaves the DOM once its exit transition ends.
    const closeDialog = () => {
      app.state = { currentPopup: null }
    }
    const dialogExited = () =>
      act(() => {
        App.prototype['showBranchesAfterPopupExited'].call(app)
      })

    fireEvent.click(review)
    switchBranchesFromDialog()
    // A dialog that is still showing keeps the request queued.
    dialogExited()
    closeDialog()
    assert.strictEqual(view.queryAllByRole('alertdialog').length, 0)

    dialogExited()
    assert.strictEqual(showFoldout.mock.callCount(), 0)
    const prompt = within(view.getByRole('alertdialog', discardPrompt))
    fireEvent.click(prompt.getByRole('button', { name: 'Keep editing' }))

    // Activating the link while the dialog animates out still waits for it.
    fireEvent.click(review)
    switchBranchesFromDialog()
    assert.strictEqual(showFoldout.mock.callCount(), 0)
    dialogExited()
    assert.strictEqual(showFoldout.mock.callCount(), 1)
    dialogExited()
    assert.strictEqual(showFoldout.mock.callCount(), 1)
  })

  it('keeps Branches in front of clean Checks after a dialog closes', async () => {
    const { view } = await openDraftInChecks()
    view.setBehindDialog(false, true)
    view.setBehindDialog(true, true)
    view.setBehindDialog(false, true)
    await new Promise(resolve => setTimeout(resolve, 0))
    fireEvent.keyDown(document.body, { key: 'Escape' })
    assert.ok(view.getByRole('dialog', checks))
  })

  it('lets a dialog in front of Checks own Escape without discarding', async () => {
    const { view, review } = await openDraftInChecks()
    fireEvent.click(review)
    const dialog = document.body.appendChild(document.createElement('dialog'))
    const cancel = dialog.appendChild(document.createElement('button'))
    try {
      view.setBehindDialog(true)
      fireEvent.keyDown(cancel, { key: 'Escape' })
      fireEvent.keyDown(document.body, { key: 'Escape' })
      assert.ok(view.queryByRole('alertdialog') === null)
      assert.ok(view.getByRole('dialog', checks))

      // Resuming the trap keeps focus where the dialog returned it.
      review.focus()
      view.setBehindDialog(false)
      await new Promise(resolve => setTimeout(resolve, 0))
      assert.ok(document.activeElement === review)

      // A dialog that is still closing keeps a repeated Escape.
      fireEvent.keyDown(cancel, { key: 'Escape' })
      assert.ok(view.queryByRole('alertdialog') === null)

      review.blur()
      fireEvent.keyDown(document.body, { key: 'Escape' })
      assert.ok(view.getByRole('alertdialog', discardPrompt))
      assert.ok(view.getByRole('dialog', checks))
      assert.ok(
        view.getByRole('checkbox', {
          name: 'Address review feedback',
          checked: true,
        })
      )
    } finally {
      dialog.remove()
    }
  })

  async function openEnrolledRow(
    allowed_actions: ReadonlyArray<string> = [
      'fix_ci',
      'resolve_merge_conflicts',
      'future_action',
    ],
    granted: IAPIAgentMergeCapabilities = canEnroll
  ) {
    fetchEnrollment = async () => ({ ...enrollment, allowed_actions })
    fetchCapabilities = async () => granted
    const view = render(
      <AgentMergeRow {...rowProps} account={enabledAccount} pullRequest={pr} />
    )
    await view.findByText(watching)
    fireEvent.click(view.getByRole('button', disclosure))
    await waitFor(() =>
      assert.strictEqual(view.queryByText(loading) === null, true)
    )
    await waitFor(() =>
      assert.strictEqual(view.queryByText(permissionsLoading) === null, true)
    )
    return view
  }

  const unassign = { name: 'Unassign Copilot' }
  const canDisable = { ...capabilities, viewerCanDisableAgentMerge: true }
  const unassigned = 'Copilot unassigned'

  it('returns to the pre-enrollment row after unassigning', async () => {
    const view = await openEnrolledRow(['fix_ci'], {
      ...canEnroll,
      viewerCanDisableAgentMerge: true,
    })
    fetchEnrollment = async () => null
    const button = view.getByRole('button', unassign)
    button.focus()
    fireEvent.click(button)
    const watch = await view.findByRole('button', watchAndFix)
    await waitFor(() => assert.ok(watch === document.activeElement))
    assert.ok(view.getByText(canWatch))
    assert.ok(view.getByText(unassigned).matches('.sr-only'))
    assert.ok(view.getByText('Choose what Copilot should handle.'))
    assert.ok(
      view.getByRole('checkbox', {
        name: 'Fix failed Actions workflows',
        checked: true,
      })
    )
    assert.strictEqual(view.queryByText(/starts with these actions/), null)
  })

  it('unassigns without edit permission and refreshes both reads once', async () => {
    const view = await openEnrolledRow(['future_action'], {
      ...canDisable,
      agentMerge: null,
    })
    const pending = deferred<boolean>()
    disableEnrollment = () => pending.promise
    const button = view.getByRole('button', unassign)
    fireEvent.click(button)
    fireEvent.click(button)
    assert.ok(view.getByRole('button', { name: 'Unassigning…' }))
    assert.strictEqual(view.queryByRole('button', apply), null)
    assert.deepStrictEqual(disables, [[remote, rowProps.localRepository, 42]])
    fetchEnrollment = async () => null
    pending.resolve(true)
    assert.ok(await view.findByText(unassigned))
    assert.strictEqual(view.queryByRole('button', unassign), null)
    assert.strictEqual(requests.length, 2)
    assert.deepStrictEqual(capabilityRequests, requests)
  })

  it('distinguishes a successful DELETE from a failed refresh', async () => {
    const view = await openEnrolledRow([], canDisable)
    fetchEnrollment = () => Promise.reject(new TypeError('offline'))
    fireEvent.click(view.getByRole('button', unassign))
    assert.ok(await view.findByText('Could not load agent merge status'))
    assert.ok(view.getByText(unassigned))
    assert.strictEqual(view.queryByRole('button', unassign), null)
  })

  it('blocks Apply during unassignment and refreshes after a denial', async () => {
    const view = await openEnrolledRow(['fix_ci'], {
      ...canEnroll,
      viewerCanDisableAgentMerge: true,
    })
    fireEvent.click(
      view.getByRole('checkbox', { name: 'Address review feedback' })
    )
    disableEnrollment = async () => {
      throw new APIError(new Response(null, { status: 403 }), null)
    }
    fetchCapabilities = async () => canEnroll
    fireEvent.click(view.getByRole('button', unassign))
    fireEvent.click(view.getByRole('button', apply))
    assert.strictEqual(updates.length, 0)
    assert.match(
      (await view.findByRole('alert')).textContent ?? '',
      /didn't allow you to unassign/
    )
    await view.findByText(watching)
    assert.strictEqual(view.queryByRole('button', unassign), null)
    assert.strictEqual(capabilityRequests.length, 2)
  })

  it('does not imply success when the account becomes unavailable', async () => {
    const view = await openEnrolledRow([], canDisable)
    disableEnrollment = async () => false
    fireEvent.click(view.getByRole('button', unassign))
    assert.match(
      (await view.findByRole('alert')).textContent ?? '',
      /unavailable/
    )
    assert.ok(await view.findByText(watching))
    assert.strictEqual(view.queryByText(unassigned), null)
  })

  it('requires fresh enrollment and explicit disable permission', async () => {
    const view = await openEnrolledRow([], canEnroll)
    assert.ok(view.getByText(cannotUnassign))
    assert.strictEqual(view.queryByRole('button', unassign), null)
    const pending = deferred<IAPIAgentMergeEnrollment>()
    fetchEnrollment = () => pending.promise
    fetchCapabilities = async () => canDisable
    setFocus(false)
    setFocus(true)
    await view.findByText(permissions)
    assert.strictEqual(view.queryByRole('button', unassign), null)
    pending.resolve(enrollment)
    await view.findByRole('button', unassign)
    fetchCapabilities = async () => ({
      ...canDisable,
      viewerCanDisableAgentMerge: null,
    })
    setFocus(false)
    setFocus(true)
    assert.strictEqual(view.queryByRole('button', unassign), null)
    await view.findByText(cannotChangeOrUnassign)
    assert.strictEqual(view.queryByRole('button', unassign), null)
  })

  for (const result of [true, false]) {
    it(`ignores unassign result ${result} after switching accounts`, async () => {
      const view = await openEnrolledRow([], canDisable)
      const pending = deferred<boolean>()
      disableEnrollment = () => pending.promise
      fireEvent.click(view.getByRole('button', unassign))
      view.rerender(
        <AgentMergeRow {...rowProps} account={otherAccount} pullRequest={pr} />
      )
      await view.findByText(watching)
      pending.resolve(result)
      await new Promise(resolve => setTimeout(resolve, 0))
      fireEvent.click(view.getByRole('button', disclosure))
      assert.strictEqual(view.queryByRole('alert'), null)
      assert.ok(view.getByText(watching))
      assert.strictEqual(requests.length, 2)
      assert.deepStrictEqual(capabilityRequests, requests)
    })
  }

  it('applies a changed selection once, preserving unknown and unavailable saved actions', async () => {
    const view = await openEnrolledRow()
    assert.strictEqual(
      view.getByRole('link', { name: 'Manage on GitHub' }).getAttribute('href'),
      `${remote.htmlURL}/pull/42`
    )
    const button = view.getByRole('button', apply)
    assert.strictEqual(button.getAttribute('aria-disabled'), 'true')
    assert.ok(view.getByText(noChanges))

    fireEvent.click(
      view.getByRole('checkbox', { name: 'Fix failed Actions workflows' })
    )
    fireEvent.click(
      view.getByRole('checkbox', { name: 'Address review feedback' })
    )
    assert.strictEqual(button.getAttribute('aria-disabled'), null)
    assert.strictEqual(view.queryByText(noChanges), null)
    assert.ok(
      view.getByText(
        'Copilot can remotely fix failed Actions workflows, resolve merge conflicts, and take other actions.'
      ),
      'Editing leaves the saved subtitle'
    )

    const pending = deferred<IAPIAgentMergeEnrollment>()
    updateEnrollment = () => pending.promise
    fireEvent.click(button)
    fireEvent.click(button)
    const busy = view.getByRole('button', { name: 'Applying…' })
    assert.strictEqual(busy.getAttribute('aria-disabled'), 'true')
    assert.ok(view.getByRole('group').matches(':disabled'))
    const next = [
      'resolve_merge_conflicts',
      'future_action',
      'respond_to_reviewers',
    ]
    assert.deepStrictEqual(updates, [[remote, 42, next]])
    assert.ok(
      view.getByText(
        'Copilot can remotely fix failed Actions workflows, resolve merge conflicts, and take other actions.'
      ),
      'Applying leaves the saved subtitle'
    )

    fetchEnrollment = async () => ({ ...enrollment, allowed_actions: next })
    pending.resolve({ ...enrollment, allowed_actions: next })
    assert.ok(
      await view.findByText(
        'Copilot can remotely resolve merge conflicts, address review feedback, and take other actions.'
      )
    )
    await waitFor(() => assert.strictEqual(requests.length, 2))
    assert.ok(await view.findByText(noChanges))
    assert.strictEqual(updates.length, 1)
  })

  it('shows a saved unknown action read-only even when GitHub offers it', async () => {
    const view = await openEnrolledRow(['future_action'], {
      ...canEnroll,
      agentMerge: { availableActions: ['FUTURE_ACTION'] },
    })
    assert.ok(
      view
        .getByRole('checkbox', { name: 'future_action', checked: true })
        .matches(':disabled')
    )
    assert.ok(view.getByRole('link', { name: 'Manage on GitHub' }))
    assert.strictEqual(view.queryByRole('button', apply), null)
  })

  it('does not write a selection that returns to the saved actions', async () => {
    const view = await openEnrolledRow()
    const fix = { name: 'Fix failed Actions workflows' }
    fireEvent.click(view.getByRole('checkbox', fix))
    fireEvent.click(view.getByRole('checkbox', fix))
    const button = view.getByRole('button', apply)
    assert.strictEqual(button.getAttribute('aria-disabled'), 'true')
    assert.ok(view.getByText(noChanges))
    fireEvent.click(button)
    assert.strictEqual(updates.length, 0)
  })

  for (const [label, saved, kept] of [
    [
      'was not saved',
      ['future_action', 'resolve_merge_conflicts', 'fix_ci'],
      true,
    ],
    [
      'was saved',
      [
        'respond_to_reviewers',
        'fix_ci',
        'resolve_merge_conflicts',
        'future_action',
      ],
      false,
    ],
  ] as const) {
    it(`blocks replaying an unconfirmed apply until a fresh read shows it ${label}`, async () => {
      const view = await openEnrolledRow()
      const review = { name: 'Address review feedback' }
      fireEvent.click(view.getByRole('checkbox', review))
      const write = deferred<IAPIAgentMergeEnrollment>()
      updateEnrollment = () => write.promise
      fireEvent.click(view.getByRole('button', apply))
      const staleRead = deferred<IAPIAgentMergeEnrollment>()
      fetchEnrollment = () => staleRead.promise
      setFocus(false)
      setFocus(true)
      write.reject(new TypeError('offline'))
      assert.strictEqual(
        (await view.findByRole('alert')).textContent,
        "GitHub Desktop couldn't confirm whether your agent merge changes were saved."
      )
      // A read that started before the write failed can't confirm it.
      staleRead.resolve(enrollment)
      await new Promise(resolve => setTimeout(resolve, 0))
      assert.ok(view.getByRole('alert'))
      assert.ok(view.getByRole('checkbox', { ...review, checked: true }))
      assert.ok(view.queryByRole('button', apply) === null, 'Apply shown')
      fetchEnrollment = async () => ({ ...enrollment, allowed_actions: saved })
      fireEvent.click(view.getByRole('button', { name: 'Try again' }))
      await waitFor(() =>
        assert.ok(view.queryByRole('alert') === null, 'Alert still shown')
      )
      assert.ok(view.getByRole('checkbox', { ...review, checked: true }))
      assert.strictEqual(
        view.getByRole('button', apply).getAttribute('aria-disabled'),
        kept ? null : 'true'
      )
      assert.strictEqual(updates.length, 1)
      if (kept) {
        updateEnrollment = async () => ({
          ...enrollment,
          allowed_actions: saved,
        })
        fireEvent.click(view.getByRole('button', apply))
        assert.deepStrictEqual(updates[1]?.[2], [
          ...saved,
          'respond_to_reviewers',
        ])
      }
    })
  }

  it('keeps an uncertain draft read-only when saved actions changed', async () => {
    const view = await openEnrolledRow()
    const review = { name: 'Address review feedback', checked: true }
    fireEvent.click(
      view.getByRole('checkbox', { name: 'Address review feedback' })
    )
    updateEnrollment = async () => {
      throw new TypeError('offline')
    }
    fireEvent.click(view.getByRole('button', apply))
    await view.findByRole('alert')

    fetchEnrollment = async () => ({
      ...enrollment,
      allowed_actions: ['fix_ci', 'future_action', 'another_future_action'],
    })
    fireEvent.click(view.getByRole('button', { name: 'Try again' }))
    await view.findByText(/Copilot can remotely .*take other actions/)
    assert.match(
      view.getByRole('alert').textContent ?? '',
      /settings or permissions changed/
    )
    assert.ok(view.getByRole('checkbox', review).matches(':disabled'))
    assert.ok(
      view.getByRole('checkbox', {
        name: 'another_future_action',
        checked: true,
      })
    )
    assert.strictEqual(view.queryByRole('button', apply), null)
    assert.strictEqual(updates.length, 1)

    fireEvent.click(view.getByRole('button', disclosure))
    assert.ok(view.getByText('Unsaved changes'))
    assert.ok(view.getByRole('button', { name: 'Try again' }))
  })

  it('does not retry an uncertain enrollment based on a 404', async () => {
    const view = await openUnenrolledRow()
    const action = { name: 'Fix failed Actions workflows' }
    updateEnrollment = async () => {
      throw new TypeError('offline')
    }
    fireEvent.click(view.getByRole('button', watchAndFix))
    await view.findByRole('alert')
    fireEvent.click(view.getByRole('button', { name: 'Try again' }))
    await view.findByText(/couldn't verify the saved agent merge settings/)
    assert.ok(
      view
        .getByRole('checkbox', { ...action, checked: true })
        .matches(':disabled')
    )
    assert.strictEqual(view.queryByRole('button', watchAndFix), null)
    assert.strictEqual(updates.length, 1)
  })

  it('reports a rejected apply inline and keeps the selection for another attempt', async () => {
    const view = await openEnrolledRow()
    fireEvent.click(
      view.getByRole('checkbox', { name: 'Address review feedback' })
    )
    updateEnrollment = () =>
      Promise.reject(new APIError(new Response(null, { status: 403 }), null))
    fireEvent.click(view.getByRole('button', apply))
    assert.strictEqual(
      (await view.findByRole('alert')).textContent,
      "GitHub didn't allow you to change agent merge settings for this pull request."
    )
    assert.strictEqual(view.queryByRole('button', { name: 'Try again' }), null)
    assert.ok(
      view.getByText(
        'Copilot can remotely fix failed Actions workflows, resolve merge conflicts, and take other actions.'
      )
    )
    assert.ok(
      view.getByRole('checkbox', {
        name: 'Address review feedback',
        checked: true,
      })
    )
    assert.strictEqual(
      view.getByRole('button', apply).getAttribute('aria-disabled'),
      null
    )
  })

  for (const order of ['capabilities', 'enrollment'] as const) {
    it(`keeps a draft across an unchanged refresh with ${order} first, but not while pending`, async () => {
      const view = await openEnrolledRow()
      const review = { name: 'Address review feedback' }
      fireEvent.click(view.getByRole('checkbox', review))
      const saved = deferred<IAPIAgentMergeEnrollment>()
      const granted = deferred<IAPIAgentMergeCapabilities>()
      const allowed_actions = ['fix_ci', 'resolve_merge_conflicts']
      fetchEnrollment = () => saved.promise
      fetchCapabilities = () => granted.promise
      setFocus(false)
      setFocus(true)
      const pendingGroup = view.getByRole('group', checklist)
      assert.ok(pendingGroup.matches(':disabled'))
      assert.ok(view.getByRole('checkbox', { ...review, checked: true }))
      assert.strictEqual(view.queryByRole('button', apply), null)

      const first = () =>
        order === 'capabilities'
          ? granted.resolve(canEnroll)
          : saved.resolve({
              ...enrollment,
              allowed_actions: [...allowed_actions, 'future_action'],
            })
      const second = () =>
        order === 'capabilities'
          ? saved.resolve({
              ...enrollment,
              allowed_actions: [...allowed_actions, 'future_action'],
            })
          : granted.resolve(canEnroll)
      first()
      await new Promise(resolve => setImmediate(resolve))
      assert.ok(view.getByRole('group', checklist).matches(':disabled'))
      assert.ok(view.getByRole('checkbox', { ...review, checked: true }))
      assert.strictEqual(view.queryByRole('button', apply), null)

      second()
      await view.findByRole('group', { name: /^Actions(?! \(read-only\))/ })
      assert.ok(view.getByRole('checkbox', { ...review, checked: true }))
      updateEnrollment = async () => enrollment
      fetchEnrollment = async () => enrollment
      fetchCapabilities = async () => canEnroll
      fireEvent.click(view.getByRole('button', apply))
      assert.deepStrictEqual(updates, [
        [
          remote,
          42,
          [
            'fix_ci',
            'resolve_merge_conflicts',
            'future_action',
            'respond_to_reviewers',
          ],
        ],
      ])
    })
  }

  it('ignores a stale read when keeping a draft across refocus', async () => {
    const view = await openEnrolledRow()
    const review = { name: 'Address review feedback' }
    fireEvent.click(view.getByRole('checkbox', review))
    const stale = deferred<IAPIAgentMergeEnrollment>()
    fetchEnrollment = () => stale.promise
    setFocus(false)
    setFocus(true)
    setFocus(false)
    fetchEnrollment = async () => ({
      ...enrollment,
      allowed_actions: ['fix_ci', 'resolve_merge_conflicts', 'future_action'],
    })
    setFocus(true)
    await view.findByRole('group', { name: /^Actions(?! \(read-only\))/ })
    stale.resolve({ ...enrollment, allowed_actions: ['respond_to_reviewers'] })
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(view.getByRole('checkbox', { ...review, checked: true }))
    assert.ok(
      view.getByText(
        'Copilot can remotely fix failed Actions workflows, resolve merge conflicts, and take other actions.'
      )
    )
  })

  it('does not apply a draft while blurred until a refresh confirms it', async () => {
    const view = await openEnrolledRow()
    fireEvent.click(
      view.getByRole('checkbox', { name: 'Address review feedback' })
    )
    const button = view.getByRole('button', apply)
    setFocus(false)
    fireEvent.click(button)
    assert.strictEqual(updates.length, 0)
    setFocus(true)
    await view.findByRole('group', { name: /^Actions(?! \(read-only\))/ })
    updateEnrollment = async () => enrollment
    fireEvent.click(view.getByRole('button', apply))
    assert.strictEqual(updates.length, 1)
  })

  it('explains an empty saved list without treating it as a draft', async () => {
    const view = await openEnrolledRow([])
    const button = view.getByRole('button', apply)
    assert.strictEqual(button.getAttribute('aria-disabled'), 'true')
    assert.ok(view.getByText(selectionRequired))
    fireEvent.click(button)
    assert.strictEqual(updates.length, 0)
    fireEvent.click(view.getByRole('button', disclosure))
    assert.strictEqual(view.queryByText('Unsaved changes'), null)
  })

  it('announces when the last action is deselected without moving focus or writing', async () => {
    const view = await openEnrolledRow(['respond_to_reviewers'])
    const checkbox = view.getByRole('checkbox', { checked: true })
    checkbox.focus()
    fireEvent.click(checkbox)
    const message = view.getByText(selectionRequired)
    assert.strictEqual(
      message.closest('[aria-live="polite"]')?.textContent,
      selectionRequired
    )
    assert.ok(checkbox === document.activeElement, 'focus stays on the action')
    const button = view.getByRole('button', apply)
    assert.strictEqual(button.getAttribute('aria-disabled'), 'true')
    fireEvent.click(button)
    assert.strictEqual(updates.length, 0)

    fireEvent.click(checkbox)
    assert.ok(view.getByText(noChanges))
    assert.strictEqual(view.queryByText(selectionRequired), null)
  })

  for (const allowed_actions of [null, undefined, 'fix_ci']) {
    it(`fails closed for a malformed saved list ${JSON.stringify(
      allowed_actions
    )}`, async () => {
      // Simulates an unvalidated REST response.
      fetchEnrollment = async () =>
        JSON.parse(JSON.stringify({ ...enrollment, allowed_actions }))
      fetchCapabilities = async () => canEnroll
      const view = render(
        <AgentMergeRow
          {...rowProps}
          account={enabledAccount}
          pullRequest={pr}
        />
      )
      assert.ok(await view.findByText('Could not load agent merge status'))
      fireEvent.click(view.getByRole('button', disclosure))
      assert.strictEqual(view.queryByRole('button', apply), null)
      assert.strictEqual(view.queryAllByRole('checkbox').length, 0)
    })
  }

  for (const [label, saved, granted] of [
    ['duplicate saved actions', ['fix_ci', 'fix_ci'], canEnroll],
    ['an empty saved action', ['fix_ci', ''], canEnroll],
    ['enable is not allowed', ['fix_ci'], capabilities],
  ] as const) {
    it(`offers no Apply for ${label}`, async () => {
      const view = await openEnrolledRow(saved, granted)
      assert.ok(view.getByRole('group', checklist).matches(':disabled'))
      assert.strictEqual(view.queryByRole('button', apply), null)
      assert.strictEqual(updates.length, 0)
    })
  }

  it('keeps explicit permissions on blur but cannot unassign until refreshed', async () => {
    const interactive = (view: ReturnType<typeof render>) =>
      Array.from(
        view.container.querySelectorAll<HTMLElement>(
          'button, input, select, textarea, a[href]'
        )
      ).filter(element => !element.matches(':disabled'))
    const pending = deferred<IAPIAgentMergeCapabilities>()
    fetchEnrollment = async () => enrollment
    fetchCapabilities = () => pending.promise
    const view = render(
      <AgentMergeRow {...rowProps} account={enabledAccount} pullRequest={pr} />
    )
    fireEvent.click(view.getByRole('button', disclosure))
    assert.ok(await view.findByText(savedActions))
    assert.ok(view.getByText(permissionsLoading))
    assert.deepStrictEqual(interactive(view), [
      view.getByRole('button', disclosure),
    ])

    pending.resolve({
      ...capabilities,
      viewerCanDisableAgentMerge: true,
    })
    const granted = permissions
    assert.ok(await view.findByText(granted))
    const button = view.getByRole('button', unassign)
    assert.deepStrictEqual(interactive(view), [
      view.getByRole('button', disclosure),
      button,
    ])
    setFocus(false)
    assert.ok(view.getByText(granted))
    assert.strictEqual(view.queryByText(permissionsUnavailable), null)
    fireEvent.click(button)
    assert.strictEqual(disables.length, 0)

    fetchCapabilities = async () => {
      throw new Error('GraphQL access unavailable')
    }
    setFocus(true)
    assert.ok(await view.findByText(permissionsUnavailable))
    assert.ok(view.getByText('Something went wrong with Copilot agent merge.'))
    assert.deepStrictEqual(interactive(view), [
      view.getByRole('button', disclosure),
    ])
  })

  it('ignores a stale capability read after a reused row changes only PR', async () => {
    const stale = deferred<IAPIAgentMergeCapabilities>()
    fetchCapabilities = () => stale.promise
    const view = render(
      <AgentMergeRow {...rowProps} account={enabledAccount} pullRequest={pr} />
    )
    const nextPR = new PullRequest(
      pr.created,
      pr.title,
      43,
      pr.head,
      pr.base,
      pr.author,
      pr.draft,
      pr.body
    )
    fetchCapabilities = async () => capabilities
    view.rerender(
      <AgentMergeRow
        {...rowProps}
        account={enabledAccount}
        pullRequest={nextPR}
      />
    )
    assert.ok(await view.findByText(permissions))
    stale.resolve({ ...capabilities, viewerCanSeeAgentMerge: false })
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(view.getByText(permissions))
    assert.ok(view.getByRole('button', disclosure))
  })

  it('ignores a stale denial from a different account and reports null permissions as unknown', async () => {
    const pending = deferred<IAPIAgentMergeCapabilities>()
    fetchEnrollment = async () => enrollment
    fetchCapabilities = () => pending.promise
    const view = toolbar(pr, successfulChecks, { account: enabledAccount })
    fireEvent.click(view.getByRole('button', { name }))
    assert.ok(view.getByText(permissionsLoading))

    fetchCapabilities = async () => ({
      ...capabilities,
      viewerCanEnableAgentMerge: null,
      agentMerge: { availableActions: ['RESOLVE_MERGE_CONFLICTS'] },
    })
    view.update(pr, otherAccount)
    const summary = cannotChangeOrUnassign
    assert.ok(await view.findByText(summary))
    await view.findByText(watching)
    fireEvent.click(view.getByRole('button', disclosure))
    pending.resolve({ ...capabilities, viewerCanSeeAgentMerge: false })
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(view.getByText(summary))
    const group = within(view.getByRole('group', checklist))
    assert.ok(
      group
        .getByRole('checkbox', {
          name: 'Resolve merge conflicts',
          checked: false,
        })
        .matches(':disabled')
    )
    assert.ok(
      group
        .getByRole('checkbox', {
          name: 'Fix failed Actions workflows',
          checked: true,
        })
        .matches(':disabled')
    )
    assert.strictEqual(group.getAllByRole('checkbox').length, 2)
  })

  it('does not reveal a late enrollment after visibility was denied', async () => {
    const pending = deferred<IAPIAgentMergeEnrollment>()
    fetchEnrollment = () => pending.promise
    fetchCapabilities = async () => ({
      ...capabilities,
      viewerCanSeeAgentMerge: false,
    })
    const view = toolbar(pr, successfulChecks, { account: enabledAccount })
    fireEvent.click(view.getByRole('button', { name }))
    await new Promise(resolve => setImmediate(resolve))
    assert.strictEqual(view.queryByRole('button', disclosure), null)
    pending.resolve({ ...enrollment, allowed_actions: ['future_action'] })
    await new Promise(resolve => setImmediate(resolve))
    assert.strictEqual(view.queryByText(/future_action/), null)
    assert.strictEqual(view.queryByRole('button', disclosure), null)
    assert.ok(view.getByRole('button', { name: /checks have passed/ }))
  })

  it('resets visibility and discards pending reads when a reused row changes identity', async () => {
    const stale = deferred<IAPIAgentMergeCapabilities>()
    const staleEnrollment = deferred<IAPIAgentMergeEnrollment>()
    const denial = { ...capabilities, viewerCanSeeAgentMerge: false }
    fetchCapabilities = async () => denial
    const view = render(
      <AgentMergeRow {...rowProps} account={enabledAccount} pullRequest={pr} />
    )
    await waitFor(() =>
      assert.strictEqual(view.queryByRole('button', disclosure) === null, true)
    )
    fetchCapabilities = () => stale.promise
    fetchEnrollment = () => staleEnrollment.promise
    setFocus(false)
    setFocus(true)

    const nextPR = new PullRequest(
      pr.created,
      pr.title,
      43,
      pr.head,
      pr.base,
      pr.author,
      pr.draft,
      pr.body
    )
    const next = deferred<IAPIAgentMergeCapabilities>()
    fetchCapabilities = () => next.promise
    fetchEnrollment = async () => null
    view.rerender(
      <AgentMergeRow
        {...rowProps}
        account={otherAccount}
        pullRequest={nextPR}
      />
    )
    assert.deepStrictEqual(capabilityRequests, [
      [enabledAccount, 'owner', 'repo', 42],
      [enabledAccount, 'owner', 'repo', 42],
      [otherAccount, 'owner', 'repo', 43],
    ])
    assert.ok(await view.findByText(notFound))
    stale.resolve(denial)
    staleEnrollment.resolve(enrollment)
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(view.getByText(permissionsLoading))
    assert.ok(view.getByText(notFound))
    assert.strictEqual(view.queryByText(savedActions), null)
    next.resolve(capabilities)
    assert.ok(await view.findByText(permissions))
  })

  it('drops capability reads when Copilot is disabled while Checks is open', async () => {
    const pending = deferred<IAPIAgentMergeCapabilities>()
    fetchCapabilities = () => pending.promise
    const view = toolbar(pr, null, { account: enabledAccount })
    fireEvent.click(view.getByRole('button', { name }))
    assert.ok(await view.findByText(notFound))
    view.update(pr, disabledAccount)
    setFocus(false)
    setFocus(true)
    pending.resolve(capabilities)
    await new Promise(resolve => setImmediate(resolve))
    assert.deepStrictEqual(capabilityRequests, [
      [enabledAccount, 'owner', 'repo', 42],
    ])
    assert.strictEqual(view.queryByRole('button', disclosure), null)
  })

  it('defers background identity changes until the latest account regains focus', async () => {
    const view = toolbar(pr, null, { account: enabledAccount })
    fireEvent.click(view.getByRole('button', { name }))
    assert.ok(await view.findByText(notFound))
    setFocus(false)
    view.update(pr, otherAccount)
    setHidden(true)
    setHidden(false)
    assert.strictEqual(requests.length, 1)
    fetchEnrollment = async () => enrollment
    setFocus(true)
    view.update(pr, otherAccount)
    assert.ok(await view.findByText(watching))
    assert.deepStrictEqual(requests, [
      [enabledAccount, 'owner', 'repo', 42],
      [otherAccount, 'owner', 'repo', 42],
    ])
  })

  it('retains saved scope while refreshing, then clears it on a read failure', async () => {
    fetchEnrollment = async () => enrollment
    const view = toolbar(pr, successfulChecks, { account: enabledAccount })
    fireEvent.click(view.getByRole('button', { name }))
    assert.ok(await view.findByText(savedActions))
    fireEvent.click(view.getByRole('button', disclosure))
    assert.ok(view.getByRole('group', checklist))
    fetchEnrollment = async () => {
      throw new TypeError('network failed')
    }
    setFocus(false)
    setFocus(true)
    assert.ok(view.getByText(permissionsLoading))
    assert.ok(view.getByRole('group', checklist))
    assert.ok(view.getByText(savedActions))
    assert.ok(await view.findByText('Could not load agent merge status'))
    assert.strictEqual(view.queryByText(savedActions), null)
    assert.strictEqual(view.queryByRole('group', checklist), null)
    assert.ok(view.getByRole('button', { name: /checks have passed/ }))
    fetchEnrollment = async () => {
      throw new APIError(new Response(null, { status: 403 }), null)
    }
    fireEvent.click(view.getByRole('button', { name: 'Try again' }))
    assert.ok(
      await view.findByText(
        "GitHub didn't allow you to view agent merge settings for this pull request."
      )
    )
    assert.strictEqual(view.queryByRole('button', { name: 'Try again' }), null)
    fetchEnrollment = async () => enrollment
    setFocus(false)
    setFocus(true)
    assert.ok(view.getByText(permissionsLoading))
    assert.ok(await view.findByText(watching))
    assert.ok(view.getByText(savedActions))
    assert.ok(view.getByRole('group', checklist))
    assert.strictEqual(requests.length, 4)
  })

  it('does not read enrollment with an account for another endpoint', () => {
    const enterpriseAccount = new Account(
      'viewer',
      'https://ghe.example.com/api/v3',
      '',
      [],
      '',
      1,
      '',
      undefined,
      undefined,
      true
    )
    const view = toolbar(pr, successfulChecks, { account: enterpriseAccount })
    fireEvent.click(view.getByRole('button', { name }))
    const dialog = within(view.getByRole('dialog'))
    assert.strictEqual(requests.length, 0)
    assert.strictEqual(capabilityRequests.length, 0)
    assert.strictEqual(dialog.queryByRole('button', disclosure), null)
    assert.ok(dialog.getByRole('button', { name: /checks have passed/ }))
  })

  it('anchors externally opened checks to the standalone button', async () => {
    const view = toolbar(pr, successfulChecks, {
      initiallyOpen: true,
      account: enabledAccount,
    })
    assert.ok(!view.queryByRole('button', { name: badgeName }))
    const button = view.getByRole('button', { name })
    assert.strictEqual(button.getAttribute('aria-expanded'), 'true')
    const dialog = within(view.getByRole('dialog'))
    assert.strictEqual(dialog.queryByText('#42 Update docs'), null)
    assert.strictEqual(requests.length, 0)
    assert.strictEqual(capabilityRequests.length, 0)
    assert.ok(
      button
        .closest('.toolbar-dropdown')
        ?.querySelector('.foldout')
        ?.contains(view.getByRole('dialog'))
    )
    assert.ok(dialog.getByText('CI'))
  })

  it('initially focuses the Checks summary', async () => {
    const view = toolbar(pr, successfulChecks, {
      account: enabledAccount,
    })
    const button = view.getByRole('button', { name })
    button.focus()
    fireEvent.click(button)
    const summary = view.getByRole('button', { name: /checks have passed/ })
    await waitFor(() =>
      assert.strictEqual(document.activeElement === summary, true)
    )
    fireEvent.keyDown(summary, { key: 'Escape' })
    await waitFor(() => {
      assert.strictEqual(view.queryByRole('dialog') === null, true)
      assert.strictEqual(document.activeElement === button, true)
    })
  })

  const prNumbered = (prNumber: number) =>
    new PullRequest(
      pr.created,
      pr.title,
      prNumber,
      pr.head,
      pr.base,
      pr.author,
      pr.draft,
      pr.body
    )

  it('keeps Re-run and collapsed successful checks inside the summary', () => {
    const view = toolbar(prNumbered(50), successfulChecks)
    fireEvent.click(
      view.getByRole('button', {
        name: 'Show checks for pull request #50 Update docs',
      })
    )
    const dialog = within(view.getByRole('dialog'))
    const summary = dialog.getByRole('button', { name: /checks have passed/ })
    assert.strictEqual(summary.getAttribute('aria-expanded'), 'false')
    assert.strictEqual(dialog.queryByRole('button', { name: /Re-run/ }), null)
    fireEvent.click(summary)
    assert.strictEqual(summary.getAttribute('aria-expanded'), 'true')
    assert.ok(dialog.getByRole('button', { name: 'Re-run Checks' }))
    const group = dialog.getByRole('button', { name: '1 successful check' })
    assert.strictEqual(group.getAttribute('aria-expanded'), 'false')
    assert.strictEqual(dialog.queryByText('CI'), null)
    fireEvent.click(group)
    assert.strictEqual(group.getAttribute('aria-expanded'), 'true')
    assert.ok(dialog.getByText('CI'))
  })

  it('opens failed checks first and remembers group choices', () => {
    const checks = {
      ...successfulChecks,
      conclusion: APICheckConclusion.Failure,
      checks: [
        ...successfulChecks.checks,
        {
          ...successfulChecks.checks[0],
          id: 2,
          name: 'Lint',
          conclusion: APICheckConclusion.Failure,
        },
      ],
    }
    const name51 = 'Show checks for pull request #51 Update docs'
    let view = toolbar(prNumbered(51), checks)
    fireEvent.click(view.getByRole('button', { name: name51 }))
    const groups = view
      .getAllByRole('button', { name: /^1 (failed|successful) check$/ })
      .map(b => [b.textContent, b.getAttribute('aria-expanded')])
    assert.deepStrictEqual(groups, [
      ['1 failed check', 'true'],
      ['1 successful check', 'false'],
    ])
    assert.ok(view.getByText('Lint'))
    assert.strictEqual(view.queryByText('CI'), null)
    fireEvent.click(view.getByRole('button', { name: '1 successful check' }))
    view.unmount()

    view = toolbar(prNumbered(51), checks)
    fireEvent.click(view.getByRole('button', { name: name51 }))
    assert.ok(view.getByText('CI'))
  })

  it('announces when a new failure opens the summary', () => {
    const unit = (checkRuns: ReadonlyArray<IRefCheck>) => (
      <CIChecksUnit memoryKey="announce" checkRuns={checkRuns} summary={<></>}>
        list
      </CIChecksUnit>
    )
    const passing = { ...successfulChecks.checks[0] }
    const view = render(unit([passing]))
    assert.strictEqual(view.queryByText('list'), null)
    view.rerender(
      unit([
        passing,
        { ...passing, id: 2, conclusion: APICheckConclusion.Failure },
      ])
    )
    assert.ok(view.getByText('list'))
    assert.ok(view.getByText('Checks expanded to show failed checks.'))
  })

  it('opens on failures and keeps a choice for the PR until a new failure', () => {
    const failed = (ids: ReadonlyArray<number>) => ({
      ...successfulChecks,
      conclusion: APICheckConclusion.Failure,
      checks: ids.map(id => ({
        ...successfulChecks.checks[0],
        id,
        name: `Check ${id}`,
        conclusion: APICheckConclusion.Failure,
      })),
    })
    const pr43 = new PullRequest(
      pr.created,
      pr.title,
      43,
      pr.head,
      pr.base,
      pr.author,
      pr.draft,
      pr.body
    )
    const name43 = 'Show checks for pull request #43 Update docs'
    const summary = (view: ReturnType<typeof toolbar>) =>
      view.getByRole('button', { name: /not successful|have failed/ })

    let view = toolbar(pr43, failed([1]))
    fireEvent.click(view.getByRole('button', { name: name43 }))
    assert.strictEqual(summary(view).getAttribute('aria-expanded'), 'true')
    fireEvent.click(summary(view))
    view.unmount()

    view = toolbar(pr43, failed([1]))
    fireEvent.click(view.getByRole('button', { name: name43 }))
    assert.strictEqual(summary(view).getAttribute('aria-expanded'), 'false')
    view.unmount()

    view = toolbar(pr43, failed([1, 2]))
    fireEvent.click(view.getByRole('button', { name: name43 }))
    assert.strictEqual(summary(view).getAttribute('aria-expanded'), 'true')
  })

  it('keeps the number, title and check status in one focusable PR button', () => {
    const view = toolbar(pr, successfulChecks)
    const button = view.getByRole('button', { name })
    assert.ok(!view.queryByRole('button', { name: badgeName }))
    assert.ok(button.textContent?.includes('#42 Update docs'))
    const check = button.querySelector('[aria-label="Checks: Successful"]')
    assert.ok(check)
    assert.strictEqual(check.hasAttribute('tabindex'), false)
    button.focus()
    assert.strictEqual(document.activeElement, button)
  })

  it('does not show a button for a PR on another branch', () => {
    const view = toolbar(null, successfulChecks)
    assert.strictEqual(view.queryByRole('button', { name }), null)
    assert.strictEqual(view.queryByRole('button', { name: badgeName }), null)
  })

  it('keeps only the branch badge outside development and preview builds', t => {
    const env = process.env
    t.after(() => {
      process.env = env
    })
    process.env = { ...env, GITHUB_DESKTOP_PREVIEW_FEATURES: '0' }
    Object.assign(globalThis, { __DEV__: false })
    const view = toolbar(pr, successfulChecks, {
      account: enabledAccount,
    })
    assert.strictEqual(view.queryByRole('button', { name }), null)
    const badge = view.getByRole('button', { name: badgeName })
    fireEvent.click(badge)
    assert.ok(view.getByRole('dialog').querySelector('.popover-tip'))
    const dialog = within(view.getByRole('dialog'))
    assert.strictEqual(dialog.queryByText('#42 Update docs'), null)
    assert.strictEqual(requests.length, 0)
    assert.strictEqual(capabilityRequests.length, 0)
    assert.strictEqual(
      dialog.queryByRole('link', { name: 'View on GitHub' }),
      null
    )
    assert.ok(dialog.getByText('CI'))
    fireEvent.click(badge)
    assert.strictEqual(view.queryByRole('dialog'), null)
  })

  // Module mocks are restored after each test, so capture the mock up front.
  let electron: typeof import('electron')
  before(async () => {
    electron = await import('electron')
  })

  async function renderAgentMergeDialog(
    t: { after: (fn: () => void) => void },
    onDismissed: () => void,
    behind?: JSX.Element
  ) {
    const { ipcRenderer } = electron
    const { showModal, close } = HTMLDialogElement.prototype
    Object.assign(ipcRenderer, { send: () => {} })
    Object.assign(HTMLDialogElement.prototype, {
      showModal(this: HTMLDialogElement) {
        this.open = true
      },
      close(this: HTMLDialogElement) {
        this.open = false
      },
    })
    t.after(() => {
      Reflect.deleteProperty(ipcRenderer, 'send')
      Object.assign(HTMLDialogElement.prototype, { showModal, close })
    })
    fetchCapabilities = async () => ({
      ...capabilities,
      viewerCanEnableAgentMerge: true,
    })
    return render(
      <DialogStackContext.Provider value={{ isTopMost: true }}>
        {behind}
        <AgentMergeDialog
          dispatcher={rowProps.dispatcher}
          repository={rowProps.localRepository}
          account={enabledAccount}
          pullRequest={pr}
          onDismissed={onDismissed}
        />
      </DialogStackContext.Provider>
    )
  }

  it('enrolls from the Agent merge dialog and asks before closing over a draft', async t => {
    updateEnrollment = async () => enrollment
    let dismissed = 0
    const view = await renderAgentMergeDialog(t, () => dismissed++)
    await view.findByRole('checkbox', {
      name: 'Fix failed Actions workflows',
      checked: true,
    })
    assert.ok(view.getByText(canWatch))
    assert.ok(view.getByRole('dialog', { name: 'Agent merge for #42' }))
    assert.strictEqual(
      view.getByRole('button', watchAndFix).getAttribute('aria-disabled'),
      null
    )

    fireEvent.click(
      view.getByRole('checkbox', { name: 'Address review feedback' })
    )
    const close = () =>
      fireEvent.click(view.getByText('Close', { selector: '[type=submit]' }))
    close()
    await view.findByText('Discard unsaved agent merge changes?')
    assert.strictEqual(dismissed, 0)
    fireEvent.click(view.getByRole('button', { name: 'Keep editing' }))
    assert.strictEqual(dismissed, 0)

    fetchEnrollment = async () => enrollment
    fireEvent.click(view.getByRole('button', watchAndFix))
    await view.findByText(watching)
    assert.deepStrictEqual(updates, [
      [remote, 42, ['fix_ci', 'respond_to_reviewers']],
    ])
    await view.findByRole('button', { name: 'Apply' })
    close()
    assert.strictEqual(dismissed, 1)
  })

  it('discards a dialog draft only after confirmation', async t => {
    let dismissed = 0
    const view = await renderAgentMergeDialog(t, () => dismissed++)
    fireEvent.click(
      await view.findByRole('checkbox', {
        name: 'Fix failed Actions workflows',
      })
    )
    // The header close button ignores clicks while the dialog appears.
    const discard = await waitFor(() => {
      fireEvent.click(view.getByLabelText('Close', { selector: '.close' }))
      return view.getByRole('button', { name: 'Discard' })
    })
    assert.strictEqual(dismissed, 0)
    fireEvent.click(discard)
    await waitFor(() => assert.strictEqual(dismissed, 1))
    assert.deepStrictEqual(updates, [])
  })

  it('keeps editing in the dialog when an Agent merge row is behind it', async t => {
    const view = await renderAgentMergeDialog(
      t,
      () => {},
      <AgentMergeRow
        {...rowProps}
        account={enabledAccount}
        pullRequest={pr}
        isBehindDialog={true}
        inDialog={true}
      />
    )
    const dialog = within(view.getByRole('dialog'))
    const fix = { name: 'Fix failed Actions workflows' }
    fireEvent.click(await dialog.findByRole('checkbox', fix))
    fireEvent.click(dialog.getByText('Close', { selector: '[type=submit]' }))
    fireEvent.click(await dialog.findByRole('button', { name: 'Keep editing' }))
    await waitFor(() =>
      assert.strictEqual(
        document.activeElement,
        dialog.getByRole('checkbox', fix)
      )
    )
  })

  it('keeps element IDs unique when Checks and the dialog both show a row', async t => {
    const checksRow = React.createRef<AgentMergeRow>()
    const view = await renderAgentMergeDialog(
      t,
      () => {},
      <AgentMergeRow
        {...rowProps}
        ref={checksRow}
        account={enabledAccount}
        pullRequest={pr}
        isBehindDialog={true}
      />
    )
    const fix = { name: 'Fix failed Actions workflows' }
    await waitFor(() =>
      assert.strictEqual(view.queryByText(loading) === null, true)
    )
    for (const details of view.getAllByRole('button', disclosure)) {
      if (details.getAttribute('aria-expanded') !== 'true') {
        fireEvent.click(details)
      }
    }
    for (const checkbox of await view.findAllByRole('checkbox', fix)) {
      fireEvent.click(checkbox)
    }
    act(() => {
      checksRow.current?.requestDismiss()
    })
    fireEvent.click(view.getByText('Close', { selector: '[type=submit]' }))
    await waitFor(() =>
      assert.strictEqual(view.getAllByRole('alertdialog').length, 2)
    )

    const rows = document.querySelectorAll('.ci-check-run-agent-merge')
    assert.strictEqual(rows.length, 2)
    const ids = [...document.querySelectorAll('[id]')].map(({ id }) => id)
    assert.strictEqual(new Set(ids).size, ids.length)
    const references = ['aria-controls', 'aria-labelledby', 'aria-describedby']
    for (const row of rows) {
      const referenced = [...row.querySelectorAll('*')].flatMap(element =>
        references.flatMap(name =>
          (element.getAttribute(name) ?? '').split(' ').filter(id => id)
        )
      )
      // At least the settings disclosure and the discard prompt.
      assert.ok(referenced.length >= 2)
      for (const id of referenced) {
        assert.ok(row.querySelector(`[id="${id}"]`), `${id} is in its row`)
      }
    }
  })

  it('explains in the dialog when Agent merge is hidden', async t => {
    const view = await renderAgentMergeDialog(t, () => {})
    fetchCapabilities = async () => ({
      ...capabilities,
      viewerCanSeeAgentMerge: false,
    })
    setFocus(false)
    setFocus(true)
    assert.ok(
      await view.findByText(
        'Agent merge is not available for this pull request.'
      )
    )
  })
})

describe('ToolbarDropdown focus trap', () => {
  it('does not throw when dropdownContentRenderer returns null while open', () => {
    const view = render(
      <ToolbarDropdown
        dropdownState="open"
        onDropdownStateChanged={() => {}}
        dropdownContentRenderer={() => null}
      />
    )
    assert.strictEqual(view.container.querySelector('#foldout-container'), null)
  })

  it('does not throw when dropdown content has no tabbable elements', async () => {
    let closedSource: string | null = null
    const view = render(
      <ToolbarDropdown
        dropdownState="open"
        onDropdownStateChanged={(state, source) => {
          if (state === 'closed') {
            closedSource = source
          }
        }}
        dropdownContentRenderer={() => <div>No focusable content</div>}
      />
    )
    const foldout = view.container.querySelector('.foldout')
    assert.ok(foldout instanceof HTMLElement)
    await waitFor(() => {
      assert.strictEqual(document.activeElement === foldout, true)
    })

    fireEvent.keyDown(foldout, { key: 'Escape' })
    assert.strictEqual(closedSource, 'keyboard')
  })

  it('still focuses tabbable dropdown content when present', async () => {
    const view = render(
      <ToolbarDropdown
        dropdownState="open"
        onDropdownStateChanged={() => {}}
        dropdownContentRenderer={() => <button>Action</button>}
      />
    )
    const button = view.container.querySelector('.foldout button')
    assert.ok(button instanceof HTMLButtonElement)
    await waitFor(() => {
      assert.strictEqual(document.activeElement === button, true)
    })
  })

  it('does not throw when BranchDropdown is open while assisted commit locks the repository', () => {
    const repository = new Repository('/tmp/test-repo', 1, null, false)
    const repositoryState = createMinimalRepositoryState({
      kind: 'preparing',
      runId: 'run-1',
      cancelRequested: false,
    })

    const view = render(
      <BranchDropdown
        dispatcher={{} as Dispatcher}
        repository={repository}
        repositoryState={repositoryState}
        branchDropdownWidth={{ value: 250, min: 150, max: 400 }}
        isOpen={true}
        onDropDownStateChanged={() => {}}
        selectedTab={BranchesTab.Branches}
        pullRequests={[]}
        currentPullRequest={null}
        isLoadingPullRequests={false}
        shouldNudge={false}
        showCIStatusPopover={false}
        account={null}
        emoji={new Map()}
        enableFocusTrap={true}
        underlineLinks={false}
      />
    )

    assert.strictEqual(view.container.querySelector('#foldout-container'), null)
  })

  it('does not throw when WorktreeDropdown is open while disabled', () => {
    const repository = new Repository('/tmp/test-repo', 1, null, false)

    const view = render(
      <WorktreeDropdown
        dispatcher={{} as Dispatcher}
        repository={repository}
        worktrees={[]}
        isOpen={true}
        onDropDownStateChanged={() => {}}
        enableFocusTrap={true}
        worktreeDropdownWidth={{ value: 250, min: 150, max: 400 }}
        disabled={true}
      />
    )

    assert.strictEqual(view.container.querySelector('#foldout-container'), null)
  })
})
