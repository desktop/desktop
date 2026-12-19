import { diffChars } from 'diff'

export interface IRange {
  /** The starting location for the range in UTF-16 code units. */
  readonly location: number

  /** The length of the range in UTF-16 code units. */
  readonly length: number
}

/** Bound both the input size and the edit-search work on the renderer thread. */
export const MaxIntraLineDiffStringLength = 32768
const MaxIntraLineEditLength = 256

/**
 * Get the disjoint changed ranges in a pair of lines. If the input exceeds
 * either budget, rely on row-level coloring rather than marking equal text.
 */
export function relativeChanges(
  stringA: string,
  stringB: string
): {
  stringARanges: ReadonlyArray<IRange>
  stringBRanges: ReadonlyArray<IRange>
} {
  const stringARanges = new Array<IRange>()
  const stringBRanges = new Array<IRange>()

  if (
    stringA.length > MaxIntraLineDiffStringLength ||
    stringB.length > MaxIntraLineDiffStringLength ||
    stringA === stringB
  ) {
    return { stringARanges, stringBRanges }
  }

  const changes = diffChars(stringA, stringB, {
    maxEditLength: MaxIntraLineEditLength,
  })
  if (changes === undefined) {
    return { stringARanges, stringBRanges }
  }

  let offsetA = 0
  let offsetB = 0
  for (const change of changes) {
    // jsdiff matches Unicode code points, but the renderer indexes strings
    // with UTF-16 offsets. Use the chunk's string length, not change.count.
    const length = change.value.length
    if (change.removed) {
      stringARanges.push({ location: offsetA, length })
    } else if (change.added) {
      stringBRanges.push({ location: offsetB, length })
    }
    if (!change.added) {
      offsetA += length
    }
    if (!change.removed) {
      offsetB += length
    }
  }

  return { stringARanges, stringBRanges }
}
