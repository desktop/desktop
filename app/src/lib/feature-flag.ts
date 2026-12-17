import { Account } from '../models/account'

/**
 * Opt in new OAuth authorizations for beta and development features.
 * Other builds use Central's rollout; existing credentials keep renewing.
 */
export const enableShortLivedTokens = () => enableBetaFeatures()

/**
 * Enables the application to opt-in for preview features based on runtime
 * checks. This is backed by the GITHUB_DESKTOP_PREVIEW_FEATURES environment
 * variable, which is checked for non-development environments.
 */
function enableDevelopmentFeatures(): boolean {
  if (__DEV__) {
    return true
  }

  if (process.env.GITHUB_DESKTOP_PREVIEW_FEATURES === '1') {
    return true
  }

  return false
}

/** Should the app enable beta features? */
function enableBetaFeatures(): boolean {
  return enableDevelopmentFeatures() || __RELEASE_CHANNEL__ === 'beta'
}

/**
 * Enable a feature for beta and development builds, or when preview features
 * are enabled, without checking the account flag.
 *
 * Otherwise, including in production and test release-channel builds, the
 * account must have the given remote flag.
 */
function enableProductionWithRemoteFlag(
  account: Account,
  flag: string
): boolean {
  return enableBetaFeatures() || (account.features ?? []).includes(flag)
}

/**
 * Should the app show menu items that are used for testing various parts of the
 * UI
 *
 * For our own testing purposes, this will likely remain enabled. But, sometimes
 * we may want to create a test release for a user to test a fix in which case
 * they should not need access to the test menu items.
 */
export const enableTestMenuItems = () =>
  enableDevelopmentFeatures() || __RELEASE_CHANNEL__ === 'test'

export function enableReadmeOverwriteWarning(): boolean {
  return enableBetaFeatures()
}

/** Should users be able to choose SHA-256 when creating a repository? */
export function enableSHA256RepositoryCreation(): boolean {
  return enableBetaFeatures()
}

/** Should the app detect Windows Subsystem for Linux as a valid shell? */
export function enableWSLDetection(): boolean {
  return enableBetaFeatures()
}

/**
 * Should we allow reporting unhandled rejections as if they were crashes?
 */
export function enableUnhandledRejectionReporting(): boolean {
  return enableBetaFeatures()
}

/**
 * Should we allow x64 apps running under ARM translation to auto-update to
 * ARM64 builds?
 */
export function enableUpdateFromEmulatedX64ToARM64(): boolean {
  if (__DARWIN__) {
    return true
  }

  return enableBetaFeatures()
}

/** Should we show previous tags as suggestions? */
export function enablePreviousTagSuggestions(): boolean {
  return enableBetaFeatures()
}

/** Should we show a pull-requests quick view? */
export function enablePullRequestQuickView(): boolean {
  return enableDevelopmentFeatures()
}

/**
 * Should we enable the pull-request toolbar/dropdown and Watch and fix
 * (Agent Merge)?
 */
export function enablePullRequestActions(): boolean {
  return enableDevelopmentFeatures()
}

/** Should we support image previews for dds files? */
export function enableImagePreviewsForDDSFiles(): boolean {
  return enableBetaFeatures()
}

/**
 * Should we offer the Copilot-assisted commit mode, where Copilot splits the
 * selected changes into commits and writes their messages?
 *
 * Production and test release-channel builds require the remote
 * `desktop_copilot_assisted_commits` flag. Beta and development builds and
 * builds with preview features enabled do not.
 */
export const enableCopilotAssistedCommit = (account: Account) =>
  enableProductionWithRemoteFlag(account, 'desktop_copilot_assisted_commits')

export function enableAccessibleListToolTips(): boolean {
  return enableBetaFeatures()
}

export const enableHooksByDefault = enableBetaFeatures
