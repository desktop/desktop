import assert from 'node:assert/strict'
import { after, before, describe, it, mock } from 'node:test'
import * as React from 'react'
import { ProjectType } from '../../../src/lib/editors/project-types'
import { fireEvent, render, screen, waitFor } from '../../helpers/ui/render'

/** Each test swaps this out to control what detection returns. */
let detect: () => Promise<ReadonlySet<ProjectType>> = async () => new Set()

mock.module('../../../src/lib/editors/lookup', {
  namedExports: {
    getAvailableEditors: async () => [
      { editor: 'Visual Studio Code', path: '/editors/code' },
      { editor: 'Xcode', path: '/editors/xcode' },
    ],
  },
})

mock.module('../../../src/lib/editors/project-scanner', {
  namedExports: { detectRepositoryProjectTypes: () => detect() },
})

async function renderDialog(repositoryPath: string | null = '/repo') {
  // Imported after the mocks are registered so the component picks them up.
  const { OpenWithExternalEditor } = await import(
    '../../../src/ui/open-with-external-editor/open-with-external-editor'
  )
  render(
    <OpenWithExternalEditor
      repositoryPath={repositoryPath}
      onDismissed={() => {}}
      onOpenWithEditor={async () => {}}
    />
  )
  // jsdom never marks the <dialog> as open, so its contents count as hidden.
  const select = screen.getByRole('combobox', {
    name: 'Select an editor',
    hidden: true,
  })
  assert.ok(select instanceof HTMLSelectElement)
  return select
}

describe('OpenWithExternalEditor editor suggestion', () => {
  // Dialog notifies the main process when it opens; there is no main process
  // in unit tests, so stub the IPC send like the other dialog tests do.
  let previousSend: (channel: string, ...args: any[]) => void
  before(async () => {
    const electron = await import('electron')
    previousSend = electron.ipcRenderer.send
    electron.ipcRenderer.send = () => {}
  })
  after(async () => {
    const electron = await import('electron')
    electron.ipcRenderer.send = previousSend
  })

  it('preselects the suggested editor and shows a hint', async () => {
    detect = async () => new Set<ProjectType>(['ios'])

    const select = await renderDialog()

    await waitFor(() => assert.equal(select.value, 'Xcode'))
    await screen.findByText('Suggested for this iOS project')
  })

  it('falls back to the first editor when detection fails', async () => {
    detect = async () => {
      throw new Error('scan failed')
    }

    const select = await renderDialog()

    await waitFor(() => assert.equal(select.value, 'Visual Studio Code'))
    assert.equal(screen.queryByText(/Suggested for/), null)
  })

  it('keeps the first editor when there is no suggestion', async () => {
    detect = async () => new Set<ProjectType>(['react-native', 'ios'])

    const select = await renderDialog()

    await waitFor(() => assert.equal(select.value, 'Visual Studio Code'))
    assert.equal(screen.queryByText(/Suggested for/), null)
  })

  it('clears the suggestion hint when the user changes editors', async () => {
    detect = async () => new Set<ProjectType>(['ios'])

    const select = await renderDialog()

    await waitFor(() => assert.equal(select.value, 'Xcode'))
    await screen.findByText('Suggested for this iOS project')

    fireEvent.change(select, { target: { value: 'Visual Studio Code' } })

    assert.equal(select.value, 'Visual Studio Code')
    assert.equal(screen.queryByText(/Suggested for/), null)
  })

  it('does not override a choice the user made before detection finished', async () => {
    let finishDetection: (types: ReadonlySet<ProjectType>) => void = () => {}
    detect = () =>
      new Promise<ReadonlySet<ProjectType>>(resolve => {
        finishDetection = resolve
      })

    const select = await renderDialog()
    await waitFor(() => assert.equal(select.value, 'Visual Studio Code'))

    // Pick a different option ('other' is the custom-editor entry) so React
    // really fires onChange, then let detection suggest Xcode.
    fireEvent.change(select, { target: { value: 'other' } })
    finishDetection(new Set<ProjectType>(['ios']))

    // Give the pending suggestion a chance to (wrongly) apply.
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.equal(select.value, 'other')
    assert.equal(screen.queryByText(/Suggested for/), null)
  })
})
