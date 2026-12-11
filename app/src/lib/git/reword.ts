import { randomUUID } from 'crypto'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import * as Path from 'path'
import { KnownAuthor } from '../../models/author'
import { Commit } from '../../models/commit'
import { GitAuthor } from '../../models/git-author'
import { MultiCommitOperationKind } from '../../models/multi-commit-operation'
import { IMultiCommitOperationProgress } from '../../models/progress'
import { Repository } from '../../models/repository'
import { git, IGitExecutionOptions } from './core'
import {
  getTrailerSeparatorCharacters,
  isCoAuthoredByTrailer,
  parseTrailers,
} from './interpret-trailers'
import { getCommits } from './log'
import {
  abortRebase,
  getRebaseInternalState,
  rebaseInteractive,
  RebaseResult,
} from './rebase'
import { GitResetMode, reset } from './reset'
import { doMergeCommitsExistAfterCommit, revRange } from './rev-list'
import { updateRefWithVerification } from './update-ref'

export interface IRewordOptions {
  /** Whether to bypass commit hooks via `--no-verify`. */
  readonly noVerify?: boolean
  /** Whether to add a `Signed-off-by` trailer on the reworded commit. */
  readonly signOff?: boolean
  /** Progress callback for interactive rebase replays. */
  readonly progressCallback?: (progress: IMultiCommitOperationProgress) => void
  readonly onHookProgress?: IGitExecutionOptions['onHookProgress']
  readonly onHookFailure?: IGitExecutionOptions['onHookFailure']
  readonly onTerminalOutputAvailable?: IGitExecutionOptions['onTerminalOutputAvailable']
}

export interface IRewordResult {
  readonly result: RebaseResult
  /**
   * The exact branch tip OID produced by this reword operation (captured from
   * `git commit --amend` stdout or the rebase's tagged reflog entry), or `null`
   * if the operation did not complete cleanly or the OID could not be verified.
   */
  readonly resultingTipSha: string | null
}

function parseFullCommitSHA(stdout: string): string | null {
  const match = /^\[[^\]]*\s([0-9a-f]{40,64})\]/m.exec(stdout)
  return match !== null ? match[1] : null
}

async function findRewordRebaseResultTip(
  repository: Repository,
  branchRef: string,
  reflogToken: string
): Promise<string | null> {
  const result = await git(
    [
      'log',
      '-g',
      '-n',
      '20',
      '--no-show-signature',
      '--format=%H%x00%gs',
      '--end-of-options',
      branchRef,
      '--',
    ],
    repository.path,
    'findRewordRebaseResultTip',
    { successExitCodes: new Set([0, 128]) }
  )
  if (result.exitCode !== 0) {
    return null
  }
  const finishPrefix = `${reflogToken} (finish):`
  for (const line of result.stdout.split(/\r?\n/)) {
    const sep = line.indexOf('\0')
    if (sep === -1) {
      continue
    }
    const sha = line.slice(0, sep).trim()
    const message = line.slice(sep + 1)
    if (message.startsWith(finishPrefix) && /^[0-9a-f]{40,64}$/.test(sha)) {
      return sha
    }
  }
  return null
}

async function hasInProgressRebase(repository: Repository): Promise<boolean> {
  if ((await getRebaseInternalState(repository)) !== null) {
    return true
  }
  for (const dir of ['rebase-merge', 'rebase-apply']) {
    const exists = await access(Path.join(repository.resolvedGitDir, dir))
      .then(() => true)
      .catch(() => false)
    if (exists) {
      return true
    }
  }
  return false
}

function toShellSingleQuotedPath(filePath: string): string {
  const normalized = __WIN32__ ? filePath.replace(/\\/g, '/') : filePath
  return `'${normalized.replace(/'/g, "'\\''")}'`
}

/**
 * Split a raw commit message (`%B`) into summary and description while
 * preserving meaningful leading indentation on the first line of the body.
 */
export function splitRawCommitMessage(rawMessage: string): {
  readonly summary: string
  readonly body: string
} {
  const normalized = rawMessage.replace(/\r\n/g, '\n').replace(/\n+$/, '')
  const newlineIndex = normalized.indexOf('\n')
  if (newlineIndex === -1) {
    return { summary: normalized, body: '' }
  }
  const summary = normalized.slice(0, newlineIndex)
  const remainder = normalized.slice(newlineIndex + 1)
  // Strip a single blank separator line between summary and body, keeping
  // any leading spaces/tabs on the first line of the body intact.
  const body = remainder.startsWith('\n') ? remainder.slice(1) : remainder
  return { summary, body }
}

