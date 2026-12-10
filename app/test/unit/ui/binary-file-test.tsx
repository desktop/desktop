import { render, screen, fireEvent } from '../../helpers/ui/render'
import assert from 'node:assert'
import { describe, it } from 'node:test'
import * as React from 'react'
import { join } from 'path'
import { Repository } from '../../../src/models/repository'
import { DiffType, ImageDiffType } from '../../../src/models/diff'
import {
  AppFileStatusKind,
  CommittedFileChange,
} from '../../../src/models/status'
import { BinaryFile } from '../../../src/ui/diff/binary-file'
import { SeamlessDiffSwitcher } from '../../../src/ui/diff/seamless-diff-switcher'
import { RevealInFileManagerLabel } from '../../../src/ui/lib/context-menu'
import { shell } from '../../../src/lib/app-shell'

const repository = new Repository('/repo', 1, null, false)

describe('binary file reveal', () => {
  it('reveals a binary file even when its name is not restricted', t => {
    const openPath = t.mock.method(shell, 'openPath', async () => '')
    const reveal = t.mock.method(shell, 'showItemInFolder', () => {})
    render(<BinaryFile repository={repository} path="data.bin" />)

    assert.strictEqual(
      screen.queryByRole('button', { name: 'Open file in external program.' }),
      null
    )
    fireEvent.click(
      screen.getByRole('button', { name: RevealInFileManagerLabel })
    )

    assert.strictEqual(reveal.mock.callCount(), 1)
    assert.deepStrictEqual(reveal.mock.calls[0].arguments, [
      join(repository.path, 'data.bin'),
    ])
    assert.strictEqual(openPath.mock.callCount(), 0)
  })

  it('does not reveal a stale binary file while the next diff is loading', t => {
    const reveal = t.mock.method(shell, 'showItemInFolder', () => {})
    const status = { kind: AppFileStatusKind.Modified } as const
    const first = new CommittedFileChange('first.bin', status, 'HEAD', 'HEAD^')
    const second = new CommittedFileChange(
      'second.bin',
      status,
      'HEAD',
      'HEAD^'
    )
    const diff = { kind: DiffType.Binary } as const
    const props = {
      repository,
      readOnly: true,
      imageDiffType: ImageDiffType.TwoUp,
      hideWhitespaceInDiff: false,
      showSideBySideDiff: false,
      showDiffCheckMarks: false,
      onChangeImageDiffType: () => {},
      onHideWhitespaceInDiffChanged: () => {},
    }
    const view = render(
      <SeamlessDiffSwitcher {...props} file={first} diff={diff} />
    )

    view.rerender(<SeamlessDiffSwitcher {...props} file={second} diff={null} />)
    fireEvent.click(
      screen.getByRole('button', { name: RevealInFileManagerLabel })
    )
    assert.strictEqual(reveal.mock.callCount(), 0)

    view.rerender(<SeamlessDiffSwitcher {...props} file={second} diff={diff} />)
    fireEvent.click(
      screen.getByRole('button', { name: RevealInFileManagerLabel })
    )
    assert.strictEqual(reveal.mock.callCount(), 1)
    assert.deepStrictEqual(reveal.mock.calls[0].arguments, [
      join(repository.path, second.path),
    ])
  })
})
