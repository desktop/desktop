import assert from 'node:assert'
import { describe, it } from 'node:test'
import * as React from 'react'
import { AugmentedSectionFilterList } from '../../../src/ui/lib/augmented-filter-list'
import { IFilterListItem } from '../../../src/ui/lib/filter-list'
import { matchChangesFilter } from '../../../src/ui/changes/filter-changes-logic'
import { render } from '../../helpers/ui/render'

describe('Changes regex filter list integration', () => {
  it('preserves regex case, combines status filters, and reports visible items', () => {
    const items: ReadonlyArray<IFilterListItem> = [
      'one.meta',
      'two.META',
      'three.txt',
    ].map(path => ({
      id: path,
      text: [path],
    }))
    let visible = items
    const onResultsChanged = (result: typeof visible) => {
      visible = result
    }
    const props = {
      groups: [{ identifier: 'files', items }],
      selectedItems: [],
      rowHeight: 28,
      invalidationProps: {},
      renderItem: (item: IFilterListItem) => <div>{item.id}</div>,
      onFilterListResultsChanged: onResultsChanged,
      matchItems: matchChangesFilter,
    }
    const view = render(
      <AugmentedSectionFilterList {...props} filterText={'/\\.META$'} />
    )
    assert.deepEqual(
      visible.map(item => item.id),
      ['two.META']
    )
    view.rerender(<AugmentedSectionFilterList {...props} filterText="" />)
    assert.deepEqual(visible, items)
    view.rerender(
      <AugmentedSectionFilterList {...props} filterText={'/\\.META$'} />
    )
    assert.deepEqual(
      visible.map(item => item.id),
      ['two.META']
    )

    view.rerender(
      <AugmentedSectionFilterList {...props} filterText={'/\\.meta$/i'} />
    )
    assert.deepEqual(
      visible.map(item => item.id),
      ['one.meta', 'two.META']
    )

    view.rerender(
      <AugmentedSectionFilterList
        {...props}
        filterText={'/\\.meta$/i'}
        filterMethod={item => item.id !== 'one.meta'}
      />
    )
    assert.deepEqual(
      visible.map(item => item.id),
      ['two.META']
    )

    view.rerender(<AugmentedSectionFilterList {...props} filterText="/[" />)
    assert.deepEqual(visible, [])
    view.rerender(<AugmentedSectionFilterList {...props} filterText="" />)
    assert.deepEqual(visible, items)
  })
})