/**
 * Parse a full untruncated commit message for prefilling the Edit Commit
 * Message dialog. Preserves leading body indentation and (when co-author UI is
 * enabled) extracts only valid `Co-authored-by` trailers from the trailing
 * trailer block while keeping malformed lines intact in the description.
 */
export async function extractEditableCommitMessage(
  repository: Repository,
  rawMessage: string,
  supportsCoAuthorInput: boolean
): Promise<{
  readonly summary: string
  readonly description: string
  readonly coAuthors: ReadonlyArray<KnownAuthor>
}> {
  const { summary, body } = splitRawCommitMessage(rawMessage)
  if (!supportsCoAuthorInput || body.length === 0) {
    return { summary, description: body, coAuthors: [] }
  }

  const parsedTrailers = await parseTrailers(repository, rawMessage, {
    noDivider: true,
  })
  const validCoAuthorValues = new Set<string>()
  const coAuthors: KnownAuthor[] = []
  const seenAuthors = new Set<string>()

  for (const trailer of parsedTrailers) {
    if (!isCoAuthoredByTrailer(trailer)) {
      continue
    }
    const parsed = GitAuthor.parse(trailer.value)
    if (parsed === null) {
      continue
    }
    validCoAuthorValues.add(trailer.value.trim())
    const key = `${parsed.name}\0${parsed.email}`
    if (!seenAuthors.has(key)) {
      seenAuthors.add(key)
      coAuthors.push({
        kind: 'known',
        name: parsed.name,
        email: parsed.email,
        username: null,
      })
    }
  }

  if (coAuthors.length === 0) {
    return { summary, description: body, coAuthors: [] }
  }

  // Only remove valid Co-authored-by trailer spans (including RFC822 folded
  // continuation lines and optional horizontal whitespace before the separator)
  // within the trailing trailer paragraph so prose and malformed lines stay intact.
  const separators = await getTrailerSeparatorCharacters(repository)
  const lines = body.split('\n')
  const isBlankLine = (line: string) => /^[ \t]*$/.test(line)
  let lastNonBlank = lines.length - 1
  while (lastNonBlank >= 0 && isBlankLine(lines[lastNonBlank])) {
    lastNonBlank--
  }
  let trailerBlockStart = lastNonBlank
  while (trailerBlockStart > 0 && !isBlankLine(lines[trailerBlockStart - 1])) {
    trailerBlockStart--
  }

  const coAuthorLineRe = /^co-authored-by[ \t]*(.)[ \t]*(.*)$/i
  const keptTrailing: string[] = []
  let i = trailerBlockStart
  while (i <= lastNonBlank) {
    let spanEnd = i + 1
    while (spanEnd <= lastNonBlank && /^[ \t]+\S/.test(lines[spanEnd])) {
      spanEnd++
    }
    const unfolded = [
      lines[i].trimEnd(),
      ...lines.slice(i + 1, spanEnd).map(l => l.trim()),
    ].join(' ')
    const match = coAuthorLineRe.exec(unfolded)
    if (
      match !== null &&
      separators.includes(match[1]) &&
      validCoAuthorValues.has(match[2].trim())
    ) {
      i = spanEnd
      continue
    }
    keptTrailing.push(...lines.slice(i, spanEnd))
    i = spanEnd
  }

  const prefixLines = lines.slice(0, trailerBlockStart)
  const combinedLines =
    keptTrailing.length === 0 ? prefixLines : [...prefixLines, ...keptTrailing]

  // Trim trailing blank separator lines left behind after removing trailers,
  // without altering leading indentation on the first line of the body.
  while (
    combinedLines.length > 0 &&
    isBlankLine(combinedLines[combinedLines.length - 1])
  ) {
    combinedLines.pop()
  }

  return {
    summary,
    description: combinedLines.join('\n'),
    coAuthors,
  }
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
    [
      'log',
      '-1',
      '--no-show-signature',
      '--format=%B',
      '--end-of-options',
      commitRef,
      '--',
    ],
    repository.path,
    'getRawCommitMessage',
    { successExitCodes: new Set([0, 128]) }
  )
  return result.exitCode === 0 ? result.stdout.replace(/\n$/, '') : null
}

