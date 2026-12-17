import { StatsDatabase, ILaunchStats, IDailyMeasures } from './stats-database'
import { getVersion } from '../../ui/lib/app-proxy'
import { hasShownWelcomeFlow } from '../welcome'
import {
  Account,
  isDotComAccount,
  isEnterpriseAccount,
} from '../../models/account'
import { getOS } from '../get-os'
import { Repository } from '../../models/repository'
import { merge } from '../../lib/merge'
import { getPersistedThemeName } from '../../ui/lib/application-theme'
import { IUiActivityMonitor } from '../../ui/lib/ui-activity-monitor'
import { Disposable } from 'event-kit'
import {
  showChangesFilterDefault,
  showChangesFilterKey,
  showDiffCheckMarksDefault,
  showDiffCheckMarksKey,
  underlineLinksDefault,
  underlineLinksKey,
  useCustomEditorKey,
  useCustomShellKey,
} from '../stores'
import { assertNever } from '../fatal-error'
import {
  getNumber,
  setNumber,
  getBoolean,
  setBoolean,
  getNumberArray,
  setNumberArray,
} from '../local-storage'
import { PushOptions } from '../git'
import {
  CredentialOutcome,
  IMultiAccountStats,
  getMultiAccountStats,
} from './multi-account-stats'
import { getShowSideBySideDiff } from '../../ui/lib/diff-mode'
import { getAppArchitecture } from '../../ui/main-process-proxy'
import { Architecture } from '../get-architecture'
import { MultiCommitOperationKind } from '../../models/multi-commit-operation'
import { getNotificationsEnabled } from '../stores/notifications-store'
import { isInApplicationFolder } from '../../ui/main-process-proxy'
import { getRendererGUID } from '../get-renderer-guid'
import { ValidNotificationPullRequestReviewState } from '../valid-notification-pull-request-review'
import { useExternalCredentialHelperKey } from '../trampoline/use-external-credential-helper'
import { getUserAgent } from '../http'
import { getHooksEnvEnabled } from '../hooks/config'
import { parseModelKey } from '../copilot/byok'
import { DefaultCopilotModel } from '../stores/copilot-store'
import { getSystemNotificationsPermission } from '../notifications/notification-permission'
import { TokenRefreshEvent } from '../credential-sessions'

type PullRequestReviewStatFieldInfix =
  | 'Approved'
  | 'ChangesRequested'
  | 'Commented'

type PullRequestReviewStatFieldSuffix =
  | 'NotificationCount'
  | 'NotificationShownCount'
  | 'NotificationClicked'
  | 'DialogSwitchToPullRequestCount'

type PullRequestReviewStatField =
  `pullRequestReview${PullRequestReviewStatFieldInfix}${PullRequestReviewStatFieldSuffix}`

const StatsEndpoint =
  'https://cafe.github.com/twirp/clientappsfe.observability.v1.TelemetryAPI/RecordEvents'

/** The URL to the stats samples page. */
export const SamplesURL =
  'https://github.com/desktop/desktop/blob/development/docs/process/usage-data.md'

const LastDailyStatsReportKey = 'last-daily-stats-report'

/** The localStorage key for whether the user has opted out. */
const StatsOptOutKey = 'stats-opt-out'

/** Have we successfully sent the stats opt-in? */
const HasSentOptInPingKey = 'has-sent-stats-opt-in-ping'

const WelcomeWizardInitiatedAtKey = 'welcome-wizard-initiated-at'
const WelcomeWizardCompletedAtKey = 'welcome-wizard-terminated-at'
const FirstRepositoryAddedAtKey = 'first-repository-added-at'
const FirstRepositoryClonedAtKey = 'first-repository-cloned-at'
const FirstRepositoryCreatedAtKey = 'first-repository-created-at'
const FirstCommitCreatedAtKey = 'first-commit-created-at'
const FirstPushToGitHubAtKey = 'first-push-to-github-at'
const FirstNonDefaultBranchCheckoutAtKey =
  'first-non-default-branch-checkout-at'
const terminalEmulatorKey = 'shell'
const textEditorKey: string = 'externalEditor'

const RepositoriesCommittedInWithoutWriteAccessKey =
  'repositories-committed-in-without-write-access'

/** How often daily stats should be submitted (i.e., 24 hours). */
const DailyStatsReportInterval = 1000 * 60 * 60 * 24

