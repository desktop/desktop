import assert from 'node:assert'
import { describe, it } from 'node:test'
import * as React from 'react'
import { ChangesListFilterTextBox } from '../../../src/ui/changes/changes-list-filter-text-box'
import { AugmentedSectionFilterList } from '../../../src/ui/lib/augmented-filter-list'
import { IFilterListItem } from '../../../src/ui/lib/filter-list'
import { matchChangesFilter } from '../../../src/ui/changes/filter-changes-logic'
import { fireEvent, render, screen } from '../../helpers/ui/render'

describe('ChangesListFilterTextBox', () => {
  function Filter({ value = '' }: { readonly value?: string }) {
    const [text, setText] = React.useState(value)
    return (
      <ChangesListFilterTextBox
        value={text}
        onValueChanged={setText}
        onKeyDown={() => {}}
        onTextBoxRef={() => {}}
      />
    )
  }

  it('keeps syntax help visible when focus changes', () => {
    render(<Filter />)
    const input = screen.getByRole('textbox', { name: 'Filter changed files' })
    const help = screen.getByRole('status')
    assert.ok(help.textContent?.includes('/\\.meta$/i'))
    assert.strictEqual(input.getAttribute('aria-describedby'), help.id)

    fireEvent.focus(input)
    fireEvent.blur(input)
    assert.strictEqual(screen.getByRole('status'), help)
  })

  it('shows the active regex case mode even after losing focus', () => {
    render(<Filter value="/\.META$" />)
    const input = screen.getByRole('textbox')
    assert.ok(
      screen.getByRole('status').textContent?.includes('case sensitive')
    )

    fireEvent.change(input, { target: { value: '/\\.META$/i' } })
    fireEvent.blur(input)
    assert.ok(
      screen.getByRole('status').textContent?.includes('case insensitive')
    )
    assert.strictEqual(input.getAttribute('aria-invalid'), 'false')
  })

  it('exposes invalid regex accessibly and recovers when fixed or cleared', () => {
    render(<Filter value="/[" />)
    const input = screen.getByRole('textbox')
    assert.strictEqual(input.getAttribute('aria-invalid'), 'true')
    assert.ok(
      screen
        .getByRole('status')
        .textContent?.includes('Invalid regular expression')
    )
    assert.strictEqual(
      input.getAttribute('aria-describedby'),
      screen.getByRole('status').id
    )

    fireEvent.change(input, { target: { value: '/[a]' } })
    assert.strictEqual(input.getAttribute('aria-invalid'), 'false')
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    assert.strictEqual(input.getAttribute('value'), '')
    assert.strictEqual(input.getAttribute('aria-invalid'), 'false')
    assert.ok(screen.getByRole('status').textContent?.includes('Start with /'))
  })
})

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
