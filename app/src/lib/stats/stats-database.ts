import Dexie from 'dexie'

// NB: This _must_ be incremented whenever the DB key scheme changes.
const DatabaseVersion = 2

/** The timing stats for app launch. */
export interface ILaunchStats {
  /**
   * The time (in milliseconds) it takes from when our main process code is
   * first loaded until the app `ready` event is emitted.
   */
  readonly mainReadyTime: number

  /**
   * The time (in milliseconds) it takes from when loading begins to loading
   * end.
   */
  readonly loadTime: number

  /**
   * The time (in milliseconds) it takes from when our renderer process code is
   * first loaded until the renderer `ready` event is emitted.
   */
  readonly rendererReadyTime: number
}

/** The daily measures captured for stats. */
export interface IDailyMeasures {
  /** The ID in the database. */
  readonly id?: number

  /** The number of commits. */
  readonly commits: number

  /** The number of times the user has opened a shell from the app. */
  readonly openShellCount: number

  /** The number of times the user invoked the GitHub Copilot app handoff. */
  readonly openInCopilotAppCount: number

  /** Token refresh exchanges started, excluding debug expiry overrides. */
  readonly tokenRefreshAttemptCount: number

  /** Token refreshes successfully saved and installed. */
  readonly tokenRefreshSuccessCount: number

  /** Recoverable token refresh failures that retain credentials. */
  readonly tokenRefreshTransientFailureCount: number

  /** Token refresh requests that reach Desktop's timeout deadline. */
  readonly tokenRefreshTransientFailureTimeoutCount: number

  /** Token refresh requests that fail before receiving an HTTP response. */
  readonly tokenRefreshTransientFailureNetworkCount: number

  /** Token refresh requests rejected by HTTP or OAuth rate limiting. */
  readonly tokenRefreshTransientFailureRateLimitedCount: number

  /** Token refresh requests receiving an HTTP 5xx response. */
  readonly tokenRefreshTransientFailureServerCount: number

  /** Other unsuccessful HTTP token refresh responses. */
  readonly tokenRefreshTransientFailureOtherHttpCount: number

  /** Unrecognized OAuth errors in token refresh responses. */
  readonly tokenRefreshTransientFailureOtherOAuthCount: number

  /** Token refresh failures without a recognized request failure kind. */
  readonly tokenRefreshTransientFailureUnknownCount: number

  /** Rejected refresh tokens or malformed replacement credentials. */
  readonly tokenRefreshNonTransientFailureCount: number

  /** Token refreshes overtaken by sign-out or replacement sign-in. */
  readonly tokenRefreshAbandonedCount: number

  /** Accounts actually retired because a token refresh failed. */
  readonly tokenRefreshRequiredSignInCount: number

  /** The number of partial commits. */
  readonly partialCommits: number

  /** The number of commits created with one or more co-authors. */
  readonly coAuthoredCommits: number

  /** The number of commits undone by the user with a dirty working directory. */
  readonly commitsUndoneWithChanges: number

  /** The number of commits undone by the user with a clean working directory. */
  readonly commitsUndoneWithoutChanges: number

  /** The number of times a branch is compared to an arbitrary branch */
  readonly branchComparisons: number

  /** The number of times a branch is compared to the default branch */
  readonly defaultBranchComparisons: number

  /** The number of times a merge is initiated in the `compare` sidebar */
  readonly mergesInitiatedFromComparison: number

  /** The number of times the `Branch -> Update From Default Branch` menu item is used */
  readonly updateFromDefaultBranchMenuCount: number

  /** The number of times the `Branch -> Merge Into Current Branch` menu item is used */
  readonly mergeIntoCurrentBranchMenuCount: number

  /** The number of times a merge is initiated from the branches panel UI */
  readonly mergesInitiatedFromBranchesPanel: number

  /** The number of times the user checks out a branch using the PR menu */
  readonly prBranchCheckouts: number

  /** The numbers of times a repo with indicators is clicked on repo list view */
  readonly repoWithIndicatorClicked: number

  /** The numbers of times a repo without indicators is clicked on repo list view */
  readonly repoWithoutIndicatorClicked: number

  /** The number of times the user pushes to GitHub.com */
  readonly dotcomPushCount: number

  /** The number of times the user pushes with `--force-with-lease` to GitHub.com */
  readonly dotcomForcePushCount: number

  /** The number of times the user pushed to a GitHub Enterprise instance */
  readonly enterprisePushCount: number

  /** The number of times the user pushes with `--force-with-lease` to a GitHub Enterprise instance */
  readonly enterpriseForcePushCount: number

  /** The number of times the users pushes to a generic remote */
  readonly externalPushCount: number

