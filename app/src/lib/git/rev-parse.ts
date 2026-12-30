import { git } from './core'
import { directoryExists } from '../directory-exists'
import { dirname, resolve } from 'path'
import { realpath } from 'fs/promises'

export type GitObjectFormat = 'sha1' | 'sha256'

/** Get the object format used by a local repository. */
export async function getRepositoryObjectFormat(
  path: string
): Promise<GitObjectFormat> {
  const result = await git(
    ['rev-parse', '--show-object-format'],
    path,
    'getRepositoryObjectFormat'
  )
  const format = result.stdout.trim()
  if (format === 'sha1' || format === 'sha256') {
    return format
  }
  throw new Error(`Unsupported Git object format: ${format || '(empty)'}`)
}

export type RepositoryType =
  | { kind: 'bare' }
  | { kind: 'regular'; topLevelWorkingDirectory: string; gitDir: string }
  | { kind: 'missing' }
  | { kind: 'unsafe'; path: string }

/**
 * Attempts to fulfill the work of isGitRepository and isBareRepository while
 * requiring only one Git process to be spawned.
 *
 * Returns 'bare', 'regular', 'unsafe', or 'missing' if the repository couldn't
 * be found. An unsafe path is a canonical directory containing the requested
 * path, verified against Git's ownership diagnostic.
 */
export async function getRepositoryType(path: string): Promise<RepositoryType> {
  if (!(await directoryExists(path))) {
    return { kind: 'missing' }
  }

  try {
    const result = await git(
      ['rev-parse', '--is-bare-repository', '--show-cdup', '--git-dir'],
      path,
      'getRepositoryType',
      { successExitCodes: new Set([0, 128]) }
    )

    if (result.exitCode === 0) {
      // Bare repositories will not include gitdir so we handle that separately
      if (result.stdout.startsWith('true\n')) {
        return { kind: 'bare' }
      }

      // --is-bare-repository and --show-cdup each produce a single line but
      // --git-dir could theoretically contain newlines so we parse the known
      // fields first and treat the remainder as the git dir. We use [\s\S]*
      // instead of .* for the git dir capture group because .* doesn't match
      // newlines whereas [\s\S]* matches any character including newlines.
      const match = result.stdout.match(/^(true|false)\n(.*)\n([\s\S]*)\n$/)

      if (match) {
        const [, isBare, cdup, gitDir] = match

        return isBare === 'true'
          ? { kind: 'bare' }
          : {
              kind: 'regular',
              topLevelWorkingDirectory: resolve(path, cdup),
              gitDir: resolve(path, gitDir),
            }
      }
    }

    // Trace output may precede the diagnostic. Match at line boundaries,
    // including the first line, without splitting paths containing newlines.
    const stderr = `\n${result.stderr}`
    const ownershipDiagnostic =
      '\nfatal: detected dubious ownership in repository at '
    if (stderr.includes(ownershipDiagnostic)) {
      // Derive candidates from the filesystem, not diagnostic text, since
      // directory names can themselves contain quotes and newlines.
      let candidate = await realpath(path)
      for (;;) {
        const gitPath = __WIN32__ ? candidate.replaceAll('\\', '/') : candidate
        if (stderr.includes(`${ownershipDiagnostic}'${gitPath}'\n`)) {
          return { kind: 'unsafe', path: gitPath }
        }

        const parent = dirname(candidate)
        if (parent === candidate) {
          throw new Error(
            'Unable to determine the repository directory for the ownership exception.'
          )
        }
        candidate = parent
      }
    }

    return { kind: 'missing' }
  } catch (err) {
    // This could theoretically mean that the Git executable didn't exist but
    // in reality it's almost always going to be that the process couldn't be
    // launched inside of `path` meaning it didn't exist. This would constitute
    // a race condition given that we stat the path before executing Git.
    if (err.code === 'ENOENT') {
      return { kind: 'missing' }
    }
    throw err
  }
}

export async function getUpstreamRefForRef(path: string, ref?: string) {
  const rev = (ref ?? '') + '@{upstream}'
  const args = ['rev-parse', '--symbolic-full-name', rev]
  const opts = { successExitCodes: new Set([0, 128]) }
  const result = await git(args, path, 'getUpstreamRefForRef', opts)

  return result.exitCode === 0 ? result.stdout.trim() : null
}

export async function getUpstreamRemoteNameForRef(path: string, ref?: string) {
  const remoteRef = await getUpstreamRefForRef(path, ref)
  return remoteRef?.match(/^refs\/remotes\/([^/]+)\//)?.[1] ?? null
}

export const getCurrentUpstreamRef = (path: string) =>
  getUpstreamRefForRef(path)

export const getCurrentUpstreamRemoteName = (path: string) =>
  getUpstreamRemoteNameForRef(path)
