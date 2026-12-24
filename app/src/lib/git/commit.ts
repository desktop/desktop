import { mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'

import { git, HookCallbackOptions, parseCommitSHA } from './core'
import { stageFiles } from './update-index'
import { Repository } from '../../models/repository'
import { WorkingDirectoryFileChange } from '../../models/status'
import { unstageAll } from './reset'
import { ManualConflictResolution } from '../../models/manual-conflict-resolution'
import { stageManualConflictResolution } from './stage'
import { ITextDiff, ILargeTextDiff } from '../../models/diff'

/**
 * @param repository repository to execute merge in
 * @param message commit message
 * @param files files to commit
 * @returns the commit SHA
 */
export async function createCommit(
  repository: Repository,
  message: string,
  files: ReadonlyArray<WorkingDirectoryFileChange>,
  options?: {
    amend?: boolean
    noVerify?: boolean
    signOff?: boolean
    allowEmpty?: boolean
    /** Preserve the verified diff basis of restored partial selections through staging. */
    readonly certifiedPartialDiffs?: ReadonlyMap<
      string,
      ITextDiff | ILargeTextDiff
    >
  } & HookCallbackOptions
): Promise<string> {
  // Clear the staging area, our diffs reflect the difference between the
  // working directory and the last commit (if any) so our commits should
  // do the same thing.
  await unstageAll(repository)

  await stageFiles(repository, files, options?.certifiedPartialDiffs)

  const args = ['-F', '-']

  if (options?.amend) {
    args.push('--amend')
  }

  if (options?.noVerify) {
    args.push('--no-verify')
  }

  if (options?.signOff) {
    args.push('--signoff')
  }

  if (options?.allowEmpty) {
    args.push('--allow-empty')
  }

  const result = await git(
    ['commit', ...args],
    repository.path,
    'createCommit',
    {
      stdin: message,
      // https://git-scm.com/docs/githooks/2.46.1
      interceptHooks: [
        'pre-commit',
        'prepare-commit-msg',
        'commit-msg',
        'post-commit',
        ...(options?.amend ? ['post-rewrite'] : []),
        'pre-auto-gc',
      ],
      onHookProgress: options?.onHookProgress,
      onHookFailure: options?.onHookFailure,
      onTerminalOutputAvailable: options?.onTerminalOutputAvailable,
    }
  )
  return parseCommitSHA(result)
}

/**
 * Creates a commit to finish an in-progress merge
 * assumes that all conflicts have already been resolved
 * *Warning:* Does _not_ clear staged files before it commits!
 *
 * @param repository repository to execute merge in
 * @param files files to commit
 */
export async function createMergeCommit(
  repository: Repository,
  files: ReadonlyArray<WorkingDirectoryFileChange>,
  manualResolutions: ReadonlyMap<string, ManualConflictResolution> = new Map()
): Promise<string> {
  // apply manual conflict resolutions
  for (const [path, resolution] of manualResolutions) {
    const file = files.find(f => f.path === path)
    if (file !== undefined) {
      await stageManualConflictResolution(repository, file, resolution)
    } else {
      log.error(
        `couldn't find file ${path} even though there's a manual resolution for it`
      )
    }
  }

  const otherFiles = files.filter(f => !manualResolutions.has(f.path))

  await stageFiles(repository, otherFiles)
  const result = await git(
    [
      'commit',
      // no-edit here ensures the app does not accidentally invoke the user's editor
      '--no-edit',
      // By default Git merge commits do not contain any commentary (which
      // are lines prefixed with `#`). This works because the Git CLI will
      // prompt the user to edit the file in `.git/COMMIT_MSG` before
      // committing, and then it will run `--cleanup=strip`.
      //
      // This clashes with our use of `--no-edit` above as Git will now change
      // it's behavior to invoke `--cleanup=whitespace` as it did not ask
      // the user to edit the COMMIT_MSG as part of creating a commit.
      //
      // From the docs on git-commit (https://git-scm.com/docs/git-commit) I'll
      // quote the relevant section:
      // --cleanup=<mode>
      //     strip
      //        Strip leading and trailing empty lines, trailing whitespace,
      //        commentary and collapse consecutive empty lines.
      //     whitespace
      //        Same as `strip` except #commentary is not removed.
      //     default
      //        Same as `strip` if the message is to be edited. Otherwise `whitespace`.
      //
      // We should emulate the behavior in this situation because we don't
      // let the user view or change the commit message before making the
      // commit.
      '--cleanup=strip',
    ],
    repository.path,
    'createMergeCommit'
  )
  return parseCommitSHA(result)
}

/**
 * Gets the raw message of the latest commit, including the subject and body.
 */
export async function getLatestCommitMessage(
  repository: Repository
): Promise<string> {
  const result = await git(
    ['log', '-1', '--no-show-signature', '--format=%B'],
    repository.path,
    'getLatestCommitMessage'
  )

  // `git log --format=%B` appends a newline to the message. Strip trailing
  // newlines so that amending the message doesn't accumulate empty lines.
  return result.stdout.replace(/\n+$/, '')
}

/**
 * Amends the message of the latest commit without modifying its contents or
 * the index.
 *
 * Used to add the CI skip instruction to the commit which is about to be
 * pushed. Hooks are disabled for this amend since the commit has already
 * passed them when it was created and only its message is being changed here.
 */
export async function amendLatestCommitMessage(
  repository: Repository,
  message: string
): Promise<void> {
  // `--no-verify` does not suppress the prepare-commit-msg hook, so point Git
  // at an empty hooks directory to make sure no hook can rewrite the message.
  const hooksDir = await mkdtemp(join(tmpdir(), 'desktop-amend-'))

  try {
    await git(
      [
        '-c',
        `core.hooksPath=${hooksDir}`,
        'commit',
        '--amend',
        // Only amend the commit message, leaving the index untouched.
        '--only',
        // Preserve the existing message as closely as possible.
        '--cleanup=verbatim',
        '--no-verify',
        // Allow message-only amendments of intentionally empty commits.
        '--allow-empty',
        '-F',
        '-',
      ],
      repository.path,
      'amendLatestCommitMessage',
      { stdin: message }
    )
  } finally {
    await rm(hooksDir, { recursive: true, force: true })
  }
}