  /** The number of times the users pushes with `--force-with-lease` to a generic remote */
  readonly externalForcePushCount: number

  /** The number of times the user merged before seeing the result of the merge hint */
  readonly mergedWithLoadingHintCount: number

  /** The number of times the user has merged after seeing the 'no conflicts' merge hint */
  readonly mergedWithCleanMergeHintCount: number

  /** The number of times the user has merged after seeing the 'you have XX conflicted files' warning */
  readonly mergedWithConflictWarningHintCount: number

  /** Whether or not the app has been interacted with during the current reporting window */
  readonly active: boolean

  /** The number of times a `git pull` initiated by Desktop resulted in a merge conflict for the user */
  readonly mergeConflictFromPullCount: number

  /** The number of times a `git merge` initiated by Desktop resulted in a merge conflict for the user */
  readonly mergeConflictFromExplicitMergeCount: number

  /** The number of times a conflicted merge was successfully completed by the user */
  readonly mergeSuccessAfterConflictsCount: number

  /** The number of times a conflicted merge was aborted by the user */
  readonly mergeAbortedAfterConflictsCount: number

  /** The number of commits that will go unattributed to GitHub users */
  readonly unattributedCommits: number

  /**
   * The number of times the user made a commit to a repo hosted on
   * a GitHub Enterprise instance
   */
  readonly enterpriseCommits: number

  /** The number of times the user made a commit to a repo hosted on GitHub.com */
  readonly dotcomCommits: number

  /** The number of times the user made a commit to a protected GitHub or GitHub Enterprise repository */
  readonly commitsToProtectedBranch: number

  /** The number of times the user made a commit to a repository with branch protections enabled */
  readonly commitsToRepositoryWithBranchProtections: number

  /** The number of times the user dismissed the merge conflicts dialog */
  readonly mergeConflictsDialogDismissalCount: number

  /** The number of times the user dismissed the merge conflicts dialog with conflicts left */
  readonly anyConflictsLeftOnMergeConflictsDialogDismissalCount: number

  /** The number of times the user reopened the merge conflicts dialog (after closing it) */
  readonly mergeConflictsDialogReopenedCount: number

  /** The number of times the user committed a conflicted merge via the merge conflicts dialog */
  readonly guidedConflictedMergeCompletionCount: number

  /** The number of times the user committed a conflicted merge outside the merge conflicts dialog */
  readonly unguidedConflictedMergeCompletionCount: number

  /** The number of times the user is taken to the create pull request page on dotcom including.
   *
   * NB - This metric tracks all times including when
   * `createPullRequestFromPreviewCount` this is tracked.
   * */
  readonly createPullRequestCount: number

  /** The number of times the user is taken to the create pull request page on dotcom from the preview dialog */
  readonly createPullRequestFromPreviewCount: number

  /** The number of times the rebase conflicts dialog is dismissed */
  readonly rebaseConflictsDialogDismissalCount: number

  /** The number of times the rebase conflicts dialog is reopened */
  readonly rebaseConflictsDialogReopenedCount: number

  /** The number of times an aborted rebase is detected */
  readonly rebaseAbortedAfterConflictsCount: number

  /** The number of times a successful rebase after handling conflicts is detected */
  readonly rebaseSuccessAfterConflictsCount: number

  /** The number of times a successful rebase without conflicts is detected */
  readonly rebaseSuccessWithoutConflictsCount: number

  /** The number of times a rebase finishes without effect because the branch was already up-to-date */
  readonly rebaseWithBranchAlreadyUpToDateCount: number

  /** The number of times a user performed a pull with `pull.rebase` in config set to `true` */
  readonly pullWithRebaseCount: number

  /** The number of times a user has pulled with `pull.rebase` unset or set to `false` */
  readonly pullWithDefaultSettingCount: number

  /**
   * The number of stash entries created outside of Desktop
   * in a given 24 hour day
   */
  readonly stashEntriesCreatedOutsideDesktop: number

  /**
   * The number of times the user is presented with the error
   * message "Some of your changes would be overwritten"
   */
  readonly errorWhenSwitchingBranchesWithUncommmittedChanges: number

  /** The number of times the user opens the "Rebase current branch" menu item */
  readonly rebaseCurrentBranchMenuCount: number

  /** The number of times the user views a stash entry after checking out a branch */
  readonly stashViewedAfterCheckoutCount: number

  /** The number of times the user **doesn't** view a stash entry after checking out a branch */
  readonly stashNotViewedAfterCheckoutCount: number

  /** The number of times the user elects to stash changes on the current branch  */
  readonly stashCreatedOnCurrentBranchCount: number

