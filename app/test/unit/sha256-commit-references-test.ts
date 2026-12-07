import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { CommitMentionFilter } from '../../src/lib/markdown-filters/commit-mention-filter'
import { CommitMentionLinkFilter } from '../../src/lib/markdown-filters/commit-mention-link-filter'
import { GitHubRepository } from '../../src/models/github-repository'
import { Owner } from '../../src/models/owner'

const repository = new GitHubRepository(
  'repo',
  new Owner('owner', 'https://api.github.com', 1),
  1
)
describe('SHA-256 commit references', () => {
  for (const length of [40, 64]) {
    it(`links a ${length}-character commit mention`, async () => {
      const sha = 'a'.repeat(length)
      const doc = document.implementation.createHTMLDocument()
      doc.body.textContent = `See owner/repo@${sha}`
      const filter = new CommitMentionFilter(repository)
      const node = filter.createFilterTreeWalker(doc).nextNode()
      assert.ok(node)
      const result = await filter.filter(node)
      const link = result?.find(item => item instanceof HTMLAnchorElement)
      assert.ok(link instanceof HTMLAnchorElement)
      assert.strictEqual(
        link.href,
        `https://github.com/owner/repo/commit/${sha.slice(0, 7)}`
      )
      assert.strictEqual(result?.length, 2)
    })

    it(`recognizes a ${length}-character pull request commit link`, async () => {
      const sha = 'a'.repeat(length)
      const doc = document.implementation.createHTMLDocument()
      const url = `https://github.com/owner/repo/pull/42/commits/${sha}`
      const anchor = doc.createElement('a')
      anchor.href = url
      anchor.textContent = url
      anchor.innerText = url
      doc.body.appendChild(anchor)
      const filter = new CommitMentionLinkFilter(repository)
      const node = filter.createFilterTreeWalker(doc).nextNode()
      assert.strictEqual(node, anchor)
      const result = await filter.filter(anchor)
      assert.strictEqual(result?.[0].textContent, sha.slice(0, 7))
    })
  }
})