const DefaultDailyMeasures: IDailyMeasures = {
  commits: 0,
  partialCommits: 0,
  openShellCount: 0,
  openInCopilotAppCount: 0,
  tokenRefreshAttemptCount: 0,
  tokenRefreshSuccessCount: 0,
  tokenRefreshTransientFailureCount: 0,
  tokenRefreshTransientFailureTimeoutCount: 0,
  tokenRefreshTransientFailureNetworkCount: 0,
  tokenRefreshTransientFailureRateLimitedCount: 0,
  tokenRefreshTransientFailureServerCount: 0,
  tokenRefreshTransientFailureOtherHttpCount: 0,
  tokenRefreshTransientFailureOtherOAuthCount: 0,
  tokenRefreshTransientFailureUnknownCount: 0,
  tokenRefreshNonTransientFailureCount: 0,
  tokenRefreshAbandonedCount: 0,
  tokenRefreshRequiredSignInCount: 0,
  coAuthoredCommits: 0,
  commitsUndoneWithChanges: 0,
  commitsUndoneWithoutChanges: 0,
  branchComparisons: 0,
  defaultBranchComparisons: 0,
  mergesInitiatedFromComparison: 0,
  updateFromDefaultBranchMenuCount: 0,
  mergeIntoCurrentBranchMenuCount: 0,
  prBranchCheckouts: 0,
  repoWithIndicatorClicked: 0,
  repoWithoutIndicatorClicked: 0,
  dotcomPushCount: 0,
  dotcomForcePushCount: 0,
  enterprisePushCount: 0,
  enterpriseForcePushCount: 0,
  externalPushCount: 0,
  externalForcePushCount: 0,
  active: false,
  mergeConflictFromPullCount: 0,
  mergeConflictFromExplicitMergeCount: 0,
  mergedWithLoadingHintCount: 0,
  mergedWithCleanMergeHintCount: 0,
  mergedWithConflictWarningHintCount: 0,
  mergeSuccessAfterConflictsCount: 0,
  mergeAbortedAfterConflictsCount: 0,
  unattributedCommits: 0,
  enterpriseCommits: 0,
  dotcomCommits: 0,
  mergeConflictsDialogDismissalCount: 0,
  anyConflictsLeftOnMergeConflictsDialogDismissalCount: 0,
  mergeConflictsDialogReopenedCount: 0,
  guidedConflictedMergeCompletionCount: 0,
  unguidedConflictedMergeCompletionCount: 0,
  createPullRequestCount: 0,
  createPullRequestFromPreviewCount: 0,
  rebaseConflictsDialogDismissalCount: 0,
  rebaseConflictsDialogReopenedCount: 0,
  rebaseAbortedAfterConflictsCount: 0,
  rebaseSuccessAfterConflictsCount: 0,
  rebaseSuccessWithoutConflictsCount: 0,
  rebaseWithBranchAlreadyUpToDateCount: 0,
  pullWithRebaseCount: 0,
  pullWithDefaultSettingCount: 0,
  stashEntriesCreatedOutsideDesktop: 0,
  errorWhenSwitchingBranchesWithUncommmittedChanges: 0,
  rebaseCurrentBranchMenuCount: 0,
  stashViewedAfterCheckoutCount: 0,
  stashCreatedOnCurrentBranchCount: 0,
  stashNotViewedAfterCheckoutCount: 0,
  changesTakenToNewBranchCount: 0,
  stashRestoreCount: 0,
  stashDiscardCount: 0,
  stashViewCount: 0,
  noActionTakenOnStashCount: 0,
  suggestedStepOpenInExternalEditor: 0,
  suggestedStepOpenWorkingDirectory: 0,
  suggestedStepViewOnGitHub: 0,
  suggestedStepPublishRepository: 0,
  suggestedStepPublishBranch: 0,
  suggestedStepCreatePullRequest: 0,
  suggestedStepViewStash: 0,
  commitsToProtectedBranch: 0,
  commitsToRepositoryWithBranchProtections: 0,
  tutorialStarted: false,
  tutorialRepoCreated: false,
  tutorialEditorInstalled: false,
  tutorialBranchCreated: false,
  tutorialFileEdited: false,
  tutorialCommitCreated: false,
  tutorialBranchPushed: false,
  tutorialPrCreated: false,
  tutorialCompleted: false,
  // this is `-1` because `0` signifies "tutorial created"
  highestTutorialStepCompleted: -1,
  commitsToRepositoryWithoutWriteAccess: 0,
  forksCreated: 0,
  issueCreationWebpageOpenedCount: 0,
  tagsCreatedInDesktop: 0,
  tagsCreated: 0,
  tagsDeleted: 0,
  diffModeChangeCount: 0,
  diffOptionsViewedCount: 0,
  repositoryViewChangeCount: 0,
  unhandledRejectionCount: 0,
  cherryPickSuccessfulCount: 0,
  cherryPickViaDragAndDropCount: 0,
  cherryPickViaContextMenuCount: 0,
  dragStartedAndCanceledCount: 0,
  cherryPickConflictsEncounteredCount: 0,
  cherryPickSuccessfulWithConflictsCount: 0,
  cherryPickMultipleCommitsCount: 0,
  cherryPickUndoneCount: 0,
  cherryPickBranchCreatedCount: 0,
  amendCommitStartedCount: 0,
  amendCommitSuccessfulWithFileChangesCount: 0,
  amendCommitSuccessfulWithoutFileChangesCount: 0,
  reorderSuccessfulCount: 0,
  reorderStartedCount: 0,
  reorderConflictsEncounteredCount: 0,
  reorderSuccessfulWithConflictsCount: 0,
  reorderMultipleCommitsCount: 0,
  reorderUndoneCount: 0,
  squashConflictsEncounteredCount: 0,
  squashMultipleCommitsInvokedCount: 0,
  squashSuccessfulCount: 0,
  squashSuccessfulWithConflictsCount: 0,
  squashViaContextMenuInvokedCount: 0,
  squashViaDragAndDropInvokedCount: 0,
  squashUndoneCount: 0,
  squashMergeIntoCurrentBranchMenuCount: 0,
  squashMergeSuccessfulWithConflictsCount: 0,
  squashMergeSuccessfulCount: 0,
  squashMergeInvokedCount: 0,
  resetToCommitCount: 0,
  opensCheckRunsPopover: 0,
  viewsCheckOnline: 0,
  viewsCheckJobStepOnline: 0,
  rerunsChecks: 0,
  checksFailedNotificationCount: 0,
  checksFailedNotificationShownCount: 0,
  checksFailedNotificationFromRecentRepoCount: 0,
  checksFailedNotificationFromNonRecentRepoCount: 0,
  checksFailedNotificationClicked: 0,
  checksFailedDialogOpenCount: 0,
  checksFailedDialogSwitchToPullRequestCount: 0,
  checksFailedDialogRerunChecksCount: 0,
  pullRequestReviewNotificationFromRecentRepoCount: 0,
  pullRequestReviewNotificationFromNonRecentRepoCount: 0,
  pullRequestReviewApprovedNotificationCount: 0,
  pullRequestReviewApprovedNotificationShownCount: 0,
  pullRequestReviewApprovedNotificationClicked: 0,
  pullRequestReviewApprovedDialogSwitchToPullRequestCount: 0,
  pullRequestReviewCommentedNotificationCount: 0,
  pullRequestReviewCommentedNotificationShownCount: 0,
  pullRequestReviewCommentedNotificationClicked: 0,
  pullRequestReviewCommentedDialogSwitchToPullRequestCount: 0,
  pullRequestReviewChangesRequestedNotificationCount: 0,
  pullRequestReviewChangesRequestedNotificationShownCount: 0,
  pullRequestReviewChangesRequestedNotificationClicked: 0,
  pullRequestReviewChangesRequestedDialogSwitchToPullRequestCount: 0,
  pullRequestCommentNotificationCount: 0,
  pullRequestCommentNotificationShownCount: 0,
  pullRequestCommentNotificationClicked: 0,
  pullRequestCommentNotificationFromRecentRepoCount: 0,
  pullRequestCommentNotificationFromNonRecentRepoCount: 0,
  pullRequestCommentDialogSwitchToPullRequestCount: 0,
  multiCommitDiffWithUnreachableCommitWarningCount: 0,
  multiCommitDiffFromHistoryCount: 0,
  multiCommitDiffFromCompareCount: 0,
  multiCommitDiffUnreachableCommitsDialogOpenedCount: 0,
  submoduleDiffViewedFromChangesListCount: 0,
  submoduleDiffViewedFromHistoryCount: 0,
  openSubmoduleFromDiffCount: 0,
  previewedPullRequestCount: 0,
  typedInChangesFilterCount: 0,
  appliesIncludedInCommitFilterCount: 0,
  appliesExcludedFromCommitFilterCount: 0,
  appliesNewFilesChangesFilterCount: 0,
  appliesModifiedFilesChangesFilterCount: 0,
  appliesDeletedFilesChangesFilterCount: 0,
  appliesClearAllChangesListFilterCount: 0,
  adjustedFiltersForHiddenChangesCount: 0,
  enterpriseAccountCount: 0,
  generateCommitMessageButtonClickCount: 0,
  generateCommitMessageCount: 0,
  generateCommitMessageUsedVerbatimCount: 0,
  pushBlockedBySecretScanningCount: 0,
  secretsDetectedOnPushCount: 0,
  secretsDetectedOnPushBypassedCount: 0,
  secretsDetectedOnPushBypassedAsFalsePositiveCount: 0,
  secretsDetectedOnPushBypassedAsUsedInTestCount: 0,
  secretsDetectedOnPushBypassedAsWillFixLaterCount: 0,
  secretsDetectedOnPushDelegatedBypassLinkClickedCount: 0,
  secretRemediationInstructionsLinkClickedCount: 0,
  worktreeSwitchCount: 0,
  worktreeCreatedCount: 0,
  worktreeDeletedCount: 0,
  worktreeMaxCount: 0,
  initiateResolveConflictsWithCopilotCount: 0,
  copilotConflictResolutionAcceptedCount: 0,
  copilotConflictResolutionWithOverridesCount: 0,
  copilotConflictResolutionSwitchToManualCount: 0,
  copilotConflictResolutionStoppedCount: 0,
  copilotConflictResolutionNoConflictStateCount: 0,
  copilotConflictResolutionNoConflictedFilesCount: 0,
  copilotConflictResolutionAllFilesSkippedCount: 0,
  copilotConflictResolutionErrorCount: 0,
  copilotConflictResolutionOver15sCount: 0,
  copilotConflictResolutionOver30sCount: 0,
  copilotConflictResolutionOver60sCount: 0,
  copilotConflictResolutionOver120sCount: 0,
  commitModeDropdownOpenedCount: 0,
  commitModeSwitchedToCopilotCount: 0,
  commitModeSwitchedToManualCount: 0,
  copilotAssistedCommitStartedCount: 0,
  copilotAssistedCommitPlanningStartedCount: 0,
  copilotAssistedCommitPlanValidatedCount: 0,
  copilotAssistedCommitExecutionStartedCount: 0,
  copilotAssistedCommitAcceptedCount: 0,
  copilotAssistedCommitCancelledCount: 0,
  copilotAssistedCommitConsentDeclinedCount: 0,
  copilotAssistedCommitErrorCount: 0,
  copilotAssistedCommitErrorAuthorizationCount: 0,
  copilotAssistedCommitErrorQuotaOrBillingCount: 0,
  copilotAssistedCommitErrorTimeoutCount: 0,
  copilotAssistedCommitErrorInvalidPlanCount: 0,
  copilotAssistedCommitErrorInvalidRequestCount: 0,
  copilotAssistedCommitErrorInputChangedCount: 0,
  copilotAssistedCommitErrorCommitCount: 0,
  copilotAssistedCommitErrorRecoveryCount: 0,
  copilotAssistedCommitErrorOtherCount: 0,
  copilotAssistedCommitErrorBeforePlanningCount: 0,
  copilotAssistedCommitErrorPlanningCount: 0,
  copilotAssistedCommitErrorValidationCount: 0,
  copilotAssistedCommitErrorExecutionCount: 0,
  copilotAssistedCommitInvalidRequestPromptTooLargeCount: 0,
  copilotAssistedCommitInvalidRequestNoCommitDeltaCount: 0,
  copilotAssistedCommitInvalidRequestPartialConversionCount: 0,
  copilotAssistedCommitInvalidRequestSubmoduleOrConflictCount: 0,
  copilotAssistedCommitInvalidRequestRepoOrConfigCount: 0,
  copilotAssistedCommitInvalidRequestSelectionOrFileCount: 0,
  copilotAssistedCommitOtherRateLimitCount: 0,
  copilotAssistedCommitOtherHttp4xxCount: 0,
  copilotAssistedCommitOtherHttp5xxCount: 0,
  copilotAssistedCommitOtherSessionErrorCount: 0,
  copilotAssistedCommitOtherUnknownCount: 0,
  copilotAssistedCommitEmptyCommitCount: 0,
  copilotAssistedCommitCreatedCommitCount: 0,
  copilotAssistedCommitMultiCommitRunCount: 0,
  copilotAssistedCommitFallbackCount: 0,
  copilotAssistedCommitSelectionChangedCount: 0,
  copilotAssistedCommitRepositoryChangedCount: 0,
  copilotAssistedCommitPlanRejectedCount: 0,
  copilotAssistedCommitCommitVerificationFailedCount: 0,
  copilotAssistedCommitRecoveryRequiredCount: 0,
  copilotAssistedCommitRecoveryAttemptCount: 0,
  copilotAssistedCommitRecoverySuccessCount: 0,
  copilotAssistedCommitRecoveryErrorCount: 0,
  copilotAssistedCommitOver15sCount: 0,
  copilotAssistedCommitOver30sCount: 0,
  copilotAssistedCommitOver60sCount: 0,
  copilotAssistedCommitOver120sCount: 0,
  manualCommitWorkflowCount: 0,
  additionalAccountSignInCount: 0,
  accountSignOutWithAssignmentsCount: 0,
  accountSignOutClearedAssignmentsCount: 0,
  accountSignOutCancelledCount: 0,
  repositoryAccountChangedFromSettingsCount: 0,
  repositoryAccountChangedFromContextMenuCount: 0,
  cloneAccountAutoAssignedCount: 0,
  cloneAccountChosenCount: 0,
  cloneAccountUnassignedCount: 0,
  cloneFromAccountPickerOnMultiAccountEndpointCount: 0,
  addRepositoryAccountAutoAssignedCount: 0,
  addRepositoryAccountChosenCount: 0,
  addRepositoryAccountUnassignedCount: 0,
  publishOnMultiAccountEndpointCount: 0,
  gitCredentialFromAssignedAccountCount: 0,
  gitCredentialAfterPromptCount: 0,
  gitCredentialUnavailableInBackgroundCount: 0,
  gitCredentialNotProvidedCount: 0,
  gitCredentialRejectedCount: 0,
}