  /** The number of times the user elects to take changes to new branch instead of stashing them */
  readonly changesTakenToNewBranchCount: number

  /** The number of times the user elects to restore an entry from their stash */
  readonly stashRestoreCount: number

  /** The number of times the user elects to discard a stash entry */
  readonly stashDiscardCount: number

  /**
   * The number of times the user views the stash entry as a result
   * of clicking the "Stashed changes" row directly
   */
  readonly stashViewCount: number

  /** The number of times the user takes no action on a stash entry once viewed */
  readonly noActionTakenOnStashCount: number
  /**
   * The number of times the user has opened their external editor from the
   * suggested next steps view
   */
  readonly suggestedStepOpenInExternalEditor: number

  /**
   * The number of times the user has opened their repository in Finder/Explorer
   * from the suggested next steps view
   */
  readonly suggestedStepOpenWorkingDirectory: number

  /**
   * The number of times the user has opened their repository on GitHub from the
   * suggested next steps view
   */
  readonly suggestedStepViewOnGitHub: number

  /**
   * The number of times the user has used the publish repository action from the
   * suggested next steps view
   */
  readonly suggestedStepPublishRepository: number

  /**
   * The number of times the user has used the publish branch action branch from
   * the suggested next steps view
   */
  readonly suggestedStepPublishBranch: number

  /**
   * The number of times the user has used the Create PR suggestion
   * in the suggested next steps view. Note that this number is a
   * subset of `createPullRequestCount`. I.e. if the Create PR suggestion
   * is invoked both `suggestedStepCreatePR` and `createPullRequestCount`
   * will increment whereas if a PR is created from the menu or from
   * a keyboard shortcut only `createPullRequestCount` will increment.
   */
  readonly suggestedStepCreatePullRequest: number

  /**
   * The number of times the user has used the view stash action from
   * the suggested next steps view
   */
  readonly suggestedStepViewStash: number

  /**
   *  _[Onboarding tutorial]_
   *  Has the user clicked the button to start the onboarding tutorial?
   */
  readonly tutorialStarted: boolean

  /**
   * _[Onboarding tutorial]_
   * Has the user successfully created a tutorial repo?
   */
  readonly tutorialRepoCreated: boolean

  /**
   * _[Onboarding tutorial]_
   * Has the user installed an editor, skipped this step, or have an editor already installed?
   */
  readonly tutorialEditorInstalled: boolean

  /**
   * _[Onboarding tutorial]_
   * Has the user successfully completed the create a branch step?
   */
  readonly tutorialBranchCreated: boolean

  /**
   * _[Onboarding tutorial]_
   * Has the user completed the edit a file step?
   */
  readonly tutorialFileEdited: boolean

  /**
   * _[Onboarding tutorial]_
   * Has the user completed the commit a file change step?
   */
  readonly tutorialCommitCreated: boolean

  /**
   * _[Onboarding tutorial]_
   * Has the user completed the push a branch step?
   */
  readonly tutorialBranchPushed: boolean

  /**
   * _[Onboarding tutorial]_
   * Has the user completed the create a PR step?
   */
  readonly tutorialPrCreated: boolean

  /**
   * _[Onboarding tutorial]_
   * Has the user completed all tutorial steps?
   */
  readonly tutorialCompleted: boolean

  /**
   * _[Onboarding tutorial]_
   * What's the highest tutorial step completed by user?
   * (`0` is tutorial created, first step is `1`)
   */
  readonly highestTutorialStepCompleted: number

  /**
   * _[Forks]_
   * How many commits did the user make in a repo they
   * don't have `write` access to?
   */
  readonly commitsToRepositoryWithoutWriteAccess: number

  /** _[Forks]_
   * How many forks did the user create from Desktop?
   */
  readonly forksCreated: number

  /**
   * How many times has the user begun creating an issue from Desktop?
   */
  readonly issueCreationWebpageOpenedCount: number

  /**
   * How many tags have been created from the Desktop UI?
   */
  readonly tagsCreatedInDesktop: number

  /**
   * How many tags have been created in total.
   */
  readonly tagsCreated: number

  /**
   * How many tags have been deleted.
   */
  readonly tagsDeleted: number

  /** Number of times the user has changed between unified and split diffs */
  readonly diffModeChangeCount: number

  /** Number of times the user has opened the diff options popover */
  readonly diffOptionsViewedCount: number

  /** Number of times the user has switched to or from History/Changes */
  readonly repositoryViewChangeCount: number

  /** Number of times the user has encountered an unhandled rejection */
  readonly unhandledRejectionCount: number

