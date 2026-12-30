import { describe, it } from 'node:test'
import assert from 'node:assert'
import { AppFileStatusKind } from '../../src/models/status'
import { DiffSelectionType } from '../../src/models/diff'
import { WorkingDirectoryFileChange } from '../../src/models/status'
import { DiffSelection } from '../../src/models/diff'
import {
  applyFilterOptions,
  isCommittingFileHiddenByFilter,
  getNoResultsMessage,
  hasActiveFilters,
  applyFilters,
  matchChangesFilter,
} from '../../src/ui/changes/filter-changes-logic'
import { parseFilterQuery } from '../../src/ui/lib/filter-query'
import { IFileListFilterState } from '../../src/lib/app-state'
import { IChangesListItem } from '../../src/ui/changes/filter-changes-list'

// Helper function to create a test file
function createTestFile(
  path: string,
  kind:
    | AppFileStatusKind.New
    | AppFileStatusKind.Modified
    | AppFileStatusKind.Deleted,
  selectionType: DiffSelectionType
): WorkingDirectoryFileChange {
  const selection =
    selectionType === DiffSelectionType.Partial
      ? DiffSelection.fromInitialSelection(
          DiffSelectionType.All
        ).withLineSelection(0, false)
      : DiffSelection.fromInitialSelection(
          selectionType as DiffSelectionType.All | DiffSelectionType.None
        )
  return new WorkingDirectoryFileChange(path, { kind }, selection)
}

// Helper function to create a test changes list item
function createTestItem(
  path: string,
  status:
    | AppFileStatusKind.New
    | AppFileStatusKind.Modified
    | AppFileStatusKind.Deleted,
  selectionType: DiffSelectionType
): IChangesListItem {
  const change = createTestFile(path, status, selectionType)
  return {
    id: path,
    text: [path],
    change,
  }
}