// A subtype of IDailyMeasures filtered to contain only its numeric properties
export type NumericMeasures = {
  [P in keyof IDailyMeasures as IDailyMeasures[P] extends number
    ? P
    : never]: IDailyMeasures[P]
}

interface IOnboardingStats {
  /**
   * Time (in seconds) from when the user first launched the application and
   * entered the welcome wizard until the user added their first existing
   * repository.
   *
   * A negative value means that this action hasn't yet taken place while
   * undefined means that the current user installed desktop prior to this
   * metric being added and we will thus never be able to provide a value.
   */
  readonly timeToFirstAddedRepository?: number

  /**
   * Time (in seconds) from when the user first launched the application and
   * entered the welcome wizard until the user cloned their first repository.
   *
   * A negative value means that this action hasn't yet taken place while
   * undefined means that the current user installed desktop prior to this
   * metric being added and we will thus never be able to provide a value.
   */
  readonly timeToFirstClonedRepository?: number

  /**
   * Time (in seconds) from when the user first launched the application and
   * entered the welcome wizard until the user created their first new
   * repository.
   *
   * A negative value means that this action hasn't yet taken place while
   * undefined means that the current user installed desktop prior to this
   * metric being added and we will thus never be able to provide a value.
   */
  readonly timeToFirstCreatedRepository?: number

  /**
   * Time (in seconds) from when the user first launched the application and
   * entered the welcome wizard until the user crafted their first commit.
   *
   * A negative value means that this action hasn't yet taken place while
   * undefined means that the current user installed desktop prior to this
   * metric being added and we will thus never be able to provide a value.
   */
  readonly timeToFirstCommit?: number

  /**
   * Time (in seconds) from when the user first launched the application and
   * entered the welcome wizard until the user performed their first push of a
   * repository to GitHub.com or GitHub Enterprise. This metric does not track
   * pushes to non-GitHub remotes.
   */
  readonly timeToFirstGitHubPush?: number

  /**
   * Time (in seconds) from when the user first launched the application and
   * entered the welcome wizard until the user first checked out a branch in any
   * repository which is not the default branch of that repository.
   *
   * Note that this metric will be set regardless of whether that repository was
   * a GitHub.com/GHE repository, local repository or has a non-GitHub remote.
   *
   * A negative value means that this action hasn't yet taken place while
   * undefined means that the current user installed desktop prior to this
   * metric being added and we will thus never be able to provide a value.
   */
  readonly timeToFirstNonDefaultBranchCheckout?: number

  /**
   * Time (in seconds) from when the user first launched the application and
   * entered the welcome wizard until the user completed the wizard.
   *
   * A negative value means that this action hasn't yet taken place while
   * undefined means that the current user installed desktop prior to this
   * metric being added and we will thus never be able to provide a value.
   */
  readonly timeToWelcomeWizardTerminated?: number
}

interface ICalculatedStats {
  /** The app version. */
  readonly version: string

  /** The OS version. */
  readonly osVersion: string

  /** The platform. */
  readonly platform: string

  /** The architecture. */
  readonly architecture: Architecture

  /** The number of total repositories. */
  readonly repositoryCount: number

  /** The number of GitHub repositories. */
  readonly gitHubRepositoryCount: number

  /** The install ID. */
  readonly guid: string

  /** Is the user logged in with a GitHub.com account? */
  readonly dotComAccount: boolean

  /** Is the user logged in with an Enterprise account? */
  readonly enterpriseAccount: boolean

  /** Whether any currently signed-in account uses refreshable OAuth credentials. */
  readonly usesShortLivedToken: boolean

  /**
   * The name of the currently selected theme/application appearance as set at
   * time of stats submission.
   */
  readonly theme: string

  /** The selected terminal emulator at the time of stats submission */
  readonly selectedTerminalEmulator: string

  /** The selected text editor at the time of stats submission */
  readonly selectedTextEditor: string

  readonly eventType: 'usage'

  /**
   * _[Forks]_ How many repos did the user commit in without having `write`
   * access?
   *
   * This is a hack in that its really a "computed daily measure" and the moment
   * we have another one of those we should consider refactoring them into their
   * own interface
   */
  readonly repositoriesCommittedInWithoutWriteAccess: number

  /**
   * whether not to the user has chosent to view diffs in split, or unified (the
   * default) diff view mode
   */
  readonly diffMode: 'split' | 'unified'

  /**
   * Whether the app was launched from the Applications folder or not. This is
   * only relevant on macOS, null will be sent otherwise.
   */
  readonly launchedFromApplicationsFolder: boolean | null

  /** Whether or not the user has enabled high-signal notifications */
  readonly notificationsEnabled: boolean

  /** Whether OS permission allows notifications, or null if unavailable or unknown. */
  readonly notificationsPermission: boolean | null

  /** Whether or not the user has their accessibility setting set for viewing link underlines */
  readonly linkUnderlinesVisible: boolean

