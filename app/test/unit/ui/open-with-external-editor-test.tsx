import assert from 'node:assert/strict'
import { before, beforeEach, describe, it, mock } from 'node:test'
import * as React from 'react'
import { Repository } from '../../../src/models/repository'
import { setRepositoryEditor } from '../../../src/lib/editors/repository-editor'
import { fireEvent, render, screen, waitFor } from '../../helpers/ui/render'

before(() => {
  mock.module('../../../src/lib/editors/lookup.ts', {
    namedExports: {
      getAvailableEditors: async () => [
        { editor: 'Visual Studio Code', path: '/editors/code' },
        { editor: 'Xcode', path: '/editors/xcode' },
      ],
    },
  })
})

beforeEach(() => localStorage.clear())

describe('Open With repository editor controls', () => {
  it('submits a named choice with the remember flag', async () => {
    const { OpenWithExternalEditor } = await import(
      '../../../src/ui/open-with-external-editor/open-with-external-editor'
    )
    const onOpen = mock.fn(async () => {})
    const dismissed = mock.fn()
    render(
      <OpenWithExternalEditor
        repository={new Repository('/repo', 1, null, false)}
        onDismissed={dismissed}
        onOpenWithEditor={onOpen}
      />
    )
    const open = screen.getByRole('button', { name: 'Open' })
    await waitFor(() => assert.equal(open.getAttribute('aria-disabled'), null))
    fireEvent.change(
      screen.getByRole('combobox', { name: 'Select an editor' }),
      {
        target: { value: 'Xcode' },
      }
    )
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Remember for this repository' })
    )
    fireEvent.click(open)

    await waitFor(() => assert.equal(dismissed.mock.callCount(), 1))
    assert.deepEqual(onOpen.mock.calls[0].arguments, [
      { kind: 'editor', editor: 'Xcode' },
      true,
    ])
  })

  it('preselects the saved editor and can reset it to automatic', async () => {
    const { OpenWithExternalEditor } = await import(
      '../../../src/ui/open-with-external-editor/open-with-external-editor'
    )
    const repository = new Repository('/repo', 1, null, false)
    setRepositoryEditor(repository, { kind: 'editor', editor: 'Xcode' })
    const onOpen = mock.fn(async () => {})
    render(
      <OpenWithExternalEditor
        repository={repository}
        onDismissed={() => {}}
        onOpenWithEditor={onOpen}
      />
    )
    const select = screen.getByRole('combobox', { name: 'Select an editor' })
    await waitFor(() => {
      assert.ok(select instanceof HTMLSelectElement)
      assert.equal(select.value, 'Xcode')
    })
    fireEvent.change(select, { target: { value: 'automatic' } })
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    await waitFor(() => assert.equal(onOpen.mock.callCount(), 1))
    assert.deepEqual(onOpen.mock.calls[0].arguments, [null, true])
  })

  it('shows launch errors and does not dismiss the dialog', async () => {
    const { OpenWithExternalEditor } = await import(
      '../../../src/ui/open-with-external-editor/open-with-external-editor'
    )
    const dismissed = mock.fn()
    render(
      <OpenWithExternalEditor
        repository={new Repository('/repo', 1, null, false)}
        onDismissed={dismissed}
        onOpenWithEditor={async () => {
          throw new Error('Editor launch failed')
        }}
      />
    )
    const open = screen.getByRole('button', { name: 'Open' })
    await waitFor(() => assert.equal(open.getAttribute('aria-disabled'), null))
    fireEvent.click(open)
    await screen.findByText('Editor launch failed')
    assert.equal(dismissed.mock.callCount(), 0)
  })
})