  /** The number of times a successful cherry pick occurs */
  readonly cherryPickSuccessfulCount: number

  /** The number of times a cherry pick is initiated through drag and drop */
  readonly cherryPickViaDragAndDropCount: number

  /** The number of times a cherry pick is initiated through the context menu */
  readonly cherryPickViaContextMenuCount: number

  /** The number of times a drag operation was started and canceled */
  readonly dragStartedAndCanceledCount: number

  /** The number of times conflicts encountered during a merge  */
  readonly mergeConflictsEncounteredCount: number

  /** The number of times conflicts encountered during a rebase  */
  readonly rebaseConflictsEncounteredCount: number

  /** The number of times conflicts encountered during a cherry pick  */
  readonly cherryPickConflictsEncounteredCount: number

  /** The number of times cherry pick ended successfully after conflicts  */
  readonly cherryPickSuccessfulWithConflictsCount: number

  /** The number of times cherry pick of multiple commits initiated  */
  readonly cherryPickMultipleCommitsCount: number

  /** The number of times a cherry pick was undone  */
  readonly cherryPickUndoneCount: number

  /** The number of times a branch was created during a cherry-pick */
  readonly cherryPickBranchCreatedCount: number

  /** The number of times the user started amending a commit */
  readonly amendCommitStartedCount: number

  /** The number of times the user amended a commit with file changes */
  readonly amendCommitSuccessfulWithFileChangesCount: number

  /** The number of times the user amended a commit without file changes */
  readonly amendCommitSuccessfulWithoutFileChangesCount: number

  /** The number of times a successful reorder occurs */
  readonly reorderSuccessfulCount: number

  /** The number of times a reorder is initiated */
  readonly reorderStartedCount: number

  /** The number of times conflicts encountered during a reorder  */
  readonly reorderConflictsEncounteredCount: number

  /** The number of times reorder ended successfully after conflicts  */
  readonly reorderSuccessfulWithConflictsCount: number

  /** The number of times reorder of multiple commits initiated  */
  readonly reorderMultipleCommitsCount: number

  /** The number of times a reorder was undone  */
  readonly reorderUndoneCount: number

  /** The number of times conflicts encountered during a squash */
  readonly squashConflictsEncounteredCount: number

  /** The number of times squash of multiple commits invoked  */
  readonly squashMultipleCommitsInvokedCount: number

  /** The number of times a successful squash occurs */
  readonly squashSuccessfulCount: number

  /** The number of times squash ended successfully after conflicts  */
  readonly squashSuccessfulWithConflictsCount: number

  /** The number of times a squash is initiated through the context menu */
  readonly squashViaContextMenuInvokedCount: number

  /** The number of times a squash is initiated through drag and drop */
  readonly squashViaDragAndDropInvokedCount: number

  /** The number of times a squash was undone  */
  readonly squashUndoneCount: number

  /** The number of times the `Branch -> Squash and Merge Into Current Branch` menu item is used */
  readonly squashMergeIntoCurrentBranchMenuCount: number

  /** The number of times squash merge ended successfully after conflicts  */
  readonly squashMergeSuccessfulWithConflictsCount: number

  /** The number of times a successful squash merge occurs */
  readonly squashMergeSuccessfulCount: number

  /** The number of times a squash merge is initiated */
  readonly squashMergeInvokedCount: number

  /** The number of times the user reset to a previous commit. */
  readonly resetToCommitCount: number

  /** The number of times the user opens the check run popover. */
  readonly opensCheckRunsPopover: number

  /** The number of times the user clicks link to view a check online */
  readonly viewsCheckOnline: number

  /** The number of times the user clicks link to view a check job step online */
  readonly viewsCheckJobStepOnline: number

  /** The number of times the user reruns checks */
  readonly rerunsChecks: number

  /** The number of eligible "checks failed" Alive events */
  readonly checksFailedNotificationCount: number

  /** The number of "checks failed" notifications accepted with OS permission */
  readonly checksFailedNotificationShownCount: number

  /**
   * The number of "checks failed" notifications the user received for a recent
   * repository other than the selected one.
   */
  readonly checksFailedNotificationFromRecentRepoCount: number

  /**
   * The number of "checks failed" notifications the user received for a
   * non-recent repository other than the selected one.
   */
  readonly checksFailedNotificationFromNonRecentRepoCount: number

  /** The number of "checks failed" notifications the user clicked */
  readonly checksFailedNotificationClicked: number

  /** The number of times the "checks failed" dialog was opened */
  readonly checksFailedDialogOpenCount: number

  /**
   * The number of times the user decided to switch to the affected pull request
   * from the "checks failed" dialog.
   */
  readonly checksFailedDialogSwitchToPullRequestCount: number

