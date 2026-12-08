import memoizeOne from 'memoize-one'
import { IMatch, match } from '../../lib/fuzzy-find'

/** The interpretation of text typed into a filter list. */
export type FilterQuery =
  | { readonly kind: 'fuzzy' }
  | { readonly kind: 'regex'; readonly regex: RegExp }
  | { readonly kind: 'invalid'; readonly message: string }

/**
 * Parse filter text. A leading slash enables regex mode; a closing slash is
 * optional and /i opts into case-insensitive matching. Escaped trailing
 * slashes belong to the pattern.
 */
export const parseFilterQuery = memoizeOne((text: string): FilterQuery => {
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

/** Whether the filter text is in regex mode (valid or not). */
export function isRegexFilterText(text: string | undefined) {
  return text !== undefined && text.startsWith('/')
}

/** A short description of the active regex mode, or null in fuzzy mode. */
export function getRegexFilterStatus(text: string): string | null {
  const query = parseFilterQuery(text)
  return query.kind === 'invalid'
    ? query.message
    : query.kind === 'regex'
    ? query.regex.ignoreCase
      ? 'Regex (case insensitive).'
      : 'Regex (case sensitive). Add /i to ignore case.'
    : null
}

function getRegexMatchIndices(text: string, regex: RegExp) {
  return Array.from(text.matchAll(regex)).flatMap(result =>
    Array.from({ length: result[0].length }, (_, i) => result.index + i)
  )
}

/**
 * Match items against filter text.
 *
 * Plain text is fuzzy matched (case-insensitively) and sorted by score. Regex
 * text matches when any of the item's strings match, preserving item order.
 * Matches in the first and second strings are highlighted as title and
 * subtitle respectively. Invalid patterns match nothing.
 *
 * @param getRegexText Optionally restricts the strings tested in regex mode.
 */
export function matchFilterItems<T>(
  text: string,
  items: ReadonlyArray<T>,
  getText: (item: T) => ReadonlyArray<string>,
  getRegexText: (item: T) => ReadonlyArray<string> = getText
): ReadonlyArray<IMatch<T>> {
  const query = parseFilterQuery(text)
  if (query.kind === 'fuzzy') {
    return match(text.toLowerCase(), items, getText)
  }
  if (query.kind === 'invalid') {
    return []
  }

  const regex = new RegExp(query.regex.source, `${query.regex.flags}g`)
  const matches = new Array<IMatch<T>>()
  for (const item of items) {
    const strings = getRegexText(item)
    if (!strings.some(s => query.regex.test(s))) {
      continue
    }

    matches.push({
      item,
      score: 1,
      matches: {
        title:
          strings.length > 0 ? getRegexMatchIndices(strings[0], regex) : [],
        subtitle:
          strings.length > 1 ? getRegexMatchIndices(strings[1], regex) : [],
      },
    })
  }
  return matches
}
