import * as React from 'react'
import { GitHubRepository } from '../../models/github-repository'
import { Repository } from '../../models/repository'
import { Account, getAccountKey } from '../../models/account'
import type { Disposable } from 'event-kit'
import { Dispatcher } from '../dispatcher'
import {
  getCheckRunConclusionAdjective,
  ICombinedRefCheck,
  IRefCheck,
  getCheckRunStepURL,
  getCheckStatusCountMap,
  FailingCheckConclusions,
} from '../../lib/ci-checks/ci-checks'
import { Octicon, OcticonSymbol, syncClockwise } from '../octicons'
import {
  API,
  APICheckConclusion,
  APICheckStatus,
  AgentMergePresentationKind,
  IAPIAgentMergeActivity,
  IAPIAgentMergeCapabilities,
  IAPIAgentMergeEnrollment,
  IAPIWorkflowJobStep,
} from '../../lib/api'
import {
  Popover,
  PopoverAnchorPosition,
  PopoverDecoration,
} from '../lib/popover'
import { CICheckRunList } from './ci-check-run-list'
import { encodePathAsUrl } from '../../lib/path'
import { PopupType } from '../../models/popup'
import * as octicons from '../octicons/octicons.generated'
import { Donut } from '../donut'
import {
  supportsRerunningChecks,
  supportsRerunningIndividualOrFailedChecks,
} from '../../lib/endpoint-capabilities'
import {
  getPullRequestCommitRef,
  getPullRequestURL,
  PullRequest,
} from '../../models/pull-request'
import { Button } from '../lib/button'
import { LinkButton } from '../lib/link-button'
import { Checkbox, CheckboxValue } from '../lib/checkbox'
import { enablePullRequestActions } from '../../lib/feature-flag'
import { CICheckReRunButton } from './ci-check-re-run-button'
import { CIChecksUnit } from './ci-checks-unit'
import groupBy from 'lodash/groupBy'
import { toSentence } from '../../lib/to_sentence'
import { createUniqueId, releaseUniqueId } from '../lib/id-pool'
import {
  AgentMergeAction,
  AgentMergeErrorKind,
  agentMergeActions,
  canReplaceAgentMergeActions,
  getAgentMergeActionLabel,
  getAgentMergeErrorKind,
  getAgentMergeErrorMessage,
  getOfferedAgentMergeActions,
  IAgentMergeActionOption,
} from '../../lib/agent-merge'
import { Tooltip, TooltipDirection } from '../lib/tooltip'
import { createObservableRef } from '../lib/observable-ref'

const BlankSlateImage = encodePathAsUrl(
  __dirname,
  'static/empty-no-pull-requests.svg'
)

export function getCombinedStatusSummary(
  statusHolders: ReadonlyArray<{ conclusion: APICheckConclusion | null }>,
  description?: 'check' | 'step'
): string {
  const conclusions = Object.values(groupBy(statusHolders, 'conclusion')).map(
    g =>
      `${g.length} ${getCheckRunConclusionAdjective(
        g[0].conclusion
      ).toLocaleLowerCase()}`
  )

  const pluralize = statusHolders.length > 1 ? `${description}s` : description
  return `${toSentence(conclusions)} ${pluralize}`
}

interface ICICheckRunPopoverProps {
  readonly dispatcher: Dispatcher

  /** The GitHub repository to use when looking up commit status. */
  readonly repository: GitHubRepository

  /** The local repository whose account is used to retrieve checks. */
  readonly localRepository: Repository

  /** The current branch name. */
  readonly branchName: string

  /** The pull request's number. */
  readonly prNumber: number

  /** Pull request identity to show when opened from the toolbar PR item. */
  readonly pullRequest?: PullRequest

  /** The repository's signed-in account. */
  readonly account: Account | null

  readonly anchor: HTMLElement | null

  /** Callback for when popover closes */
  readonly closePopover: (event?: MouseEvent) => void

  /** Whether a dialog in front of Checks owns focus and Escape. */
  readonly isBehindDialog?: boolean

  /** Whether something in front of Checks owns focus. */
  readonly pauseFocusTrap?: boolean
}

interface ICICheckRunPopoverState {
  readonly checkRuns: ReadonlyArray<IRefCheck>
  readonly checkRunSummary: string
  readonly loadingActionWorkflows: boolean
}

interface IAgentMergeRowProps {
  readonly dispatcher: Dispatcher
  readonly localRepository: Repository
  readonly account: Account
  readonly pullRequest: PullRequest
  /** Completes a dismissal after the user confirms discarding the draft. */
  readonly onDiscard: () => void
  /** Whether a dialog in front of Checks owns Escape. */
  readonly isBehindDialog?: boolean
  /** Whether the row is a dialog's content: expanded and never hidden. */
  readonly inDialog?: boolean
}

interface IAgentMergeDraftBasis {
  readonly identity: string
  readonly savedActions: ReadonlyArray<string> | null
  readonly offeredActions: ReadonlyArray<string> | null
}

interface IAgentMergeRowState {
  readonly activity: {
    readonly identity: string
    readonly value: IAPIAgentMergeActivity
  } | null
  readonly enrollment: IAPIAgentMergeEnrollment | null | 'loading' | 'error'
  readonly capabilities: IAPIAgentMergeCapabilities | 'loading' | 'unavailable'
  readonly pullRequestClosed: boolean
  readonly visibilityDenied: boolean
  readonly expanded: boolean
  readonly selectedActions: ReadonlyArray<string> | null
  /** The saved and offered actions the local draft was staged against. */
  readonly draftBasis: IAgentMergeDraftBasis | null
  readonly submitting: false | 'update' | 'disable'
  readonly unassigned: boolean
  readonly writeError: string | null
  /** Whether the saved actions may be stale until a refresh reads them. */
  readonly enrollmentPending: boolean
  readonly confirmingDiscard: boolean
  readonly enrollmentError: AgentMergeErrorKind | null
  readonly capabilitiesError: AgentMergeErrorKind | null
  /** The complete action list sent by an unconfirmed save. */
  readonly saveUnconfirmed: ReadonlyArray<string> | null
}

// GraphQL reports errors with HTTP 200, so unknown failures may be permanent.
const isRecoverable = (kind: AgentMergeErrorKind | null) =>
  kind === 'unavailable'

type AgentMergeIdentity = Pick<IAgentMergeRowProps, 'account' | 'pullRequest'>
/** Copilot row open/closed choices per pull request for this app session. */
const copilotRowChoices = new Map<string, boolean>()

/** Forget remembered Copilot row choices; used between tests. */
export function clearCopilotRowChoices() {
  copilotRowChoices.clear()
}

const agentMergeIdentity = ({ account, pullRequest }: AgentMergeIdentity) =>
  `${getAccountKey(account)}/${account.id}/${
    pullRequest.base.gitHubRepository.fullName
  }/${pullRequest.pullRequestNumber}`

/** Agent Merge status and local action selection for the current pull request. */
export class AgentMergeRow extends React.PureComponent<
  IAgentMergeRowProps,
  IAgentMergeRowState
