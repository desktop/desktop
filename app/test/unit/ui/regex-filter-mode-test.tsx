import assert from 'node:assert'
import { describe, it } from 'node:test'
import * as React from 'react'
import { Branch, BranchType } from '../../../src/models/branch'
import { Repository } from '../../../src/models/repository'
import { BranchList } from '../../../src/ui/branches/branch-list'
import { SectionFilterList } from '../../../src/ui/lib/section-filter-list'
import { IFilterListItem } from '../../../src/ui/lib/filter-list'
import { fireEvent, render, screen } from '../../helpers/ui/render'

interface ITestItem extends IFilterListItem {
  readonly id: string
}

function TestList(props: { readonly onResults: (count: number) => void }) {
  const [filterText, setFilterText] = React.useState('')
  const items: ReadonlyArray<ITestItem> = [
    { id: 'main', text: ['main'] },
    { id: 'feature', text: ['feature/x'] },
  ]
  return (
    <SectionFilterList<ITestItem>
      groups={[{ identifier: 'all', items }]}
      selectedItem={null}
      rowHeight={30}
      invalidationProps={{}}
      renderItem={item => <div>{item.id}</div>}
      filterText={filterText}
      onFilterTextChanged={setFilterText}
      placeholderText="Filter"
      onFilterListResultsChanged={props.onResults}
    />
  )
}

describe('regex filter mode', () => {
  it('filters with regexes and matches nothing for invalid patterns', () => {
    let count = -1
    render(<TestList onResults={c => (count = c)} />)
    const input = screen.getByRole('textbox')

    fireEvent.change(input, { target: { value: '/^main$' } })
    assert.strictEqual(count, 1)

    fireEvent.change(input, { target: { value: '/[' } })
    assert.strictEqual(count, 0)
    assert.strictEqual(input.getAttribute('aria-invalid'), null)
  })

  it('does not use regex text as a new branch name', () => {
    const names = new Array<string>()
    const branch = new Branch(
      'main',
      null,
      { sha: 'abc' },
      BranchType.Local,
      'refs/heads/main'
    )
    render(
      <BranchList
        repository={new Repository('/repo', 1, null, false)}
        defaultBranch={branch}
        currentBranch={branch}
        allBranches={[branch]}
        recentBranches={[]}
        selectedBranch={null}
        filterText="/^nope"
        onFilterTextChanged={() => {}}
        canCreateNewBranch={true}
        onCreateNewBranch={name => names.push(name)}
        getBranchAriaLabel={() => undefined}
        renderBranch={item => <div>{item.branch.name}</div>}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /create new branch/i }))
    assert.deepEqual(names, [''])
  })
})