  /** Whether or not the user has their accessibility setting set for viewing diff check marks */
  readonly diffCheckMarksVisible: boolean

  /**
   * Whether or not the user has enabled the external credential helper or null
   * if the user has not yet made an active decision
   **/
  readonly useExternalCredentialHelper?: boolean | null

  /**
   * Whether or not the user has the filtering changes enabled
   **/
  readonly filteringChangesEnabled: boolean

  /** Whether or not the user has the git hooks environment enabled */
  readonly gitHooksEnvEnabled: boolean

  /** The resolved model ID for Copilot conflict resolution */
  readonly copilotConflictResolutionModel: string
}

type DailyStats = ICalculatedStats &
  ILaunchStats &
  Omit<IDailyMeasures, 'id'> &
  IOnboardingStats &
  IMultiAccountStats

interface IOptInStatusPing {
  readonly eventType: 'ping'
  readonly optIn: boolean
  readonly previousOptInValue: boolean | null
}

type StatsPayload = DailyStats | IOptInStatusPing

interface ITelemetryEvent {
  readonly app: 'desktop'
  readonly event_type: 'usage' | 'ping'
  readonly dimensions: Readonly<Record<string, string>>
  readonly measures?: Readonly<Record<string, number>>
}

interface ITelemetryPayload {
  readonly events: ReadonlyArray<ITelemetryEvent>
}

/**
 * Testable interface for StatsStore
 *
 * Note: for the moment this only contains methods that are needed for testing,
 * so fight the urge to implement every public method from StatsStore here
 *
 */
export interface IStatsStore {
  increment: (k: keyof NumericMeasures, n?: number) => Promise<void>
}

function stringifyDimensions<
  T extends { readonly [K in keyof T]: string | boolean | null }
>(dimensions: T): Readonly<Record<string, string>> {
  return Object.fromEntries(
    Object.entries(dimensions).map(([key, value]) => [key, String(value)])
  )
}

/**
 * Transform the flat payload accepted by Central into CAFE's TelemetryAPI
 * event format. CAFE expects `eventType` as `event_type`, dimensions encoded
 * as strings, and measures encoded as integers inside an `events` array.
 * Central previously performed the string conversion and integer rounding
 * server-side, so the CAFE payload must perform those conversions here.
 *
 * This conversion stays at the HTTP boundary so the legacy Central path can
 * continue sending the original payload unchanged.
 */
export function buildStatsPayload(body: StatsPayload): ITelemetryPayload {
  if (body.eventType === 'ping') {
    return {
      events: [
        {
          app: 'desktop',
          event_type: body.eventType,
          dimensions: stringifyDimensions({
            optIn: body.optIn,
            previousOptInValue: body.previousOptInValue,
          }),
        },
      ],
    }
  }

  const {
    eventType,
    version,
    osVersion,
    platform,
    architecture,
    guid,
    theme,
    selectedTerminalEmulator,
    selectedTextEditor,
    diffMode,
    dotComAccount,
    enterpriseAccount,
    hasMultipleAccountsPerEndpoint,
    usesShortLivedToken,
    notificationsEnabled,
    notificationsPermission,
    launchedFromApplicationsFolder,
    linkUnderlinesVisible,
    diffCheckMarksVisible,
    useExternalCredentialHelper,
    filteringChangesEnabled,
    gitHooksEnvEnabled,
    copilotConflictResolutionModel,
    active,
    tutorialStarted,
    tutorialRepoCreated,
    tutorialEditorInstalled,
    tutorialBranchCreated,
    tutorialFileEdited,
    tutorialCommitCreated,
    tutorialBranchPushed,
    tutorialPrCreated,
    tutorialCompleted,
    mainReadyTime,
    loadTime,
    rendererReadyTime,
    ...remainingMeasures
  } = body

  // Central converted dimension values to strings for us.
  const dimensions = stringifyDimensions({
    version,
    osVersion,
    platform,
    architecture,
    guid,
    theme,
    selectedTerminalEmulator,
    selectedTextEditor,
    diffMode,
    dotComAccount,
    enterpriseAccount,
    hasMultipleAccountsPerEndpoint,
    usesShortLivedToken,
    notificationsEnabled,
    notificationsPermission,
    launchedFromApplicationsFolder,
    linkUnderlinesVisible,
    diffCheckMarksVisible,
    useExternalCredentialHelper: useExternalCredentialHelper ?? null,
    filteringChangesEnabled,
    gitHooksEnvEnabled,
    copilotConflictResolutionModel,
    active,
    tutorialStarted,
    tutorialRepoCreated,
    tutorialEditorInstalled,
    tutorialBranchCreated,
    tutorialFileEdited,
    tutorialCommitCreated,
    tutorialBranchPushed,
    tutorialPrCreated,
    tutorialCompleted,
  })

  // Central rounded decimal measures to integers for us.
  const measures = {
    ...remainingMeasures,
    mainReadyTime: Math.round(mainReadyTime),
    loadTime: Math.round(loadTime),
    rendererReadyTime: Math.round(rendererReadyTime),
  }

  return {
    events: [
      {
        app: 'desktop',
        event_type: eventType,
        dimensions,
        measures,
      },
    ],
  }
}

const defaultPostImplementation = (body: StatsPayload) => {
  return fetch(StatsEndpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'user-agent': getUserAgent(),
    },
    body: JSON.stringify(buildStatsPayload(body)),
  })
}

type DailyMeasureKey = Exclude<keyof IDailyMeasures, 'id'>

const HighWaterMarkMeasures: ReadonlySet<DailyMeasureKey> = new Set([
  'worktreeMaxCount',
  'highestTutorialStepCompleted',
])

interface IDailyStatsSnapshot {
  readonly payload: DailyStats
  readonly dailyMeasures: IDailyMeasures
  readonly launchKeys: ReadonlyArray<number>
  readonly repositoriesCommittedInWithoutWriteAccessIds: ReadonlyArray<number>
}

function subtractReportedDailyMeasures(
  current: IDailyMeasures,
  reported: IDailyMeasures
): { readonly remaining: IDailyMeasures; readonly hasRemainingData: boolean } {
  const remaining: Record<string, number | boolean | undefined> = {}
  let hasRemainingData = false

  for (const [key, defaultValue] of Object.entries(DefaultDailyMeasures)) {
    const measureKey = key as DailyMeasureKey
    const currentValue = current[measureKey]
    const reportedValue = reported[measureKey]

    if (
      typeof defaultValue === 'boolean' &&
      typeof currentValue === 'boolean' &&
      typeof reportedValue === 'boolean'
    ) {
      const value = currentValue && !reportedValue
      remaining[key] = value
      if (value !== defaultValue) {
        hasRemainingData = true
      }
    } else if (
      typeof defaultValue === 'number' &&
      typeof currentValue === 'number' &&
      typeof reportedValue === 'number'
    ) {
      const value = HighWaterMarkMeasures.has(measureKey)
        ? currentValue > reportedValue
          ? currentValue
          : defaultValue
        : Math.max(0, currentValue - reportedValue)
      remaining[key] = value
      if (value !== defaultValue) {
        hasRemainingData = true
      }
    }
  }

  return {
    remaining: {
      ...DefaultDailyMeasures,
      ...remaining,
    },
    hasRemainingData,
  }
}

/** The store for the app's stats. */
export class StatsStore implements IStatsStore {
  private uiActivityMonitorSubscription: Disposable | null = null

  /** Has the user opted out of stats reporting? */
  private optOut: boolean
  private usesShortLivedToken = false
  private reportingStats = false
  private repositoriesCommittedInWithoutWriteAccessDuringReport: Set<number> | null =
    null

  public constructor(
    private readonly db: StatsDatabase,
    private readonly uiActivityMonitor: IUiActivityMonitor,
    private readonly post = defaultPostImplementation
  ) {
    const storedValue = getHasOptedOutOfStats()

    this.optOut = storedValue || false

    // If the user has set an opt out value but we haven't sent the ping yet,
    // give it a shot now.
    if (!getBoolean(HasSentOptInPingKey, false)) {
      this.sendOptInStatusPing(this.optOut, storedValue)
    }

    this.enableUiActivityMonitoring()

    window.addEventListener('unhandledrejection', async () => {
      try {
        this.increment('unhandledRejectionCount')
      } catch (err) {
        log.error(`Failed recording unhandled rejection`, err)
      }
    })
  }

