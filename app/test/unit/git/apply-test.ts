import { describe, it, TestContext } from 'node:test'
import assert from 'node:assert'
import {
  setupEmptyRepository,
  setupFixtureRepository,
} from '../../helpers/repositories'
import { Repository } from '../../../src/models/repository'
import {
  getWorkingDirectoryDiff,
  discardChangesFromSelection,
} from '../../../src/lib/git'
import { applyPatchToIndex } from '../../../src/lib/git/apply'
import {
  WorkingDirectoryFileChange,
  AppFileStatusKind,
} from '../../../src/models/status'
import {
  DiffSelection,
  DiffSelectionType,
  ITextDiff,
} from '../../../src/models/diff'
import { findInteractiveDiffRange } from '../../../src/ui/diff/diff-explorer'
import { readFile, writeFile } from 'fs/promises'
import * as Path from 'path'
import { structuredPatch } from 'diff'
import { exec } from 'dugite'

describe('git/apply', () => {
  describe('with similar lines in several places', () => {
    const fileName = 'file.txt'
    const block = ['start', 'a', 'b', 'c', 'end']
    const added = Array.from({ length: 10 }, (_, i) => `added ${i}`)
    const lines = [
      ...Array.from({ length: 10 }, (_, i) => `line ${i}`),
      ...Array.from({ length: 6 }, () => block).flat(),
    ]

    const insert = (to: ReadonlyArray<string>, index: number, line: string) => [
      ...to.slice(0, index),
      line,
      ...to.slice(index),
    ]

    const toText = (from: ReadonlyArray<string>) => from.join('\n') + '\n'

    /** Changes a file and selects the given lines of the diff. */
    async function setupChange(
      t: TestContext,
      before: ReadonlyArray<string>,
      after: ReadonlyArray<string>,
      selectedLines: ReadonlyArray<string>,
      config: Readonly<Record<string, string>> = {}
    ) {
      const repository = await setupEmptyRepository(t)
      const path = Path.join(repository.path, fileName)

      const allConfig = { 'core.autocrlf': 'false', ...config }
      for (const [name, value] of Object.entries(allConfig)) {
        await exec(['config', name, value], repository.path)
      }

      await writeFile(path, toText(before))
      await exec(['add', fileName], repository.path)
      await exec(['commit', '-m', 'Add file'], repository.path)
      await writeFile(path, toText(after))

      const file = new WorkingDirectoryFileChange(
        fileName,
        { kind: AppFileStatusKind.Modified },
        DiffSelection.fromInitialSelection(DiffSelectionType.None)
      )
      const diff = (await getWorkingDirectoryDiff(
        repository,
        file
      )) as ITextDiff

      let { selection } = file
      for (const hunk of diff.hunks) {
        for (const [index, line] of hunk.lines.entries()) {
          if (selectedLines.includes(line.text)) {
            selection = selection.withLineSelection(
              hunk.unifiedDiffStart + index,
              true
            )
          }
        }
      }

      return { repository, path, diff, file: file.withSelection(selection) }
    }

    async function getStagedText(repository: Repository) {
      const args = ['show', `:${fileName}`]
      return (await exec(args, repository.path)).stdout
    }

    it('stages a line in the right place', async t => {
      const { repository, file } = await setupChange(
        t,
        lines,
        [...added, ...insert(lines, 32, 'new')],
        ['+new']
      )

      await applyPatchToIndex(repository, file)

      assert.equal(
        await getStagedText(repository),
        toText(insert(lines, 32, 'new'))
      )
    })

    it('stages lines of several hunks in the right place', async t => {
      const changed = insert(insert(lines, 32, 'second'), 17, 'first')
      const { repository, file } = await setupChange(
        t,
        lines,
        [...added, ...changed],
        ['+first', '+second']
      )

      await applyPatchToIndex(repository, file)

      assert.equal(await getStagedText(repository), toText(changed))
    })

    // Without context lines, git starts to look one line before a removed line
    const ignoreWhitespaceConfig = {
      'diff.context': '0',
      'apply.ignoreWhitespace': 'change',
    }

    it('stages the removed line if another one only differs in whitespace', async t => {
      const { repository, file } = await setupChange(
        t,
        ['first', 'a b', 'a  b', 'last'],
        ['first', 'a b', 'new', 'last'],
        ['-a  b'],
        ignoreWhitespaceConfig
      )

      await applyPatchToIndex(repository, file)

      assert.equal(
        await getStagedText(repository),
        toText(['first', 'a b', 'last'])
      )
    })

    it('discards the added line if another one only differs in whitespace', async t => {
      const { repository, path, diff, file } = await setupChange(
        t,
        ['first', 'a b', 'old', 'last'],
        ['first', 'a b', 'a  b', 'last'],
        ['+a  b'],
        ignoreWhitespaceConfig
      )

      await discardChangesFromSelection(
        repository,
        fileName,
        diff,
        file.selection
      )

      assert.equal(
        await readFile(path, 'utf8'),
        toText(['first', 'a b', 'last'])
      )
    })

    it('discards a removed line in the right place', async t => {
      const before = insert(lines, 32, 'removed')
      const { repository, path, diff, file } = await setupChange(
        t,
        before,
        [...added, ...lines],
        ['-removed']
      )

      await discardChangesFromSelection(
        repository,
        fileName,
        diff,
        file.selection
      )

      assert.equal(await readFile(path, 'utf8'), toText([...added, ...before]))
    })

    it('discards lines of several hunks in the right place', async t => {
      const before = insert(lines, 32, 'removed')
      const { repository, path, diff, file } = await setupChange(
        t,
        before,
        [...added, ...insert(lines, 17, 'new')],
        ['+new', '-removed']
      )

      await discardChangesFromSelection(
        repository,
        fileName,
        diff,
        file.selection
      )

      assert.equal(await readFile(path, 'utf8'), toText([...added, ...before]))
    })
  })

  describe('discardChangesFromSelection()', () => {
    async function getDiff(repository: Repository, filePath: string) {
      const file = new WorkingDirectoryFileChange(
        filePath,
        { kind: AppFileStatusKind.Modified },
        DiffSelection.fromInitialSelection(DiffSelectionType.None)
      )
      return (await getWorkingDirectoryDiff(repository, file)) as ITextDiff
    }

    it('does not change the file when an empty selection is passed', async t => {
      const testRepoPath = await setupFixtureRepository(t, 'repo-with-changes')
      const repository = new Repository(testRepoPath, -1, null, false)

      const filePath = 'modified-file.md'
      const previousDiff = await getDiff(repository, filePath)

      await discardChangesFromSelection(
        repository,
        filePath,
        previousDiff,
        DiffSelection.fromInitialSelection(DiffSelectionType.None)
      )

      const diff = await getDiff(repository, filePath)

      assert.equal(diff.text, previousDiff.text)
    })

    it('discards all file changes when a full selection is passed', async t => {
      const testRepoPath = await setupFixtureRepository(t, 'repo-with-changes')
      const repository = new Repository(testRepoPath, -1, null, false)

      const filePath = 'modified-file.md'
      await discardChangesFromSelection(
        repository,
        filePath,
        await getDiff(repository, filePath),
        DiffSelection.fromInitialSelection(DiffSelectionType.All)
      )

      const diff = await getDiff(repository, filePath)

      // Check that the file has no local changes.
      assert.equal(diff.text, '')
      assert.equal(diff.hunks.length, 0)
    })

    it('re-adds a single removed line', async t => {
      const testRepoPath = await setupFixtureRepository(t, 'repo-with-changes')
      const repository = new Repository(testRepoPath, -1, null, false)

      const filePath = 'modified-file.md'
      const selection = DiffSelection.fromInitialSelection(
        DiffSelectionType.None
      ).withLineSelection(4, true)

      const previousContents = await readFile(
        Path.join(repository.path, filePath),
        'utf8'
      )

      await discardChangesFromSelection(
        repository,
        filePath,
        await getDiff(repository, filePath),
        selection
      )

      const fileContents = await readFile(
        Path.join(repository.path, filePath),
        'utf8'
      )

      assert.equal(
        getDifference(previousContents, fileContents),
        `@@ -7,0 +7,1 @@
+Aliquam leo ipsum, laoreet sed libero at, mollis pulvinar arcu. Nullam porttitor`
      )
    })

    it('re-adds a removed hunk', async t => {
      const testRepoPath = await setupFixtureRepository(t, 'repo-with-changes')
      const repository = new Repository(testRepoPath, -1, null, false)

      const filePath = 'modified-file.md'
      const diff = await getDiff(repository, filePath)
      const hunkRange = findInteractiveDiffRange(diff.hunks, 4)
      assert(hunkRange !== null)

      const selection = DiffSelection.fromInitialSelection(
        DiffSelectionType.None
      ).withRangeSelection(
        hunkRange.from,
        hunkRange.to - hunkRange.from + 1,
        true
      )

      const previousContents = await readFile(
        Path.join(repository.path, filePath),
        'utf8'
      )

      await discardChangesFromSelection(repository, filePath, diff, selection)

      const fileContents = await readFile(
        Path.join(repository.path, filePath),
        'utf8'
      )

      assert.equal(
        getDifference(previousContents, fileContents),
        `@@ -7,0 +7,4 @@
+Aliquam leo ipsum, laoreet sed libero at, mollis pulvinar arcu. Nullam porttitor
+nisl eget hendrerit vestibulum. Curabitur ornare id neque ac tristique. Cras in
+eleifend mi.
+`
      )
    })

    it('removes an added line', async t => {
      const testRepoPath = await setupFixtureRepository(t, 'repo-with-changes')
      const repository = new Repository(testRepoPath, -1, null, false)

      const filePath = 'modified-file.md'
      const selection = DiffSelection.fromInitialSelection(
        DiffSelectionType.None
      ).withLineSelection(16, true)

      const previousContents = await readFile(
        Path.join(repository.path, filePath),
        'utf8'
      )

      await discardChangesFromSelection(
        repository,
        filePath,
        await getDiff(repository, filePath),
        selection
      )

      const fileContents = await readFile(
        Path.join(repository.path, filePath),
        'utf8'
      )

      assert.equal(
        getDifference(previousContents, fileContents),
        `@@ -21,1 +21,0 @@
-nisl eget hendrerit vestibulum. Curabitur ornare id neque ac tristique. Cras in`
      )
    })

    it('removes an added hunk', async t => {
      const testRepoPath = await setupFixtureRepository(t, 'repo-with-changes')
      const repository = new Repository(testRepoPath, -1, null, false)

      const filePath = 'modified-file.md'
      const diff = await getDiff(repository, filePath)
      const hunkRange = findInteractiveDiffRange(diff.hunks, 16)
      assert(hunkRange !== null)
      const selection = DiffSelection.fromInitialSelection(
        DiffSelectionType.None
      ).withRangeSelection(
        hunkRange.from,
        hunkRange.to - hunkRange.from + 1,
        true
      )

      const previousContents = await readFile(
        Path.join(repository.path, filePath),
        'utf8'
      )

      await discardChangesFromSelection(
        repository,
        filePath,
        await getDiff(repository, filePath),
        selection
      )

      const fileContents = await readFile(
        Path.join(repository.path, filePath),
        'utf8'
      )

      assert.equal(
        getDifference(previousContents, fileContents),
        `@@ -20,4 +20,0 @@
-Aliquam leo ipsum, laoreet sed libero at, mollis pulvinar arcu. Nullam porttitor
-nisl eget hendrerit vestibulum. Curabitur ornare id neque ac tristique. Cras in
-eleifend mi.
-`
      )
    })
  })
})

/**
 * Returns a diff-style string with the line differences between two strings.
 */
function getDifference(before: string, after: string) {
  return structuredPatch(
    'before',
    'after',
    before.replace(/\r\n/g, '\n'),
    after.replace(/\r\n/g, '\n'),
    undefined,
    undefined,
    { context: 0 }
  )
    .hunks.flatMap(hunk => [
      `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
      ...hunk.lines,
    ])
    .join('\n')
}