/**
 * Resolve the current live `HEAD` commit OID directly from Git.
 */
export async function getHeadOID(
  repository: Repository
): Promise<string | null> {
  const result = await git(
    ['rev-parse', '--verify', 'HEAD'],
    repository.path,
    'getHeadOID',
    { successExitCodes: new Set([0, 128]) }
  )
  if (result.exitCode !== 0) {
    return null
  }
  const sha = result.stdout.trim()
  return sha.length > 0 ? sha : null
}

/**
 * Resolve the live symbolic ref of `HEAD` (e.g. `refs/heads/main`), or `null`
 * if `HEAD` is detached or cannot be resolved.
 */
export async function getSymbolicHead(
  repository: Repository
): Promise<string | null> {
  const result = await git(
    ['symbolic-ref', '-q', 'HEAD'],
    repository.path,
    'getSymbolicHead',
    { successExitCodes: new Set([0, 1, 128]) }
  )
  if (result.exitCode !== 0) {
    return null
  }
  const ref = result.stdout.trim()
  return ref.length > 0 ? ref : null
}

/**
 * Check whether `commitSha` is a shallow clone boundary (grafted root) in
 * `.git/shallow`. Rewriting a shallow boundary — either via `rebase -i --root`
 * for non-HEAD commits or `git commit --amend` for a depth-1 HEAD commit —
 * drops its truncated parent history and creates an orphan root commit.
 */
export async function isShallowBoundaryCommit(
  repository: Repository,
  commitSha: string
): Promise<boolean> {
  const pathResult = await git(
    ['rev-parse', '--git-path', 'shallow'],
    repository.path,
    'isShallowBoundaryCommit',
    { successExitCodes: new Set([0, 128]) }
  )
  if (pathResult.exitCode !== 0) {
    return false
  }
  const shallowPath = Path.resolve(repository.path, pathResult.stdout.trim())
  const contents = await readFile(shallowPath, 'utf8').catch(() => null)
  if (contents === null) {
    return false
  }
  return contents
    .split(/\r?\n/)
    .map(line => line.trim())
    .includes(commitSha)
}

/**
 * Resolve the canonical upstream ref (e.g. `refs/remotes/origin/main`) for a
 * local branch directly from Git config, avoiding short-name ambiguity when a
 * local branch shadows a remote-tracking name (e.g. local `origin/main`).
 */