  /** Should the app report its daily stats? */
  private shouldReportDailyStats(): boolean {
    const lastDate = getNumber(LastDailyStatsReportKey, 0)
    const now = Date.now()
    return now - lastDate > DailyStatsReportInterval
  }

  /** Update installation-level short-lived-token usage from the account list. */
  public setUsesShortLivedToken(value: boolean): void {
    this.usesShortLivedToken = value
  }

  /** Count a single token refresh lifecycle event without credential metadata. */
  public recordTokenRefreshEvent(event: TokenRefreshEvent): Promise<void> {
    if (event.kind === 'transient-failure') {
      const measures = {
        timeout: 'tokenRefreshTransientFailureTimeoutCount',
        network: 'tokenRefreshTransientFailureNetworkCount',
        rateLimited: 'tokenRefreshTransientFailureRateLimitedCount',
        server: 'tokenRefreshTransientFailureServerCount',
        otherHttp: 'tokenRefreshTransientFailureOtherHttpCount',
        otherOAuth: 'tokenRefreshTransientFailureOtherOAuthCount',
        unknown: 'tokenRefreshTransientFailureUnknownCount',
      } as const
      const measure = measures[event.failureKind]
      return this.updateDailyMeasures(m => ({
        ...m,
        tokenRefreshTransientFailureCount:
          m.tokenRefreshTransientFailureCount + 1,
        [measure]: m[measure] + 1,
      }))
    }
    const measures: Readonly<
      Record<
        Exclude<TokenRefreshEvent['kind'], 'transient-failure'>,
        keyof NumericMeasures
      >
    > = {
      attempt: 'tokenRefreshAttemptCount',
      success: 'tokenRefreshSuccessCount',
      'non-transient-failure': 'tokenRefreshNonTransientFailureCount',
      abandoned: 'tokenRefreshAbandonedCount',
      'required-sign-in': 'tokenRefreshRequiredSignInCount',
    }
    return this.increment(measures[event.kind])
  }

  /** Report any stats which are eligible for reporting. */
  public async reportStats(
    accounts: ReadonlyArray<Account>,
    repositories: ReadonlyArray<Repository>
  ) {
    if (this.optOut) {
      return
    }

    // Never report stats while in dev or test. They could be pretty crazy.
    if (__DEV__ || process.env.TEST_ENV) {
      return
    }

    // don't report until the user has had a chance to view and opt-in for
    // sharing their stats with us
    if (!hasShownWelcomeFlow()) {
      return
    }

    if (!this.shouldReportDailyStats() || this.reportingStats) {
      return
    }

    this.reportingStats = true

    try {
      const now = Date.now()
      const snapshot = await this.getDailyStatsSnapshot(
        accounts,
        repositories,
        true
      )

      if (await this.postDailyStats(snapshot.payload)) {
        await this.clearReportedDailyStats(snapshot)
        setNumber(LastDailyStatsReportKey, now)
      }
    } finally {
      this.reportingStats = false
      this.repositoriesCommittedInWithoutWriteAccessDuringReport = null
    }
  }

  /**
   * Send the current stats immediately without clearing them or updating the
   * daily reporting schedule.
   */
  public async sendStats(
    accounts: ReadonlyArray<Account>,
    repositories: ReadonlyArray<Repository>
  ): Promise<boolean> {
    if (this.optOut) {
      return false
    }

    const { payload } = await this.getDailyStatsSnapshot(accounts, repositories)
    return this.postDailyStats(payload)
  }

  private async postDailyStats(payload: DailyStats): Promise<boolean> {
    try {
      const response = await this.post(payload)
      if (!response.ok) {
        throw new Error(
          `Unexpected status: ${response.statusText} (${response.status})`
        )
      }

      log.info('Stats reported.')
      return true
    } catch (e) {
      log.error('Error reporting stats:', e)
      return false
    }
  }

  /** Record the given launch stats. */
  public async recordLaunchStats(stats: ILaunchStats) {
    await this.db.launches.add(stats)
  }

  /**
   * Clear the stored daily stats. Not meant to be called directly. Marked as
   * public in order to enable testing of a specific scenario, see
   * stats-store-tests for more detail.
   */
  public async clearDailyStats() {
    await this.db.launches.clear()
    await this.db.dailyMeasures.clear()

    // This is a one-off, and the moment we have another computed daily measure
    // we should consider refactoring them into their own interface
    localStorage.removeItem(RepositoriesCommittedInWithoutWriteAccessKey)

    this.enableUiActivityMonitoring()
  }

  /**
   * Clear only the daily stats captured in the given snapshot, preserving any
   * measures, launches, or activity recorded while the report was in flight.
   */
  private async clearReportedDailyStats(snapshot: IDailyStatsSnapshot) {
    await this.db.transaction(
      'rw',
      this.db.launches,
      this.db.dailyMeasures,
      async () => {
        if (snapshot.launchKeys.length > 0) {
          await this.db.launches.bulkDelete([...snapshot.launchKeys])
        }

        const current = await this.db.dailyMeasures.limit(1).first()
        if (current === undefined) {
          return
        }

        const currentWithDefaults: IDailyMeasures = {
          ...DefaultDailyMeasures,
          ...current,
        }
        const { remaining, hasRemainingData } = subtractReportedDailyMeasures(
          currentWithDefaults,
          snapshot.dailyMeasures
        )

        if (hasRemainingData) {
          await this.db.dailyMeasures.put({ ...remaining, id: current.id })
        } else {
          await this.db.dailyMeasures.clear()
        }
      }
    )

    if (snapshot.repositoriesCommittedInWithoutWriteAccessIds.length > 0) {
      const reportedIds = new Set(
        snapshot.repositoriesCommittedInWithoutWriteAccessIds
      )
      const repeatedIds =
        this.repositoriesCommittedInWithoutWriteAccessDuringReport
      const remainingIds = getNumberArray(
        RepositoriesCommittedInWithoutWriteAccessKey
      ).filter(id => !reportedIds.has(id) || repeatedIds?.has(id) === true)
      if (remainingIds.length > 0) {
        setNumberArray(
          RepositoriesCommittedInWithoutWriteAccessKey,
          remainingIds
        )
      } else {
        localStorage.removeItem(RepositoriesCommittedInWithoutWriteAccessKey)
      }
    }

    if (snapshot.dailyMeasures.active) {
      this.enableUiActivityMonitoring()
    }
  }

  private enableUiActivityMonitoring() {
    if (this.uiActivityMonitorSubscription !== null) {
      return
    }

    this.uiActivityMonitorSubscription = this.uiActivityMonitor.onActivity(
      this.onUiActivity
    )
  }

  private disableUiActivityMonitoring() {
    if (this.uiActivityMonitorSubscription === null) {
      return
    }

    this.uiActivityMonitorSubscription.dispose()
    this.uiActivityMonitorSubscription = null
  }

