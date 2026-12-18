import * as React from 'react'
import { isAssistedCommitRepositoryLocked } from '../../models/assisted-commit-run'
import { isRepositoryAffectedByAssistedCommit } from '../../lib/git/repository-operation'
import { Dispatcher } from '../dispatcher'
import * as octicons from '../octicons/octicons.generated'
import { OcticonSymbol, syncClockwise } from '../octicons'
import {
  isRepositoryWithGitHubRepository,
  Repository,
} from '../../models/repository'
import { Resizable } from '../resizable'
import { TipState } from '../../models/tip'
import { ToolbarDropdown, DropdownState } from './dropdown'
import { enablePullRequestActions } from '../../lib/feature-flag'
import {
  FoldoutType,
  IConstrainedValue,
  IRepositoryState,
  isRebaseConflictState,
} from '../../lib/app-state'
import { BranchesContainer, PullRequestBadge } from '../branches'
import { assertNever } from '../../lib/fatal-error'
import { BranchesTab } from '../../models/branches-tab'
import { getPullRequestCommitRef, PullRequest } from '../../models/pull-request'
import { CIStatus } from '../branches/ci-status'
import classNames from 'classnames'
import { dragAndDropManager } from '../../lib/drag-and-drop-manager'
import { DragType } from '../../models/drag-drop'
import { CICheckRunPopover } from '../check-runs/ci-check-run-popover'
import { TooltipTarget } from '../lib/tooltip'
import { BranchType, Branch } from '../../models/branch'
import { PopupType } from '../../models/popup'
import { generateBranchContextMenuItems } from '../branches/branch-list-item-context-menu'
import { showContextualMenu } from '../../lib/menu-item'
import { Emoji } from '../../lib/emoji'
import { Account } from '../../models/account'
import { canShowAgentMerge } from '../../lib/get-account-for-repository'

interface IBranchDropdownProps {
  readonly dispatcher: Dispatcher

  /** The currently selected repository. */
  readonly repository: Repository

  /** The current repository state as derived from AppState */
  readonly repositoryState: IRepositoryState

  /** The width of the resizable branch dropdown button, as derived from AppState. */
  readonly branchDropdownWidth: IConstrainedValue

  /** Whether or not the branch dropdown is currently open */
  readonly isOpen: boolean

  /**
   * An event handler for when the drop down is opened, or closed, by a pointer
   * event or by pressing the space or enter key while focused.
   *
   * @param state    - The new state of the drop down
   */
  readonly onDropDownStateChanged: (state: DropdownState) => void

  /** The currently selected tab. */
  readonly selectedTab: BranchesTab

  /** The open pull requests in the repository. */
  readonly pullRequests: ReadonlyArray<PullRequest>

  /** The pull request associated with the current branch. */
  readonly currentPullRequest: PullRequest | null

  /** Are we currently loading pull requests? */
  readonly isLoadingPullRequests: boolean

  /** Whether this component should show its onboarding tutorial nudge arrow */
  readonly shouldNudge: boolean

  readonly showCIStatusPopover: boolean

  /** The repository's signed-in account. */
  readonly account: Account | null

  /** Map from the emoji shortcut (e.g., :+1:) to the image's local path. */
  readonly emoji: Map<string, Emoji>

  /** Whether the dropdown will trap focus or not. Defaults to true.
   *
   * Example of usage: If a dropdown is open and then a dialog subsequently, the
   * focus trap logic will stop propagation of the focus event to the dialog.
   * Thus, we want to disable this when dialogs are open since they will be
   * using the dialog focus management.
   */
  readonly enableFocusTrap: boolean

  readonly underlineLinks: boolean
}

interface IBranchDropdownState {
  readonly checksAnchor: HTMLElement | null
}

/**
 * A drop down for selecting the currently checked out branch.
 */
export class BranchDropdown extends React.Component<
  IBranchDropdownProps,
  IBranchDropdownState