> {
  private activeRead: symbol | null = null
  private activeWrite: symbol | null = null
  private focusAfterUnassign = false
  private activityExpiry: ReturnType<typeof setTimeout> | undefined
  private readonly firstAction = React.createRef<Checkbox>()
  /** Prefixes this row's element IDs so Checks and the dialog can coexist. */
  private readonly idPrefix = createUniqueId('agent-merge')

  public readonly state: IAgentMergeRowState = {
    activity: null,
    enrollment: 'loading',
    capabilities: 'loading',
    pullRequestClosed: false,
    visibilityDenied: false,
    expanded:
      this.props.inDialog === true ||
      copilotRowChoices.get(agentMergeIdentity(this.props)) === true,
    selectedActions: null,
    draftBasis: null,
    submitting: false,
    unassigned: false,
    writeError: null,
    enrollmentPending: false,
    confirmingDiscard: false,
    enrollmentError: null,
    capabilitiesError: null,
    saveUnconfirmed: null,
  }

  public componentDidMount() {
    window.addEventListener('keydown', this.onKeyDown, true)
    window.addEventListener('focus', this.refresh)
    window.addEventListener('blur', this.invalidateRead)
    document.addEventListener('visibilitychange', this.refresh)
    this.refresh()
  }

  public componentDidUpdate(prevProps: IAgentMergeRowProps) {
    if (agentMergeIdentity(prevProps) !== agentMergeIdentity(this.props)) {
      this.invalidateRead()
      this.activeWrite = null
      this.setState({
        enrollment: 'loading',
        capabilities: 'loading',
        pullRequestClosed: false,
        visibilityDenied: false,
        expanded:
          copilotRowChoices.get(agentMergeIdentity(this.props)) === true,
        selectedActions: null,
        submitting: false,
        unassigned: false,
        writeError: null,
        enrollmentError: null,
        capabilitiesError: null,
        saveUnconfirmed: null,
      })
      this.refresh()
    } else if (
      this.state.selectedActions !== null &&
      (this.state.visibilityDenied ||
        (!this.isReading() &&
          this.state.submitting !== 'update' &&
          !this.canRetryRead() &&
          this.state.saveUnconfirmed === null &&
          (!this.canEditActions() ||
            JSON.stringify(this.getDraftBasis()) !==
              JSON.stringify(this.state.draftBasis))))
    ) {
      // Keep a draft only while fresh reads confirm what it was staged against.
      this.setState({ selectedActions: null })
    } else if (this.state.confirmingDiscard && !this.hasUnsavedChanges()) {
      this.setState({ confirmingDiscard: false })
    } else if (
      this.state.saveUnconfirmed !== null &&
      this.activeRead !== null &&
      !this.isReading()
    ) {
      this.reconcileSave(this.state.saveUnconfirmed)
    }
    if (this.focusAfterUnassign) {
      this.moveFocusAfterUnassign()
    }
  }

  /**
   * Keep focus in the row after Unassign removes its button: on Watch and fix
   * once it's back in the expanded row, otherwise on the disclosure.
   */
  private moveFocusAfterUnassign() {
    const watch = document.getElementById(`${this.idPrefix}-watch`)
    const disclosure = document.getElementById(`${this.idPrefix}-disclosure`)
    const active = document.activeElement
    const target = this.state.expanded && watch !== null ? watch : disclosure
    if (
      target !== null &&
      (active === null || active === document.body || active === disclosure)
    ) {
      target.focus()
    }
    if (watch !== null || !this.state.expanded || !this.isReading()) {
      this.focusAfterUnassign = false
    }
  }

  public componentWillUnmount() {
    window.removeEventListener('keydown', this.onKeyDown, true)
    window.removeEventListener('focus', this.refresh)
    window.removeEventListener('blur', this.invalidateRead)
    document.removeEventListener('visibilitychange', this.refresh)
    clearTimeout(this.activityExpiry)
    releaseUniqueId(this.idPrefix)
    this.activeRead = null
    this.activeWrite = null
  }

  private invalidateRead = () => {
    this.activeRead = null
    clearTimeout(this.activityExpiry)
    this.setState({ activity: null })
  }

  /** Whether reads failed only in ways a fresh read might resolve. */
  private canRetryRead() {
    const { enrollmentError, capabilitiesError, saveUnconfirmed } = this.state
    const errors = [enrollmentError, capabilitiesError]
    return (
      errors.every(kind => kind === null || isRecoverable(kind)) &&
      (saveUnconfirmed !== null || errors.some(isRecoverable))
    )
  }

  private onTryAgain = () => {
    this.invalidateRead()
    this.refresh()
  }

  private hasUnsavedChanges() {
    const { selectedActions, draftBasis } = this.state
    return (
      selectedActions !== null &&
      draftBasis?.identity === agentMergeIdentity(this.props) &&
      this.getSelectionChange(
        draftBasis.savedActions ??
          getDefaultAgentMergeActions(draftBasis.offeredActions),
        selectedActions
      ) !== 'unchanged'
    )
  }

  /** Whether the popover may close now; otherwise asks to discard the draft. */
  public requestDismiss() {
    const confirmingDiscard = this.hasUnsavedChanges()
    this.setState({ confirmingDiscard })
    return !confirmingDiscard
  }

  private onKeyDown = (event: KeyboardEvent) => {
    const { target } = event
    if (
      event.key !== 'Escape' ||
      this.props.isBehindDialog === true ||
      !this.hasUnsavedChanges()
    ) {
      return
    }
    // A dialog still closing in front of Checks keeps Escape.
    const inDialog =
      target instanceof Element && target.closest('dialog') !== null
    if (
      inDialog ||
      target === document.body ||
      (target instanceof Element &&
        target.closest('.ci-check-list-popover') !== null)
    ) {
      event.preventDefault()
      event.stopPropagation()
      if (inDialog) {
        return
      }
      return this.state.confirmingDiscard
        ? this.onKeepEditing()
        : this.requestDismiss()
    }
  }

  private onKeepEditing = (event?: React.MouseEvent<HTMLButtonElement>) => {
    const selector = '.ci-check-run-agent-merge'
    const row =
      event?.currentTarget.closest(selector) ?? document.querySelector(selector)
    this.setState({ confirmingDiscard: false, expanded: true }, () => {
      const target =
        row?.querySelector<HTMLElement>('fieldset:enabled input:enabled') ??
        row?.querySelector<HTMLElement>('button')
      target?.focus()
    })
  }

  private onDiscard = () => {
    this.setState({ selectedActions: null, confirmingDiscard: false }, () =>
      this.props.onDiscard()
    )
  }

  private refresh = () => {
    if (document.hidden || !document.hasFocus()) {
      this.invalidateRead()
      return
    }

    // Focus and visibility can both signal the same return to the foreground.
    if (this.activeRead !== null) {
      return
    }

    const read = Symbol()
    this.activeRead = read
    // Recovering from a denial must not reveal saved scope until REST confirms it.
    this.setState(s => ({
      capabilities: 'loading',
      enrollmentPending: true,
      // Enrolling requires this read to reconfirm that the PR isn't enrolled.
      enrollment:
        s.visibilityDenied || s.enrollment === null ? 'loading' : s.enrollment,
    }))
    const { account, pullRequest } = this.props
    const { owner, name } = pullRequest.base.gitHubRepository
    const prNumber = pullRequest.pullRequestNumber
    const api = API.fromAccount(account)
    const identity = agentMergeIdentity(this.props)
    api
      .fetchAgentMergeActivity(owner.login, name, prNumber)
      .then(value => {
        if (this.activeRead !== read || value === null) {
          return
        }
        this.setState({ activity: { identity, value } })
        if (value.expiresAt !== null) {
          this.expireActivity(read, identity, value, value.expiresAt)
        }
      })
      .catch(error => {
        log.warn('Could not load Copilot agent merge activity', error)
      })
    api
      .fetchAgentMergeEnrollment(owner.login, name, prNumber)
      .catch(error => {
        log.warn('Could not load Copilot agent merge enrollment', error)
        return getAgentMergeErrorKind(error)
      })
      .then(enrollment => {
        if (this.activeRead === read) {
          const failed = typeof enrollment === 'string'
          this.setState({
            // A malformed saved list can't be shown or replaced safely.
            enrollment:
              enrollment === null ||
              (!failed && Array.isArray(enrollment.allowed_actions))
                ? enrollment
                : 'error',
            unassigned:
              this.state.unassigned && (enrollment === null || failed),
            enrollmentPending: false,
            enrollmentError: failed ? enrollment : null,
          })
        }
      })
    api
      .fetchAgentMergeCapabilities(owner.login, name, prNumber)
      .catch(error => {
        log.warn('Could not load Copilot agent merge capabilities', error)
        return getAgentMergeErrorKind(error)
      })
      .then(result => {
        if (this.activeRead === read) {
          this.setState(previous => {
            const failed = typeof result === 'string'
            const capabilities = failed ? 'unavailable' : result
            const state =
              typeof capabilities === 'string' ? null : capabilities.state
            // A failed refresh cannot undo a confirmed closure.
            const closed =
              state === null ? previous.pullRequestClosed : state !== 'OPEN'
            const denied =
              typeof capabilities === 'string' ||
              capabilities.viewerCanSeeAgentMerge === null
                ? previous.visibilityDenied
                : !capabilities.viewerCanSeeAgentMerge
            const clearSave =
              (closed || denied) && previous.saveUnconfirmed !== null
            return {
              capabilities,
              capabilitiesError: failed ? result : null,
              pullRequestClosed: closed,
              selectedActions: closed ? null : previous.selectedActions,
              draftBasis: closed ? null : previous.draftBasis,
              confirmingDiscard: !closed && previous.confirmingDiscard,
              // Only a new explicit visibility decision supersedes a denial.
              visibilityDenied: denied,
              saveUnconfirmed: clearSave ? null : previous.saveUnconfirmed,
              writeError: clearSave ? null : previous.writeError,
            }
          })
        }
      })
  }

  private expireActivity(
    read: symbol,
    identity: string,
    value: IAPIAgentMergeActivity,
    expiresAt: number
  ) {
    if (this.activeRead !== read) {
      return
    }
    const delay = expiresAt - Date.now()
    if (delay > 0) {
      this.activityExpiry = setTimeout(
        () => this.expireActivity(read, identity, value, expiresAt),
        Math.min(delay, 2_147_483_647)
      )
    } else {
      this.setState({
        activity: {
          identity,
          value: {
            ...value,
            expiresAt: null,
            message: value.expiredMessage,
            kind: value.expiredKind,
            sessionURL: null,
          },
        },
      })
    }
  }

  private reconcileSave(actions: ReadonlyArray<string>) {
    const { capabilities, draftBasis, enrollmentError, writeError } = this.state
    if (
      enrollmentError !== null ||
      typeof capabilities === 'string' ||
      capabilities.state !== 'OPEN' ||
      capabilities.viewerCanSeeAgentMerge !== true
    ) {
      return
    }

    const basis = this.getDraftBasis()
    const saved = basis?.savedActions ?? null
    // REST 404 does not prove that the pull request is unenrolled.
    const verified = saved !== null && canReplaceAgentMergeActions(saved)
    const matches = (expected: ReadonlyArray<string> | null) =>
      verified &&
      expected !== null &&
      saved.length === expected.length &&
      saved.every(action => expected.includes(action))

    if (matches(actions)) {
      this.setState({
        saveUnconfirmed: null,
        writeError: null,
        selectedActions: null,
      })
    } else if (
      matches(draftBasis?.savedActions ?? null) &&
      this.canEditActions() &&
      basis?.identity === draftBasis?.identity &&
      JSON.stringify(basis?.offeredActions) ===
        JSON.stringify(draftBasis?.offeredActions)
    ) {
      this.setState({
        saveUnconfirmed: null,
        writeError: null,
        draftBasis: basis,
      })
    } else {
      const message = verified
        ? 'Agent merge settings or permissions changed on GitHub. Your draft was kept. Review the settings on GitHub or try checking again.'
        : "GitHub Desktop couldn't verify the saved agent merge settings. Try checking again or review the pull request on GitHub."
      if (message !== writeError) {
        this.setState({ writeError: message })
      }
    }
  }

  private toggle = () =>
    this.setState(
      s => ({ expanded: !s.expanded }),
      () => {
        if (this.props.inDialog !== true) {
          copilotRowChoices.set(
            agentMergeIdentity(this.props),
            this.state.expanded
          )
        }
        if (
          this.state.expanded &&
          !this.state.submitting &&
          this.canEditActions() &&
          this.getSubmission() === 'empty'
        ) {
          this.firstAction.current?.focus()
        }
      }
    )

  private isReading() {
    const { capabilities, enrollment, enrollmentPending } = this.state
    return (
      enrollmentPending ||
      capabilities === 'loading' ||
      enrollment === 'loading'
    )
  }

  private getDraftBasis(): IAgentMergeDraftBasis | null {
    const { capabilities, enrollment } = this.state
    return typeof enrollment === 'string' || typeof capabilities === 'string'
      ? null
      : {
          identity: agentMergeIdentity(this.props),
          savedActions: enrollment?.allowed_actions ?? null,
          offeredActions: capabilities.agentMerge?.availableActions ?? null,
        }
  }

  private canEditActions() {
    const { account, pullRequest } = this.props
    const { capabilities, enrollment, visibilityDenied } = this.state
    return (
      account.isCopilotDesktopEnabled === true &&
      account.endpoint === pullRequest.base.gitHubRepository.endpoint &&
      !this.state.pullRequestClosed &&
      !visibilityDenied &&
      !this.isReading() &&
      typeof enrollment !== 'string' &&
      (enrollment === null ||
        canReplaceAgentMergeActions(enrollment.allowed_actions)) &&
      typeof capabilities !== 'string' &&
      capabilities.viewerCanSeeAgentMerge === true &&
      capabilities.viewerCanEnableAgentMerge === true &&
      capabilities.agentMerge?.availableActions != null
    )
  }

  private onActionChange = (action: string) => () => {
    const { enrollment, capabilities } = this.state
    if (
      !this.canEditActions() ||
      this.state.saveUnconfirmed !== null ||
      typeof enrollment === 'string' ||
      typeof capabilities === 'string' ||
      !capabilities.agentMerge?.availableActions?.includes(action.toUpperCase())
    ) {
      return
    }
    this.setState(({ selectedActions }) => {
      const selected = selectedActions ?? this.getBaseSelection()
      return {
        selectedActions: selected.includes(action)
          ? selected.filter(saved => saved !== action)
          : [...selected, action],
        draftBasis: this.getDraftBasis(),
      }
    })
  }

  /** Saved actions, or GitHub.com's default actions before enrollment. */
  private getBaseSelection(): ReadonlyArray<string> {
    const { enrollment, capabilities } = this.state
    return typeof enrollment === 'string'
      ? []
      : enrollment !== null
      ? enrollment.allowed_actions
      : typeof capabilities === 'string'
      ? []
      : getDefaultAgentMergeActions(
          capabilities.agentMerge?.availableActions ?? null
        )
  }

  private getSubmission() {
    const { enrollment, selectedActions } = this.state
    if (
      typeof enrollment === 'string' ||
      this.state.enrollmentPending ||
      this.state.saveUnconfirmed !== null
    ) {
      return 'pending'
    }
    const saved = enrollment?.allowed_actions ?? []
    const selected = selectedActions ?? this.getBaseSelection()
    return selected.length === 0
      ? 'empty'
      : this.getSelectionChange(saved, selected)
  }

  /**
   * The complete action list to save: saved actions that remain selected,
   * including unknown and unavailable ones, then newly selected actions.
   */
  private getSelectionChange(
    saved: ReadonlyArray<string>,
    selected: ReadonlyArray<string>
  ) {
    const { capabilities } = this.state
    const offered =
      typeof capabilities === 'string'
        ? []
        : getOfferedAgentMergeActions(capabilities.agentMerge).options
    const order = new Set([...offered.map(o => o.action), ...selected])
    const actions = [
      ...saved.filter(a => selected.includes(a)),
      ...[...order].filter(a => selected.includes(a) && !saved.includes(a)),
    ]
    return actions.length === saved.length &&
      actions.every(a => saved.includes(a))
      ? 'unchanged'
      : actions.length === 0
      ? 'empty'
      : actions
  }

  private onSubmit = async () => {
    const actions = this.getSubmission()
    if (
      this.activeWrite !== null ||
      this.activeRead === null ||
      typeof actions === 'string' ||
      !this.canEditActions()
    ) {
      return
    }

    const write = Symbol()
    this.activeWrite = write
    // Keep one-click defaults visible if the write can't be confirmed.
    this.setState(({ selectedActions, draftBasis }) => ({
      submitting: 'update',
      writeError: null,
      unassigned: false,
      selectedActions: selectedActions ?? actions,
      draftBasis: selectedActions === null ? this.getDraftBasis() : draftBasis,
    }))
    const { dispatcher, localRepository, pullRequest } = this.props
    const result = await dispatcher
      .updateAgentMergeEnrollment(
        pullRequest.base.gitHubRepository,
        localRepository,
        pullRequest.pullRequestNumber,
        actions
      )
      .catch(error => {
        log.warn('Could not update Copilot agent merge', error)
        return getAgentMergeErrorKind(error)
      })
    if (this.activeWrite !== write) {
      return
    }
    this.activeWrite = null
    if (result === null || typeof result === 'string') {
      // GitHub may have saved a request that failed without a rejection.
      const unconfirmed = result === 'unavailable' || result === 'unknown'
      if (unconfirmed) {
        // Reads that started before the write can't confirm its outcome.
        this.invalidateRead()
      }
      const msg = unconfirmed
        ? "GitHub Desktop couldn't confirm whether your agent merge changes were saved."
        : getAgentMergeErrorMessage(result ?? 'unavailable', 'update')
      return this.setState({
        submitting: false,
        writeError: msg,
        saveUnconfirmed: unconfirmed ? actions : null,
      })
    }
    // Earlier reads may predate the write; only a fresh read may replace it.
    this.invalidateRead()
    this.setState({
      submitting: false,
      enrollment: Array.isArray(result.allowed_actions) ? result : 'loading',
      selectedActions: null,
    })
    this.refresh()
  }

  private canUnassign() {
    const { account, pullRequest } = this.props
    const { capabilities, enrollment, enrollmentPending } = this.state
    return (
      account.isCopilotDesktopEnabled === true &&
      account.endpoint === pullRequest.base.gitHubRepository.endpoint &&
      this.activeRead !== null &&
      !enrollmentPending &&
      enrollment !== null &&
      typeof enrollment !== 'string' &&
      typeof capabilities !== 'string' &&
      capabilities.viewerCanSeeAgentMerge === true &&
      capabilities.viewerCanDisableAgentMerge === true
    )
  }

  private onUnassign = async () => {
    if (this.activeWrite !== null || !this.canUnassign()) {
      return
    }

    const write = Symbol()
    this.activeWrite = write
    this.setState({
      submitting: 'disable',
      writeError: null,
      saveUnconfirmed: null,
    })
    const { dispatcher, localRepository, pullRequest } = this.props
    const result = await dispatcher
      .disableAgentMergeEnrollment(
        pullRequest.base.gitHubRepository,
        localRepository,
        pullRequest.pullRequestNumber
      )
      .catch(error => {
        log.warn('Could not unassign Copilot', error)
        return getAgentMergeErrorKind(error)
      })
    if (this.activeWrite !== write) {
      return
    }
    this.activeWrite = null
    this.invalidateRead()
    this.focusAfterUnassign = result === true
    this.setState({
      submitting: false,
      selectedActions: null,
      enrollment: 'loading',
      unassigned: result === true,
      writeError:
        result === true
          ? null
          : getAgentMergeErrorMessage(result || 'unavailable', 'disable'),
    })
    this.refresh()
  }

  public render() {
    const {
      activity,
      enrollment,
      capabilities,
      visibilityDenied,
      expanded,
      selectedActions,
      pullRequestClosed,
      enrollmentError,
      capabilitiesError,
    } = this.state
    if (visibilityDenied) {
      return this.props.inDialog === true ? (
        <p role="status">Agent merge is not available for this pull request.</p>
      ) : null
    }
    const presentation =
      typeof capabilities !== 'string' &&
      capabilities.viewerCanSeeAgentMerge === true &&
      activity?.identity === agentMergeIdentity(this.props)
        ? activity.value
        : null
    const expired =
      presentation?.expiresAt != null && presentation.expiresAt <= Date.now()
    const activityMessage = expired
      ? presentation?.expiredMessage
      : presentation?.message
    const sessionURL = expired ? null : presentation?.sessionURL
    const activityKind = presentation?.kind ?? 'UNKNOWN'
    const readDenial = [enrollmentError, capabilitiesError].find(
      kind => kind !== null && !isRecoverable(kind)
    )

    // After unassigning, show the pre-enrollment row while GitHub confirms it.
    const unassigning = this.state.unassigned && enrollment === 'loading'
    const canWatch =
      enrollment === null &&
      this.canEditActions() &&
      typeof capabilities !== 'string' &&
      getDefaultAgentMergeActions(
        capabilities.agentMerge?.availableActions ?? null
      ).length > 0
    const status = pullRequestClosed
      ? 'Copilot cannot watch this pull request'
      : unassigning
      ? 'Copilot can watch this pull request'
      : enrollment === 'loading'
      ? 'Checking agent merge status…'
      : enrollment === 'error'
      ? 'Could not load agent merge status'
      : enrollment === null
      ? canWatch
        ? 'Copilot can watch this pull request'
        : 'Agent merge is not enabled or not available'
      : 'Copilot is watching this pull request'
    const saved = typeof enrollment === 'string' ? null : enrollment
    const permissions = getAgentMergePermissionSummary(
      capabilities,
      saved !== null
    )
    const unsavedBadge = !expanded && this.hasUnsavedChanges()
    const subtitleActions =
      selectedActions ??
      saved?.allowed_actions ??
      ((canWatch || unassigning) && typeof capabilities !== 'string'
        ? getDefaultAgentMergeActions(
            capabilities.agentMerge?.availableActions ?? null
          )
        : null)
    return renderAgentMergeRow(
      <span className="agent-merge-status">
        <span role="status">
          {this.state.unassigned && (
            <span className="sr-only">Copilot unassigned</span>
          )}
          <span className="agent-merge-title">{status}</span>
          {permissions !== null && <span>{permissions}</span>}
          {unsavedBadge && (
            <span className="agent-merge-badge">Unsaved changes</span>
          )}
        </span>
        {subtitleActions !== null && !pullRequestClosed && (
          <span className="agent-merge-saved-actions">
            {getAgentMergeActionsSentence(
              subtitleActions,
              typeof capabilities === 'string'
                ? []
                : getOfferedAgentMergeActions(capabilities.agentMerge).options
            )}
          </span>
        )}
        {(activityMessage || sessionURL != null) && (
          <span className="agent-merge-activity">
            {activityMessage && (
              <>
                <Octicon
                  className={`agent-merge-activity-${activityKind.toLowerCase()}${
                    activityKind === 'BUSY' ? ' spin' : ''
                  }`}
                  symbol={agentMergeActivityIcons[activityKind]}
                />
                <span role="status">{activityMessage}</span>
              </>
            )}
            {sessionURL != null && (
              <LinkButton uri={sessionURL}>View session</LinkButton>
            )}
          </span>
        )}
      </span>,
      `${status}${unsavedBadge ? ', Unsaved changes' : ''}`,
      enrollment === null &&
        !pullRequestClosed &&
        ((canWatch && this.state.saveUnconfirmed === null) ||
          this.state.submitting === 'update') ? (
        <Button
          id={`${this.idPrefix}-watch`}
          className="agent-merge-watch"
          onClick={this.onSubmit}
          ariaDescribedBy={
            expanded && this.getSubmission() === 'empty'
              ? `${this.idPrefix}-selection-required`
              : undefined
          }
          disabled={
            this.state.submitting !== false ||
            typeof this.getSubmission() === 'string'
          }
        >
          {this.state.submitting === 'update'
            ? 'Enabling agent merge…'
            : 'Watch and fix'}
        </Button>
      ) : null,
      <>
        {readDenial !== undefined && (
          <p>{getAgentMergeErrorMessage(readDenial, 'read')}</p>
        )}
        {this.canRetryRead() && (
          <Button onClick={this.onTryAgain}>Try again</Button>
        )}
        {this.state.confirmingDiscard && this.hasUnsavedChanges() && (
          <div role="alertdialog" aria-labelledby={`${this.idPrefix}-discard`}>
            <p id={`${this.idPrefix}-discard`}>
              Discard unsaved agent merge changes?
            </p>
            <Button onClick={this.onKeepEditing} autoFocus={true}>
              Keep editing
            </Button>
            <Button onClick={this.onDiscard}>Discard</Button>
          </div>
        )}
      </>,
      expanded,
      this.toggle,
      saved,
      capabilities,
      pullRequestClosed,
      this.canEditActions() && this.state.saveUnconfirmed === null,
      selectedActions,
      this.firstAction,
      this.onActionChange,
      this.state.submitting,
      this.state.writeError,
      this.getSubmission(),
      this.onSubmit,
      this.canUnassign() ? this.onUnassign : undefined,
      getPullRequestURL(this.props.pullRequest),
      this.idPrefix
    )
  }
}