  /** Get the daily stats and a snapshot of the backing store records included. */
  private async getDailyStatsSnapshot(
    accounts: ReadonlyArray<Account>,
    repositories: ReadonlyArray<Repository>,
    trackConcurrentRepoIds = false
  ): Promise<IDailyStatsSnapshot> {
    const { launchStats, launchKeys } = await this.getAverageLaunchStats()
    const dailyMeasures = await this.getDailyMeasures()
    const userType = this.determineUserType(accounts)
    const repositoryCounts = this.categorizedRepositoryCounts(repositories)
    const onboardingStats = this.getOnboardingStats()
    const useCustomShell = getBoolean(useCustomShellKey, false)
    const selectedTerminalEmulator = useCustomShell
      ? 'custom'
      : localStorage.getItem(terminalEmulatorKey) || 'none'
    const useCustomEditor = getBoolean(useCustomEditorKey, false)
    const selectedTextEditor = useCustomEditor
      ? 'custom'
      : localStorage.getItem(textEditorKey) || 'none'
    const repositoriesCommittedInWithoutWriteAccessIds = getNumberArray(
      RepositoriesCommittedInWithoutWriteAccessKey
    )
    if (trackConcurrentRepoIds) {
      this.repositoriesCommittedInWithoutWriteAccessDuringReport = new Set()
    }
    const repositoriesCommittedInWithoutWriteAccess =
      repositoriesCommittedInWithoutWriteAccessIds.length
    const diffMode = getShowSideBySideDiff() ? 'split' : 'unified'
    const linkUnderlinesVisible = getBoolean(
      underlineLinksKey,
      underlineLinksDefault
    )
    const diffCheckMarksVisible = getBoolean(
      showDiffCheckMarksKey,
      showDiffCheckMarksDefault
    )
    const useExternalCredentialHelper =
      getBoolean(useExternalCredentialHelperKey) ?? null

    const filteringChangesEnabled = getBoolean(
      showChangesFilterKey,
      showChangesFilterDefault
    )

    // isInApplicationsFolder is undefined when not running on Darwin
    const launchedFromApplicationsFolder = __DARWIN__
      ? await isInApplicationFolder()
      : null

    return {
      payload: {
        eventType: 'usage',
        version: __RELEASE_CHANNEL__ === 'development' ? 'dev' : getVersion(),
        osVersion: getOS(),
        platform: process.platform,
        architecture: await getAppArchitecture(),
        theme: getPersistedThemeName(),
        selectedTerminalEmulator,
        selectedTextEditor,
        notificationsEnabled: getNotificationsEnabled(),
        notificationsPermission: await getSystemNotificationsPermission(),
        usesShortLivedToken: this.usesShortLivedToken,
        ...launchStats,
        ...dailyMeasures,
        ...userType,
        ...getMultiAccountStats(accounts, repositories),
        ...onboardingStats,
        guid: await getRendererGUID(),
        ...repositoryCounts,
        repositoriesCommittedInWithoutWriteAccess,
        diffMode,
        launchedFromApplicationsFolder,
        linkUnderlinesVisible,
        diffCheckMarksVisible,
        useExternalCredentialHelper,
        filteringChangesEnabled,
        gitHooksEnvEnabled: getHooksEnvEnabled(),
        copilotConflictResolutionModel:
          this.getSelectedCopilotConflictResolutionModel(),
      },
      dailyMeasures,
      launchKeys,
      repositoriesCommittedInWithoutWriteAccessIds,
    }
  }

  /**
   * Reads the user's selected Copilot conflict resolution model from
   * localStorage and resolves it to the actual model ID string.
   */
  private getSelectedCopilotConflictResolutionModel(): string {
    try {
      const raw = localStorage.getItem('selected-copilot-models-by-account')
      if (raw !== null) {
        const parsed: unknown = JSON.parse(raw)
        if (typeof parsed === 'object' && parsed !== null) {
          for (const selections of Object.values(parsed)) {
            if (typeof selections === 'object' && selections !== null) {
              const selection = (selections as Record<string, unknown>)[
                'conflict-resolution'
              ]
              if (typeof selection === 'string' && selection.length > 0) {
                const key = parseModelKey(selection)
                return key.modelId || DefaultCopilotModel
              }
            }
          }
        }
      }
    } catch {
      // Fall through to default
    }
    return DefaultCopilotModel
  }

  private getOnboardingStats(): IOnboardingStats {
    const wizardInitiatedAt = getLocalStorageTimestamp(
      WelcomeWizardInitiatedAtKey
    )

    // If we don't have a start time for the wizard none of our other metrics
    // makes sense. This will happen for users who installed the app before we
    // started tracking onboarding stats.
    if (wizardInitiatedAt === null) {
      return {}
    }

    const timeToWelcomeWizardTerminated = timeTo(WelcomeWizardCompletedAtKey)
    const timeToFirstAddedRepository = timeTo(FirstRepositoryAddedAtKey)
    const timeToFirstClonedRepository = timeTo(FirstRepositoryClonedAtKey)
    const timeToFirstCreatedRepository = timeTo(FirstRepositoryCreatedAtKey)
    const timeToFirstCommit = timeTo(FirstCommitCreatedAtKey)
    const timeToFirstGitHubPush = timeTo(FirstPushToGitHubAtKey)
    const timeToFirstNonDefaultBranchCheckout = timeTo(
      FirstNonDefaultBranchCheckoutAtKey
    )

    return {
      timeToWelcomeWizardTerminated,
      timeToFirstAddedRepository,
      timeToFirstClonedRepository,
      timeToFirstCreatedRepository,
      timeToFirstCommit,
      timeToFirstGitHubPush,
      timeToFirstNonDefaultBranchCheckout,
    }
  }

  private categorizedRepositoryCounts(repositories: ReadonlyArray<Repository>) {
    return {
      repositoryCount: repositories.length,
      gitHubRepositoryCount: repositories.filter(r => r.gitHubRepository)
        .length,
    }
  }

  /** Determines if an account is a dotCom and/or enterprise user */
  private determineUserType(accounts: ReadonlyArray<Account>) {
    return {
      dotComAccount: accounts.some(isDotComAccount),
      enterpriseAccount: accounts.some(isEnterpriseAccount),
      enterpriseAccountCount: accounts.filter(isEnterpriseAccount).length,
    }
  }

  /** Calculate the average launch stats and capture their primary keys. */
  private async getAverageLaunchStats(): Promise<{
    readonly launchStats: ILaunchStats
    readonly launchKeys: ReadonlyArray<number>
  }> {
    const { launches, launchKeys } = await this.db.transaction(
      'r',
      this.db.launches,
      async () => {
        const keys = await this.db.launches.toCollection().primaryKeys()
        const rows = await this.db.launches.bulkGet(keys)
        return {
          launches: rows.filter(
            (row): row is ILaunchStats => row !== undefined
          ),
          launchKeys: keys,
        }
      }
    )

    if (!launches.length) {
      return {
        launchStats: {
          mainReadyTime: -1,
          loadTime: -1,
          rendererReadyTime: -1,
        },
        launchKeys,
      }
    }

    const start: ILaunchStats = {
      mainReadyTime: 0,
      loadTime: 0,
      rendererReadyTime: 0,
    }

    const totals = launches.reduce((running, current) => {
      return {
        mainReadyTime: running.mainReadyTime + current.mainReadyTime,
        loadTime: running.loadTime + current.loadTime,
        rendererReadyTime:
          running.rendererReadyTime + current.rendererReadyTime,
      }
    }, start)

    return {
      launchStats: {
        mainReadyTime: totals.mainReadyTime / launches.length,
        loadTime: totals.loadTime / launches.length,
        rendererReadyTime: totals.rendererReadyTime / launches.length,
      },
      launchKeys,
    }
  }

  /** Get the daily measures. */
  private async getDailyMeasures(): Promise<IDailyMeasures> {
    const measures: IDailyMeasures | undefined = await this.db.dailyMeasures
      .limit(1)
      .first()
    return {
      ...DefaultDailyMeasures,
      ...measures,
      // We could spread the database ID in, but we really don't want it.
      id: undefined,
    }
  }

  private async updateDailyMeasures<K extends keyof IDailyMeasures>(
    fn: (measures: IDailyMeasures) => Pick<IDailyMeasures, K>
  ): Promise<void> {
    const defaultMeasures = DefaultDailyMeasures
    await this.db.transaction('rw', this.db.dailyMeasures, async () => {
      const measures = await this.db.dailyMeasures.limit(1).first()
      const measuresWithDefaults = {
        ...defaultMeasures,
        ...measures,
      }
      const newMeasures = merge(measuresWithDefaults, fn(measuresWithDefaults))

      return this.db.dailyMeasures.put(newMeasures)
    })
  }

  /** Record that a commit was accomplished. */
  public async recordCommit(): Promise<void> {
    await this.increment('commits')
    createLocalStorageTimestamp(FirstCommitCreatedAtKey)
  }

  /**
   * Record that a commit was undone.
   *
   * @param cleanWorkingDirectory Whether the working directory is clean.
   */
  public recordCommitUndone = (cleanWorkingDirectory: boolean) =>
    this.increment(
      cleanWorkingDirectory
        ? 'commitsUndoneWithoutChanges'
        : 'commitsUndoneWithChanges'
    )

