import { GitError } from './git/core'
import { parseRemote } from './remote-parsing'

/** The commit message keyword recognized by GitHub Actions and GitLab CI. */
export const CISkipKeyword = '[ci skip]'

/**
 * Keywords which GitHub Actions interprets as a request to skip workflow runs
 * for push and pull request events.
 *
 * See https://docs.github.com/en/actions/how-tos/manage-workflow-runs/skip-workflow-runs
 */
const ciSkipKeywordRegex =
  /\[(?:ci skip|skip ci|no ci|skip actions|actions skip)\]/i

/** Whether the given commit message already contains a CI skip keyword. */
export function hasCISkipKeyword(message: string): boolean {
  return ciSkipKeywordRegex.test(message)
}

/**
 * Appends the CI skip keyword to the summary line of the given commit message
 * unless a recognized keyword is already present.
 */
export function addCISkipKeyword(message: string): string {
  if (hasCISkipKeyword(message)) {
    return message
  }

  const newlineIndex = message.indexOf('\n')
  const summary = (
    newlineIndex === -1 ? message : message.slice(0, newlineIndex)
  ).trimEnd()
  const rest = newlineIndex === -1 ? '' : message.slice(newlineIndex)

  return summary.length === 0
    ? `${CISkipKeyword}${rest}`
    : `${summary} ${CISkipKeyword}${rest}`
}

/** How a CI skip request should be communicated to a Git server. */
export type CISkipStrategy = 'push-option' | 'commit-message'

/** Lowercases a hostname and strips an optional port. */
export function normalizeHostname(hostname: string): string {
  return hostname.split(':')[0].trim().toLowerCase()
}

/** Extracts a normalized hostname from an HTTP(S) endpoint URL. */
export function getHostnameFromEndpoint(endpoint: string): string | null {
  const match = /^[a-z][a-z0-9+.-]*:\/\/([^/]+)/i.exec(endpoint.trim())
  return match === null ? null : normalizeHostname(match[1])
}

/** Whether the hostname belongs to a GitHub instance. */
export function isGitHubHostname(
  hostname: string,
  knownGitHubHosts: ReadonlyArray<string>
): boolean {
  const host = normalizeHostname(hostname)

  if (host === 'github.com' || host === 'www.github.com') {
    return true
  }

  // GitHub Enterprise Cloud with data residency.
  if (host.endsWith('.ghe.com')) {
    return true
  }

  return knownGitHubHosts.some(known => normalizeHostname(known) === host)
}

/**
 * Determines how to request a CI skip for the given remote.
 *
 * GitHub doesn't support Git push options, so the only way to skip CI there is
 * to include a keyword in the head commit's message. Everything else is
 * attempted with the ci.skip push option (GitLab), falling back to the commit
 * message keyword for servers which reject push options.
 */
export function getCISkipStrategy(
  remoteUrl: string,
  knownGitHubHosts: ReadonlyArray<string> = []
): CISkipStrategy {
  const remote = parseRemote(remoteUrl)

  return remote !== null && isGitHubHostname(remote.hostname, knownGitHubHosts)
    ? 'commit-message'
    : 'push-option'
}

/**
 * Whether the error means the server rejected the push because it doesn't
 * advertise support for Git push options.
 */
export function isPushOptionsUnsupportedError(error: unknown): boolean {
  if (!(error instanceof GitError)) {
    return false
  }

  const { stderr } = error.result
  const text = typeof stderr === 'string' ? stderr : stderr.toString()

  return /does not support push options/i.test(text)
}
