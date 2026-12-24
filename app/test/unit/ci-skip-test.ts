import { describe, it } from 'node:test'
import assert from 'node:assert'
import {
  addCISkipKeyword,
  getCISkipStrategy,
  getHostnameFromEndpoint,
  hasCISkipKeyword,
  isGitHubHostname,
} from '../../src/lib/ci-skip'

describe('CI skip keyword', () => {
  it('appends the keyword to a single line message', () => {
    assert.equal(addCISkipKeyword('Fix the build'), 'Fix the build [ci skip]')
  })

  it('appends the keyword to the summary line and keeps the body', () => {
    assert.equal(
      addCISkipKeyword('Fix the build\n\nDetails here'),
      'Fix the build [ci skip]\n\nDetails here'
    )
  })

  it('does not duplicate an existing keyword', () => {
    const message = 'Fix the build [skip ci]'
    assert.equal(addCISkipKeyword(message), message)
  })

  it('recognizes all GitHub Actions keywords', () => {
    for (const keyword of [
      '[skip ci]',
      '[ci skip]',
      '[no ci]',
      '[skip actions]',
      '[actions skip]',
    ]) {
      assert(hasCISkipKeyword(`Message ${keyword}`))
    }
  })

  it('uses the keyword as the summary for an empty message', () => {
    assert.equal(addCISkipKeyword(''), '[ci skip]')
  })
})

describe('CI skip strategy', () => {
  it('uses the commit message for github.com remotes', () => {
    assert.equal(
      getCISkipStrategy('https://github.com/desktop/desktop.git'),
      'commit-message'
    )
    assert.equal(
      getCISkipStrategy('git@github.com:desktop/desktop.git'),
      'commit-message'
    )
  })

  it('uses the commit message for GitHub Enterprise Cloud remotes', () => {
    assert.equal(
      getCISkipStrategy('https://acme.ghe.com/acme/repo.git'),
      'commit-message'
    )
  })

  it('uses the commit message for known GitHub Enterprise hosts', () => {
    assert.equal(
      getCISkipStrategy('https://ghe.example.com/acme/repo.git', [
        'ghe.example.com',
      ]),
      'commit-message'
    )
  })

  it('uses push options for GitLab remotes', () => {
    assert.equal(
      getCISkipStrategy('https://gitlab.com/acme/repo.git'),
      'push-option'
    )
    assert.equal(
      getCISkipStrategy('git@gitlab.com:acme/repo.git'),
      'push-option'
    )
  })

  it('uses push options for unknown remotes', () => {
    assert.equal(
      getCISkipStrategy('https://example.com/acme/repo.git'),
      'push-option'
    )
    assert.equal(getCISkipStrategy('not a remote url'), 'push-option')
  })
})

describe('GitHub hostname detection', () => {
  it('normalizes endpoint hostnames', () => {
    assert.equal(
      getHostnameFromEndpoint('https://GHE.Example.com/api/v3'),
      'ghe.example.com'
    )
    assert.equal(getHostnameFromEndpoint('not a url'), null)
  })

  it('recognizes GitHub hosts and ignores others', () => {
    assert(isGitHubHostname('GitHub.com:443', []))
    assert(isGitHubHostname('acme.ghe.com', []))
    assert(isGitHubHostname('ghe.example.com', ['ghe.example.com']))
    assert(!isGitHubHostname('gitlab.com', ['ghe.example.com']))
  })
})
