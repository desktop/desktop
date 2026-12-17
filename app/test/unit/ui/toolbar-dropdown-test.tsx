import assert from 'node:assert'
import { afterEach, beforeEach, describe, it } from 'node:test'
import * as React from 'react'
import { ToolbarDropdown } from '../../../src/ui/toolbar/dropdown'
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
import { IRepositoryState } from '../../../src/lib/app-state'
import { Dispatcher } from '../../../src/ui/dispatcher'
import { fireEvent, render, waitFor, within } from '../../helpers/ui/render'
import { APICheckConclusion, APICheckStatus } from '../../../src/lib/api'
import { ICombinedRefCheck } from '../../../src/lib/ci-checks/ci-checks'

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
    { initiallyOpen = false, isCopilotDesktopEnabled = false } = {}
  ) {
    const repository = new Repository('/tmp/test-repo', 1, remote, false)
    const repositoryState = createMinimalRepositoryState({ kind: 'idle' })
    function Toolbar() {
      const [open, setOpen] = React.useState(initiallyOpen)
      return (
        <BranchDropdown
          dispatcher={createMockDispatcher({
            closeFoldout: async () => {},
            tryGetCommitStatus: () => checks,
            subscribeToCommitStatus: () => new Disposable(),
            setShowCIStatusPopover: setOpen,
          })}
          repository={repository}
          repositoryState={repositoryState}
          branchDropdownWidth={{ value: 250, min: 150, max: 400 }}
          isOpen={false}
          onDropDownStateChanged={() => {}}
          selectedTab={BranchesTab.Branches}
          pullRequests={[pr]}
          currentPullRequest={currentPullRequest}
          isLoadingPullRequests={false}
          shouldNudge={false}
          showCIStatusPopover={open}
          isCopilotDesktopEnabled={isCopilotDesktopEnabled}
          emoji={new Map()}
          enableFocusTrap={true}
          underlineLinks={false}
        />
      )
    }
    return render(<Toolbar />)
  }

  const name = 'Show checks for pull request #42 Update docs'
  const badgeName = '#42 Checks: Successful'
  const copilotMessage = 'Copilot can watch this pull request'
  const disclosure = { name: 'About agent merge' }

  const development = __DEV__
  beforeEach(() => {
    Object.assign(globalThis, { __DEV__: true })
  })
  afterEach(() => {
    Object.assign(globalThis, { __DEV__: development })
  })

  it('opens and closes Checks for the current pull request', () => {
    const view = toolbar(pr)
    const button = view.getByRole('button', { name })
    fireEvent.click(button)
    const dialog = within(view.getByRole('dialog', { name: '#42 Update docs' }))
    assert.ok(dialog.getByText('main'))
    assert.ok(dialog.getByText('feature'))
    assert.strictEqual(
      dialog.getByText('←').getAttribute('aria-hidden'),
      'true'
    )
    assert.ok(dialog.getByText('from'))
    assert.strictEqual(
      dialog.getByRole('link', { name: 'View on GitHub' }).getAttribute('href'),
      'https://github.com/owner/repo/pull/42'
    )
    assert.ok(dialog.getByText('Checks Summary'))
    assert.strictEqual(dialog.queryByText(copilotMessage), null)
    assert.strictEqual(dialog.queryByRole('button', disclosure), null)
    assert.ok(dialog.getByText('Checks will appear here when available'))
    fireEvent.click(button)
    assert.strictEqual(view.queryByText('Checks Summary'), null)
  })

  it('expands and collapses the Copilot explanation without changing checks', () => {
    const view = toolbar(pr, successfulChecks, {
      isCopilotDesktopEnabled: true,
    })
    fireEvent.click(view.getByRole('button', { name }))
    const dialog = within(view.getByRole('dialog'))
    assert.ok(dialog.getByText(copilotMessage))
    const toggle = dialog.getByRole('button', disclosure)
    const explanation = /Copilot can help fix failing checks/
    assert.strictEqual(toggle.getAttribute('aria-expanded'), 'false')
    assert.strictEqual(dialog.queryByText(explanation), null)

    fireEvent.click(toggle)
    assert.strictEqual(toggle.getAttribute('aria-expanded'), 'true')
    assert.strictEqual(
      toggle.getAttribute('aria-controls'),
      dialog.getByText(explanation).id
    )
    assert.ok(dialog.getByText('CI'))

    fireEvent.click(toggle)
    assert.strictEqual(toggle.getAttribute('aria-expanded'), 'false')
    assert.strictEqual(dialog.queryByText(explanation), null)
    assert.ok(dialog.getByText('CI'))
  })

  it('starts collapsed when reopening a PR with no checks', () => {
    const view = toolbar(pr, null, { isCopilotDesktopEnabled: true })
    const button = view.getByRole('button', { name })
    fireEvent.click(button)
    fireEvent.click(view.getByRole('button', disclosure))
    assert.ok(view.getByRole('button', { ...disclosure, expanded: true }))

    fireEvent.click(button)
    fireEvent.click(button)
    assert.ok(view.getByRole('button', { ...disclosure, expanded: false }))
    assert.ok(view.getByText('Checks will appear here when available'))
  })

  it('distinguishes fork refs and links to the base repository PR', () => {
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
    const view = toolbar(forkPR)
    fireEvent.click(view.getByRole('button', { name }))
    const dialog = within(view.getByRole('dialog', { name: '#42 Update docs' }))
    assert.ok(dialog.getByText('owner:main'))
    assert.ok(dialog.getByText('contributor:main'))
    assert.strictEqual(
      dialog.getByRole('link', { name: 'View on GitHub' }).getAttribute('href'),
      'https://github.com/owner/repo/pull/42'
    )
  })

  it('anchors externally opened checks to the standalone button', async () => {
    const view = toolbar(pr, successfulChecks, {
      initiallyOpen: true,
      isCopilotDesktopEnabled: true,
    })
    assert.ok(!view.queryByRole('button', { name: badgeName }))
    const button = view.getByRole('button', { name })
    assert.strictEqual(button.getAttribute('aria-expanded'), 'true')
    const dialog = within(view.getByRole('dialog'))
    assert.strictEqual(dialog.queryByText('#42 Update docs'), null)
    assert.strictEqual(dialog.queryByText(copilotMessage), null)
    await waitFor(() =>
      assert.ok(view.getByRole('dialog').style.getPropertyValue('left'))
    )
    assert.ok(dialog.getByText('CI'))
  })

  it('initially focuses the Checks action rather than the GitHub link', async () => {
    const view = toolbar(pr, successfulChecks, {
      isCopilotDesktopEnabled: true,
    })
    const button = view.getByRole('button', { name })
    button.focus()
    fireEvent.click(button)
    const rerun = view.getByRole('button', { name: 'Re-run Checks' })
    await waitFor(() => assert.ok(document.activeElement === rerun))
    fireEvent.keyDown(rerun, { key: 'Escape' })
    await waitFor(() => {
      assert.ok(view.queryByRole('dialog') === null)
      assert.ok(document.activeElement === button)
    })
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
      isCopilotDesktopEnabled: true,
    })
    assert.strictEqual(view.queryByRole('button', { name }), null)
    const badge = view.getByRole('button', { name: badgeName })
    fireEvent.click(badge)
    const dialog = within(view.getByRole('dialog'))
    assert.strictEqual(dialog.queryByText('#42 Update docs'), null)
    assert.strictEqual(dialog.queryByText(copilotMessage), null)
    assert.strictEqual(
      dialog.queryByRole('link', { name: 'View on GitHub' }),
      null
    )
    assert.ok(dialog.getByText('CI'))
    fireEvent.click(badge)
    assert.strictEqual(view.queryByRole('dialog'), null)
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
      assert.ok(document.activeElement === foldout)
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
      assert.ok(document.activeElement === button)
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
        isCopilotDesktopEnabled={false}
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
