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

function TestList() {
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
    />
  )
}

describe('regex filter mode', () => {
  it('shows status and invalid state without replacing the input', () => {
    render(<TestList />)
    const input = screen.getByRole('textbox')
    input.focus()

    fireEvent.change(input, { target: { value: '/^main' } })
    const status = document.getElementById(
      input.getAttribute('aria-describedby') ?? ''
    )
    assert.ok(status?.textContent?.includes('case sensitive'))
    assert.strictEqual(screen.getByRole('textbox'), input)
    assert.strictEqual(document.activeElement, input)

    fireEvent.change(input, { target: { value: '/[' } })
    assert.strictEqual(input.getAttribute('aria-invalid'), 'true')

    fireEvent.change(input, { target: { value: 'main' } })
    assert.strictEqual(input.getAttribute('aria-invalid'), 'false')
    assert.strictEqual(input.getAttribute('aria-describedby'), null)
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