export async function getUpstreamCanonicalRef(
  repository: Repository,
  branchName: string
): Promise<string | null> {
  const result = await git(
    ['for-each-ref', '--format=%(upstream)', '--', `refs/heads/${branchName}`],
    repository.path,
    'getUpstreamCanonicalRef',
    { successExitCodes: new Set([0, 128]) }
  )
  if (result.exitCode !== 0) {
    return null
  }
  const ref = result.stdout.trim()
  return ref.length > 0 ? ref : null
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
 * Atomically undo a completed commit-message edit by moving `refs/heads/<branchName>`
 * back to `undoSha` only if the ref is still at `expectedTipSha`, `HEAD` still
 * points symbolically to `refs/heads/<branchName>`, and the commit tree is
 * unchanged. Uses a prepared `git update-ref --stdin` transaction so concurrent
 * commits cannot be dropped in a TOCTOU window, while preserving the index and
 * working tree (equivalent to `git reset --soft`).
 */
export async function undoReword(
  repository: Repository,
  branchName: string,
  expectedTipSha: string,
  undoSha: string
): Promise<void> {
  const expectedRef = `refs/heads/${branchName}`
  await updateRefWithVerification(
    repository,
    expectedRef,
    expectedTipSha,
    undoSha,
    'undo commit message edit',
    async () => {
      const [liveSymbolicHead, currentTree, undoTree] = await Promise.all([
        getSymbolicHead(repository),
        getTreeSHA(repository, expectedTipSha),
        getTreeSHA(repository, undoSha),
      ])
      if (liveSymbolicHead !== expectedRef) {
        throw new Error(
          'Unable to undo commit message edit because the branch has changed since the edit completed.'
        )
      }
      if (
        currentTree === null ||
        undoTree === null ||
        currentTree !== undoTree
      ) {
        throw new Error(
          'Unable to undo commit message edit because the branch contents no longer match the state before the edit.'
        )
      }
    }
  )
}

/**
 * Edits the commit message of `targetCommit`.
 *
 * - If `targetCommit` is the current `HEAD`, runs
 *   `git commit --amend --only --allow-empty -F -` so staged index entries,
 *   unstaged working-tree edits, empty commits, and merge commit parents are
 *   all preserved untouched. Verifies `HEAD^{tree}` is unchanged afterward so
 *   a `pre-commit` hook cannot silently absorb working-tree edits.
 * - Otherwise, runs an interactive rebase with a single `reword` instruction
 *   for `targetCommit` and `pick` for all subsequent commits, preserving
 *   verbatim commit messages (`commit.cleanup=verbatim`, so `#` lines and
 *   untouched descendant formatting remain intact) and empty commits
 *   (`--empty=keep`).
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
): Promise<IRewordResult> {
  if (commitMessage.trim() === '') {
    throw new Error('[reword] Commit message cannot be empty.')
  }

  if (await isShallowBoundaryCommit(repository, targetCommit.sha)) {
    throw new Error(
      'Unable to edit commit message for a shallow clone boundary commit because its parent history is not present locally.'
    )
  }

  const currentHeadSha = await getHeadOID(repository)
  if (currentHeadSha === null) {
    throw new Error('[reword] Could not resolve HEAD.')
  }

  if (currentHeadSha === targetCommit.sha) {
    const treeBefore = await getTreeSHA(repository, 'HEAD')
    let emptyHooksDir: string | undefined
    try {
      const args: string[] = ['-c', 'core.abbrev=no']
      if (options?.noVerify) {
        // Git's `--no-verify` skips `pre-commit` and `commit-msg`, but still
        // runs `prepare-commit-msg`. Override `core.hooksPath` with an empty
        // directory to disable hooks consistently with the non-HEAD path.
        emptyHooksDir = await mkdtemp(
          Path.join(tmpdir(), 'github-desktop-reword-hooks-')
        )
        args.push('-c', `core.hooksPath=${emptyHooksDir}`)
      }
      args.push(
        'commit',
        '--amend',
        '--only',
        '--allow-empty',
        '--cleanup=verbatim',
        '-F',
        '-'
      )
      if (options?.noVerify) {
        args.push('--no-verify')
      }
      if (options?.signOff) {
        args.push('--signoff')
      }

      const messageStdin = commitMessage.endsWith('\n')
        ? commitMessage
        : `${commitMessage}\n`
      const amendResult = await git(args, repository.path, 'reword', {
        stdin: messageStdin,
        interceptHooks: options?.noVerify
          ? undefined
          : [
              'pre-commit',
              'prepare-commit-msg',
              'commit-msg',
              'post-commit',
              'post-rewrite',
              'pre-auto-gc',
            ],
        onHookProgress: options?.onHookProgress,
        onHookFailure: options?.onHookFailure,
        onTerminalOutputAvailable: options?.onTerminalOutputAvailable,
      })

      const resultingTipSha = parseFullCommitSHA(amendResult.stdout)
      const treeAfter = await getTreeSHA(repository, resultingTipSha ?? 'HEAD')
      if (treeBefore !== null && treeAfter !== treeBefore) {
        await reset(repository, GitResetMode.Soft, currentHeadSha)
        throw new Error(
          'Unable to edit commit message because a Git hook modified the commit contents. The edit was rolled back to avoid absorbing uncommitted changes.'
        )
      }

      return {
        result: RebaseResult.CompletedWithoutError,
        resultingTipSha,
      }
    } finally {
      if (emptyHooksDir !== undefined) {
        await rm(emptyHooksDir, { recursive: true, force: true })
      }
    }
  }

  if (
    targetCommit.isMergeCommit ||
    (await doMergeCommitsExistAfterCommit(repository, lastRetainedCommitRef))
  ) {
    throw new Error(
      'Unable to edit commit message. Editing an earlier commit replays all commits after it, and a merge commit cannot exist among those commits.'
    )
  }

  // Never start or abort if another rebase is already in progress in the repo.
  if (await hasInProgressRebase(repository)) {
    throw new Error(
      'Unable to edit commit message while a rebase is already in progress.'
    )
  }

  let tempDir: string | undefined
  let startedRebase = false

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
    const todoLines: string[] = []

    // Traversed oldest to newest for interactive rebase todo replay
    for (let i = commits.length - 1; i >= 0; i--) {
      const commit = commits[i]
      if (commit.sha === targetCommit.sha) {
        foundTarget = true
        todoLines.push(`reword ${commit.sha} ${commit.summary}`)
      } else {
        todoLines.push(`pick ${commit.sha} ${commit.summary}`)
      }
    }

    if (!foundTarget) {
      throw new Error(
        '[reword] Target commit was not found in the current branch history.'
      )
    }

    // Create a private temporary directory (mode 0700 on POSIX) so commit
    // messages and todo lines are never exposed in shared tmp directories.
    tempDir = await mkdtemp(Path.join(tmpdir(), 'github-desktop-reword-'))
    const todoPath = Path.join(tempDir, 'todo')
    const messagePath = Path.join(tempDir, 'message')
    await writeFile(todoPath, `${todoLines.join('\n')}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    })
    const normalizedMessage = commitMessage.endsWith('\n')
      ? commitMessage
      : `${commitMessage}\n`
    await writeFile(messagePath, normalizedMessage, {
      encoding: 'utf8',
      mode: 0o600,
    })

    let emptyHooksDir: string | undefined
    if (options?.noVerify) {
      emptyHooksDir = Path.join(tempDir, 'hooks')
      await mkdir(emptyHooksDir, { mode: 0o700 })
    }

    const gitEditor = `cat ${toShellSingleQuotedPath(messagePath)} >`
    const [treeBefore, symbolicHead] = await Promise.all([
      getTreeSHA(repository, 'HEAD'),
      getSymbolicHead(repository),
    ])
    const reflogToken = `github-desktop-reword-${randomUUID()}`

    startedRebase = true
    const result = await rebaseInteractive(
      repository,
      todoPath,
      lastRetainedCommitRef,
      {
        action: MultiCommitOperationKind.Reword,
        gitEditor,
        cleanup: 'verbatim',
        keepEmpty: true,
        noVerify: options?.noVerify,
        hooksPath: emptyHooksDir,
        reflogAction: reflogToken,
        logAllRefUpdates: true,
        interceptHooks: options?.noVerify
          ? undefined
          : [
              'pre-rebase',
              'pre-commit',
              'prepare-commit-msg',
              'commit-msg',
              'post-commit',
              'post-rewrite',
            ],
        progressCallback: options?.progressCallback,
        onHookProgress: options?.onHookProgress,
        onHookFailure: options?.onHookFailure,
        onTerminalOutputAvailable: options?.onTerminalOutputAvailable,
        commits,
      }
    )

    if (result === RebaseResult.CompletedWithoutError) {
      const resultingTipSha =
        symbolicHead !== null
          ? await findRewordRebaseResultTip(
              repository,
              symbolicHead,
              reflogToken
            )
          : null
      const [resultTree, headTree] = await Promise.all([
        resultingTipSha !== null
          ? getTreeSHA(repository, resultingTipSha)
          : Promise.resolve(null),
        getTreeSHA(repository, 'HEAD'),
      ])
      if (
        treeBefore !== null &&
        ((resultingTipSha !== null && resultTree !== treeBefore) ||
          headTree !== treeBefore)
      ) {
        await reset(repository, GitResetMode.Hard, currentHeadSha)
        throw new Error(
          'Unable to edit commit message because a Git hook modified the commit contents. The edit was rolled back to avoid altering repository files.'
        )
      }
      return { result, resultingTipSha }
    }

    return { result, resultingTipSha: null }
  } catch (e) {
    // Only abort if we initiated the rebase and Git did not reject because
    // another rebase was already running (TOCTOU race protection).
    const alreadyRebasing =
      e instanceof Error &&
      /already a rebase-(merge|apply) directory/i.test(e.message)
    if (startedRebase && !alreadyRebasing) {
      const rebaseState = await getRebaseInternalState(repository).catch(
        () => null
      )
      if (rebaseState !== null) {
        await abortRebase(repository).catch(abortErr =>
          log.warn('[reword] Failed aborting interrupted rebase', abortErr)
        )
      }
    }
    throw e
  } finally {
    if (tempDir !== undefined) {
      await rm(tempDir, { recursive: true, force: true })
    }
  }
}
