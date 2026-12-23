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
  it('links a 40-character commit mention', async () => {
    const sha = 'a'.repeat(40)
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

  it('does not turn a long hexadecimal value into a SHA-1 commit link', async () => {
    const doc = document.implementation.createHTMLDocument()
    doc.body.textContent = `Checksum: ${'a'.repeat(64)}`
    const filter = new CommitMentionFilter(repository)
    const node = filter.createFilterTreeWalker(doc).nextNode()
    assert.ok(node)
    assert.strictEqual(await filter.filter(node), null)
  })

  for (const length of [40, 64]) {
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

  it('leaves malformed single-SHA compare links unchanged', async () => {
    const doc = document.implementation.createHTMLDocument()
    const url = `https://github.com/owner/repo/compare/${'a'.repeat(64)}`
    const anchor = doc.createElement('a')
    anchor.href = url
    anchor.textContent = url
    anchor.innerText = url
    doc.body.appendChild(anchor)
    const filter = new CommitMentionLinkFilter(repository)
    const node = filter.createFilterTreeWalker(doc).nextNode()
    assert.strictEqual(node, anchor)
    const result = await filter.filter(anchor)
    assert.strictEqual(result, null)
  })
})