const agentMergeActivityIcons: Record<
  AgentMergePresentationKind,
  OcticonSymbol
> = {
  UNKNOWN: octicons.info,
  NEUTRAL: octicons.info,
  SUCCESS: octicons.check,
  WARNING: octicons.alert,
  CRITICAL: octicons.stop,
  BUSY: syncClockwise,
}

/** Actions that may be preselected; newer review and GHAS actions never are. */
const defaultableAgentMergeActions: ReadonlyArray<AgentMergeAction> = [
  'fix_ci',
  'resolve_merge_conflicts',
  'respond_to_reviewers',
]

/** GitHub.com's default: fix failed workflows, else the first offered action. */
function getDefaultAgentMergeActions(
  available: ReadonlyArray<string> | null
): ReadonlyArray<AgentMergeAction> {
  const offered = (available ?? []).flatMap(offer =>
    defaultableAgentMergeActions.filter(
      action => action.toUpperCase() === offer
    )
  )
  return offered.includes('fix_ci') ? ['fix_ci'] : offered.slice(0, 1)
}

/**
 * Describe what Copilot can do with the selected actions, using GitHub's
 * labels where available. Like GitHub.com, review feedback is mentioned once.
 */
function getAgentMergeActionsSentence(
  selected: ReadonlyArray<string>,
  options: ReadonlyArray<IAgentMergeActionOption>
) {
  const labels = new Map<string, string>([
    ...agentMergeActions.map(a => [a, getAgentMergeActionLabel(a)] as const),
    ...options.map(o => [o.action, o.label] as const),
  ])
  const phrases = [...labels.keys()]
    .filter(
      action =>
        selected.includes(action) &&
        (action !== 'respond_to_copilot_code_reviews' ||
          !selected.includes('respond_to_reviewers'))
    )
    .map(action => {
      const label = labels.get(action) ?? action
      return label.charAt(0).toLowerCase() + label.slice(1)
    })
  const other = selected.some(action => !labels.has(action))
  if (phrases.length === 0 && !other) {
    return 'Copilot has no actions selected.'
  }
  const items = other ? [...phrases, 'take other actions'] : phrases
  return `Copilot can remotely ${toSentence(items)}.`
}