  /**
   * Record that the user amended a commit.
   *
   * @param withFileChanges Whether the amendment included file changes or not.
   */
  public recordAmendCommitSuccessful = (withFileChanges: boolean) =>
    this.increment(
      withFileChanges
        ? 'amendCommitSuccessfulWithFileChangesCount'
        : 'amendCommitSuccessfulWithoutFileChangesCount'
    )

  /** Record that a merge has been initiated from the `Branch -> Merge Into
   * Current Branch` menu item */
  public recordMenuInitiatedMerge = (isSquash: boolean = false) =>
    this.increment(
      isSquash
        ? 'squashMergeIntoCurrentBranchMenuCount'
        : 'mergeIntoCurrentBranchMenuCount'
    )

  public recordRepoClicked = (repoHasIndicator: boolean) =>
    this.increment(
      repoHasIndicator
        ? 'repoWithIndicatorClicked'
        : 'repoWithoutIndicatorClicked'
    )

  /** Set whether the user has opted out of stats reporting. */
  public async setOptOut(
    optOut: boolean,
    userViewedPrompt: boolean
  ): Promise<void> {
    const changed = this.optOut !== optOut

    this.optOut = optOut

    const previousValue = getBoolean(StatsOptOutKey)

    setBoolean(StatsOptOutKey, optOut)

    if (changed || userViewedPrompt) {
      await this.sendOptInStatusPing(optOut, previousValue)
    }
  }

  /** Has the user opted out of stats reporting? */
  public getOptOut(): boolean {
    return this.optOut
  }

  public async recordPush(account: Account | null, options?: PushOptions) {
    if (account === null) {
      await this.recordPushToGenericRemote(options)
    } else if (isDotComAccount(account)) {
      await this.recordPushToGitHub(options)
    } else {
      await this.recordPushToGitHubEnterprise(options)
    }
  }

  /** Record that the user pushed to GitHub.com */
  private async recordPushToGitHub(options?: PushOptions): Promise<void> {
    await this.increment(
      options && options.forceWithLease
        ? 'dotcomForcePushCount'
        : 'dotcomPushCount'
    )
    createLocalStorageTimestamp(FirstPushToGitHubAtKey)
  }

  /** Record that the user pushed to a GitHub Enterprise instance */
  private async recordPushToGitHubEnterprise(
    options?: PushOptions
  ): Promise<void> {
    await this.increment(
      options && options.forceWithLease
        ? 'enterpriseForcePushCount'
        : 'enterprisePushCount'
    )

    // Note, this is not a typo. We track both GitHub.com and GitHub Enterprise
    // under the same key
    createLocalStorageTimestamp(FirstPushToGitHubAtKey)
  }

  /** Record that the user pushed to a generic remote */
  private recordPushToGenericRemote = (options?: PushOptions) =>
    this.increment(
      options && options.forceWithLease
        ? 'externalForcePushCount'
        : 'externalPushCount'
    )

  public recordWelcomeWizardInitiated() {
    setNumber(WelcomeWizardInitiatedAtKey, Date.now())
    localStorage.removeItem(WelcomeWizardCompletedAtKey)
  }

  public recordWelcomeWizardTerminated() {
    setNumber(WelcomeWizardCompletedAtKey, Date.now())
  }

  public recordAddExistingRepository() {
    createLocalStorageTimestamp(FirstRepositoryAddedAtKey)
  }

  public recordCloneRepository() {
    createLocalStorageTimestamp(FirstRepositoryClonedAtKey)
  }

  /** Record the outcome of a Git credential request for a GitHub account */
  public recordCredentialOutcome(outcome: CredentialOutcome) {
    switch (outcome) {
      case 'assigned-account':
        return this.increment('gitCredentialFromAssignedAccountCount')
      case 'after-prompt':
        return this.increment('gitCredentialAfterPromptCount')
      case 'unavailable-in-background':
        return this.increment('gitCredentialUnavailableInBackgroundCount')
      case 'not-provided':
        return this.increment('gitCredentialNotProvidedCount')
      case 'rejected':
        return this.increment('gitCredentialRejectedCount')
      default:
        return assertNever(outcome, `Unknown credential outcome: ${outcome}`)
    }
  }

  public recordCreateRepository() {
    createLocalStorageTimestamp(FirstRepositoryCreatedAtKey)
  }

  public recordNonDefaultBranchCheckout() {
    createLocalStorageTimestamp(FirstNonDefaultBranchCheckoutAtKey)
  }

  /** Record the number of stash entries created outside of Desktop for the day
   * */
  public addStashEntriesCreatedOutsideDesktop = (stashCount: number) =>
    this.increment('stashEntriesCreatedOutsideDesktop', stashCount)

  private onUiActivity = async () => {
    this.disableUiActivityMonitoring()

    return this.updateDailyMeasures(m => ({ active: true }))
  }

  /*
   * Onboarding tutorial metrics
   */

  /**
   * Onboarding tutorial has been started, the user has clicked the button to
   * start the onboarding tutorial.
   */
  public recordTutorialStarted() {
    return this.updateDailyMeasures(() => ({ tutorialStarted: true }))
  }

  /** Onboarding tutorial has been successfully created */
  public recordTutorialRepoCreated() {
    return this.updateDailyMeasures(() => ({ tutorialRepoCreated: true }))
  }

  public recordTutorialEditorInstalled() {
    return this.updateDailyMeasures(() => ({ tutorialEditorInstalled: true }))
  }

  public recordTutorialBranchCreated() {
    return this.updateDailyMeasures(() => ({
      tutorialEditorInstalled: true,
      tutorialBranchCreated: true,
    }))
  }

  public recordTutorialFileEdited() {
    return this.updateDailyMeasures(() => ({
      tutorialEditorInstalled: true,
      tutorialBranchCreated: true,
      tutorialFileEdited: true,
    }))
  }

  public recordTutorialCommitCreated() {
    return this.updateDailyMeasures(() => ({
      tutorialEditorInstalled: true,
      tutorialBranchCreated: true,
      tutorialFileEdited: true,
      tutorialCommitCreated: true,
    }))
  }

  public recordTutorialBranchPushed() {
    return this.updateDailyMeasures(() => ({
      tutorialEditorInstalled: true,
      tutorialBranchCreated: true,
      tutorialFileEdited: true,
      tutorialCommitCreated: true,
      tutorialBranchPushed: true,
    }))
  }

  public recordTutorialPrCreated() {
    return this.updateDailyMeasures(() => ({
      tutorialEditorInstalled: true,
      tutorialBranchCreated: true,
      tutorialFileEdited: true,
      tutorialCommitCreated: true,
      tutorialBranchPushed: true,
      tutorialPrCreated: true,
    }))
  }

  public recordTutorialCompleted() {
    return this.updateDailyMeasures(() => ({ tutorialCompleted: true }))
  }

  public recordHighestTutorialStepCompleted(step: number) {
    return this.updateDailyMeasures(m => ({
      highestTutorialStepCompleted: Math.max(
        step,
        m.highestTutorialStepCompleted
      ),
    }))
  }

  /**
   * Record that the user made a commit in a repository they don't have `write`
   * access to. Dedupes based on the database ID provided
   *
   * @param gitHubRepositoryDbId database ID for the GitHubRepository of the
   *                             local repo this commit was made in
   */
  public recordRepositoryCommitedInWithoutWriteAccess(
    gitHubRepositoryDbId: number
  ) {
    this.repositoriesCommittedInWithoutWriteAccessDuringReport?.add(
      gitHubRepositoryDbId
    )
    const ids = getNumberArray(RepositoriesCommittedInWithoutWriteAccessKey)
    if (!ids.includes(gitHubRepositoryDbId)) {
      setNumberArray(RepositoriesCommittedInWithoutWriteAccessKey, [
        ...ids,
        gitHubRepositoryDbId,
      ])
    }
  }

  private recordSquashUndone = () => this.increment('squashUndoneCount')

