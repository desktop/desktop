import { Repository, getRepositoryAccountIdentity } from '../models/repository'
import { Account, isSameAccount } from '../models/account'
import { PullRequest } from '../models/pull-request'
import {
  enableCopilotAssistedCommit,
  enablePullRequestActions,
} from './feature-flag'

/** Get the authenticated account for the repository. */
export function getAccountForRepository(
  accounts: ReadonlyArray<Account>,
  repository: Repository
): Account | null {
  const identity = getRepositoryAccountIdentity(repository)
  return accounts.find(account => isSameAccount(account, identity)) ?? null
}

/** Get the repository's account if it can show Agent merge for this PR. */
export function getAccountForAgentMerge(
  accounts: ReadonlyArray<Account>,
  repository: Repository,
  pullRequest: PullRequest
): Account | null {
  const account = getAccountForRepository(accounts, repository)
  return canShowAgentMerge(account, pullRequest) ? account : null
}

/** Whether the account can show Agent merge for this PR. */
export function canShowAgentMerge(
  account: Account | null,
  pullRequest: PullRequest
): account is Account {
  return (
    enablePullRequestActions() &&
    account?.isCopilotDesktopEnabled === true &&
    account.endpoint === pullRequest.base.gitHubRepository.endpoint
  )
}

/**
 * Get the account used to classify repository activity in usage stats.
 *
 * Prefers the repository's assigned account, falling back to any signed-in
 * account for the repository's endpoint so that unassigned repositories, or
 * repositories assigned to a signed-out account, are still attributed to
 * GitHub.com or GitHub Enterprise. Never use this for authentication.
 */
export function getAccountForStatsAttribution(
  accounts: ReadonlyArray<Account>,
  repository: Repository
): Account | null {
  const endpoint = repository.gitHubRepository?.endpoint
  if (endpoint === undefined) {
    // Activity in a repository without a GitHub repository isn't GitHub
    // activity, even when the repository has an assigned account.
    return null
  }
  return (
    getAccountForRepository(accounts, repository) ??
    accounts.find(a => a.endpoint === endpoint) ??
    null
  )
}

/**
 * Get a Desktop-enabled account for Copilot, preferring the repository's account.
 *
 * Callers retain their feature-specific runtime and authorization checks.
 */
export function getAccountForCopilot(
  accounts: ReadonlyArray<Account>,
  repository: Repository
): Account | undefined {
  // Prefer the account that is associated to this repository.
  const repositoryAccount = getAccountForRepository(accounts, repository)
  if (
    repositoryAccount !== null &&
    repositoryAccount.isCopilotDesktopEnabled === true
  ) {
    return repositoryAccount
  }

  return accounts.find(account => account.isCopilotDesktopEnabled === true)
}

/**
 * Get a Desktop-enabled account whose assisted-commit rollout is enabled.
 */
export function getAccountForCopilotAssistedCommits(
  accounts: ReadonlyArray<Account>,
  repository: Repository
): Account | undefined {
  return getAccountForCopilot(
    accounts.filter(enableCopilotAssistedCommit),
    repository
  )
}