  /**
   * The number of times the user decided to re-run the checks from the "checks
   * failed" dialog.
   */
  readonly checksFailedDialogRerunChecksCount: number

  /**
   * The number of PR review notifications the user received for a recent
   * repository other than the selected one.
   */
  readonly pullRequestReviewNotificationFromRecentRepoCount: number

  /**
   * The number of PR review notifications the user received for a non-recent
   * repository other than the selected one.
   */
  readonly pullRequestReviewNotificationFromNonRecentRepoCount: number

  /** The number of eligible "approved PR" Alive events */
  readonly pullRequestReviewApprovedNotificationCount: number

  /** The number of "approved PR" notifications accepted with OS permission */
  readonly pullRequestReviewApprovedNotificationShownCount: number

  /** The number of "approved PR" notifications the user clicked */
  readonly pullRequestReviewApprovedNotificationClicked: number

  /**
   * The number of times the user decided to switch to the affected pull request
   * from the "approved PR" dialog.
   */
  readonly pullRequestReviewApprovedDialogSwitchToPullRequestCount: number

  /** The number of eligible "commented PR" review Alive events */
  readonly pullRequestReviewCommentedNotificationCount: number

  /** The number of "commented PR" review notifications accepted with OS permission */
  readonly pullRequestReviewCommentedNotificationShownCount: number

  /** The number of "commented PR" notifications the user clicked */
  readonly pullRequestReviewCommentedNotificationClicked: number

  /**
   * The number of times the user decided to switch to the affected pull request
   * from the "commented PR" dialog.
   */
  readonly pullRequestReviewCommentedDialogSwitchToPullRequestCount: number

  /** The number of eligible "changes requested" Alive events */
  readonly pullRequestReviewChangesRequestedNotificationCount: number

  /** The number of "changes requested" notifications accepted with OS permission */
  readonly pullRequestReviewChangesRequestedNotificationShownCount: number

  /** The number of "changes requested" notifications the user clicked */
  readonly pullRequestReviewChangesRequestedNotificationClicked: number

  /**
   * The number of times the user decided to switch to the affected pull request
   * from the "changes requested" dialog.
   */
  readonly pullRequestReviewChangesRequestedDialogSwitchToPullRequestCount: number

  /** The number of eligible PR comment Alive events */
  readonly pullRequestCommentNotificationCount: number

  /** The number of PR comment notifications accepted with OS permission */
  readonly pullRequestCommentNotificationShownCount: number

  /** The number of "commented PR" notifications the user clicked */
  readonly pullRequestCommentNotificationClicked: number

  /**
   * The number of PR comment notifications the user received for a non-recent
   * repository other than the selected one.
   */
  readonly pullRequestCommentNotificationFromNonRecentRepoCount: number
  /**
   * The number of PR comment notifications the user received for a recent
   * repository other than the selected one.
   */
  readonly pullRequestCommentNotificationFromRecentRepoCount: number

  /**
   * The number of times the user decided to switch to the affected pull request
   * from the PR comment dialog.
   */
  readonly pullRequestCommentDialogSwitchToPullRequestCount: number

  /** The number of times the user did a multi commit diff where there were unreachable commits */
  readonly multiCommitDiffWithUnreachableCommitWarningCount: number

  /** The number of times the user does a multi commit diff from the history view */
  readonly multiCommitDiffFromHistoryCount: number

  /** The number of times the user does a multi commit diff from the compare */
  readonly multiCommitDiffFromCompareCount: number

  /** The number of times the user opens the unreachable commits dialog */
  readonly multiCommitDiffUnreachableCommitsDialogOpenedCount: number

  /** The number of times the user opens a submodule diff from the changes list */
  readonly submoduleDiffViewedFromChangesListCount: number

  /** The number of times the user opens a submodule diff from the History view */
  readonly submoduleDiffViewedFromHistoryCount: number

  /** The number of times the user opens a submodule repository from its diff */
  readonly openSubmoduleFromDiffCount: number

  /** The number of times a user has opened the preview pull request dialog */
  readonly previewedPullRequestCount: number
  /** The number of times a user initiates (from an empty state) typing in the changes filter bar */
  typedInChangesFilterCount: 0

  /** The number of times the user applies the "Included in Commit" Filter */
  appliesIncludedInCommitFilterCount: 0

  /** The number of times the user applies the "Excluded from Commit" Filter */
  appliesExcludedFromCommitFilterCount: 0

  /** The number of times the user applies the "New Files" Changes Filter */
  appliesNewFilesChangesFilterCount: 0

