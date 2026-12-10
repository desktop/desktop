import assert from 'node:assert'
import { afterEach, beforeEach, describe, it } from 'node:test'
import * as React from 'react'

import { WorktreeEntry } from '../../../src/models/worktree'
import {
  WorktreeListItem,
  renderWorktreeListItemTooltip,
} from '../../../src/ui/worktrees/worktree-list-item'
import { IMatches } from '../../../src/lib/fuzzy-find'
import { enableAccessibleListToolTips } from '../../../src/lib/feature-flag'
import { fireEvent, render, screen } from '../../helpers/ui/render'
import {
  advanceTimersBy,
  enableTestTimers,
  resetTestTimers,
} from '../../helpers/ui/timers'

const noMatches: IMatches = { title: [], subtitle: [] }

function worktree(overrides: Partial<WorktreeEntry> = {}): WorktreeEntry {
  return {
    path: '/repo-feature',
    head: 'abc1234abc1234abc1234abc1234abc1234abc123',
    branch: 'refs/heads/feature',
    isDetached: false,
    type: 'linked',
    isLocked: false,
    isPrunable: false,
    ...overrides,
  }
}

function renderItem(entry: WorktreeEntry, isCurrentWorktree = false) {
  return render(
    <WorktreeListItem
      worktree={entry}
      isCurrentWorktree={isCurrentWorktree}
      matches={noMatches}
    />
  )
}

describe('WorktreeListItem', () => {
  beforeEach(() => {
    enableTestTimers(['setTimeout'])
  })

  afterEach(() => {
    resetTestTimers()
  })

  it('renders the folder name and branch', () => {
    renderItem(worktree())

    assert.notEqual(screen.queryByText('repo-feature'), null)
    assert.notEqual(screen.queryByText('feature'), null)
  })

  it('marks a worktree whose folder is gone', () => {
    renderItem(worktree({ isPrunable: true }))

    assert.notEqual(screen.queryByText('(missing)'), null)
  })

  it('leaves an ordinary worktree unmarked', () => {
    renderItem(worktree())

    assert.equal(screen.queryByText('(missing)'), null)
  })

  it('still shows the branch of a missing worktree', () => {
    renderItem(worktree({ isPrunable: true }))

    assert.notEqual(screen.queryByText('feature'), null)
  })

  it('keeps the missing marker out of the truncating name element', () => {
    renderItem(worktree({ isPrunable: true }))

    const marker = screen.getByText('(missing)')
    const name = screen.getByText('repo-feature')

    assert.equal(marker.closest('.name'), null)
    assert.notEqual(name.closest('.name'), null)
  })

  it('shows the unified tooltip on hover with name, path, and branch', () => {
    const entry = worktree({
      path: '/Users/octocat/dev/very-long-worktree-name',
      branch: 'refs/heads/feature/nested-branch',
    })
    const view = renderItem(entry)
    const row = view.container.querySelector('.worktrees-list-item')

    assert.notEqual(row, null)
    if (row === null) {
      throw new Error('Expected worktree row to be rendered')
    }

    fireEvent.mouseEnter(row, { clientX: 20, clientY: 20 })
    fireEvent.mouseMove(row, { clientX: 20, clientY: 20 })
    advanceTimersBy(400)

    const tooltip = document.body.querySelector('.worktree-list-item-tooltip')
    if (enableAccessibleListToolTips()) {
      assert.equal(tooltip, null)
      return
    }

    assert.notEqual(tooltip, null)
    assert.ok(tooltip?.textContent?.includes('very-long-worktree-name'))
    assert.ok(tooltip?.textContent?.includes(entry.path))
    assert.ok(tooltip?.textContent?.includes('feature/nested-branch'))
    assert.equal(tooltip?.textContent?.includes('refs/heads/'), false)
  })
})

describe('renderWorktreeListItemTooltip', () => {
  it('renders full worktree name, full path, and stripped branch name', () => {
    const entry = worktree({
      path: '/Users/octocat/projects/my-worktree',
      branch: 'refs/heads/feature/nested',
    })
    const { container } = render(renderWorktreeListItemTooltip(entry))

    const rows = Array.from(
      container.querySelectorAll('.worktree-list-item-tooltip > div')
    ).map(row => ({
      label: row.querySelector('.label')?.textContent?.trim(),
      value: row.querySelector('.value')?.textContent,
    }))

    assert.deepEqual(rows, [
      { label: 'Name:', value: 'my-worktree' },
      { label: 'Path:', value: '/Users/octocat/projects/my-worktree' },
      { label: 'Branch:', value: 'feature/nested' },
    ])
  })

  it('shows Commit and full HEAD SHA when HEAD is detached', () => {
    const sha = '0123456789abcdef0123456789abcdef01234567'
    const entry = worktree({
      branch: null,
      isDetached: true,
      head: sha,
    })
    const { container } = render(renderWorktreeListItemTooltip(entry))

    const rows = Array.from(
      container.querySelectorAll('.worktree-list-item-tooltip > div')
    ).map(row => ({
      label: row.querySelector('.label')?.textContent?.trim(),
      value: row.querySelector('.value')?.textContent,
    }))

    assert.deepEqual(rows, [
      { label: 'Name:', value: 'repo-feature' },
      { label: 'Path:', value: '/repo-feature' },
      { label: 'Commit:', value: sha },
    ])
  })

  it('includes (missing) in the name when the worktree is prunable', () => {
    const entry = worktree({ isPrunable: true })
    const { container } = render(renderWorktreeListItemTooltip(entry))

    const nameRow = container.querySelector('.worktree-list-item-tooltip > div')
    assert.equal(
      nameRow?.querySelector('.value')?.textContent,
      'repo-feature (missing)'
    )
  })

  it('omits the Branch/Commit row when neither branch nor head is present', () => {
    const entry = worktree({ branch: null, head: '' })
    const { container } = render(renderWorktreeListItemTooltip(entry))

    const rows = Array.from(
      container.querySelectorAll('.worktree-list-item-tooltip > div')
    ).map(row => ({
      label: row.querySelector('.label')?.textContent?.trim(),
      value: row.querySelector('.value')?.textContent,
    }))

    assert.deepEqual(rows, [
      { label: 'Name:', value: 'repo-feature' },
      { label: 'Path:', value: '/repo-feature' },
    ])
  })
})