  public async recordOperationConflictsEncounteredCount(
    kind: MultiCommitOperationKind
  ): Promise<void> {
    switch (kind) {
      case MultiCommitOperationKind.Squash:
        return this.increment('squashConflictsEncounteredCount')
      case MultiCommitOperationKind.Reorder:
        return this.increment('reorderConflictsEncounteredCount')
      case MultiCommitOperationKind.Rebase:
        // ignored because rebase records different stats
        return
      case MultiCommitOperationKind.CherryPick:
      case MultiCommitOperationKind.Merge:
        log.error(
          `[recordOperationConflictsEncounteredCount] - Operation not supported: ${kind}`
        )
        return
      default:
        return assertNever(kind, `Unknown operation kind of ${kind}.`)
    }
  }

  public async recordOperationSuccessful(
    kind: MultiCommitOperationKind
  ): Promise<void> {
    switch (kind) {
      case MultiCommitOperationKind.Squash:
        return this.increment('squashSuccessfulCount')
      case MultiCommitOperationKind.Reorder:
        return this.increment('reorderSuccessfulCount')
      case MultiCommitOperationKind.CherryPick:
        return this.increment('cherryPickSuccessfulCount')
      case MultiCommitOperationKind.Rebase:
        // ignored because rebase records different stats
        return
      case MultiCommitOperationKind.Merge:
        log.error(
          `[recordOperationSuccessful] - Operation not supported: ${kind}`
        )
        return
      default:
        return assertNever(kind, `Unknown operation kind of ${kind}.`)
    }
  }

  public async recordOperationSuccessfulWithConflicts(
    kind: MultiCommitOperationKind
  ): Promise<void> {
    switch (kind) {
      case MultiCommitOperationKind.Squash:
        return this.increment('squashSuccessfulWithConflictsCount')
      case MultiCommitOperationKind.Reorder:
        return this.increment('reorderSuccessfulWithConflictsCount')
      case MultiCommitOperationKind.Rebase:
        return this.increment('rebaseSuccessAfterConflictsCount')
      case MultiCommitOperationKind.CherryPick:
      case MultiCommitOperationKind.Merge:
        log.error(
          `[recordOperationSuccessfulWithConflicts] - Operation not supported: ${kind}`
        )
        return
      default:
        return assertNever(kind, `Unknown operation kind of ${kind}.`)
    }
  }

  public async recordOperationUndone(
    kind: MultiCommitOperationKind
  ): Promise<void> {
    switch (kind) {
      case MultiCommitOperationKind.Squash:
        return this.recordSquashUndone()
      case MultiCommitOperationKind.Reorder:
        return this.increment('reorderUndoneCount')
      case MultiCommitOperationKind.CherryPick:
        return this.increment('cherryPickUndoneCount')
      case MultiCommitOperationKind.Rebase:
      case MultiCommitOperationKind.Merge:
        log.error(`[recordOperationUndone] - Operation not supported: ${kind}`)
        return
      default:
        return assertNever(kind, `Unknown operation kind of ${kind}.`)
    }
  }

  // Generates the stat field name for the given PR review type and suffix.
  private getStatFieldForRequestReviewState(
    reviewType: ValidNotificationPullRequestReviewState,
    suffix: PullRequestReviewStatFieldSuffix
  ): PullRequestReviewStatField {
    const infixMap: Record<
      ValidNotificationPullRequestReviewState,
      PullRequestReviewStatFieldInfix
    > = {
      CHANGES_REQUESTED: 'ChangesRequested',
      APPROVED: 'Approved',
      COMMENTED: 'Commented',
    }

    return `pullRequestReview${infixMap[reviewType]}${suffix}`
  }

  // Generic method to record stats related to Pull Request review
  // notifications.
  private recordPullRequestReviewStat(
    reviewType: ValidNotificationPullRequestReviewState,
    suffix: PullRequestReviewStatFieldSuffix
  ) {
    const statField = this.getStatFieldForRequestReviewState(reviewType, suffix)
    return this.increment(statField)
  }

  /** Records a PR review Alive event eligible for a notification. */
  public recordPullRequestReviewNotification(
    reviewType: ValidNotificationPullRequestReviewState
  ): Promise<void> {
    return this.recordPullRequestReviewStat(reviewType, 'NotificationCount')
  }

  /** Records a PR review notification accepted with OS permission. */
  public recordPullRequestReviewNotificationShown(
    reviewType: ValidNotificationPullRequestReviewState
  ): Promise<void> {
    return this.recordPullRequestReviewStat(
      reviewType,
      'NotificationShownCount'
    )
  }

  public recordPullRequestReviewNotificationClicked(
    reviewType: ValidNotificationPullRequestReviewState
  ): Promise<void> {
    return this.recordPullRequestReviewStat(reviewType, 'NotificationClicked')
  }

  public recordPullRequestReviewDialogSwitchToPullRequest(
    reviewType: ValidNotificationPullRequestReviewState
  ): Promise<void> {
    return this.recordPullRequestReviewStat(
      reviewType,
      'DialogSwitchToPullRequestCount'
    )
  }

  /** Mark the maximum number of worktrees observed in a repository */
  public recordWorktreeCount(count: number): Promise<void> {
    return this.updateDailyMeasures(m => ({
      worktreeMaxCount: Math.max(m.worktreeMaxCount, count),
    }))
  }

  public increment = (k: keyof NumericMeasures, n = 1) =>
    this.updateDailyMeasures(
      m => ({ [k]: m[k] + n } as Pick<IDailyMeasures, keyof NumericMeasures>)
    )

  /**
   * Send opt-in ping with details of previous stored value (if known)
   *
   * @param optOut        Whether or not the user has opted out of usage
   *                      reporting.
   * @param previousValue The raw, current value stored for the "stats-opt-out"
   *                      localStorage key, or undefined if no previously stored
   *                      value exists.
   */
  private async sendOptInStatusPing(
    optOut: boolean,
    previousValue: boolean | undefined
  ): Promise<void> {
    // The analytics pipeline expects us to submit `optIn` but we track `optOut`
    // so we need to invert the value before we send it.
    const optIn = !optOut
    const previousOptInValue =
      previousValue === undefined ? null : !previousValue
    const direction = optIn ? 'in' : 'out'

    try {
      const response = await this.post({
        eventType: 'ping',
        optIn,
        previousOptInValue,
      })
      if (!response.ok) {
        throw new Error(
          `Unexpected status: ${response.statusText} (${response.status})`
        )
      }

      setBoolean(HasSentOptInPingKey, true)

      log.info(`Opt ${direction} reported.`)
    } catch (e) {
      log.error(`Error reporting opt ${direction}:`, e)
    }
  }
}

/**
 * Store the current date (in unix time) in localStorage.
 *
 * If the provided key already exists it will not be overwritten.
 */
function createLocalStorageTimestamp(key: string) {
  if (localStorage.getItem(key) === null) {
    setNumber(key, Date.now())
  }
}

/**
 * Get a time stamp (in unix time) from localStorage.
 *
 * If the key doesn't exist or if the stored value can't be converted into a
 * number this method will return null.
 */
function getLocalStorageTimestamp(key: string): number | null {
  return getNumber(key) ?? null
}

/**
 * Calculate the duration (in seconds) between the time the welcome wizard was
 * initiated to the time for the given action.
 *
 * If no time stamp exists for when the welcome wizard was initiated, which
 * would be the case if the user completed the wizard before we introduced
 * onboarding metrics, or if the delta between the two values are negative
 * (which could happen if a user manually manipulated localStorage in order to
 * run the wizard again) this method will return undefined.
 */
function timeTo(key: string): number | undefined {
  const startTime = getLocalStorageTimestamp(WelcomeWizardInitiatedAtKey)

  if (startTime === null) {
    return undefined
  }

  const endTime = getLocalStorageTimestamp(key)
  return endTime === null || endTime <= startTime
    ? -1
    : Math.round((endTime - startTime) / 1000)
}

/**
 * Return a value indicating whether the user has opted out of stats reporting
 * or not.
 */
export function getHasOptedOutOfStats() {
  return getBoolean(StatsOptOutKey)
}