  /** The number of times the user applies the "Modified Files" Changes Filter */
  appliesModifiedFilesChangesFilterCount: 0

  /** The number of times the user applies the "Deleted Files" Changes Filter */
  appliesDeletedFilesChangesFilterCount: 0

  /** The number of times the user clears all filters */
  appliesClearAllChangesListFilterCount: 0

  /** The number of times the user adjust the filter from warnings about hidden changes */
  adjustedFiltersForHiddenChangesCount: 0

  /**
   * The number of enterprise accounts the user is signed in to. A host can
   * have several accounts, see `enterpriseHostCount` for the number of hosts.
   */
  readonly enterpriseAccountCount: number

  /** The number of times a user has clicked the "Generate commit message" button */
  readonly generateCommitMessageButtonClickCount: number

  /** The number of times a user got a commit message generated by Copilot */
  readonly generateCommitMessageCount: number

  /** The number of times a user used the verbatim commit message generated by Copilot */
  readonly generateCommitMessageUsedVerbatimCount: number

  /** The number of times a push was blocked by secret scanning */
  readonly pushBlockedBySecretScanningCount: number

  /** The number of times a secret is detected on push */
  readonly secretsDetectedOnPushCount: number

  /** The number of secrets detected on push that were bypassed */
  readonly secretsDetectedOnPushBypassedCount: number

  /** The number of times the user bypassed a secret with the reason of "False Positive" */
  readonly secretsDetectedOnPushBypassedAsFalsePositiveCount: number

  /** The number of times the user bypassed a secret with the reason of "Used in Test" */
  readonly secretsDetectedOnPushBypassedAsUsedInTestCount: number

  /** The number of times the user bypassed a secret with the reason of "Will Fix Later" */
  readonly secretsDetectedOnPushBypassedAsWillFixLaterCount: number

  /** The number of secrets detected on push where the delegated bypass link was clicked  */
  readonly secretsDetectedOnPushDelegatedBypassLinkClickedCount: number

  /** The number of times the user clicked on the secret remediation instructions link */
  readonly secretRemediationInstructionsLinkClickedCount: number

  /** The number of times the user switched between worktrees */
  readonly worktreeSwitchCount: number

  /** The number of times the user created a new worktree */
  readonly worktreeCreatedCount: number

  /** The number of times the user deleted a worktree */
  readonly worktreeDeletedCount: number

  /**
   * The maximum number of worktrees seen in any single repository during the
   * reporting period.
   */
  readonly worktreeMaxCount: number

  /** The number of times the user initiated Copilot conflict resolution */
  readonly initiateResolveConflictsWithCopilotCount: number

  /** The number of times the user accepted Copilot conflict resolution suggestions */
  readonly copilotConflictResolutionAcceptedCount: number

  /** The number of accepted resolutions where the user overrode at least one file */
  readonly copilotConflictResolutionWithOverridesCount: number

  /** The number of times the user switched to manual resolution after seeing Copilot suggestions */
  readonly copilotConflictResolutionSwitchToManualCount: number

  /** The number of times the user stopped Copilot conflict resolution while loading */
  readonly copilotConflictResolutionStoppedCount: number

  /** The number of times the conflict state disappeared after Copilot resolution was initiated */
  readonly copilotConflictResolutionNoConflictStateCount: number

  /** The number of times all conflicted files disappeared after Copilot resolution was initiated */
  readonly copilotConflictResolutionNoConflictedFilesCount: number

  /** The number of times every conflicted file was skipped by Copilot resolution */
  readonly copilotConflictResolutionAllFilesSkippedCount: number

  /** The number of times Copilot conflict resolution failed with an error */
  readonly copilotConflictResolutionErrorCount: number

  /** The number of Copilot conflict resolutions that took over 15 seconds */
  readonly copilotConflictResolutionOver15sCount: number

  /** The number of Copilot conflict resolutions that took over 30 seconds */
  readonly copilotConflictResolutionOver30sCount: number

  /** The number of Copilot conflict resolutions that took over 60 seconds */
  readonly copilotConflictResolutionOver60sCount: number

  /** The number of Copilot conflict resolutions that took over 120 seconds */
  readonly copilotConflictResolutionOver120sCount: number

