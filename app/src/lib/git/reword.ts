import { appendFile, mkdtemp, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import * as Path from 'path'
import { Commit } from '../../models/commit'
import { MultiCommitOperationKind } from '../../models/multi-commit-operation'
import { IMultiCommitOperationProgress } from '../../models/progress'
import { Repository } from '../../models/repository'
import { getTempFilePath } from '../file-system'
import { git } from './core'
import { getCommits } from './log'
import {
  abortRebase,
  getRebaseInternalState,
  rebaseInteractive,
  RebaseResult,
} from './rebase'
import { doMergeCommitsExistAfterCommit, revRange } from './rev-list'

export interface IRewordOptions {
  /** Whether to bypass commit hooks via `--no-verify`. */
  readonly noVerify?: boolean
  /** Whether to add a `Signed-off-by` trailer on the reworded commit. */
  readonly signOff?: boolean
  /** Progress callback for interactive rebase replays. */
  readonly progressCallback?: (progress: IMultiCommitOperationProgress) => void
}

function toShellSingleQuotedPath(filePath: string): string {
  const normalized = __WIN32__ ? filePath.replace(/\\/g, '/') : filePath
  return `'${normalized.replace(/'/g, "'\\''")}'`
}

/**
 * Retrieve the raw commit message (`%B`) for a single commit ref.
 * Returns null if the ref cannot be resolved.
 */
export async function getRawCommitMessage(
  repository: Repository,
  commitRef: string
): Promise<string | null> {
  const result = await git(
    ['log', '-1', '--format=%B', '--end-of-options', commitRef, '--'],
    repository.path,
    'getRawCommitMessage',
    { successExitCodes: new Set([0, 128]) }
  )
  return result.exitCode === 0 ? result.stdout.replace(/\n$/, '') : null
}

/**
 * Resolve the tree object SHA for a commit ref (`<ref>^{tree}`).
 * Returns null if the ref cannot be resolved.
 */
export async function getTreeSHA(
  repository: Repository,
  commitRef: string
): Promise<string | null> {
  const result = await git(
    ['rev-parse', '--verify', `${commitRef}^{tree}`],
    repository.path,
    'getTreeSHA',
    { successExitCodes: new Set([0, 128]) }
  )
  if (result.exitCode !== 0) {
    return null
  }
  const sha = result.stdout.trim()
  return sha.length > 0 ? sha : null
}

/**
 * Check whether `ancestorRef` is an ancestor of (or equal to) `descendantRef`.
 */
export async function isAncestorCommit(
  repository: Repository,
  ancestorRef: string,
  descendantRef: string
): Promise<boolean> {
  const result = await git(
    ['merge-base', '--is-ancestor', '--', ancestorRef, descendantRef],
    repository.path,
    'isAncestorCommit',
    { successExitCodes: new Set([0, 1, 128]) }
  )
  return result.exitCode === 0
}

/**
 * Edits the commit message of `targetCommit`.
 *
 * - If `targetCommit` is the current `HEAD`, runs
 *   `git commit --amend --only --allow-empty -F -` so staged index entries,
 *   unstaged working-tree edits, empty commits, and merge commit parents are
 *   all preserved untouched.
 * - Otherwise, runs an interactive rebase with a single `reword` instruction
 *   for `targetCommit` and `pick` for all subsequent commits, preserving `#`
 *   lines (`commit.cleanup=whitespace`) and empty commits (`--empty=keep`).
 *
 * @param repository - repository containing the commit
 * @param targetCommit - commit whose message will be edited
 * @param lastRetainedCommitRef - sha of the commit immediately before
 * `targetCommit`, or `null` when `targetCommit` is the root commit
 * @param commitMessage - formatted commit message (summary + optional body/trailers)
 */
export async function reword(
  repository: Repository,
  targetCommit: Commit,
  lastRetainedCommitRef: string | null,
  commitMessage: string,
  options?: IRewordOptions
): Promise<RebaseResult> {
  if (commitMessage.trim() === '') {
    throw new Error('[reword] Commit message cannot be empty.')
  }

  const headResult = await git(
    ['rev-parse', '--verify', 'HEAD'],
    repository.path,
    'rewordHead'
  )
  const currentHeadSha = headResult.stdout.trim()

  if (currentHeadSha === targetCommit.sha) {
    const args = ['commit', '--amend', '--only', '--allow-empty', '-F', '-']
    if (options?.noVerify) {
      args.push('--no-verify')
    }
    if (options?.signOff) {
      args.push('--signoff')
    }

    await git(args, repository.path, 'reword', {
      stdin: commitMessage,
    })

    return RebaseResult.CompletedWithoutError
  }

  if (
    targetCommit.isMergeCommit ||
    (await doMergeCommitsExistAfterCommit(repository, lastRetainedCommitRef))
  ) {
    throw new Error(
      'Unable to edit commit message. Editing an earlier commit replays all commits after it, and a merge commit cannot exist among those commits.'
    )
  }

  let todoPath: string | undefined
  let messagePath: string | undefined
  let emptyHooksDir: string | undefined

  try {
    const commits = await getCommits(
      repository,
      lastRetainedCommitRef === null
        ? undefined
        : revRange(lastRetainedCommitRef, 'HEAD')
    )

    if (commits.length === 0) {
      throw new Error(
        '[reword] Could not find commits in log for last retained commit ref.'
      )
    }

    let foundTarget = false
    todoPath = await getTempFilePath('rewordTodo')

    // Traversed oldest to newest for interactive rebase todo replay
    for (let i = commits.length - 1; i >= 0; i--) {
      const commit = commits[i]
      if (commit.sha === targetCommit.sha) {
        foundTarget = true
        await appendFile(todoPath, `reword ${commit.sha} ${commit.summary}\n`)
      } else {
        await appendFile(todoPath, `pick ${commit.sha} ${commit.summary}\n`)
      }
    }

    if (!foundTarget) {
      throw new Error(
        '[reword] Target commit was not found in the current branch history.'
      )
    }

    messagePath = await getTempFilePath('rewordCommitMessage')
    await writeFile(messagePath, commitMessage, 'utf8')

    if (options?.noVerify) {
      emptyHooksDir = await mkdtemp(
        Path.join(tmpdir(), 'desktop-reword-hooks-')
      )
    }

    const gitEditor = `cat ${toShellSingleQuotedPath(messagePath)} >`

    return await rebaseInteractive(
      repository,
      todoPath,
      lastRetainedCommitRef,
      {
        action: MultiCommitOperationKind.Reword,
        gitEditor,
        cleanup: 'whitespace',
        keepEmpty: true,
        noVerify: options?.noVerify,
        hooksPath: emptyHooksDir,
        progressCallback: options?.progressCallback,
        commits,
      }
    )
  } catch (e) {
    // If rebase failed mid-flight (e.g. a commit-msg hook rejected the message),
    // abort the leftover rebase state so the repository is not left detached.
    const rebaseState = await getRebaseInternalState(repository).catch(
      () => null
    )
    if (rebaseState !== null) {
      await abortRebase(repository).catch(abortErr =>
        log.warn('[reword] Failed aborting interrupted rebase', abortErr)
      )
    }
    throw e
  } finally {
    if (todoPath !== undefined) {
      await rm(todoPath, { recursive: true, force: true })
    }
    if (messagePath !== undefined) {
      await rm(messagePath, { recursive: true, force: true })
    }
    if (emptyHooksDir !== undefined) {
      await rm(emptyHooksDir, { recursive: true, force: true })
    }
  }
}