describe('filter-changes-logic', () => {
  describe('regex file filters', () => {
    const items = [
      'Assets/Scripts/assets/dynamic_sprites/DynamicSpriteCreator.cs',
      'Assets/Sprite.meta',
      'Assets/Other.META',
      'Assets/Sprite.meta.backup',
      'src/123.ts',
    ].map(path => ({ id: path, text: [path] }))

    it('preserves fuzzy search without a leading slash', () => {
      assert.ok(
        matchChangesFilter('meta', items).some(
          result =>
            result.item.id ===
            'Assets/Scripts/assets/dynamic_sprites/DynamicSpriteCreator.cs'
        )
      )
      assert.deepEqual(
        matchChangesFilter('src/123', items).map(result => result.item.id),
        ['src/123.ts']
      )
    })

    it('matches exact extensions with an optional closing delimiter', () => {
      for (const query of ['/\\.meta$', '/\\.meta$/']) {
        assert.deepEqual(
          matchChangesFilter(query, items).map(result => result.item.id),
          ['Assets/Sprite.meta']
        )
      }
    })

    it('opts into case insensitive matching with /i', () => {
      assert.deepEqual(
        matchChangesFilter('/\\.meta$/i', items).map(result => result.item.id),
        ['Assets/Sprite.meta', 'Assets/Other.META']
      )
      assert.deepEqual(
        matchChangesFilter('/\\.META$', items).map(result => result.item.id),
        ['Assets/Other.META']
      )
    })

    it('preserves case-sensitive escapes and supports full paths', () => {
      assert.deepEqual(
        matchChangesFilter('/^src/\\d+\\.ts$', items).map(
          result => result.item.id
        ),
        ['src/123.ts']
      )
      assert.deepEqual(
        matchChangesFilter('/\\D+\\.ts$', items).map(result => result.item.id),
        []
      )
    })

    it('keeps escaped trailing slashes in the expression', () => {
      const paths = ['src/', 'src/i', 'src\\', 'SRC\\'].map(path => ({
        id: path,
        text: [path],
      }))
      assert.deepEqual(
        matchChangesFilter('/^src\\/', paths).map(result => result.item.id),
        ['src/', 'src/i']
      )
      assert.deepEqual(
        matchChangesFilter('/^src\\/i', paths).map(result => result.item.id),
        ['src/i']
      )
      assert.deepEqual(
        matchChangesFilter('/^src\\\\/i', paths).map(result => result.item.id),
        ['src\\', 'SRC\\']
      )
    })

    it('highlights all nonempty matches and resets matching for each file', () => {
      const paths = ['a.meta.meta', 'b.meta'].map(path => ({
        id: path,
        text: [path],
      }))
      assert.deepEqual(
        matchChangesFilter('/\\.meta', paths).map(result => result.matches),
        [
          { title: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], subtitle: [] },
          { title: [1, 2, 3, 4, 5], subtitle: [] },
        ]
      )
    })

    it('includes zero-width matches without looping or inventing highlights', () => {
      assert.deepEqual(
        matchChangesFilter('/^', items).map(result => ({
          path: result.item.id,
          matches: result.matches.title,
        })),
        items.map(item => ({ path: item.id, matches: [] }))
      )
      assert.strictEqual(matchChangesFilter('/', items).length, items.length)
    })

    it('matches nothing for invalid or unsupported patterns instead of falling back to fuzzy matching', () => {
      for (const query of ['/[', '/(', '/\\', '/(?=Assets)', '/(a)\\1']) {
        const filter = parseFilterQuery(query)
        assert.strictEqual(filter.kind, 'invalid')
        assert.deepEqual(matchChangesFilter(query, items), [])
      }
      assert.strictEqual(parseFilterQuery('/\\.meta$/i').kind, 'regex')
    })
  })

  describe('applyFilterOptions', () => {
    describe('when no filters are active', () => {
      it('should show all files', () => {
        const filters: IFileListFilterState = {
          filterText: '',
          isIncludedInCommit: false,
          isExcludedFromCommit: false,
          isNewFile: false,
          isModifiedFile: false,
          isDeletedFile: false,
        }

        const newFile = createTestItem(
          'new.txt',
          AppFileStatusKind.New,
          DiffSelectionType.All
        )
        const modifiedFile = createTestItem(
          'modified.txt',
          AppFileStatusKind.Modified,
          DiffSelectionType.All
        )
        const deletedFile = createTestItem(
          'deleted.txt',
          AppFileStatusKind.Deleted,
          DiffSelectionType.All
        )

        assert.equal(applyFilterOptions(newFile, filters), true)
        assert.equal(applyFilterOptions(modifiedFile, filters), true)
        assert.equal(applyFilterOptions(deletedFile, filters), true)
      })
    })

    describe('when using AND logic', () => {
      it('should show files matching ALL active filters', () => {
        const filters: IFileListFilterState = {
          filterText: '',
          isIncludedInCommit: true,
          isExcludedFromCommit: false,
          isNewFile: true,
          isModifiedFile: false,
          isDeletedFile: false,
        }

        // Staged new file - matches both filters
        const stagedNewFile = createTestItem(
          'staged-new.txt',
          AppFileStatusKind.New,
          DiffSelectionType.All
        )
        // Unstaged new file - doesn't match included filter
        const unstagedNewFile = createTestItem(
          'unstaged-new.txt',
          AppFileStatusKind.New,
          DiffSelectionType.None
        )
        // Staged modified file - doesn't match new file filter
        const stagedModifiedFile = createTestItem(
          'staged-modified.txt',
          AppFileStatusKind.Modified,
          DiffSelectionType.All
        )

        assert.equal(applyFilterOptions(stagedNewFile, filters), true)
        assert.equal(applyFilterOptions(unstagedNewFile, filters), false)
        assert.equal(applyFilterOptions(stagedModifiedFile, filters), false)
      })

      it('should handle conflicting filters correctly', () => {
        const filters: IFileListFilterState = {
          filterText: '',
          isIncludedInCommit: true,
          isExcludedFromCommit: true, // Both can't be true at same time
          isNewFile: false,
          isModifiedFile: false,
          isDeletedFile: false,
        }

        const stagedFile = createTestItem(
          'staged.txt',
          AppFileStatusKind.Modified,
          DiffSelectionType.All
        )
        const unstagedFile = createTestItem(
          'unstaged.txt',
          AppFileStatusKind.Modified,
          DiffSelectionType.None
        )

        // No file can be both staged and unstaged
        assert.equal(applyFilterOptions(stagedFile, filters), false)
        assert.equal(applyFilterOptions(unstagedFile, filters), false)
      })

      it('should treat untracked files as new files', () => {
        const filters: IFileListFilterState = {
          filterText: '',
          isIncludedInCommit: false,
          isExcludedFromCommit: false,
          isNewFile: true,
          isModifiedFile: false,
          isDeletedFile: false,
        }

        const untrackedFile = {
          id: 'untracked.txt',
          text: ['untracked.txt'],
          change: new WorkingDirectoryFileChange(
            'untracked.txt',
            { kind: AppFileStatusKind.Untracked },
            DiffSelection.fromInitialSelection(DiffSelectionType.None)
          ),
        }

        assert.equal(applyFilterOptions(untrackedFile, filters), true)
      })

      it('should match excluded files when excluded filter is active', () => {
        const filters: IFileListFilterState = {
          filterText: '',
          isIncludedInCommit: false,
          isExcludedFromCommit: true,
          isNewFile: false,
          isModifiedFile: false,
          isDeletedFile: false,
        }

        const excludedFile = createTestItem(
          'excluded.txt',
          AppFileStatusKind.Modified,
          DiffSelectionType.None
        )
        const includedFile = createTestItem(
          'included.txt',
          AppFileStatusKind.Modified,
          DiffSelectionType.All
        )

        assert.equal(applyFilterOptions(excludedFile, filters), true)
        assert.equal(applyFilterOptions(includedFile, filters), false)
      })
    })
  })

  describe('isCommittingFileHiddenByFilter', () => {
    it('should return false when no filters are active', () => {
      const filters: IFileListFilterState = {
        filterText: '',
        isIncludedInCommit: false,
        isExcludedFromCommit: false,
        isNewFile: false,
        isModifiedFile: false,
        isDeletedFile: false,
      }

      const fileIds = ['file1', 'file2']
      const filteredItems = new Map([
        ['file1', {} as IChangesListItem],
        ['file2', {} as IChangesListItem],
      ])

      assert.equal(
        isCommittingFileHiddenByFilter(fileIds, filteredItems, 2, filters),
        false
      )
    })

    it('should return true when committing files not in filtered list', () => {
      const filters: IFileListFilterState = {
        filterText: '',
        isIncludedInCommit: true,
        isExcludedFromCommit: false,
        isNewFile: false,
        isModifiedFile: false,
        isDeletedFile: false,
      }

      const fileIds = ['file1', 'file2', 'file3']
      const filteredItems = new Map([
        ['file1', {} as IChangesListItem],
        ['file2', {} as IChangesListItem],
      ])

      assert.equal(
        isCommittingFileHiddenByFilter(fileIds, filteredItems, 5, filters),
        true
      )
    })

    it('should return false when all files remain visible after filtering', () => {
      const filters: IFileListFilterState = {
        filterText: 'src',
        isIncludedInCommit: false,
        isExcludedFromCommit: false,
        isNewFile: false,
        isModifiedFile: true,
        isDeletedFile: false,
      }

      const fileIds = ['file1', 'file2']
      const filteredItems = new Map([
        ['file1', {} as IChangesListItem],
        ['file2', {} as IChangesListItem],
      ])

      assert.equal(
        isCommittingFileHiddenByFilter(fileIds, filteredItems, 2, filters),
        false
      )
    })
  })

  describe('getNoResultsMessage', () => {
    it('should return undefined when no filters active', () => {
      const filters: IFileListFilterState = {
        filterText: '',
        isIncludedInCommit: false,
        isExcludedFromCommit: false,
        isNewFile: false,
        isModifiedFile: false,
        isDeletedFile: false,
      }

      assert.equal(getNoResultsMessage(filters), undefined)
    })

    it('should return message with text filter', () => {
      const filters: IFileListFilterState = {
        filterText: 'test',
        isIncludedInCommit: false,
        isExcludedFromCommit: false,
        isNewFile: false,
        isModifiedFile: false,
        isDeletedFile: false,
      }

      const message = getNoResultsMessage(filters)
      assert(message?.includes('"test"'))
    })

    it('should return message with multiple filters', () => {
      const filters: IFileListFilterState = {
        filterText: '',
        isIncludedInCommit: true,
        isExcludedFromCommit: false,
        isNewFile: true,
        isModifiedFile: false,
        isDeletedFile: false,
      }

      const message = getNoResultsMessage(filters)
      assert(message?.includes('Included in commit'))
      assert(message?.includes('New files'))
    })

    it('should format three or more filters with commas and and', () => {
      const filters: IFileListFilterState = {
        filterText: 'src',
        isIncludedInCommit: true,
        isExcludedFromCommit: false,
        isNewFile: false,
        isModifiedFile: true,
        isDeletedFile: true,
      }

      assert.equal(
        getNoResultsMessage(filters),
        `Sorry, I can't find any changed files matching the following filters: "src", Included in commit, Modified files, and Deleted files`
      )
    })
  })

  describe('hasActiveFilters', () => {
    it('should return false when no text or filter options are active', () => {
      const filters: IFileListFilterState = {
        filterText: '',
        isIncludedInCommit: false,
        isExcludedFromCommit: false,
        isNewFile: false,
        isModifiedFile: false,
        isDeletedFile: false,
      }

      assert.equal(hasActiveFilters(filters), false)
    })

    it('should return true when either text or filter options are active', () => {
      assert.equal(
        hasActiveFilters({
          filterText: 'src',
          isIncludedInCommit: false,
          isExcludedFromCommit: false,
          isNewFile: false,
          isModifiedFile: false,
          isDeletedFile: false,
        }),
        true
      )

      assert.equal(
        hasActiveFilters({
          filterText: '',
          isIncludedInCommit: false,
          isExcludedFromCommit: false,
          isNewFile: false,
          isModifiedFile: true,
          isDeletedFile: false,
        }),
        true
      )
    })
  })

  describe('applyFilters', () => {
    it('should bypass filter logic when the changes filter is hidden', () => {
      const item = createTestItem(
        'deleted.txt',
        AppFileStatusKind.Deleted,
        DiffSelectionType.All
      )

      const filters: IFileListFilterState = {
        filterText: '',
        isIncludedInCommit: false,
        isExcludedFromCommit: false,
        isNewFile: true,
        isModifiedFile: false,
        isDeletedFile: false,
      }

      assert.equal(applyFilters(item, false, filters), true)
      assert.equal(applyFilters(item, true, filters), false)
    })
  })
})
