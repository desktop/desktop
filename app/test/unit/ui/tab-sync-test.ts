import { repositoryIcon } from '../../../src/ui/repository-tabs/tab-icons'
import assert from 'node:assert'
import { describe, it } from 'node:test'
import type { Repository } from '../../../src/models/repository'
import type { IStatusResult } from '../../../src/lib/git/status'
import {
  syncTabs,
  TabDispatcher,
} from '../../../src/ui/repository-tabs/tab-sync'

const repositories = ['one', 'two', 'three'].map(
  path => ({ path } as Repository)
)
const clean = {
  exists: true,
  currentBranch: 'main',
  currentUpstreamBranch: 'origin/main',
  currentTip: 'a',
  branchAheadBehind: { ahead: 0, behind: 1 },
  workingDirectory: { files: [] },
} as unknown as IStatusResult

function mockDispatcher(calls: string[]): TabDispatcher {
  return {
    refreshRepository: async () => {},
    fetch: async repo => {
      calls.push('fetch ' + repo.path)
    },
    pull: async repo => {
      calls.push('pull ' + repo.path)
    },
  }
}

describe('Open tab actions', () => {
  it('keeps repository icons stable and distinct across the first few tabs', () => {
    const icon = repositoryIcon(1)
    assert.equal(icon, repositoryIcon(1))
    assert.notEqual(icon, repositoryIcon(2))
  })

  it('fetches open repositories in order and continues after a failure', async () => {
    const calls: string[] = []
    const dispatcher = mockDispatcher(calls)
    const results = await syncTabs(
      repositories,
      'fetch',
      {
        ...dispatcher,
        fetch: async (repo, type) => {
          await dispatcher.fetch(repo, type)
          if (repo.path === 'one') {
            throw new Error('offline')
          }
        },
      },
      async () => null,
      async repo => repo.path !== 'two',
      () => {}
    )
    assert.deepStrictEqual(calls, ['fetch one', 'fetch three'])
    assert.deepStrictEqual(
      results.map(r => r.message),
      ['Failed — check repository', 'No remote', 'Fetch requested']
    )
  })

  it('skips dirty tabs and rechecks for divergence before pulling', async () => {
    const calls: string[] = []
    const states = [
      { ...clean, workingDirectory: { files: [{}] } },
      clean,
      { ...clean, branchAheadBehind: { ahead: 1, behind: 1 } },
      clean,
      clean,
      { ...clean, currentTip: 'b', branchAheadBehind: { ahead: 0, behind: 0 } },
    ]
    const results = await syncTabs(
      repositories,
      'pull',
      mockDispatcher(calls),
      async () => states.shift() as IStatusResult,
      async () => true,
      () => {}
    )
    assert.deepStrictEqual(calls, ['fetch two', 'fetch three', 'pull three'])
    assert.deepStrictEqual(
      results.map(r => r.message),
      ['Local changes', 'Diverged', 'Updated']
    )
  })
})
