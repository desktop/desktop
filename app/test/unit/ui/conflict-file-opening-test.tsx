import { render, screen, fireEvent, waitFor } from '../../helpers/ui/render'
import assert from 'node:assert'
import { before, describe, it, mock } from 'node:test'
import * as React from 'react'
import { join } from 'path'
import { Repository } from '../../../src/models/repository'
import {
  AppFileStatusKind,
  GitStatusEntry,
  UnmergedEntrySummary,
} from '../../../src/models/status'
import type { IMenuItem } from '../../../src/lib/menu-item'
import type { Dispatcher } from '../../../src/ui/dispatcher'
import { shell } from '../../../src/lib/app-shell'
import {
  OpenWithDefaultProgramLabel,
  RevealInFileManagerLabel,
} from '../../../src/ui/lib/context-menu'

let renderUnmergedFile: typeof import('../../../src/ui/lib/conflicts/unmerged-file').renderUnmergedFile
let menu: ReadonlyArray<IMenuItem> = []

before(async () => {
  mock.module('../../../src/lib/menu-item.ts', {
    namedExports: {
      showContextualMenu: async (items: ReadonlyArray<IMenuItem>) => {
        menu = items
      },
    },
  })
  ;({ renderUnmergedFile } = await import(
    '../../../src/ui/lib/conflicts/unmerged-file'
  ))
})

const repository = new Repository('/repo', 1, null, false)
const dispatcher = {
  postError: async (_error: Error): Promise<void> => {
    assert.fail('Unexpected opening error')
  },
} as Dispatcher

describe('conflict file opening', () => {
  for (const path of ['shortcut.LNK', 'notes.txt']) {
    it(`preserves editor/reveal actions and guards default opening for ${path}`, async t => {
      const windows = __WIN32__
      Object.assign(globalThis, { __WIN32__: true })
      t.after(() => Object.assign(globalThis, { __WIN32__: windows }))
      const openPath = t.mock.method(shell, 'openPath', async () => '')
      const reveal = t.mock.method(shell, 'showItemInFolder', () => {})
      const editor = t.mock.fn()
      render(
        <ul>
          {renderUnmergedFile({
            repository,
            path,
            status: {
              kind: AppFileStatusKind.Conflicted,
              conflictMarkerCount: 1,
              entry: {
                kind: 'conflicted',
                action: UnmergedEntrySummary.BothModified,
                us: GitStatusEntry.UpdatedButUnmerged,
                them: GitStatusEntry.UpdatedButUnmerged,
              },
            },
            resolvedExternalEditor: 'Test Editor',
            openFileInExternalEditor: editor,
            dispatcher,
            isFileResolutionOptionsMenuOpen: false,
            setIsFileResolutionOptionsMenuOpen: () => {},
          })}
        </ul>
      )

      fireEvent.click(screen.getByRole('button', { name: /Test Editor/ }))
      assert.deepStrictEqual(editor.mock.calls[0].arguments, [
        join(repository.path, path),
      ])
      assert.strictEqual(openPath.mock.callCount(), 0)
      fireEvent.click(
        screen.getByRole('button', { name: 'File resolution options' })
      )
      const openItem = menu.find(
        item => item.label === OpenWithDefaultProgramLabel
      )
      assert.ok(openItem)
      assert.strictEqual(openItem.enabled, path === 'notes.txt')
      assert.ok(menu.find(item => item.label === RevealInFileManagerLabel))

      // Even invoking a disabled or stale menu action must not launch the file.
      openItem.action?.()
      await waitFor(() =>
        assert.strictEqual(
          path === 'notes.txt'
            ? openPath.mock.callCount()
            : reveal.mock.callCount(),
          1
        )
      )
      assert.strictEqual(
        openPath.mock.callCount(),
        path === 'notes.txt' ? 1 : 0
      )
    })
  }
})
