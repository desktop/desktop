import memoizeOne from 'memoize-one'
import { RE2JS, RE2JSException } from 're2js'
import { IMatch, IMatches, match } from '../../lib/fuzzy-find'

/** The interpretation of text typed into a filter list. */
export type FilterQuery =
  | { readonly kind: 'fuzzy' }
  | {
      readonly kind: 'regex'
      readonly regex: RE2JS
      /** Whether the pattern can only ever match the empty string. */
      readonly zeroWidth: boolean
    }
  | { readonly kind: 'invalid' }

/**
 * Matches the source of a (valid) pattern made up solely of zero-width
 * constructs: anchors, word boundaries, empty groups, alternation, flag
 * groups and quantifiers. Such a pattern can never consume a character, so
 * it can never produce a highlight.
 */
const zeroWidthPatternRe =
  /^(?:\^|\$|\\[bBAz]|\(\?[imsU-]*[:)]|\(\?P?<\w+>|[()|*+?])*$/

/**
 * Parse filter text. A leading slash enables regex mode; a closing slash is
 * optional and /i opts into case-insensitive matching. Escaped trailing
 * slashes belong to the pattern.
 *
 * Patterns use RE2 syntax, which guarantees linear-time matching so that a
 * pathological pattern can't freeze the UI. Unsupported constructs such as
 * lookaround and backreferences are treated as invalid patterns.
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
  const flags =
    hasClosingSlash && text.endsWith('/i') ? RE2JS.CASE_INSENSITIVE : 0

  try {
    return {
      kind: 'regex',
      regex: RE2JS.compile(pattern, flags),
      zeroWidth: zeroWidthPatternRe.test(pattern),
    }
  } catch (error) {
    if (!(error instanceof RE2JSException)) {
      throw error
    }
    return { kind: 'invalid' }
  }
})

/** Whether the filter text is in regex mode (valid or not). */
export function isRegexFilterText(text: string | undefined) {
  return text !== undefined && text.startsWith('/')
}

function getRegexMatchIndices(text: string, regex: RE2JS) {
  const indices = new Array<number>()
  const matcher = regex.matcher(text)
  while (matcher.find()) {
    // Zero-width matches (e.g. `x*` between x's) have nothing to highlight.
    for (let i = matcher.start(); i < matcher.end(); i++) {
      indices.push(i)
    }
  }
  return indices
}

/**
 * Lazily compute highlight indices for a regex match.
 *
 * Patterns that can match zero-width (e.g. `x*`, `\b`, `$`) force a search
 * at nearly every character, which is far more expensive than testing
 * whether an item matches. Deferring the scan until a row actually renders
 * keeps filtering fast for large lists since only visible rows pay the cost.
 */
function createLazyRegexMatches(
  strings: ReadonlyArray<string>,
  regex: RE2JS
): IMatches {
  let title: ReadonlyArray<number> | undefined
  let subtitle: ReadonlyArray<number> | undefined

  return {
    get title() {
      return (title ??=
        strings.length > 0 ? getRegexMatchIndices(strings[0], regex) : [])
    },
    get subtitle() {
      return (subtitle ??=
        strings.length > 1 ? getRegexMatchIndices(strings[1], regex) : [])
    },
  }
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

  const { regex, zeroWidth } = query
  const matches = new Array<IMatch<T>>()
  for (const item of items) {
    const strings = getRegexText(item)
    if (!strings.some(s => regex.test(s))) {
      continue
    }

    matches.push({
      item,
      score: 1,
      matches: zeroWidth
        ? { title: [], subtitle: [] }
        : createLazyRegexMatches(strings, regex),
    })
  }
  return matches
}
