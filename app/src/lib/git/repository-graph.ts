import { git } from './core'
import { createLogParser } from './git-delimiter-parser'
import { Repository } from '../../models/repository'
import { CommitIdentity } from '../../models/commit-identity'

export interface IGraphCommitInput {
  readonly sha: string
  readonly shortSha: string
  readonly summary: string
  readonly author: CommitIdentity
  readonly parentSHAs: ReadonlyArray<string>
  readonly branches: ReadonlyArray<string>
  readonly tags: ReadonlyArray<string>
  readonly headBranch: string | null
}

const DEFAULT_GRAPH_COMMIT_LIMIT = 800

export function parseRefDecorations(refs: string): {
  readonly branches: ReadonlyArray<string>
  readonly tags: ReadonlyArray<string>
  readonly headBranch: string | null
} {
  const trimmed = refs.trim()
  if (trimmed.length === 0) {
    return { branches: [], tags: [], headBranch: null }
  }

  const inner = trimmed.replace(/^\(/, '').replace(/\)$/, '')
  const parts = inner.split(', ').filter(p => p.length > 0)
  const branches: string[] = []
  const tags: string[] = []
  let headBranch: string | null = null

  for (const part of parts) {
    if (part.startsWith('HEAD -> ')) {
      headBranch = part.substring('HEAD -> '.length)
      branches.push(headBranch)
    } else if (part.startsWith('tag: ')) {
      tags.push(part.substring('tag: '.length))
    } else if (part === 'HEAD') {
      continue
    } else {
      branches.push(part)
    }
  }

  return { branches, tags, headBranch }
}

/**
 * Load commits for the repository network graph (newest first, all refs).
 */
export async function getGraphCommits(
  repository: Repository,
  limit: number = DEFAULT_GRAPH_COMMIT_LIMIT
): Promise<ReadonlyArray<IGraphCommitInput>> {
  const { formatArgs, parse } = createLogParser({
    sha: '%H',
    shortSha: '%h',
    summary: '%s',
    author: '%an <%ae> %ad',
    parents: '%P',
    refs: '%D',
  })

  const args = [
    'log',
    '--all',
    '--date-order',
    `--max-count=${limit}`,
    '--date=raw',
    ...formatArgs,
    '--no-show-signature',
    '--no-color',
    '--',
  ]

  const result = await git(args, repository.path, 'getGraphCommits', {
    successExitCodes: new Set([0, 128]),
    encoding: 'buffer',
  })

  if (result.exitCode === 128) {
    return []
  }

  return parse(result.stdout).map(commit => {
    const { branches, tags, headBranch } = parseRefDecorations(
      commit.refs.toString()
    )
    return {
      sha: commit.sha.toString(),
      shortSha: commit.shortSha.toString(),
      summary: commit.summary.subarray(0, 100 * 1024).toString(),
      author: CommitIdentity.parseIdentity(commit.author.toString()),
      parentSHAs:
        commit.parents.length > 0 ? commit.parents.toString().split(' ') : [],
      branches,
      tags,
      headBranch,
    }
  })
}
