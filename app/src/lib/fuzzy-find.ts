import * as fuzzAldrin from 'fuzzaldrin-plus'

import { compareDescending } from './compare'

function score(str: string, query: string, maxScore: number) {
  return fuzzAldrin.score(str, query) / maxScore
}

export interface IMatches {
  readonly title: ReadonlyArray<number>
  readonly subtitle: ReadonlyArray<number>
}

export interface IMatch<T> {
  /** `0 <= score <= 1` */
  score: number
  item: T
  matches: IMatches
}

export type KeyFunction<T> = (item: T) => ReadonlyArray<string>

/**
 * Filter and rank items by `query`. The first two text entries are
 * fuzzy-matched and highlighted (`title`, `subtitle`); further entries are
 * filter-only and match as plain substrings, because a match the user cannot
 * see highlighted must be obvious.
 */
export function match<T>(
  query: string,
  items: ReadonlyArray<T>,
  getKey: KeyFunction<T>
): ReadonlyArray<IMatch<T>> {
  // matching `query` against itself is a perfect match.
  const maxScore = score(query, query, 1)
  const lowerQuery = query.toLowerCase()
  const result = items
    .flatMap((item): IMatch<T>[] => {
      const itemTextArray = getKey(item)
      const matches = itemTextArray
        .slice(0, 2)
        .map(text => fuzzAldrin.match(text, query))
      const matchesHiddenKey = itemTextArray
        .slice(2)
        .some(text => text.toLowerCase().includes(lowerQuery))

      if (!matchesHiddenKey && !matches.some(m => m.length > 0)) {
        return []
      }

      return [
        {
          score: score(itemTextArray.join(''), query, maxScore),
          item,
          matches: {
            title: matches[0],
            subtitle: matches.length > 1 ? matches[1] : [],
          },
        },
      ]
    })
    .sort(({ score: left }, { score: right }) => compareDescending(left, right))

  return result
}