function isDisplayableSavedAction(action: unknown): action is string {
  return typeof action === 'string' && action.length > 0
}

function getAgentMergePermissionSummary(
  capabilities: IAgentMergeRowState['capabilities'],
  enrolled: boolean
) {
  if (capabilities === 'loading') {
    return 'Checking agent merge permissions…'
  }
  if (
    capabilities === 'unavailable' ||
    capabilities.viewerCanSeeAgentMerge === null
  ) {
    return 'Agent merge permissions unavailable'
  }

  const { viewerCanEnableAgentMerge: enable, viewerCanDisableAgentMerge } =
    capabilities
  // Only an explicit grant allows a change, so unknown permissions block it.
  const disable = !enrolled || viewerCanDisableAgentMerge === true
  return enable === true
    ? disable
      ? null
      : "You can't unassign Copilot from this pull request."
    : disable
    ? "You can't change Copilot's actions on this pull request."
    : "You can't change or unassign Copilot on this pull request."
}

interface IAgentMergeOptionProps {
  /** GitHub's description, shown in a tooltip that describes the checkbox. */
  readonly description: string | null
}

/** An action in the checklist, described by a tooltip on its checkbox. */
class AgentMergeOption extends React.Component<IAgentMergeOptionProps> {
  private readonly wrapper = React.createRef<HTMLDivElement>()
  private readonly input = createObservableRef<HTMLInputElement>()

