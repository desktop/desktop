import assert from 'node:assert'
import { afterEach, beforeEach, describe, it } from 'node:test'
import * as React from 'react'

import { Repository } from '../../../src/models/repository'
import { GitHubRepository } from '../../../src/models/github-repository'
import { Owner } from '../../../src/models/owner'
import { RepositoryListItem } from '../../../src/ui/repositories-list/repository-list-item'
import { render, fireEvent, screen, waitFor } from '../../helpers/ui/render'
import { IMatches } from '../../../src/lib/fuzzy-find'
import {
  advanceTimersBy,
  enableTestTimers,
  resetTestTimers,
} from '../../helpers/ui/timers'

const noMatches: IMatches = { title: [], subtitle: [] }
const fixtureRepositoryPath = '/tmp/desktop-fixture'

function createRepository(alias: string | null = null) {
  const owner = new Owner('octocat', 'https://api.github.com', 1)
  const gitHubRepository = new GitHubRepository('desktop', owner, 99)

  return new Repository(
    fixtureRepositoryPath,
    123,
    gitHubRepository,
    false,
    alias
  )
}

function createLocalRepository(
  path: string,
  mainWorktreePath: string | undefined,
  alias: string | null = null
) {
  return new Repository(
    path,
    456,
    null,
    false,
    alias,
    undefined,
    false,
    undefined,
    mainWorktreePath
  )
}

function renderItem(repository: Repository, matches: IMatches = noMatches) {
  return render(
    <RepositoryListItem
      repository={repository}
      needsDisambiguation={false}
      matches={matches}
      aheadBehind={null}
      changedFilesCount={0}
    />
  )
}

describe('RepositoryListItem', () => {
  beforeEach(() => {
    enableTestTimers(['setTimeout'])
  })

  afterEach(() => {
    resetTestTimers()
  })

  it('renders the repository name and status indicators', () => {
    const repository = createRepository()
    const view = render(
      <RepositoryListItem
        repository={repository}
        needsDisambiguation={false}
        matches={noMatches}
        aheadBehind={{ ahead: 2, behind: 1 }}
        changedFilesCount={3}
      />
    )

    const name = view.container.querySelector('.name')
    const aheadBehind = view.container.querySelector('.ahead-behind')
    const changeIndicator = view.container.querySelector(
      '.change-indicator-wrapper'
    )

    assert.equal(name?.textContent, 'desktop')
    assert.notEqual(aheadBehind, null)
    assert.notEqual(changeIndicator, null)
    assert.equal(aheadBehind?.querySelectorAll('svg').length, 2)
  })

  it('renders owner prefix and alias when disambiguation is required', () => {
    const repository = createRepository('desktop-app')
    const view = render(
      <RepositoryListItem
        repository={repository}
        needsDisambiguation={true}
        matches={noMatches}
        aheadBehind={null}
        changedFilesCount={0}
      />
    )

    const prefix = view.container.querySelector('.prefix')
    const name = view.container.querySelector('.name')

    assert.equal(prefix?.textContent, 'octocat/')
    assert.equal(name?.textContent, 'octocat/desktop-app')
  })

  it('shows tooltip content for the repository full name, alias, and path', async () => {
    const repository = createRepository('desktop-app')
    const view = render(
      <RepositoryListItem
        repository={repository}
        needsDisambiguation={true}
        matches={noMatches}
        aheadBehind={null}
        changedFilesCount={0}
      />
    )

    const row = view.container.querySelector('.repository-list-item')

    assert.notEqual(row, null)

    if (row === null) {
      throw new Error('Expected repository row to be rendered')
    }

    fireEvent.mouseEnter(row, { clientX: 20, clientY: 20 })
    fireEvent.mouseMove(row, { clientX: 20, clientY: 20 })
    advanceTimersBy(400)

    await waitFor(() => {
      assert.ok(screen.getByText('octocat/desktop', { selector: 'strong' }))
      assert.ok(screen.getByText(fixtureRepositoryPath))
    })
  })

  describe('on a linked worktree', () => {
    const linked = () =>
      createLocalRepository('/tmp/analogs-relink', '/tmp/backend-app')

    it('shows the repository name and the worktree name as a label', () => {
      const view = renderItem(linked())

      const row = view.container.querySelector('.repository-list-item')
      assert.ok(row?.classList.contains('linked-worktree'))
      assert.equal(
        view.container.querySelector('.name')?.textContent,
        'backend-app'
      )
      assert.equal(
        view.container.querySelector('.description')?.textContent,
        'analogs-relink'
      )
    })

    it('keeps the alias as the name and shows the worktree label', () => {
      const view = renderItem(
        createLocalRepository('/tmp/analogs-relink', '/tmp/backend-app', 'mine')
      )

      assert.equal(view.container.querySelector('.name')?.textContent, 'mine')
      assert.equal(
        view.container.querySelector('.description')?.textContent,
        'analogs-relink'
      )
    })

    it('highlights matches in the name and in the worktree label', () => {
      const view = renderItem(linked(), { title: [0, 1], subtitle: [0] })

      const nameMarks = view.container.querySelectorAll('.name mark')
      const labelMarks = view.container.querySelectorAll('.description mark')
      assert.equal(nameMarks[0]?.textContent, 'ba')
      assert.equal(labelMarks[0]?.textContent, 'a')
    })

    it('updates the label when the same repository switches worktree', () => {
      const view = renderItem(linked())

      view.rerender(
        <RepositoryListItem
          repository={createLocalRepository(
            '/tmp/other-tree',
            '/tmp/backend-app'
          )}
          needsDisambiguation={false}
          matches={noMatches}
          aheadBehind={null}
          changedFilesCount={0}
        />
      )

      assert.equal(
        view.container.querySelector('.description')?.textContent,
        'other-tree'
      )
    })

    it('shows the repository name in the tooltip', async () => {
      const view = renderItem(linked())
      const row = view.container.querySelector('.repository-list-item')
      if (row === null) {
        throw new Error('Expected repository row to be rendered')
      }

      fireEvent.mouseEnter(row, { clientX: 20, clientY: 20 })
      fireEvent.mouseMove(row, { clientX: 20, clientY: 20 })
      advanceTimersBy(400)

      await waitFor(() => {
        assert.ok(screen.getByText('backend-app', { selector: 'strong' }))
      })
    })
  })

  it('renders no worktree label for a repository on its main worktree', () => {
    for (const main of [undefined, '/tmp/backend-app']) {
      const view = renderItem(createLocalRepository('/tmp/backend-app', main))

      const row = view.container.querySelector('.repository-list-item')
      assert.equal(view.container.querySelector('.description'), null)
      assert.equal(row?.classList.contains('linked-worktree'), false)
      view.unmount()
    }
  })
})
