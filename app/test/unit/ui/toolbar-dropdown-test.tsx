import assert from 'node:assert'
import { describe, it } from 'node:test'
import * as React from 'react'
import { ToolbarDropdown } from '../../../src/ui/toolbar/dropdown'
import { BranchDropdown } from '../../../src/ui/toolbar/branch-dropdown'
import { WorktreeDropdown } from '../../../src/ui/toolbar/worktree-dropdown'
import { Repository } from '../../../src/models/repository'
import { TipState } from '../../../src/models/tip'
import { Branch, BranchType } from '../../../src/models/branch'
import { BranchesTab } from '../../../src/models/branches-tab'
import { IRepositoryState } from '../../../src/lib/app-state'
import { Dispatcher } from '../../../src/ui/dispatcher'
import { fireEvent, render, waitFor } from '../../helpers/ui/render'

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
      pullRequestLoadFailed: false,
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
        pullRequestLoadFailed={false}
        shouldNudge={false}
        showCIStatusPopover={false}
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
