import { describe, it } from 'node:test'
import assert from 'node:assert'
import {
  Repository,
  getLinkedWorktreeName,
  getRepositoryName,
} from '../../src/models/repository'
import { gitHubRepoFixture } from '../helpers/github-repo-builder'

describe('Repository', () => {
  describe('name', () => {
    it('uses the last path component as the name', async () => {
      const repoPath = '/some/cool/path'
      const repository = new Repository(repoPath, -1, null, false)
      assert.equal(repository.name, 'path')
    })

    it('handles repository at root of the drive', async () => {
      const repoPath = 'T:\\'
      const repository = new Repository(repoPath, -1, null, false)
      assert.equal(repository.name, 'T:\\')
    })
  })

  describe('getRepositoryName', () => {
    it('uses the folder name when there is no main worktree path', () => {
      const repository = new Repository('/some/backend-app', -1, null, false)
      assert.equal(getRepositoryName(repository), 'backend-app')
    })

    it('uses the main worktree folder name on a linked worktree', () => {
      const repository = new Repository(
        '/some/analogs-relink',
        -1,
        null,
        false,
        undefined,
        undefined,
        undefined,
        undefined,
        '/some/backend-app'
      )
      assert.equal(getRepositoryName(repository), 'backend-app')
    })

    it('uses the GitHub repository name on a linked worktree', () => {
      const repository = new Repository(
        '/some/analogs-relink',
        -1,
        gitHubRepoFixture({ owner: 'desktop', name: 'desktop' }),
        false,
        undefined,
        undefined,
        undefined,
        undefined,
        '/some/backend-app'
      )
      assert.equal(getRepositoryName(repository), 'desktop')
    })

    it('handles a main worktree at root of the drive', () => {
      const repository = new Repository(
        '/some/analogs-relink',
        -1,
        null,
        false,
        undefined,
        undefined,
        undefined,
        undefined,
        'T:\\'
      )
      assert.equal(getRepositoryName(repository), 'T:\\')
    })
  })

  describe('getLinkedWorktreeName', () => {
    const create = (path: string, mainWorktreePath: string | undefined) =>
      new Repository(
        path,
        -1,
        null,
        false,
        undefined,
        undefined,
        undefined,
        undefined,
        mainWorktreePath
      )

    it('returns null when the main worktree path is unknown', () => {
      assert.equal(
        getLinkedWorktreeName(create('/some/analogs', undefined)),
        null
      )
    })

    it('returns null on the main worktree', () => {
      assert.equal(
        getLinkedWorktreeName(create('/some/backend-app', '/some/backend-app')),
        null
      )
    })

    it('ignores a trailing separator when comparing paths', () => {
      assert.equal(
        getLinkedWorktreeName(
          create('/some/backend-app', '/some/backend-app/')
        ),
        null
      )
    })

    it('returns the folder name on a linked worktree', () => {
      assert.equal(
        getLinkedWorktreeName(
          create('/some/analogs-relink', '/some/backend-app')
        ),
        'analogs-relink'
      )
    })
  })
})
