import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as React from 'react'

import {
  MaxIntraLineDiffStringLength,
  relativeChanges,
} from '../../../src/ui/diff/changed-range'
import {
  DiffRowType,
  getDiffTokens,
  syntaxHighlightLine,
} from '../../../src/ui/diff/diff-helpers'
import { DiffParser } from '../../../src/lib/diff-parser'
import { DiffType, type ITextDiff } from '../../../src/models/diff'
import { getDiffRows } from '../../../src/ui/diff/side-by-side-diff'
import { render } from '../../helpers/ui/render'

describe('intraline diff', () => {
  it('highlights only the two edits in a long JSONL record', () => {
    const context = 'not changed 中文 '.repeat(250)
    const before = JSON.stringify({ first: '甲', context, last: '🚗' })
    const after = JSON.stringify({ first: '乙', context, last: '🚲' })
    assert.ok(before.length > 1024)

    const text = `diff --git a/sample.jsonl b/sample.jsonl\n--- a/sample.jsonl\n+++ b/sample.jsonl\n@@ -1 +1 @@\n-${before}\n+${after}\n`
    const { hunks } = new DiffParser().parse(text)
    const diff: ITextDiff = {
      kind: DiffType.Text,
      text,
      hunks,
      maxLineNumber: 1,
      hasHiddenBidiChars: false,
    }
    const [, row] = getDiffRows(diff, true, false)
    assert.ok(row?.type === DiffRowType.Modified)
    const [, unifiedBefore, unifiedAfter] = getDiffRows(diff, false, false)
    assert.ok(unifiedBefore?.type === DiffRowType.Deleted)
    assert.ok(unifiedAfter?.type === DiffRowType.Added)
    assert.deepEqual(unifiedBefore.data.tokens, row.beforeData.tokens)
    assert.deepEqual(unifiedAfter.data.tokens, row.afterData.tokens)
    const { container } = render(
      <div>
        <div>{syntaxHighlightLine(before, row.beforeData.tokens)}</div>
        <div>{syntaxHighlightLine(after, row.afterData.tokens)}</div>
      </div>
    )

    const highlightedText = (selector: string) =>
      Array.from(container.querySelectorAll(selector), span => span.textContent)

    assert.deepEqual(highlightedText('.cm-diff-delete-inner'), ['甲', '🚗'])
    assert.deepEqual(highlightedText('.cm-diff-add-inner'), ['乙', '🚲'])
    assert.equal(container.textContent, before + after)
  })

  it('keeps insertions, deletions and mixed Unicode offsets on the right sides', () => {
    assert.deepEqual(relativeChanges('🍓中间XYZ尾', '🍓新中间尾'), {
      stringARanges: [{ location: 4, length: 3 }],
      stringBRanges: [{ location: 2, length: 1 }],
    })
    assert.deepEqual(relativeChanges('', '🙂'), {
      stringARanges: [],
      stringBRanges: [{ location: 0, length: 2 }],
    })
    assert.deepEqual(relativeChanges('🙂', ''), {
      stringARanges: [{ location: 0, length: 2 }],
      stringBRanges: [],
    })
    assert.deepEqual(getDiffTokens('same', 'same'), { before: {}, after: {} })
  })

  it('accepts the exact input limit and skips a longer line', () => {
    const context = 'x'.repeat(MaxIntraLineDiffStringLength - 2)
    const before = `1${context}2`
    const after = `3${context}4`
    assert.deepEqual(relativeChanges(before, after), {
      stringARanges: [
        { location: 0, length: 1 },
        { location: before.length - 1, length: 1 },
      ],
      stringBRanges: [
        { location: 0, length: 1 },
        { location: after.length - 1, length: 1 },
      ],
    })
    assert.deepEqual(getDiffTokens(before, `${after}5`), {
      before: {},
      after: {},
    })
  })

  it('uses row coloring when the edit distance exceeds the work budget', () => {
    assert.deepEqual(getDiffTokens('a'.repeat(300), 'b'.repeat(300)), {
      before: {},
      after: {},
    })
  })
})
