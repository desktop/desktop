import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it, mock } from 'node:test'
import * as React from 'react'
import { fireEvent, render, screen, waitFor } from '../../helpers/ui/render'
import { RepositoriesList } from '../../../src/ui/repositories-list/repositories-list'
import { Repository } from '../../../src/models/repository'
import { CloningRepository } from '../../../src/models/cloning-repository'
import { Account } from '../../../src/models/account'
import { gitHubRepoFixture } from '../../helpers/github-repo-builder'
import { createMockDispatcher } from '../../helpers/mock-dispatcher'

class ListResizeObserver implements ResizeObserver {
  public constructor(private readonly callback: ResizeObserverCallback) {}

  public observe(target: Element) {
    Object.defineProperties(target, {
      offsetWidth: { configurable: true, value: 500 },
      offsetHeight: { configurable: true, value: 700 },
    })
    this.callback(
      [
        {
          target,
          contentRect: new DOMRect(0, 0, 500, 700),
          borderBoxSize: [],
          contentBoxSize: [],
          devicePixelContentBoxSize: [],
        },
      ],
      this
    )
  }

  public unobserve() {}

  public disconnect() {}
}

function makeRepo(id: number, name: string, endpoint: string | null = null) {
  return new Repository(
    `/repos/${name}`,
    id,
    endpoint === null
      ? null
      : gitHubRepoFixture({ owner: 'acme', name, endpoint }),
    false
  )
}

function makeProps(
  repositories: ReadonlyArray<Repository | CloningRepository>,
  overrides: Partial<React.ComponentProps<typeof RepositoriesList>> = {}
): React.ComponentProps<typeof RepositoriesList> {
  return {
    repositories,
    accounts: [],
    selectedRepository: null,
    recentRepositories: [],
    localRepositoryStateLookup: new Map(),
    onSelectionChanged: () => {},
    askForConfirmationOnRemoveRepository: false,
    onRemoveRepository: () => {},
    onShowRepository: () => {},
    onViewOnGitHub: () => {},
    onOpenInShell: () => {},
    onOpenInExternalEditor: () => {},
    onFilterTextChanged: () => {},
    filterText: '',
    onChangeRepositoryAccount: () => {},
    onShowRepositorySettings: () => {},
    dispatcher: createMockDispatcher({}),
    ...overrides,
  }
}

