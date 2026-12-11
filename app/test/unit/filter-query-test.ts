import assert from 'node:assert'
import { describe, it } from 'node:test'
import { RE2JS } from 're2js'
import {
  isRegexFilterText,
  matchFilterItems,
} from '../../src/ui/lib/filter-query'

interface ITestItem {
  readonly id: string
  readonly text: ReadonlyArray<string>
}

const items: ReadonlyArray<ITestItem> = [
  { id: 'pr', text: ['Fix crash', 'desktop/desktop #123'] },
  { id: 'model', text: ['GPT', 'gpt-5', 'OpenAI'] },
  { id: 'branch', text: ['feature/regex'] },
]

const getText = (item: ITestItem) => item.text
const ids = (text: string) =>
  matchFilterItems(text, items, getText).map(m => m.item.id)

describe('matchFilterItems', () => {
  it('fuzzy matches plain text case-insensitively', () => {
    assert.deepEqual(ids('FIX'), ['pr'])
  })

  it('matches regexes against any item string', () => {
    assert.deepEqual(ids('/^OpenAI$'), ['model'])
    assert.deepEqual(ids('/#\\d+$'), ['pr'])
  })

  it('preserves item order in regex mode', () => {
    assert.deepEqual(ids('/e'), ['pr', 'model', 'branch'])
  })

  it('highlights title and subtitle matches', () => {
    const [result] = matchFilterItems('/desk|Fix', items, getText)
    assert.deepEqual(result.matches, {
      title: [0, 1, 2],
      subtitle: [0, 1, 2, 3, 8, 9, 10, 11],
    })
  })

  it('highlights only non-empty matches of zero-width patterns', () => {
    const [result] = matchFilterItems('/x*', ['axxbx'], s => [s])
    assert.deepEqual(result.matches, { title: [1, 2, 4], subtitle: [] })
  })

  it('skips highlight scans only for an empty pattern', t => {
    const matcher = t.mock.method(RE2JS.prototype, 'matcher')
    const highlights = (text: string) =>
      matchFilterItems(text, ['ab cd'], s => [s]).map(m => m.matches.title)

    assert.deepEqual(highlights('/'), [[]])
    assert.strictEqual(matcher.mock.callCount(), 0)

    for (const text of ['/^', '/$', '/\\b', '/(?i)^$|\\b/i', '/(?:)+']) {
      assert.deepEqual(highlights(text), [[]], text)
    }
    assert.strictEqual(matcher.mock.callCount(), 5)

    assert.deepEqual(highlights('/\\bc'), [[3]])
    assert.strictEqual(matcher.mock.callCount(), 6)
  })

  it('can restrict which strings regexes test', () => {
    const matches = matchFilterItems('/OpenAI', items, getText, item =>
      item.text.slice(0, 1)
    )
    assert.deepEqual(matches, [])
  })

  it('matches nothing for invalid patterns', () => {
    assert.deepEqual(ids('/('), [])
  })

  it('matches pathological patterns in linear time', () => {
    const path = `app/${'a'.repeat(64)}!`
    const start = performance.now()
    const matches = matchFilterItems('/(a+)+$', [path], p => [p])
    assert.deepEqual(matches, [])
    assert.ok(performance.now() - start < 1000)
  })

  it('detects regex filter text', () => {
    assert.strictEqual(isRegexFilterText('/'), true)
    assert.strictEqual(isRegexFilterText('feature/x'), false)
    assert.strictEqual(isRegexFilterText(undefined), false)
  })
})