  public componentDidMount() {
    const input = this.wrapper.current?.querySelector('input')
    if (input) {
      this.input(input)
    }
  }

  public render() {
    const { description, children } = this.props
    return (
      <div className="agent-merge-option" ref={this.wrapper}>
        {children}
        {description !== null && description !== '' && (
          <Tooltip
            target={this.input}
            direction={TooltipDirection.NORTH_EAST}
            openOnFocus={true}
          >
            {description}
          </Tooltip>
        )}
      </div>
    )
  }
}

function renderAgentMergeRow(
  status: JSX.Element,
  label: string,
  watch: JSX.Element | null,
  controls: JSX.Element,
  expanded: boolean,
  toggle: () => void,
  saved: IAPIAgentMergeEnrollment | null,
  capabilities: IAgentMergeRowState['capabilities'],
  pullRequestClosed: boolean,
  editable: boolean,
  selectedActions: ReadonlyArray<string> | null,
  firstAction: React.Ref<Checkbox>,
  onActionChange: (action: string) => () => void,
  operation: IAgentMergeRowState['submitting'],
  writeError: string | null,
  submission: ReadonlyArray<string> | 'pending' | 'empty' | 'unchanged',
  onSubmit: () => void,
  onUnassign: (() => void) | undefined,
  pullRequestURL: string | null,
  idPrefix: string
) {
  const settingsId = `${idPrefix}-settings`
  const readOnlyId = `${idPrefix}-read-only`
  const submitting = operation !== false
  const agentMerge =
    typeof capabilities !== 'string' &&
    capabilities.viewerCanSeeAgentMerge === true
      ? capabilities.agentMerge
      : null
  const available = agentMerge?.availableActions ?? null
  const selected =
    selectedActions ??
    saved?.allowed_actions ??
    getDefaultAgentMergeActions(available)
  const offered = getOfferedAgentMergeActions(agentMerge)
  const options = [
    ...offered.options,
    ...agentMergeActions
      .filter(
        action =>
          !offered.options.some(o => o.action === action) &&
          (available === null
            ? saved?.allowed_actions.includes(action) ||
              selected.includes(action)
            : !editable && selectedActions?.includes(action) === true)
      )
      .map(action => ({
        action,
        label: getAgentMergeActionLabel(action),
        description: null,
      })),
  ]
  const actions = options.map(o => o.action)
  const readOnlySavedActions = [
    ...new Set((saved?.allowed_actions ?? []).filter(isDisplayableSavedAction)),
  ].filter(action => !actions.some(known => known === action))
  const hiddenActions = offered.unknown
    .map(action => action.toLowerCase())
    .filter(action => !readOnlySavedActions.includes(action))
  const selectionRequired =
    editable && !submitting && actions.length > 0 && submission === 'empty'
  const selectionDescription = selectionRequired
    ? `${idPrefix}-selection-required`
    : undefined
  const unsaved =
    saved === null || selectedActions === null
      ? []
      : actions.filter(
          action =>
            saved.allowed_actions.includes(action) !==
            selectedActions.includes(action)
        )
  const showUpdate =
    saved !== null &&
    !pullRequestClosed &&
    (operation === 'update' || (editable && actions.length > 0))

  return (
    <div className="ci-check-run-agent-merge">
      <div className="agent-merge-header">
        <Button
          id={`${idPrefix}-disclosure`}
          className="agent-merge-disclosure"
          ariaLabel={label}
          ariaExpanded={expanded}
          ariaControls={expanded ? settingsId : undefined}
          onClick={toggle}
        >
          <Octicon
            symbol={expanded ? octicons.chevronUp : octicons.chevronDown}
          />
        </Button>
        <span className="copilot-slot">
          <Octicon symbol={octicons.copilot} />
        </span>
        {status}
      </div>
      {controls}
      {writeError !== null && <p role="alert">{writeError}</p>}
      {expanded && (
        <div id={settingsId} className="agent-merge-settings">
          {(saved !== null || editable || selectedActions !== null) && (
            <fieldset disabled={!editable || submitting}>
              <legend>
                {editable ? 'Actions' : 'Actions (read-only)'}
                {editable && unsaved.length > 0 && (
                  <span className="agent-merge-badge">
                    Local draft · {unsaved.length} unsaved{' '}
                    {unsaved.length === 1 ? 'change' : 'changes'}
                  </span>
                )}
              </legend>
              {available === null ? (
                <p>
                  {capabilities === 'loading'
                    ? 'Checking available actions…'
                    : 'Available actions could not be determined.'}
                </p>
              ) : available.length === 0 ? (
                <p>No actions are available for this pull request.</p>
              ) : hiddenActions.length > 0 ? (
                <p>
                  Some available actions aren't shown in GitHub Desktop:{' '}
                  {toSentence(hiddenActions)}.
                </p>
              ) : null}
              {options.map(({ action, label, description }) => {
                const notSavedId = `${idPrefix}-${action}-not-saved`
                const describedBy = [
                  action === actions[0] ? selectionDescription : undefined,
                  unsaved.includes(action) ? notSavedId : undefined,
                ].filter(id => id !== undefined)
                return (
                  <AgentMergeOption key={action} description={description}>
                    <Checkbox
                      ref={action === actions[0] ? firstAction : undefined}
                      ariaDescribedBy={
                        describedBy.length > 0
                          ? describedBy.join(' ')
                          : undefined
                      }
                      label={label}
                      onChange={onActionChange(action)}
                      value={
                        selected.includes(action)
                          ? CheckboxValue.On
                          : CheckboxValue.Off
                      }
                    />
                    {unsaved.includes(action) && (
                      <span id={notSavedId} className="agent-merge-badge">
                        Not saved
                      </span>
                    )}
                  </AgentMergeOption>
                )
              })}
              {readOnlySavedActions.map(action => {
                const known = agentMergeActions.find(known => known === action)
                return (
                  <Checkbox
                    key={action}
                    label={
                      known === undefined
                        ? action
                        : getAgentMergeActionLabel(known)
                    }
                    disabled={true}
                    ariaDescribedBy={readOnlyId}
                    value={CheckboxValue.On}
                  />
                )
              })}
              {editable && saved !== null && (
                <p className="agent-merge-helper">
                  Changes are local until applied. A refresh may discard the
                  draft.
                </p>
              )}
            </fieldset>
          )}
          {readOnlySavedActions.length > 0 && (
            <div>
              <span id={readOnlyId}>
                These actions are read-only in GitHub Desktop.
              </span>{' '}
              {pullRequestURL !== null && (
                <LinkButton uri={pullRequestURL}>Manage on GitHub</LinkButton>
              )}
            </div>
          )}
          <div className="agent-merge-footer">
            {watch}
            {(onUnassign !== undefined || operation === 'disable') && (
              <Button
                className="agent-merge-unassign"
                onClick={onUnassign}
                disabled={submitting}
              >
                {operation === 'disable' ? 'Unassigning…' : 'Unassign Copilot'}
              </Button>
            )}
            {showUpdate && (
              <Button
                className="agent-merge-apply"
                onClick={onSubmit}
                disabled={submitting || typeof submission === 'string'}
                ariaDescribedBy={selectionDescription}
              >
                {operation === 'update' ? 'Applying…' : 'Apply'}
              </Button>
            )}
          </div>
          {(showUpdate || (saved === null && editable)) && (
            <p id={`${idPrefix}-selection-required`} aria-live="polite">
              {selectionRequired ? 'Select at least one action.' : null}
            </p>
          )}
          {showUpdate &&
            saved !== null &&
            !submitting &&
            submission === 'unchanged' && <p>No changes to apply.</p>}
        </div>
      )}
    </div>
  )
}

