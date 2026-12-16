import { describe, it } from 'node:test'
import assert from 'node:assert'
import { match } from '../../src/lib/fuzzy-find'
import { getText } from '../../src/ui/lib/filter-list'
describe('fuzzy find', () => {
  const items = [
    {
      id: '300',
      text: ['add fix for ...', 'opened 5 days ago by bob'],
    },
    {
      id: '500',
      text: ['add support', '#4653 opened 3 days ago by damaneice '],
    },
    {
      id: '500',
      text: ['add an awesome feature', '#7564 opened 10 days ago by ... '],
    },
  ]

  it('should find matching item when searching by pull request number', () => {
    const results = match('4653', items, getText)

    assert.equal(results.length, 1)
    assert(results[0].item['text'].join('').includes('4653'))
  })

  it('should find matching item when searching by author', () => {
    const results = match('damaneice', items, getText)

    assert.equal(results.length, 1)
    assert(results[0].item['text'].join('').includes('damaneice'))
  })

  it('should find matching item when by title', () => {
    const results = match('awesome feature', items, getText)

    assert.equal(results.length, 1)
    assert(results[0].item['text'].join('').includes('awesome feature'))
  })

  it('should find nothing', () => {
    const results = match('$%^', items, getText)

    assert.equal(results.length, 0)
  })

  describe('items with more than two text entries', () => {
    const models = [
      {
        id: 'gpt-5',
        text: ['GPT-5', 'gpt-5', 'GitHub Copilot', 'Versatile', 'Premium'],
      },
      {
        id: 'claude',
        text: [
          'Claude Sonnet',
          'claude-sonnet',
          'GitHub Copilot',
          'Powerful',
          'Standard',
        ],
      },
      { id: 'llama3', text: ['Llama 3', 'llama3', 'Ollama'] },
    ]

    it('should find an item by a later text entry', () => {
      const byProvider = match('ollama', models, getText)
      assert.equal(byProvider.length, 1)
      assert.equal(byProvider[0].item.id, 'llama3')

      const byTier = match('premium', models, getText)
      assert.equal(byTier.length, 1)
      assert.equal(byTier[0].item.id, 'gpt-5')
    })

    it('should find only the matching model by name', () => {
      const results = match('gpt', models, getText)

      assert.deepEqual(
        results.map(r => r.item.id),
        ['gpt-5']
      )
    })

    it('should find every item sharing a later text entry', () => {
      const ids = match('copilot', models, getText)
        .map(r => r.item.id)
        .sort()

      assert.deepEqual(ids, ['claude', 'gpt-5'])
    })

    it('should not fuzzy match scattered letters in a later text entry', () => {
      // 'ghc' is a subsequence of 'GitHub Copilot' but not a substring.
      assert.equal(match('ghc', models, getText).length, 0)
    })

    it('should not highlight a match found only in a later text entry', () => {
      const results = match('ollama', models, getText)

      assert.equal(results.length, 1)
      assert.deepEqual(results[0].matches.title, [])
      assert.deepEqual(results[0].matches.subtitle, [])
    })

    it('should still highlight the first two text entries', () => {
      const results = match('llama', models, getText)

      assert.equal(results.length, 1)
      assert(results[0].matches.title.length > 0)
    })
  })
})
