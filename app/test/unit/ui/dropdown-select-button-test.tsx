import { fireEvent, render, screen, waitFor } from '../../helpers/ui/render'
import assert from 'node:assert'
import { it } from 'node:test'
import * as React from 'react'
import { DropdownSelectButton } from '../../../src/ui/dropdown-select-button'
import { MergeCallToActionWithConflicts } from '../../../src/ui/history/merge-call-to-action-with-conflicts'
import { Branch, BranchType } from '../../../src/models/branch'
import { Repository } from '../../../src/models/repository'
import { ComputedAction } from '../../../src/models/computed-action'
import { MultiCommitOperationKind } from '../../../src/models/multi-commit-operation'
import { PopupType } from '../../../src/models/popup'
import { createMockDispatcher } from '../../helpers/mock-dispatcher'
import { setupEmptyRepository } from '../../helpers/repositories'
import { exec } from 'dugite'

function getOptions() {
  return [
    { id: 'first', label: 'First' },
    { id: 'second', label: 'Second' },
    { id: 'third', label: 'Third' },
  ]
}

function highlightSecond() {
  const dropdown = screen.getByRole('button', { name: 'Choose option' })
  fireEvent.keyDown(dropdown, { key: 'ArrowDown' })
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'ArrowDown' })
}

it('notifies only actual closed-to-open mouse and keyboard transitions', () => {
  let opened = 0
  const props = {
    options: getOptions(),
    dropdownAriaLabel: 'Choose option',
    onDropdownOpened: () => opened++,
  }
  const view = render(<DropdownSelectButton {...props} />)
  const button = screen.getByRole('button', { name: 'Choose option' })
  assert.strictEqual(opened, 0)
  fireEvent.click(button)
  assert.strictEqual(opened, 1)
  view.rerender(<DropdownSelectButton {...props} options={getOptions()} />)
  fireEvent.keyDown(button, { key: 'ArrowDown' })
  assert.strictEqual(opened, 1)
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
  fireEvent.keyDown(button, { key: 'ArrowUp' })
  assert.strictEqual(opened, 2)
  view.rerender(<DropdownSelectButton {...props} dropdownDisabled={true} />)
  fireEvent.click(button)
  fireEvent.keyDown(button, { key: 'Enter' })
  assert.strictEqual(opened, 2)
  view.rerender(<DropdownSelectButton {...props} />)
  fireEvent.click(button)
  assert.strictEqual(opened, 3)
})
it('preserves the highlighted merge operation when History preview finishes loading', async () => {
  const merges = new Array<boolean | undefined>()
  const dispatcher = createMockDispatcher({
    initializeMultiCommitOperation: () => {},
    incrementMetric: async () => {},
    mergeBranch: async (_repository, _branch, _status, isSquash) => {
      merges.push(isSquash)
    },
    executeCompare: async () => {},
    updateCompareForm: () => {},
  })
  const props: React.ComponentProps<typeof MergeCallToActionWithConflicts> = {
    repository: new Repository('/unused-history-fixture', 123, null, false),
    dispatcher,
    mergeStatus: { kind: ComputedAction.Loading },
    currentBranch: new Branch(
      'main',
      null,
      { sha: '1111111' },
      BranchType.Local,
      'refs/heads/main'
    ),
    comparisonBranch: new Branch(
      'topic',
      null,
      { sha: '2222222' },
      BranchType.Local,
      'refs/heads/topic'
    ),
    commitsBehind: 2,
  }
  const view = render(<MergeCallToActionWithConflicts {...props} />)
  fireEvent.keyDown(screen.getByRole('button', { name: 'Merge options' }), {
    key: 'ArrowDown',
  })
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'ArrowDown' })
  assert.ok(
    screen
      .getByRole('menuitemradio', { name: /Squash and merge/ })
      .classList.contains('selected')
  )

  view.rerender(
    <MergeCallToActionWithConflicts
      {...props}
      mergeStatus={{ kind: ComputedAction.Clean }}
    />
  )
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Enter' })
  const primary = view.container.querySelector('.invoke-button')
  assert.ok(primary instanceof HTMLButtonElement)
  fireEvent.click(primary)
  await waitFor(() => assert.deepStrictEqual(merges, [true]))
})
it('opens the multi-commit operation popup when a comparison rebase is dispatched', async t => {
  const popups = new Array<unknown>()
  const rebases = new Array<number>()
  const dispatcher = createMockDispatcher({
    initializeMultiCommitOperation: () => {},
    showPopup: async popup => {
      popups.push(popup)
    },
    startRebase: async (
      _repository: Repository,
      _baseBranch: Branch,
      _targetBranch: Branch,
      commits: ReadonlyArray<unknown>
    ) => {
      rebases.push(commits.length)
    },
    executeCompare: async () => {},
    updateCompareForm: () => {},
  })
  // A real repository with real commits so the rebase preview computes a
  // clean result and the invoke button is enabled.
  const repository = await setupEmptyRepository(t)
  await exec(['config', 'user.email', 'test@example.com'], repository.path)
  await exec(['config', 'user.name', 'Test'], repository.path)
  await exec(['commit', '--allow-empty', '-m', 'base'], repository.path)
  await exec(['checkout', '-b', 'topic'], repository.path)
  await exec(['commit', '--allow-empty', '-m', 'topic commit'], repository.path)
  await exec(['checkout', 'master'], repository.path)
  const masterSha = (
    await exec(['rev-parse', 'master'], repository.path)
  ).stdout.trim()
  const topicSha = (
    await exec(['rev-parse', 'topic'], repository.path)
  ).stdout.trim()

  const props: React.ComponentProps<typeof MergeCallToActionWithConflicts> = {
    repository,
    dispatcher,
    mergeStatus: { kind: ComputedAction.Clean },
    currentBranch: new Branch(
      'master',
      null,
      { sha: masterSha },
      BranchType.Local,
      'refs/heads/master'
    ),
    comparisonBranch: new Branch(
      'topic',
      null,
      { sha: topicSha },
      BranchType.Local,
      'refs/heads/topic'
    ),
    commitsBehind: 1,
  }
  let instance: MergeCallToActionWithConflicts | null = null
  render(
    <MergeCallToActionWithConflicts
      ref={node => {
        instance = node
      }}
      {...props}
    />
  )
  assert.ok(instance !== null)

  // Dispatching the rebase the same way the invoke button does must open
  // the multi-commit operation popup, or a required force push warning
  // would be invisible in this entry point.
  const dispatchable = instance as unknown as {
    dispatchOperation(operation: MultiCommitOperationKind): Promise<void>
  }
  await dispatchable.dispatchOperation(MultiCommitOperationKind.Rebase)

  assert.strictEqual(rebases.length, 1)
  assert.deepStrictEqual(popups, [
    { type: PopupType.MultiCommitOperation, repository: props.repository },
  ])
})

