import assert from 'node:assert'
import { it } from 'node:test'
import * as React from 'react'
import { render, screen, fireEvent } from '../../helpers/ui/render'
import {
  TabActions,
  TabActionsContext,
} from '../../../src/ui/repository-tabs/tab-actions'

it('renders icons alongside the full fetch and pull labels', () => {
  const dispatcher = {
    fetch: async () => {},
    pull: async () => {},
    refreshRepository: async () => {},
  }
  const view = render(
    <TabActionsContext.Provider value={dispatcher}>
      <TabActions repositories={[]} switching={false} />
    </TabActionsContext.Provider>
  )
  fireEvent.click(
    screen.getByRole('button', { name: /Fetch, pull and last results/ })
  )
  for (const label of ['Fetch all open tabs', 'Pull all open tabs']) {
    const text = screen.getByText(label)
    assert.equal(text.tagName, 'SPAN')
    assert.ok(text.previousElementSibling?.matches('svg.octicon'))
    assert.equal(text.parentElement?.tagName, 'BUTTON')
  }
  assert.ok(
    screen.getByText(/Skips local changes/).parentElement ===
      screen.getByText('Pull all open tabs')
  )
  view.unmount()
})