  /** Actual openings of the Manual/Commit with Copilot choice. */
  readonly commitModeDropdownOpenedCount: number
  /** User-driven Manual to Copilot transitions. */
  readonly commitModeSwitchedToCopilotCount: number
  /** User-driven Copilot to Manual transitions. */
  readonly commitModeSwitchedToManualCount: number
  /** Admitted non-empty assisted workflows, excluding retries. */
  readonly copilotAssistedCommitStartedCount: number
  /** Non-empty workflows that dispatch model planning after local preflight. */
  readonly copilotAssistedCommitPlanningStartedCount: number
  /** Non-empty workflows with complete validated coverage and cumulative trees. */
  readonly copilotAssistedCommitPlanValidatedCount: number
  /** Non-empty workflows that enter native commit execution. */
  readonly copilotAssistedCommitExecutionStartedCount: number
  /** Verified locally accepted non-empty workflows. */
  readonly copilotAssistedCommitAcceptedCount: number
  /** Non-empty workflows ended by explicit user cancellation. */
  readonly copilotAssistedCommitCancelledCount: number
  /** Non-empty workflows whose assisted consent was declined. */
  readonly copilotAssistedCommitConsentDeclinedCount: number
  /** Failed non-empty workflows, excluding acceptance, cancellation and decline. */
  readonly copilotAssistedCommitErrorCount: number
  /** Failed workflows stopped by changed authorization or a retired session. */
  readonly copilotAssistedCommitErrorAuthorizationCount: number
  /** Failed workflows with a typed Copilot payment-required error. */
  readonly copilotAssistedCommitErrorQuotaOrBillingCount: number
  /** Failed workflows with a typed planning timeout. */
  readonly copilotAssistedCommitErrorTimeoutCount: number
  /** Failed workflows with an invalid response or rejected plan. */
  readonly copilotAssistedCommitErrorInvalidPlanCount: number
  /** Failed workflows with an invalid, unsafe or oversized planning input. */
  readonly copilotAssistedCommitErrorInvalidRequestCount: number
  /** Failed workflows with changed selection, repository or index. */
  readonly copilotAssistedCommitErrorInputChangedCount: number
  /** Failed workflows with commit, hook or commit-verification errors. */
  readonly copilotAssistedCommitErrorCommitCount: number
  /** Failed workflows with rollback or cleanup errors. */
  readonly copilotAssistedCommitErrorRecoveryCount: number
  /** Failed workflows without a recognized typed cause. */
  readonly copilotAssistedCommitErrorOtherCount: number
  /** Failed workflows before the first model request dispatch. */
  readonly copilotAssistedCommitErrorBeforePlanningCount: number
  /** Failed workflows during model planning, including response validation. */
  readonly copilotAssistedCommitErrorPlanningCount: number
  /** Failed workflows during local plan and repository-rule validation. */
  readonly copilotAssistedCommitErrorValidationCount: number
  /** Failed workflows during native execution or pre-acceptance finalization. */
  readonly copilotAssistedCommitErrorExecutionCount: number
  /** Invalid-request failures caused by prompts exceeding the input limit. */
  readonly copilotAssistedCommitInvalidRequestPromptTooLargeCount: number
  /** Invalid-request failures where a selected file has no commit delta. */
  readonly copilotAssistedCommitInvalidRequestNoCommitDeltaCount: number
  /** Invalid-request failures caused by unsupported or mismatched partial-selection conversion. */
  readonly copilotAssistedCommitInvalidRequestPartialConversionCount: number
  /** Invalid-request failures caused by submodules, conflicts, or an active Git operation. */
  readonly copilotAssistedCommitInvalidRequestSubmoduleOrConflictCount: number
  /** Invalid-request failures caused by repository, ref, config, or attribute snapshot guards. */
  readonly copilotAssistedCommitInvalidRequestRepoOrConfigCount: number
  /** Invalid-request failures caused by empty, invalid, missing, or unsafe file selections. */
  readonly copilotAssistedCommitInvalidRequestSelectionOrFileCount: number
  /** Other failures with an HTTP 429 rate-limit status from Copilot. */
  readonly copilotAssistedCommitOtherRateLimitCount: number
  /** Other failures with another HTTP 4xx status from Copilot. */
  readonly copilotAssistedCommitOtherHttp4xxCount: number
  /** Other failures with an HTTP 5xx status from Copilot. */
  readonly copilotAssistedCommitOtherHttp5xxCount: number
  /** Other failures from a typed Copilot SDK session error without an HTTP 4xx/5xx status. */
  readonly copilotAssistedCommitOtherSessionErrorCount: number
  /** Other failures without structured Copilot HTTP or session error metadata. */
  readonly copilotAssistedCommitOtherUnknownCount: number
  /** Successful explicit empty commits in assisted mode, without AI run counts. */
  readonly copilotAssistedCommitEmptyCommitCount: number
  /** Commits belonging to locally accepted non-empty assisted workflows. */
  readonly copilotAssistedCommitCreatedCommitCount: number
  /** Accepted non-empty workflows that produced more than one commit. */
  readonly copilotAssistedCommitMultiCommitRunCount: number
  /** Workflows taking explicit uncertain/unsafe split single-commit fallback. */
  readonly copilotAssistedCommitFallbackCount: number
  /** Workflows stopped by changed selected input. */
  readonly copilotAssistedCommitSelectionChangedCount: number
  /** Workflows stopped by external HEAD, branch or real-index changes. */
  readonly copilotAssistedCommitRepositoryChangedCount: number
  /** Workflows rejecting invalid coverage or unsafe cumulative trees. */
  readonly copilotAssistedCommitPlanRejectedCount: number
  /** Workflows detecting unexpected actual commit history/tree or hook index. */
  readonly copilotAssistedCommitCommitVerificationFailedCount: number
  /** Workflows retaining required rollback or cleanup intervention. */
  readonly copilotAssistedCommitRecoveryRequiredCount: number
  /** Actual automatic or retried rollback/cleanup attempts, excluding no-ops. */
  readonly copilotAssistedCommitRecoveryAttemptCount: number
  /** Recovery attempts completing required rollback/cleanup. */
  readonly copilotAssistedCommitRecoverySuccessCount: number
  /** Recovery attempts failing or blocked by external interference. */
  readonly copilotAssistedCommitRecoveryErrorCount: number
  /** Accepted non-empty workflows taking over 15 processing seconds. */
  readonly copilotAssistedCommitOver15sCount: number
  /** Accepted non-empty workflows taking over 30 processing seconds. */
  readonly copilotAssistedCommitOver30sCount: number
  /** Accepted non-empty workflows taking over 60 processing seconds. */
  readonly copilotAssistedCommitOver60sCount: number
  /** Accepted non-empty workflows taking over 120 processing seconds. */
  readonly copilotAssistedCommitOver120sCount: number
  /** Successful ordinary non-empty Manual actions, excluding special continuations. */
  readonly manualCommitWorkflowCount: number