it('preserves a highlighted option by id across fresh option arrays', () => {
  const selected = new Array<string>()
  const props = {
    options: getOptions(),
    checkedOption: 'first',
    dropdownAriaLabel: 'Choose option',
    onCheckedOptionChange: (option: { readonly id: string }) =>
      selected.push(option.id),
  }
  const view = render(<DropdownSelectButton {...props} />)
  highlightSecond()
  view.rerender(<DropdownSelectButton {...props} options={getOptions()} />)
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Enter' })
  assert.deepStrictEqual(selected, ['second'])
})

it('resets the highlight when its option is removed', () => {
  const selected = new Array<string>()
  const props = {
    options: getOptions(),
    checkedOption: 'first',
    dropdownAriaLabel: 'Choose option',
    onCheckedOptionChange: (option: { readonly id: string }) =>
      selected.push(option.id),
  }
  const view = render(<DropdownSelectButton {...props} />)
  highlightSecond()
  view.rerender(
    <DropdownSelectButton
      {...props}
      options={getOptions().filter(option => option.id !== 'second')}
    />
  )
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Enter' })
  assert.deepStrictEqual(selected, ['first'])
})

it('resets the highlight when the controlled checked value changes', () => {
  const selected = new Array<string>()
  const props = {
    options: getOptions(),
    checkedOption: 'first',
    dropdownAriaLabel: 'Choose option',
    onCheckedOptionChange: (option: { readonly id: string }) =>
      selected.push(option.id),
  }
  const view = render(<DropdownSelectButton {...props} />)
  highlightSecond()
  view.rerender(
    <DropdownSelectButton
      {...props}
      options={getOptions()}
      checkedOption="third"
    />
  )
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Enter' })
  assert.deepStrictEqual(selected, ['third'])
})