describe('RepositoriesList multi-select mode', () => {
  const originalResizeObserver = window.ResizeObserver

  beforeEach(() => {
    window.ResizeObserver = ListResizeObserver
  })

  afterEach(() => {
    window.ResizeObserver = originalResizeObserver
  })

  it('keeps the normal list unchanged by default with no checkboxes', async () => {
    const repos = [makeRepo(1, 'alpha'), makeRepo(2, 'beta')]
    render(<RepositoriesList {...makeProps(repos)} />)

    await waitFor(() => assert.ok(screen.getByText('alpha')))
    assert.equal(screen.queryAllByRole('checkbox', { hidden: true }).length, 0)
    assert.equal(screen.queryByText('Select All'), null)
    assert.equal(screen.queryByText('Fetch Selected'), null)
  })

  it('toggles selection, disables actions on empty selection, and clears selection on exit', async () => {
    const repos = [
      makeRepo(1, 'alpha'),
      makeRepo(2, 'beta'),
      new CloningRepository(
        '/repos/cloning',
        'https://example.com/cloning.git'
      ),
    ]
    const onSelectionChanged = mock.fn()
    render(<RepositoriesList {...makeProps(repos, { onSelectionChanged })} />)

    await waitFor(() => assert.ok(screen.getByText('alpha')))

    // Enter multi-select mode
    const toggleButton = screen.getByRole('button', {
      name: /select multiple repositories/i,
    })
    fireEvent.click(toggleButton)

    await waitFor(() => assert.ok(screen.getByText('0 selected')))
    // Only the 2 real repositories get checkboxes (CloningRepository is excluded)
    const checkboxes = screen.getAllByRole('checkbox', {
      hidden: true,
    }) as HTMLInputElement[]
    assert.equal(checkboxes.length, 2)
    assert.equal(checkboxes[0].checked, false)
    assert.equal(checkboxes[1].checked, false)
    assert.ok(
      screen.getByRole('checkbox', { hidden: true, name: 'Select alpha' })
    )
    assert.ok(
      screen.getByRole('checkbox', { hidden: true, name: 'Select beta' })
    )

    const fetchButton = screen.getByRole('button', {
      name: 'Fetch Selected',
    }) as HTMLButtonElement
    const pullButton = screen.getByRole('button', {
      name: 'Pull Selected',
    }) as HTMLButtonElement
    const deselectAllButton = screen.getByRole('button', {
      name: 'Deselect All',
    }) as HTMLButtonElement

    assert.equal(fetchButton.getAttribute('aria-disabled'), 'true')
    assert.equal(pullButton.getAttribute('aria-disabled'), 'true')
    assert.equal(deselectAllButton.getAttribute('aria-disabled'), 'true')

    // Select first repository via checkbox and verify it is exposed to screen readers
    assert.equal(checkboxes[0].closest('[aria-hidden="true"]'), null)
    fireEvent.click(checkboxes[0])
    await waitFor(() => {
      assert.ok(screen.getByText('1 selected'))
      assert.equal(checkboxes[0].checked, true)
      assert.equal(fetchButton.getAttribute('aria-disabled'), null)
      assert.equal(pullButton.getAttribute('aria-disabled'), null)
      assert.equal(deselectAllButton.getAttribute('aria-disabled'), null)
    })
    assert.equal(onSelectionChanged.mock.callCount(), 0)

    // Deselect via checkbox
    fireEvent.click(checkboxes[0])
    await waitFor(() => {
      assert.ok(screen.getByText('0 selected'))
      assert.equal(checkboxes[0].checked, false)
      assert.equal(fetchButton.getAttribute('aria-disabled'), 'true')
    })

    // Re-select and exit multi-select mode -> selection is cleared
    fireEvent.click(checkboxes[1])
    await waitFor(() => assert.ok(screen.getByText('1 selected')))

    const exitButton = screen.getByRole('button', {
      name: /exit multi-select mode/i,
    })
    fireEvent.click(exitButton)
    await waitFor(() =>
      assert.equal(
        screen.queryAllByRole('checkbox', { hidden: true }).length,
        0
      )
    )

    // Re-enter multi-select mode -> selection was cleared
    fireEvent.click(
      screen.getByRole('button', { name: /select multiple repositories/i })
    )
    await waitFor(() => assert.ok(screen.getByText('0 selected')))
  })

  it('Select All respects filterText, persists selection across filter changes, and Deselect All clears it', async () => {
    const repos = [
      makeRepo(1, 'alpha-one'),
      makeRepo(2, 'alpha-two'),
      makeRepo(3, 'beta-one'),
    ]
    const initialProps = makeProps(repos, { filterText: 'alpha' })
    const view = render(<RepositoriesList {...initialProps} />)

    await waitFor(() =>
      assert.ok(screen.getByRole('option', { name: /alpha-one/i }))
    )

    fireEvent.click(
      screen.getByRole('button', { name: /select multiple repositories/i })
    )
    await waitFor(() => assert.ok(screen.getByText('0 selected')))

    fireEvent.click(screen.getByRole('button', { name: 'Select All' }))
    await waitFor(() => assert.ok(screen.getByText('2 selected')))

    // Clear filter: selection persists and beta-one remains unchecked
    view.rerender(
      <RepositoriesList {...makeProps(repos, { filterText: '' })} />
    )
    await waitFor(() => assert.ok(screen.getByText('beta-one')))
    assert.ok(screen.getByText('2 selected'))

    const checkboxes = screen.getAllByRole('checkbox', {
      hidden: true,
    }) as HTMLInputElement[]
    assert.equal(checkboxes.length, 3)
    assert.equal(checkboxes.filter(c => c.checked).length, 2)

    fireEvent.click(screen.getByRole('button', { name: 'Deselect All' }))
    await waitFor(() => {
      assert.ok(screen.getByText('0 selected'))
      assert.equal(checkboxes.filter(c => c.checked).length, 0)
    })
  })

  it('keeps duplicate Recent + group rows in sync and passes deduplicated repositories to startBulkFetch', async () => {
    const endpoint = 'https://api.github.com'
    const alice = new Account('alice', endpoint, '', [], '', 1, '')
    // >7 repositories triggers the Recent group in groupRepositories
    const repos = Array.from({ length: 8 }, (_, i) =>
      makeRepo(i + 1, `repo-${i + 1}`, endpoint)
    )
    const startBulkFetch = mock.fn(async () => ({
      id: 1,
      kind: 'fetch' as const,
      items: [],
      isRunning: false,
      isCancelling: false,
    }))
    const dispatcher = createMockDispatcher({
      startBulkFetch: startBulkFetch as any,
    })

    render(
      <RepositoriesList
        {...makeProps(repos, {
          accounts: [alice],
          recentRepositories: [1],
          dispatcher,
        })}
      />
    )

    await waitFor(() => assert.ok(screen.getByText('Recent')))

    fireEvent.click(
      screen.getByRole('button', { name: /select multiple repositories/i })
    )
    await waitFor(() => assert.ok(screen.getByText('0 selected')))

    // repo-1 appears in both Recent and acme groups (9 checkboxes total for 8 repos)
    const checkboxes = screen.getAllByRole('checkbox', {
      hidden: true,
    }) as HTMLInputElement[]
    assert.equal(checkboxes.length, 9)

    // Toggle the first repo-1 row (in Recent)
    fireEvent.click(checkboxes[0])

    await waitFor(() => {
      assert.ok(screen.getByText('1 selected'))
      // Both repo-1 checkboxes (Recent + acme) are checked
      assert.equal(checkboxes[0].checked, true)
      assert.equal(checkboxes[1].checked, true)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Fetch Selected' }))
    assert.equal(startBulkFetch.mock.callCount(), 1)
    const passedRepos = (
      startBulkFetch.mock.calls[0].arguments as any
    )[0] as Repository[]
    assert.equal(passedRepos.length, 1)
    assert.equal(passedRepos[0].id, 1)
  })

  it('prunes removed repositories from selection so the counter matches Fetch Selected', async () => {
    const repo1 = makeRepo(1, 'alpha')
    const repo2 = makeRepo(2, 'beta')
    const startBulkFetch = mock.fn(async () => ({
      id: 1,
      kind: 'fetch' as const,
      items: [],
      isRunning: false,
      isCancelling: false,
    }))
    const dispatcher = createMockDispatcher({
      startBulkFetch: startBulkFetch as any,
    })

    const view = render(
      <RepositoriesList {...makeProps([repo1, repo2], { dispatcher })} />
    )

    await waitFor(() => assert.ok(screen.getByText('alpha')))
    fireEvent.click(
      screen.getByRole('button', { name: /select multiple repositories/i })
    )
    await waitFor(() => assert.ok(screen.getByText('0 selected')))

    fireEvent.click(screen.getByRole('button', { name: 'Select All' }))
    await waitFor(() => assert.ok(screen.getByText('2 selected')))

    // Remove repo2 from props.repositories
    view.rerender(<RepositoriesList {...makeProps([repo1], { dispatcher })} />)
    await waitFor(() => assert.ok(screen.getByText('1 selected')))

    fireEvent.click(screen.getByRole('button', { name: 'Fetch Selected' }))
    assert.equal(startBulkFetch.mock.callCount(), 1)
    const passedRepos = (
      startBulkFetch.mock.calls[0].arguments as any
    )[0] as Repository[]
    assert.deepEqual(
      passedRepos.map(r => r.id),
      [1]
    )

    // Re-adding repo2 should not resurrect its stale selection
    view.rerender(
      <RepositoriesList {...makeProps([repo1, repo2], { dispatcher })} />
    )
    await waitFor(() => assert.ok(screen.getByText('beta')))
    assert.ok(screen.getByText('1 selected'))
  })

  it('shows how many selected repositories are hidden by the current filter', async () => {
    const repos = [
      makeRepo(1, 'alpha-one'),
      makeRepo(2, 'alpha-two'),
      makeRepo(3, 'beta-one'),
    ]

    const view = render(<RepositoriesList {...makeProps(repos)} />)

    await waitFor(() => assert.ok(screen.getByText('alpha-one')))
    fireEvent.click(
      screen.getByRole('button', { name: /select multiple repositories/i })
    )
    await waitFor(() => assert.ok(screen.getByText('0 selected')))

    fireEvent.click(
      screen.getByRole('checkbox', { hidden: true, name: 'Select alpha-one' })
    )
    fireEvent.click(
      screen.getByRole('checkbox', { hidden: true, name: 'Select beta-one' })
    )
    await waitFor(() => assert.ok(screen.getByText('2 selected')))

    // Apply filter that hides beta-one
    view.rerender(
      <RepositoriesList {...makeProps(repos, { filterText: 'alpha' })} />
    )
    await waitFor(() =>
      assert.ok(screen.getByText('2 selected (1 hidden by filter)'))
    )

    // Clear filter -> hidden suffix disappears
    view.rerender(
      <RepositoriesList {...makeProps(repos, { filterText: '' })} />
    )
    await waitFor(() => assert.ok(screen.getByText('2 selected')))
  })

  it('calls startBulkPull on Pull Selected and openBulkOperationDialog on View last results', async () => {
    const repo1 = makeRepo(1, 'alpha')
    const repo2 = makeRepo(2, 'beta')
    const startBulkPull = mock.fn(async () => ({}))
    const openBulkOperationDialog = mock.fn()

    const dispatcher = {
      startBulkFetch: async () => ({}),
      startBulkPull,
      openBulkOperationDialog,
    } as any

    render(
      <RepositoriesList
        {...makeProps([repo1, repo2], {
          dispatcher,
          hasLastBulkResults: true,
        })}
      />
    )

    await waitFor(() => assert.ok(screen.getByText('alpha')))
    fireEvent.click(
      screen.getByRole('button', { name: /select multiple repositories/i })
    )
    await waitFor(() => assert.ok(screen.getByText('0 selected')))

    const viewLastButton = screen.getByRole('button', {
      name: 'View last results',
    })
    fireEvent.click(viewLastButton)
    assert.equal(openBulkOperationDialog.mock.callCount(), 1)

    fireEvent.click(
      screen.getByRole('checkbox', { hidden: true, name: 'Select alpha' })
    )
    const pullButton = screen.getByRole('button', { name: 'Pull Selected' })
    fireEvent.click(pullButton)

    assert.equal(startBulkPull.mock.callCount(), 1)
    assert.deepEqual(
      (startBulkPull.mock.calls[0].arguments as any)[0].map(
        (r: Repository) => r.id
      ),
      [repo1.id]
    )
  })

  it('does not let Space on a focused checkbox toggle the selected row instead', async () => {
    const repo1 = makeRepo(1, 'alpha')
    const repo2 = makeRepo(2, 'beta')
    render(
      <RepositoriesList
        {...makeProps([repo1, repo2], { selectedRepository: repo1 })}
      />
    )

    await waitFor(() => assert.ok(screen.getByText('alpha')))
    fireEvent.click(
      screen.getByRole('button', { name: /select multiple repositories/i })
    )
    await waitFor(() => assert.ok(screen.getByText('0 selected')))

    const alphaCheckbox = screen.getByRole('checkbox', {
      name: 'Select alpha',
    }) as HTMLInputElement
    const betaCheckbox = screen.getByRole('checkbox', {
      name: 'Select beta',
    }) as HTMLInputElement

    // Select alpha first, then move focus to beta's checkbox (as via Tab)
    fireEvent.click(alphaCheckbox)
    await waitFor(() => assert.ok(screen.getByText('1 selected')))
    assert.equal(alphaCheckbox.checked, true)

    betaCheckbox.focus()
    assert.equal(document.activeElement, betaCheckbox)

    // Space keydown on beta's checkbox must not be prevented or bubble to toggle alpha
    const spaceAllowed = fireEvent.keyDown(betaCheckbox, {
      key: ' ',
      code: 'Space',
    })
    assert.equal(spaceAllowed, true)
    assert.equal(alphaCheckbox.checked, true)
    assert.ok(screen.getByText('1 selected'))

    // Native Space activation toggles beta's checkbox while keeping alpha selected
    fireEvent.click(betaCheckbox)
    await waitFor(() => assert.ok(screen.getByText('2 selected')))
    assert.equal(alphaCheckbox.checked, true)
    assert.equal(betaCheckbox.checked, true)
  })
})