/** The CI Check Runs Popover. */
export class CICheckRunPopover extends React.PureComponent<
  ICICheckRunPopoverProps,
  ICICheckRunPopoverState
> {
  private statusSubscription: Disposable | null = null
  private agentMergeRow = React.createRef<AgentMergeRow>()

  public constructor(props: ICICheckRunPopoverProps) {
    super(props)

    const cachedStatus = this.props.dispatcher.tryGetCommitStatus(
      this.props.repository,
      this.props.localRepository,
      getPullRequestCommitRef(this.props.prNumber)
    )

    this.state = {
      checkRuns: cachedStatus?.checks ?? [],
      checkRunSummary: this.getCombinedCheckSummary(cachedStatus),
      loadingActionWorkflows: true,
    }
  }

  /** Whether the popover may close now; otherwise asks to discard drafts. */
  public requestDismiss() {
    return this.agentMergeRow.current?.requestDismiss() ?? true
  }

  public componentDidMount() {
    const combinedCheck = this.props.dispatcher.tryGetCommitStatus(
      this.props.repository,
      this.props.localRepository,
      getPullRequestCommitRef(this.props.prNumber),
      this.props.branchName
    )

    this.onStatus(combinedCheck)
    this.subscribe()
  }

  public componentWillUnmount() {
    this.unsubscribe()
  }

  public componentDidUpdate(prevProps: ICICheckRunPopoverProps) {
    if (
      this.props.repository !== prevProps.repository ||
      this.props.localRepository !== prevProps.localRepository ||
      this.props.prNumber !== prevProps.prNumber ||
      this.props.branchName !== prevProps.branchName
    ) {
      const check = this.props.dispatcher.tryGetCommitStatus(
        this.props.repository,
        this.props.localRepository,
        getPullRequestCommitRef(this.props.prNumber),
        this.props.branchName
      )
      this.onStatus(check)
      this.subscribe()
    }
  }

  private subscribe() {
    this.unsubscribe()

    this.statusSubscription = this.props.dispatcher.subscribeToCommitStatus(
      this.props.repository,
      this.props.localRepository,
      getPullRequestCommitRef(this.props.prNumber),
      this.onStatus,
      this.props.branchName
    )
  }

  private unsubscribe() {
    if (this.statusSubscription) {
      this.statusSubscription.dispose()
      this.statusSubscription = null
    }
  }

  private onStatus = async (check: ICombinedRefCheck | null) => {
    if (check === null) {
      this.setState({
        checkRuns: [],
        checkRunSummary: '',
        loadingActionWorkflows: true,
      })
      return
    }

    this.setState({
      checkRuns: [...check.checks],
      checkRunSummary: this.getCombinedCheckSummary(check),
      loadingActionWorkflows: false,
    })
  }

  private onViewCheckDetails = (checkRun: IRefCheck): void => {
    if (checkRun.htmlUrl === null && this.props.repository.htmlURL === null) {
      // A check run may not have a url depending on how it is setup.
      // However, the repository should have one; Thus, we shouldn't hit this
      return
    }

    // Some checks do not provide htmlURLS like ones for the legacy status
    // object as they do not have a view in the checks screen. In that case we
    // will just open the PR and they can navigate from there... a little
    // dissatisfying tho more of an edgecase anyways.
    const url =
      checkRun.htmlUrl ??
      `${this.props.repository.htmlURL}/pull/${this.props.prNumber}`

    this.props.dispatcher.openInBrowser(url)
    this.props.dispatcher.incrementMetric('viewsCheckOnline')
  }

  private onViewJobStep = (
    checkRun: IRefCheck,
    step: IAPIWorkflowJobStep
  ): void => {
    const { repository, prNumber, dispatcher } = this.props

    const url = getCheckRunStepURL(checkRun, step, repository, prNumber)

    if (url !== null) {
      dispatcher.openInBrowser(url)
      this.props.dispatcher.incrementMetric('viewsCheckJobStepOnline')
    }
  }

  private getCombinedCheckSummary(
    combinedCheck: ICombinedRefCheck | null
  ): string {
    if (combinedCheck === null || combinedCheck.checks.length === 0) {
      return ''
    }
    return getCombinedStatusSummary(combinedCheck.checks, 'check')
  }

  private rerunChecks = (
    failedOnly: boolean,
    checkRuns?: ReadonlyArray<IRefCheck>
  ) => {
    this.props.dispatcher.showPopup({
      type: PopupType.CICheckRunRerun,
      checkRuns: checkRuns ?? this.state.checkRuns,
      repository: this.props.repository,
      localRepository: this.props.localRepository,
      prRef: getPullRequestCommitRef(this.props.prNumber),
      failedOnly,
    })
  }

  /** Identifies the toolbar pull request whose open/closed choices are kept. */
  private getPullRequestKey() {
    const { pullRequest, repository } = this.props
    return pullRequest === undefined
      ? undefined
      : `${repository.endpoint}/${repository.fullName}#${pullRequest.pullRequestNumber}`
  }

  private renderRerunButton = () => {
    const { checkRuns } = this.state
    if (!supportsRerunningChecks(this.props.repository.endpoint)) {
      return null
    }

    return (
      <CICheckReRunButton
        disabled={checkRuns.length === 0 || this.state.loadingActionWorkflows}
        checkRuns={checkRuns}
        canReRunFailed={supportsRerunningIndividualOrFailedChecks(
          this.props.repository.endpoint
        )}
        onRerunChecks={this.rerunChecks}
      />
    )
  }

  private renderCheckRunLoadings(): JSX.Element {
    if (enablePullRequestActions()) {
      return (
        <div className="loading-check-runs">
          <div className="title">Checks will appear here when available</div>
        </div>
      )
    }

    return (
      <div className="loading-check-runs">
        <img src={BlankSlateImage} className="blankslate-image" alt="" />
        <div className="title">Stand By</div>
        <div className="call-to-action">Check runs incoming!</div>
      </div>
    )
  }

  private renderCompletenessIndicator(
    allSuccess: boolean,
    allFailure: boolean,
    loading: boolean,
    checkRuns: ReadonlyArray<IRefCheck>
  ): JSX.Element {
    if (loading) {
      if (enablePullRequestActions()) {
        return <Octicon symbol={octicons.info} />
      }
      return <Octicon symbol={syncClockwise} className="spin" />
    }

    switch (true) {
      case allSuccess:
        return (
          <Octicon
            className={'completeness-indicator-success'}
            symbol={octicons.checkCircleFill}
          />
        )
      case allFailure: {
        return (
          <Octicon
            className={'completeness-indicator-error'}
            symbol={octicons.xCircleFill}
          />
        )
      }
    }

    const valueMap = getCheckStatusCountMap(checkRuns)

    const ariaLabel = `Completeness indicator. ${
      valueMap.get(APICheckStatus.Completed) ?? 0
    } completed, ${valueMap.get(APICheckStatus.InProgress) ?? 0} in progress, ${
      valueMap.get(APICheckStatus.Queued) ?? 0
    } queued.`

    return <Donut ariaLabel={ariaLabel} valueMap={valueMap} />
  }

  private getTitle(
    allSuccess: boolean,
    allFailure: boolean,
    somePendingNoFailures: boolean,
    loading: boolean
  ): JSX.Element {
    switch (true) {
      case loading:
        return <>Checks Summary</>
      case somePendingNoFailures:
        return (
          <span className="pending">Some checks haven't completed yet</span>
        )
      case allFailure:
        return <span className="failure">All checks have failed</span>
      case allSuccess:
        return <>All checks have passed</>
    }

    return <span className="failure">Some checks were not successful</span>
  }

  private renderHeader = (): JSX.Element => {
    const { loadingActionWorkflows, checkRuns, checkRunSummary } = this.state
    // Only show loading header status, if there are no cached check runs to display.
    const loading = loadingActionWorkflows && checkRuns.length === 0

    const somePendingNoFailures =
      !loading &&
      checkRuns.some(v => v.conclusion === null) &&
      !checkRuns.some(
        v =>
          v.conclusion !== null &&
          FailingCheckConclusions.includes(v.conclusion)
      )

    const successfulishConclusions = [
      APICheckConclusion.Success,
      APICheckConclusion.Neutral,
      APICheckConclusion.Skipped,
    ]
    const allSuccessIsh =
      !loading && // quick return: if loading, no list
      !somePendingNoFailures && // quick return: if some pending, can't all be success
      !checkRuns.some(
        v =>
          v.conclusion !== null &&
          !successfulishConclusions.includes(v.conclusion)
      )

    const allFailure =
      !loading && // quick return if loading, no list
      !somePendingNoFailures && // quick return: if some failing, can't all be failure
      !checkRuns.some(
        v =>
          v.conclusion === null ||
          !FailingCheckConclusions.includes(v.conclusion)
      )

    const indicator = (
      <div className="completeness-indicator">
        {this.renderCompletenessIndicator(
          allSuccessIsh,
          allFailure,
          loading,
          checkRuns
        )}
      </div>
    )
    const title = this.getTitle(
      allSuccessIsh,
      allFailure,
      somePendingNoFailures,
      loading
    )
    if (this.props.pullRequest !== undefined) {
      return (
        <CIChecksUnit
          memoryKey={this.getPullRequestKey() ?? ''}
          checkRuns={checkRuns}
          summary={
            <>
              {indicator}
              <span className="ci-check-run-list-title-container">
                <span id="ci-check-run-header" className="title">
                  {title}
                </span>
                <span className="check-run-list-summary">
                  {checkRunSummary}
                </span>
              </span>
            </>
          }
        >
          {this.renderList()}
        </CIChecksUnit>
      )
    }

    return (
      <div className="ci-check-run-list-header">
        {indicator}
        <div className="ci-check-run-list-title-container">
          <h1 id="ci-check-run-header" className="title">
            {title}
          </h1>
          <div className="check-run-list-summary">{checkRunSummary}</div>
        </div>
        {this.renderRerunButton()}
      </div>
    )
  }

  private onRerunJob = (check: IRefCheck) => {
    this.rerunChecks(false, [check])
  }

  public renderList = (): JSX.Element => {
    const { checkRuns, loadingActionWorkflows } = this.state
    if (loadingActionWorkflows) {
      return this.renderCheckRunLoadings()
    }

    return (
      <div className="ci-check-run-list-container">
        <CICheckRunList
          checkRuns={checkRuns}
          resultGroupsKey={this.getPullRequestKey()}
          groupActions={
            this.props.pullRequest === undefined
              ? undefined
              : this.renderRerunButton()
          }
          onViewCheckDetails={this.onViewCheckDetails}
          onViewJobStep={this.onViewJobStep}
          onRerunJob={
            supportsRerunningIndividualOrFailedChecks(
              this.props.repository.endpoint
            )
              ? this.onRerunJob
              : undefined
          }
        />
      </div>
    )
  }

  private renderPullRequestHeader(pr: PullRequest) {
    return (
      <h2 id="ci-check-run-pr-title" className="sr-only">
        Checks for pull request #{pr.pullRequestNumber} {pr.title}
      </h2>
    )
  }

  public render() {
    const { pullRequest, account, anchor } = this.props
    const baseRepository = pullRequest?.base.gitHubRepository
    const showAgentMerge =
      pullRequest !== undefined &&
      account?.isCopilotDesktopEnabled === true &&
      account.endpoint === baseRepository?.endpoint

    return (
      <div className="ci-check-list-popover">
        <Popover
          anchor={anchor}
          anchorPosition={PopoverAnchorPosition.Bottom}
          decoration={anchor === null ? undefined : PopoverDecoration.Balloon}
          style={anchor === null ? { position: 'static' } : undefined}
          ariaLabelledby={
            pullRequest === undefined
              ? 'ci-check-run-header'
              : 'ci-check-run-pr-title'
          }
          initialFocusSelector={
            pullRequest !== undefined || anchor === null
              ? '.ci-check-run-list-header button:enabled, .ci-check-list-item'
              : undefined
          }
          onClickOutside={this.props.closePopover}
          pauseFocusTrap={this.props.pauseFocusTrap}
        >
          <div className="ci-check-run-list-wrapper">
            {pullRequest !== undefined &&
              this.renderPullRequestHeader(pullRequest)}
            {this.renderHeader()}
            {showAgentMerge && (
              <AgentMergeRow
                key={agentMergeIdentity({ account, pullRequest })}
                ref={this.agentMergeRow}
                onDiscard={this.props.closePopover}
                isBehindDialog={this.props.isBehindDialog}
                dispatcher={this.props.dispatcher}
                localRepository={this.props.localRepository}
                account={account}
                pullRequest={pullRequest}
              />
            )}
            {pullRequest === undefined && this.renderList()}
          </div>
        </Popover>
      </div>
    )
  }
}