  /** The number of sign-ins that added another account on an endpoint that already had a signed-in account */
  readonly additionalAccountSignInCount: number

  /** The number of confirmed sign-outs of an account with assigned repositories */
  readonly accountSignOutWithAssignmentsCount: number

  /** The number of confirmed sign-outs that cleared the account's repository assignments */
  readonly accountSignOutClearedAssignmentsCount: number

  /** The number of times the user cancelled signing out an account with assigned repositories */
  readonly accountSignOutCancelledCount: number

  /** The number of times a repository's account was changed in repository settings */
  readonly repositoryAccountChangedFromSettingsCount: number

  /** The number of times a repository's account was changed from the repository list context menu */
  readonly repositoryAccountChangedFromContextMenuCount: number

  /** The number of URL clones assigned to the only account with access, without asking */
  readonly cloneAccountAutoAssignedCount: number

  /** The number of URL clones where the user chose between several accounts with access */
  readonly cloneAccountChosenCount: number

  /** The number of URL clones left without an assigned account */
  readonly cloneAccountUnassignedCount: number

  /** The number of clones from the account picker for an endpoint with more than one signed-in account */
  readonly cloneFromAccountPickerOnMultiAccountEndpointCount: number

  /** The number of added GitHub repositories assigned to the only account with access, without asking */
  readonly addRepositoryAccountAutoAssignedCount: number

  /** The number of added GitHub repositories where the user chose between several accounts with access */
  readonly addRepositoryAccountChosenCount: number

  /** The number of added GitHub repositories left without an assigned account */
  readonly addRepositoryAccountUnassignedCount: number

  /** The number of repositories published with an account on an endpoint with more than one signed-in account */
  readonly publishOnMultiAccountEndpointCount: number

  /** The number of Git credential requests answered with the repository's assigned account without prompting */
  readonly gitCredentialFromAssignedAccountCount: number

  /** The number of Git credential requests answered after prompting for the repository's account */
  readonly gitCredentialAfterPromptCount: number

  /** The number of background Git credential requests for a repository without a usable account */
  readonly gitCredentialUnavailableInBackgroundCount: number

  /** The number of foreground Git credential requests for a GitHub repository that ended without a credential */
  readonly gitCredentialNotProvidedCount: number

  /** The number of times Git rejected a GitHub account credential */
  readonly gitCredentialRejectedCount: number
}

export class StatsDatabase extends Dexie {
  public declare launches: Dexie.Table<ILaunchStats, number>
  public declare dailyMeasures: Dexie.Table<IDailyMeasures, number>

  public constructor(name: string) {
    super(name)

    this.version(1).stores({
      launches: '++',
    })

    this.version(DatabaseVersion).stores({
      dailyMeasures: '++id',
    })
  }
}
