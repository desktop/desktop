import { IFileListFilterState } from '../../lib/app-state'
import { IChangesListItem } from './filter-changes-list'
import memoizeOne from 'memoize-one'
import { IMatch, match } from '../../lib/fuzzy-find'
import { IFilterListItem } from '../lib/filter-list'

type ChangesFilter =
  | { readonly kind: 'fuzzy' }
  | { readonly kind: 'regex'; readonly regex: RegExp }
  | { readonly kind: 'invalid'; readonly message: string }

/**
 * Parse a slash-prefixed file filter. A closing slash is optional; /i opts into
 * case-insensitive matching. Escaped trailing slashes belong to the pattern.
 */
export const parseChangesFilter = memoizeOne((text: string): ChangesFilter => {
  if (!text.startsWith('/')) {
    return { kind: 'fuzzy' }
  }

  const closingSlash = text.endsWith('/i')
    ? text.length - 2
    : text.endsWith('/')
    ? text.length - 1
    : -1
  let backslashes = 0
  for (let i = closingSlash - 1; i >= 0 && text[i] === '\\'; i--) {
    backslashes++
  }
  const hasClosingSlash = closingSlash > 0 && backslashes % 2 === 0
  const pattern = text.slice(1, hasClosingSlash ? closingSlash : undefined)
  const flags = hasClosingSlash && text.endsWith('/i') ? 'i' : ''

  try {
    return { kind: 'regex', regex: new RegExp(pattern, flags) }
  } catch (error) {
    if (!(error instanceof SyntaxError)) {
      throw error
    }
    return {
      kind: 'invalid',
      message:
        'Invalid regular expression. Check brackets, parentheses, and escapes.',
    }
  }
})

/** Match changed file paths, preserving file order in regex mode. */
export function matchChangesFilter<T extends IFilterListItem>(
  text: string,
  items: ReadonlyArray<T>
): ReadonlyArray<IMatch<T>> {
  const filter = parseChangesFilter(text)
  if (filter.kind === 'fuzzy') {
    return match(text.toLowerCase(), items, item => item.text)
  }
  if (filter.kind === 'invalid') {
    return []
  }

  const matches: IMatch<T>[] = []
  const regex = new RegExp(filter.regex.source, `${filter.regex.flags}g`)
  for (const item of items) {
    const path = item.text[0]
    const pathMatches = Array.from(path.matchAll(regex))
    if (pathMatches.length === 0) {
      continue
    }

    matches.push({
      item,
      score: 1,
      matches: {
        title: pathMatches.flatMap(result =>
          Array.from({ length: result[0].length }, (_, i) => result.index + i)
        ),
        subtitle: [],
      },
    })
  }
  return matches
}

/**
 * Apply filter options to determine if a file should be shown
 * Uses AND logic - file must satisfy ALL active filters
 * Note: This is applied after the filterText has been applied
 */
export function applyFilterOptions(
  item: IChangesListItem,
  filters: IFileListFilterState
): boolean {
  // If no filters are active, show all files
  if (countActiveFilterOptions(filters) === 0) {
    return true
  }

  const { change } = item

  if (filters.isIncludedInCommit && !change.isIncludedInCommit()) {
    return false
  }

  if (filters.isExcludedFromCommit && !change.isExcludedFromCommit()) {
    return false
  }

  if (filters.isNewFile && !change.isNew() && !change.isUntracked()) {
    return false
  }

  if (filters.isModifiedFile && !change.isModified()) {
    return false
  }

  if (filters.isDeletedFile && !change.isDeleted()) {
    return false
  }

  // File matches all active filters
  return true
}

/**
 * Check if any files being committed are hidden by the current filter
 * Memoized to avoid recalculating for the same inputs
 */
export const isCommittingFileHiddenByFilter = memoizeOne(
  (
    fileIdsIncludedInCommit: ReadonlyArray<string>,
    filteredItems: Map<string, IChangesListItem>,
    fileCount: number,
    filters: IFileListFilterState
  ): boolean => {
    // All possible files are present in the list (no active filters or all files match active filters)
    if (!hasActiveFilters(filters) || filteredItems.size === fileCount) {
      return false
    }

    // If filtered rows count is 1 and included for commit rows count is 2,
    // there is no way the included for commit rows are visible regardless of
    // what they are.
    if (fileIdsIncludedInCommit.length > filteredItems.size) {
      return true
    }

    // If we can find a file id included in the commit that does not exist in
    // the filtered items, then we are committing a hidden file.
    return fileIdsIncludedInCommit.some(fId => !filteredItems.get(fId))
  }
)

/**
 * Generate message when no files match filters
 */
export function getNoResultsMessage(
  filters: IFileListFilterState
): string | undefined {
  if (!hasActiveFilters(filters)) {
    return undefined
  }

  const filter = parseChangesFilter(filters.filterText)
  if (filter.kind === 'invalid') {
    return filter.message
  }

  const activeFilters: string[] = []

  if (filters.filterText) {
    activeFilters.push(`"${filters.filterText}"`)
  }

  if (filters.isIncludedInCommit) {
    activeFilters.push('Included in commit')
  }

  if (filters.isExcludedFromCommit) {
    activeFilters.push('Excluded from commit')
  }

  if (filters.isNewFile) {
    activeFilters.push('New files')
  }

  if (filters.isModifiedFile) {
    activeFilters.push('Modified files')
  }

  if (filters.isDeletedFile) {
    activeFilters.push('Deleted files')
  }

  if (activeFilters.length === 0) {
    return undefined
  }

  // Format the list with proper grammar (e.g., "A, B, and C")
  let filterList: string
  if (activeFilters.length === 1) {
    filterList = activeFilters[0]
  } else if (activeFilters.length === 2) {
    filterList = `${activeFilters[0]} and ${activeFilters[1]}`
  } else {
    const lastFilter = activeFilters[activeFilters.length - 1]
    const otherFilters = activeFilters.slice(0, -1)
    filterList = `${otherFilters.join(', ')}, and ${lastFilter}`
  }
  return `Sorry, I can't find any changed files matching the following filters: ${filterList}`
}

/**
 * Count the number of active filter options
 * Note: This does not include the filterText filter
 */
export function countActiveFilterOptions(
  filters: IFileListFilterState
): number {
  return [
    filters.isIncludedInCommit,
    filters.isNewFile,
    filters.isModifiedFile,
    filters.isDeletedFile,
    filters.isExcludedFromCommit,
  ].filter(Boolean).length
}

/**
 * Check if there are any active filters
 */
export function hasActiveFilters(filters: IFileListFilterState): boolean {
  return filters.filterText !== '' || countActiveFilterOptions(filters) > 0
}

/**
 * Apply filters to a changes list item
 * Memoized to avoid recalculating for the same inputs
 */
export const applyFilters = memoizeOne(
  (
    item: IChangesListItem,
    showChangesFilter: boolean,
    filters: IFileListFilterState
  ) => {
    if (!showChangesFilter) {
      return true
    }

    return applyFilterOptions(item, filters)
  }
)
