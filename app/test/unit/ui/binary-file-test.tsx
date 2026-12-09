import { render, screen, fireEvent, waitFor } from '../../helpers/ui/render'
import assert from 'node:assert'
import { describe, it } from 'node:test'
import * as React from 'react'
import { join } from 'path'
import { Repository } from '../../../src/models/repository'
import { BinaryFile } from '../../../src/ui/diff/binary-file'
import { RevealInFileManagerLabel } from '../../../src/ui/lib/context-menu'
import { openFile } from '../../../src/ui/lib/open-file'
import { shell } from '../../../src/lib/app-shell'
import type { Dispatcher } from '../../../src/ui/dispatcher'

const repository = new Repository('/repo', 1, null, false)
const dispatcher = {
  postError: async (_error: Error): Promise<void> => {
    assert.fail('Unexpected opening error')
  },
} as Dispatcher

describe('binary file opening', () => {
  for (const path of [
    'program.exe',
    'script.CMD',
    'script.bat',
    'script.sh',
    'shortcut.LnK',
  ]) {
    it(`labels and activates ${path} as a file-manager reveal on Windows`, async t => {
      const windows = __WIN32__
      Object.assign(globalThis, { __WIN32__: true })
      t.after(() => Object.assign(globalThis, { __WIN32__: windows }))
      const openPath = t.mock.method(shell, 'openPath', async () => '')
      const reveal = t.mock.method(shell, 'showItemInFolder', () => {})
      render(
        <BinaryFile
          repository={repository}
          path={path}
          onOpenBinaryFile={fullPath => openFile(fullPath, dispatcher)}
        />
      )

      assert.strictEqual(
        screen.queryByRole('button', {
          name: 'Open file in external program.',
        }),
        null
      )
      fireEvent.click(
        screen.getByRole('button', { name: RevealInFileManagerLabel })
      )

      await waitFor(() => assert.strictEqual(reveal.mock.callCount(), 1))
      assert.deepStrictEqual(reveal.mock.calls[0].arguments, [
        join(repository.path, path),
      ])
      assert.strictEqual(openPath.mock.callCount(), 0)
    })
  }

  it('rechecks the current path when activating an existing binary affordance', async t => {
    const windows = __WIN32__
    Object.assign(globalThis, { __WIN32__: true })
    t.after(() => Object.assign(globalThis, { __WIN32__: windows }))
    const openPath = t.mock.method(shell, 'openPath', async () => '')
    const reveal = t.mock.method(shell, 'showItemInFolder', () => {})
    const props = {
      repository,
      onOpenBinaryFile: (fullPath: string) => openFile(fullPath, dispatcher),
    }
    const view = render(<BinaryFile {...props} path="data.bin" />)
    const button = screen.getByRole('button', {
      name: 'Open file in external program.',
    })

    fireEvent.click(button)
    await waitFor(() => assert.strictEqual(openPath.mock.callCount(), 1))
    view.rerender(<BinaryFile {...props} path="shortcut.lnk" />)
    fireEvent.click(button)

    await waitFor(() => assert.strictEqual(reveal.mock.callCount(), 1))
    assert.strictEqual(openPath.mock.callCount(), 1)
    assert.strictEqual(button.textContent, RevealInFileManagerLabel)
  })

  it('preserves non-Windows binary opening', async t => {
    const windows = __WIN32__
    Object.assign(globalThis, { __WIN32__: false })
    t.after(() => Object.assign(globalThis, { __WIN32__: windows }))
    const openPath = t.mock.method(shell, 'openPath', async () => '')
    const reveal = t.mock.method(shell, 'showItemInFolder', () => {})
    render(
      <BinaryFile
        repository={repository}
        path="script.sh"
        onOpenBinaryFile={fullPath => openFile(fullPath, dispatcher)}
      />
    )

    fireEvent.click(
      screen.getByRole('button', { name: 'Open file in external program.' })
    )

    await waitFor(() => assert.strictEqual(openPath.mock.callCount(), 1))
    assert.strictEqual(reveal.mock.callCount(), 0)
  })
})