> {
  public readonly state: IBranchDropdownState = { checksAnchor: null }
  private openedFromPullRequestButton = false
  private checkRunPopover = React.createRef<CICheckRunPopover>()

  /** Whether Branches may open; otherwise Checks asks to discard its draft. */
  public canOpenBranches() {
    return (
      !this.props.showCIStatusPopover ||
      this.checkRunPopover.current?.requestDismiss() !== false
    )
  }

  /** Close Checks if open, or let it ask to discard its draft first. */
  public closeChecksIfOpen() {
    return !this.props.showCIStatusPopover || this.closePopover()
  }

  private renderBranchFoldout = (): JSX.Element | null => {
    const repositoryState = this.props.repositoryState
    if (
      isAssistedCommitRepositoryLocked(
        repositoryState.changesState.assistedCommit
      ) ||
      isRepositoryAffectedByAssistedCommit(this.props.repository.path)
    ) {
      return null
    }
    const branchesState = repositoryState.branchesState

    const tip = repositoryState.branchesState.tip
    const currentBranch = tip.kind === TipState.Valid ? tip.branch : null
    return (
      <BranchesContainer
        allBranches={branchesState.allBranches}
        recentBranches={branchesState.recentBranches}
        currentBranch={currentBranch}
        defaultBranch={branchesState.defaultBranch}
        dispatcher={this.props.dispatcher}
        repository={this.props.repository}
        selectedTab={this.props.selectedTab}
        pullRequests={this.props.pullRequests}
        currentPullRequest={this.props.currentPullRequest}
        isLoadingPullRequests={this.props.isLoadingPullRequests}
        emoji={this.props.emoji}
        onDeleteBranch={this.onDeleteBranch}
        onRenameBranch={this.onRenameBranch}
        onCheckoutInNewWorktree={this.onCheckoutInNewWorktree}
        onCheckoutPRInNewWorktree={this.onCheckoutPRInNewWorktree}
        canShowAgentMerge={this.canShowAgentMerge}
        onShowAgentMerge={this.onShowAgentMerge}
        underlineLinks={this.props.underlineLinks}
      />
    )
  }

  private onDropDownStateChanged = (state: DropdownState) => {
    // Don't allow opening the drop down when checkout is in progress
    if (
      state === 'open' &&
      (this.props.repositoryState.checkoutProgress ||
        isAssistedCommitRepositoryLocked(
          this.props.repositoryState.changesState.assistedCommit
        ) ||
        isRepositoryAffectedByAssistedCommit(this.props.repository.path))
    ) {
      return
    }

    if (this.props.showCIStatusPopover && !this.closePopover()) {
      return
    }

    this.props.onDropDownStateChanged(state)
  }

  public render() {
    const { repositoryState, enableFocusTrap } = this.props
    const { branchesState, checkoutProgress, changesState } = repositoryState
    const { tip } = branchesState
    const { conflictState } = changesState

    const tipKind = tip.kind

    let icon: OcticonSymbol = octicons.gitBranch
    let iconClassName: string | undefined = undefined
    let title: string
    let description = __DARWIN__ ? 'Current Branch' : 'Current branch'
    let canOpen = true
    let disabled =
      isAssistedCommitRepositoryLocked(changesState.assistedCommit) ||
      isRepositoryAffectedByAssistedCommit(this.props.repository.path)
    let tooltip: string

    if (this.props.currentPullRequest) {
      icon = octicons.gitPullRequest
    }

    if (tip.kind === TipState.Unknown) {
      // TODO: this is bad and I feel bad
      return null
    } else if (tip.kind === TipState.Unborn) {
      title = tip.ref
      tooltip = `Current branch is ${tip.ref}`
      canOpen = branchesState.allBranches.some(
        b => !b.isDesktopForkRemoteBranch
      )
    } else if (tip.kind === TipState.Detached) {
      title = `On ${tip.currentSha.substring(0, 7)}`
      tooltip = 'Currently on a detached HEAD'
      icon = octicons.gitCommit
      description = 'Detached HEAD'
    } else if (tip.kind === TipState.Valid) {
      title = tooltip = tip.branch.name
    } else {
      return assertNever(tip, `Unknown tip state: ${tipKind}`)
    }

    let progressValue: number | undefined = undefined

    if (checkoutProgress) {
      title = checkoutProgress.target
      description = checkoutProgress.description

      if (checkoutProgress.value > 0) {
        const friendlyProgress = Math.round(checkoutProgress.value * 100)
        description = `${description} (${friendlyProgress}%)`
      }

      tooltip = `Checking out ${checkoutProgress.target}`
      progressValue = checkoutProgress.value
      icon = syncClockwise
      iconClassName = 'spin'
      canOpen = false
    } else if (conflictState !== null && isRebaseConflictState(conflictState)) {
      title = conflictState.targetBranch
      description = 'Rebasing branch'
      icon = octicons.gitBranch
      canOpen = false
      disabled = true
      tooltip = `Rebasing ${conflictState.targetBranch}`
    }

    const isOpen = this.props.isOpen
    const currentState: DropdownState =
      isOpen && canOpen && !disabled ? 'open' : 'closed'
    const buttonClassName = classNames('branch-toolbar-button', 'nudge-arrow', {
      'nudge-arrow-up': this.props.shouldNudge,
    })

    // Properties to override the default foldout style for the branch dropdown.
    // The min width of the foldout is different from `branchDropdownWidth.min`
    // because the branches list foldout min width we want set to 365px instead.
    const foldoutStyleOverrides: React.CSSProperties = {
      width: this.props.branchDropdownWidth.value,
      maxWidth: this.props.branchDropdownWidth.max,
      minWidth: 365,
    }

    const pullRequestButton = this.renderPullRequestButton()

    return (
      <>
        <Resizable
          width={this.props.branchDropdownWidth.value}
          onReset={this.onReset}
          onResize={this.onResize}
          maximumWidth={this.props.branchDropdownWidth.max}
          minimumWidth={this.props.branchDropdownWidth.min}
          description="Current branch dropdown button"
        >
          <ToolbarDropdown
            className="branch-button"
            icon={icon}
            iconClassName={iconClassName}
            title={title}
            description={description}
            foldoutStyleOverrides={foldoutStyleOverrides}
            onContextMenu={this.onBranchToolbarButtonContextMenu}
            tooltip={isOpen ? undefined : tooltip}
            onDropdownStateChanged={this.onDropDownStateChanged}
            dropdownContentRenderer={this.renderBranchFoldout}
            dropdownState={currentState}
            disabled={disabled}
            showDisclosureArrow={canOpen}
            progressValue={progressValue}
            buttonClassName={buttonClassName}
            onMouseEnter={this.onMouseEnter}
            onlyShowTooltipWhenOverflowed={true}
            isOverflowed={isDescriptionOverflowed}
            enableFocusTrap={enableFocusTrap}
          >
            {pullRequestButton === null && this.renderPullRequestInfo()}
          </ToolbarDropdown>
          {pullRequestButton === null &&
            this.props.showCIStatusPopover &&
            this.renderPopover(false, currentState === 'open')}
        </Resizable>
        {pullRequestButton}
      </>
    )
  }

  private onResize = (width: number) => {
    this.props.dispatcher.setBranchDropdownWidth(width)
  }

  private onReset = () => {
    this.props.dispatcher.resetBranchDropdownWidth()
  }

  /**
   * Method to capture when the mouse is over the branch dropdown button.
   *
   * We currently only use this in conjunction with dragging cherry picks so
   * that we can open the branch menu when dragging a commit over it.
   */
  private onMouseEnter = (): void => {
    if (dragAndDropManager.isDragOfTypeInProgress(DragType.Commit)) {
      dragAndDropManager.emitEnterDragZone('branch-button')
      if (this.canOpenBranches()) {
        this.props.dispatcher.showFoldout({ type: FoldoutType.Branch })
      }
    }
  }

  private onBranchToolbarButtonContextMenu = (
    event: React.MouseEvent<HTMLButtonElement>
  ): void => {
    event.preventDefault()

    const { tip } = this.props.repositoryState.branchesState

    if (tip.kind !== TipState.Valid) {
      return
    }

    const { branch } = tip

    const items = generateBranchContextMenuItems({
      branch,
      onRenameBranch: this.onRenameBranch,
      onViewBranchOnGitHub:
        isRepositoryWithGitHubRepository(this.props.repository) &&
        tip.branch.upstreamRemoteName
          ? this.onViewBranchOnGitHub
          : undefined,
      onViewPullRequestOnGitHub: this.props.currentPullRequest
        ? this.onViewPullRequestOnGithub
        : undefined,
      onDeleteBranch: this.onDeleteBranch,
    })

    showContextualMenu(items)
  }

  private getBranchWithName(branchName: string): Branch | undefined {
    return this.props.repositoryState.branchesState.allBranches.find(
      branch => branch.name === branchName
    )
  }

  private onRenameBranch = (branchName: string) => {
    const branch = this.getBranchWithName(branchName)

    if (branch === undefined) {
      return
    }

    this.props.dispatcher.showPopup({
      type: PopupType.RenameBranch,
      repository: this.props.repository,
      branch,
    })
  }

  private onViewBranchOnGitHub = () => {
    const tip = this.props.repositoryState.branchesState.tip
    const gitHubRepository = this.props.repository.gitHubRepository

    if (tip.kind !== TipState.Valid) {
      return
    }

    if (!gitHubRepository || gitHubRepository.htmlURL === null) {
      return
    }

    if (!tip.branch.upstreamWithoutRemote) {
      return
    }

    const url = `${gitHubRepository.htmlURL}/tree/${encodeURIComponent(
      tip.branch.upstreamWithoutRemote
    )}`

    this.props.dispatcher.openInBrowser(url)
  }

  private onViewPullRequestOnGithub = () => {
    const pr = this.props.currentPullRequest

    if (pr === null) {
      return
    }

    this.props.dispatcher.showPullRequestByPR(pr)
  }

  private onDeleteBranch = async (branchName: string) => {
    const branch = this.getBranchWithName(branchName)
    const { dispatcher, repository } = this.props

    if (branch === undefined) {
      return
    }

    if (branch.type === BranchType.Remote) {
      dispatcher.showPopup({
        type: PopupType.DeleteRemoteBranch,
        repository,
        branch,
      })
      return
    }

    const aheadBehind = await dispatcher.getBranchAheadBehind(
      repository,
      branch
    )
    dispatcher.showPopup({
      type: PopupType.DeleteBranch,
      repository,
      branch,
      existsOnRemote: aheadBehind !== null,
    })
  }

  private onCheckoutInNewWorktree = (branch: Branch) => {
    this.props.dispatcher.closeFoldout(FoldoutType.Branch)
    this.props.dispatcher.showPopup({
      type: PopupType.AddWorktree,
      repository: this.props.repository,
      initialBranchName: branch.name,
      initialWorktreeName: `${this.props.repository.name}-${branch.nameWithoutRemote}`,
    })
  }

  private onCheckoutPRInNewWorktree = (pullRequest: PullRequest) => {
    this.props.dispatcher.closeFoldout(FoldoutType.Branch)
    this.props.dispatcher.showPopup({
      type: PopupType.AddWorktree,
      repository: this.props.repository,
      initialBranchName: pullRequest.head.ref,
      initialWorktreeName: `${this.props.repository.name}-${pullRequest.pullRequestNumber}`,
    })
  }

  private canShowAgentMerge = (pullRequest: PullRequest) =>
    isRepositoryWithGitHubRepository(this.props.repository) &&
    canShowAgentMerge(this.props.account, pullRequest)

  private onShowAgentMerge = (pullRequest: PullRequest) => {
    const { repository } = this.props
    if (
      !isRepositoryWithGitHubRepository(repository) ||
      !this.canShowAgentMerge(pullRequest) ||
      !this.closeChecksIfOpen()
    ) {
      return
    }
    this.props.dispatcher.closeFoldout(FoldoutType.Branch)
    this.props.dispatcher.showPopup({
      type: PopupType.AgentMerge,
      repository,
      pullRequest,
    })
  }

  private renderPullRequestButton() {
    const pr = this.props.currentPullRequest
    if (pr === null || !enablePullRequestActions()) {
      return null
    }

    const prNumber = `#${pr.pullRequestNumber}`
    const title = `${prNumber} ${pr.title}`
    return (
      <ToolbarDropdown
        className="pull-request-dropdown"
        buttonClassName="pull-request-button"
        dropdownState={this.props.showCIStatusPopover ? 'open' : 'closed'}
        dropdownContentRenderer={this.renderChecksFoldout}
        onDropdownStateChanged={this.onPullRequestDropdownChanged}
        foldoutStyleOverrides={this.getChecksFoldoutStyle}
        enableFocusTrap={false}
        showDisclosureArrow={false}
        icon={pr.draft ? octicons.gitPullRequestDraft : octicons.gitPullRequest}
        description={
          <>
            <CIStatus
              dispatcher={this.props.dispatcher}
              repository={pr.base.gitHubRepository}
              localRepository={this.props.repository}
              commitRef={getPullRequestCommitRef(pr.pullRequestNumber)}
              focusable={false}
            />
            <span className="pr-kind">
              {pr.draft ? 'Draft pull request' : 'Pull request'}
            </span>
          </>
        }
        title={
          <>
            {prNumber}
            <span className="pr-title"> {pr.title}</span>
          </>
        }
        tooltip={title}
        ariaLabel={`Show checks for pull request ${title}`}
        buttonAriaHaspopup={true}
      />
    )
  }

  private renderChecksFoldout = () =>
    this.renderPopover(true, this.props.isOpen)

  private getChecksFoldoutStyle = ({
    left,
  }: ClientRect): React.CSSProperties => ({
    width: 'min(440px, 100%)',
    marginLeft: `min(${left}px, max(0px, 100% - 440px))`,
    // Only as tall as the content; longer content scrolls inside.
    height: 'auto',
    maxHeight: '100%',
  })

  private onPullRequestDropdownChanged = () => this.toggleChecks(true)
  private onBadgeClick = () => this.toggleChecks(false)

  private setChecksAnchor = (checksAnchor: HTMLElement | null) => {
    this.setState({ checksAnchor })
  }

  private toggleChecks(fromPullRequestButton: boolean) {
    this.props.dispatcher.closeFoldout(FoldoutType.Branch)

    if (this.props.showCIStatusPopover) {
      this.closePopover()
      return
    }

    this.openedFromPullRequestButton = fromPullRequestButton
    this.props.dispatcher.setShowCIStatusPopover(true)
  }

  private closePopover = (event?: MouseEvent): boolean => {
    const target = event?.target
    const rerunDialog = document.getElementById('rerun-check-runs')
    if (
      target instanceof Node &&
      (this.state.checksAnchor?.contains(target) ||
        (target instanceof Element &&
          target.closest('.pull-request-dropdown')) ||
        (rerunDialog !== null && rerunDialog.contains(target)))
    ) {
      return false
    }
    if (this.checkRunPopover.current?.requestDismiss() === false) {
      return false
    }

    this.openedFromPullRequestButton = false
    this.props.dispatcher.setShowCIStatusPopover(false)
    return true
  }

  private renderPopover(
    hasPullRequestButton: boolean,
    isBranchesOpen: boolean
  ) {
    const pr = this.props.currentPullRequest
    const { checksAnchor } = this.state
    const { tip } = this.props.repositoryState.branchesState
    // This is used for retrieving the PR's action check runs (if exist). For
    // forked repo PRs, we must use the upstreamWithoutRemote as we make are own
    // temporary branch in Desktop for these that doesn't exist remotely (and
    // thus doesn't exist in action's world). The upstreamWIthoutRemote will
    // match a non forked PR. It _should_ only be null for a local branch..
    // which _should_ not happen in this context. But, worst case, the user
    // simply won't be able to retreive action steps and will get check run list
    // items that are given for non-action checks.
    const currentBranchName =
      tip.kind === TipState.Valid
        ? tip.branch.upstreamWithoutRemote ?? tip.branch.name
        : ''

    if (pr === null || (!hasPullRequestButton && checksAnchor === null)) {
      return null
    }

    return (
      <CICheckRunPopover
        account={this.props.account}
        pullRequest={
          hasPullRequestButton && this.openedFromPullRequestButton
            ? pr
            : undefined
        }
        prNumber={pr.pullRequestNumber}
        dispatcher={this.props.dispatcher}
        repository={pr.base.gitHubRepository}
        localRepository={this.props.repository}
        branchName={currentBranchName}
        anchor={hasPullRequestButton ? null : checksAnchor}
        ref={this.checkRunPopover}
        closePopover={this.closePopover}
        isBehindDialog={!this.props.enableFocusTrap}
        pauseFocusTrap={!this.props.enableFocusTrap || isBranchesOpen}
      />
    )
  }

  private renderPullRequestInfo() {
    const pr = this.props.currentPullRequest

    if (pr === null) {
      return null
    }

    return (
      <PullRequestBadge
        number={pr.pullRequestNumber}
        dispatcher={this.props.dispatcher}
        repository={pr.base.gitHubRepository}
        localRepository={this.props.repository}
        onBadgeRef={this.setChecksAnchor}
        onBadgeClick={this.onBadgeClick}
        showCIStatusPopover={this.props.showCIStatusPopover}
      />
    )
  }
}

const isDescriptionOverflowed = (target: TooltipTarget) => {
  const elem = target.querySelector('.title') ?? target
  return elem.scrollWidth > elem.clientWidth
}
