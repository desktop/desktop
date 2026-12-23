/**
 * Parse a `--test-shard` value (`index/total`, 1-based).
 */
export function parseShard(value) {
  const match = /^(\d+)\/(\d+)$/.exec(value)
  if (match === null) {
    throw new Error(
      `Invalid --test-shard value "${value}". Expected "<index>/<total>".`
    )
  }

  const index = Number.parseInt(match[1], 10)
  const total = Number.parseInt(match[2], 10)
  if (total < 1 || index < 1 || index > total) {
    throw new Error(
      `Invalid --test-shard value "${value}". Index must be between 1 and ${total}.`
    )
  }

  return { index, total }
}

/**
 * Extract `--test-shard` from CLI switches and return the remaining switches.
 */
export function extractShardArg(args) {
  const remaining = []
  let shard = null

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg.startsWith('--test-shard=')) {
      shard = parseShard(arg.slice('--test-shard='.length))
      continue
    }
    if (arg === '--test-shard') {
      if (i + 1 >= args.length) {
        throw new Error('Missing value for --test-shard.')
      }
      shard = parseShard(args[++i])
      continue
    }
    remaining.push(arg)
  }

  return { shard, remaining }
}

/**
 * Order files largest-first (deterministic path tie-breaker) and partition them
 * across shards using longest-processing-time-first (LPT) bin packing by file
 * size so every shard receives a balanced workload and starts heavy files first.
 */
export function selectShardFiles(entries, shard) {
  const sorted = [...entries].sort(
    (a, b) => b.size - a.size || a.path.localeCompare(b.path)
  )

  if (shard === null) {
    return sorted.map(e => e.path)
  }

  const buckets = Array.from({ length: shard.total }, () => ({
    size: 0,
    files: [],
  }))

  for (const entry of sorted) {
    let lightest = 0
    for (let i = 1; i < buckets.length; i++) {
      if (buckets[i].size < buckets[lightest].size) {
        lightest = i
      }
    }
    buckets[lightest].size += entry.size
    buckets[lightest].files.push(entry.path)
  }

  return buckets[shard.index - 1].files
}
