import * as React from 'react'
import { IAPIWorkflowJobStep } from '../../lib/api'
import {
  getCheckRunGroupNames,
  getCheckRunsGroupedByActionWorkflowNameAndEvent,
  IRefCheck,
  isFailure,
  FailingCheckConclusions,
} from '../../lib/ci-checks/ci-checks'
import { Button } from '../lib/button'
import { Octicon } from '../octicons'
import * as octicons from '../octicons/octicons.generated'
import { getClassNameForCheck, getSymbolForCheck } from '../branches/ci-status'
import { CICheckRunListItem } from './ci-check-run-list-item'
import { FocusContainer } from '../lib/focus-container'
import classNames from 'classnames'

interface ICICheckRunListProps {
  /** List of check runs to display */
  readonly checkRuns: ReadonlyArray<IRefCheck>

  /** Whether check runs can be selected. Default: false */
  readonly selectable?: boolean

  /** Whether check runs can be expanded. Default: false */
  readonly notExpandable?: boolean

  /** Showing a condensed view */
  readonly isCondensedView?: boolean

  /** Whether the check run status has a tooltip */
  readonly hasStatusTooltip?: boolean

  /** Callback to opens check runs target url (maybe GitHub, maybe third party) */
  readonly onViewCheckDetails?: (checkRun: IRefCheck) => void

  /** Callback when a check run is clicked */
  readonly onCheckRunClick?: (checkRun: IRefCheck) => void

  /** Callback to open a job steps link on dotcom*/
  readonly onViewJobStep?: (
    checkRun: IRefCheck,
    step: IAPIWorkflowJobStep
  ) => void

  /** Callback to rerun a job*/
  readonly onRerunJob?: (checkRun: IRefCheck) => void

  /** Group checks into failed, in progress, successful and skipped. */
  readonly groupByResult?: boolean
}

const resultGroups = ['failed', 'in progress', 'successful', 'skipped']

function getResultGroup(check: IRefCheck) {
  return check.conclusion === null
    ? 'in progress'
    : FailingCheckConclusions.includes(check.conclusion)
    ? 'failed'
    : check.conclusion === 'success'
    ? 'successful'
    : 'skipped'
}

interface ICICheckRunListState {
  readonly checkRunGroups: Map<string, ReadonlyArray<IRefCheck>>
  readonly checkRunExpanded: string | null
  readonly hasUserToggledCheckRun: boolean
  readonly openResultGroups: ReadonlySet<string>
}

/** The CI Check list. */
export class CICheckRunList extends React.PureComponent<
  ICICheckRunListProps,
  ICICheckRunListState
> {
  public constructor(props: ICICheckRunListProps) {
    super(props)
    this.state = this.setupStateAfterCheckRunPropChange(this.props, null)
  }

  public componentDidUpdate(prevProps: ICICheckRunListProps) {
    const { checkRunExpanded, hasUserToggledCheckRun } =
      this.setupStateAfterCheckRunPropChange(this.props, this.state)

    let foundDiffStatus = false
    for (const prevCR of prevProps.checkRuns) {
      const diffStatus = this.props.checkRuns.find(
        cr => cr.id === prevCR.id && cr.status !== prevCR.status
      )
      if (diffStatus !== undefined) {
        foundDiffStatus = true
        break
      }
    }

    if (foundDiffStatus) {
      this.setState({
        checkRunExpanded,
        hasUserToggledCheckRun,
        checkRunGroups: getCheckRunsGroupedByActionWorkflowNameAndEvent(
          this.props.checkRuns
        ),
      })
    } else {
      this.setState({ checkRunExpanded, hasUserToggledCheckRun })
    }
  }

  private setupStateAfterCheckRunPropChange(
    props: ICICheckRunListProps,
    currentState: ICICheckRunListState | null
  ): ICICheckRunListState {
    // If the user has expanded something and then a load occurs, we don't want
    // to reset their position.
    if (currentState?.hasUserToggledCheckRun === true) {
      return currentState
    }

    const checkRunGroups = getCheckRunsGroupedByActionWorkflowNameAndEvent(
      props.checkRuns
    )
    let checkRunExpanded = null

    if (this.props.notExpandable !== true) {
      // If there is a failure, we want the first check run with a failure, to
      // be opened so the user doesn't have to click through to find it.
      for (const group of checkRunGroups.values()) {
        const firstFailure = group.find(
          cr => isFailure(cr) && cr.actionJobSteps !== undefined
        )
        if (firstFailure !== undefined) {
          checkRunExpanded = firstFailure.id.toString()
          break
        }
      }
    }

    return {
      checkRunGroups,
      checkRunExpanded,
      hasUserToggledCheckRun: currentState?.hasUserToggledCheckRun || false,
      openResultGroups: currentState?.openResultGroups ?? new Set(['failed']),
    }
  }

  private onCheckRunClick = (checkRun: IRefCheck): void => {
    if (this.props.notExpandable === true) {
      return
    }

    // If the list is selectable, we don't want to toggle when the selected
    // item is clicked again.
    const checkRunExpanded =
      this.state.checkRunExpanded === checkRun.id.toString() &&
      !this.props.selectable
        ? null
        : checkRun.id.toString()

    this.setState({
      checkRunExpanded,
      hasUserToggledCheckRun: true,
    })

    this.props.onCheckRunClick?.(checkRun)
  }

  private toggleResultGroup = (group: string) => () => {
    const open = new Set(this.state.openResultGroups)
    if (!open.delete(group)) {
      open.add(group)
    }
    this.setState({ openResultGroups: open })
  }

  private renderResultGroups() {
    return resultGroups.map(group => {
      const checks = this.props.checkRuns.filter(
        c => getResultGroup(c) === group
      )
      if (checks.length === 0) {
        return null
      }
      const open = this.state.openResultGroups.has(group)
      const id = `ci-check-result-group-${group.replace(' ', '-')}`
      return (
        <div className="ci-check-run-result-group" key={group}>
          <Button
            className="ci-check-run-result-group-header"
            ariaExpanded={open}
            ariaControls={open ? id : undefined}
            onClick={this.toggleResultGroup(group)}
          >
            <Octicon
              className={`ci-status ci-status-${getClassNameForCheck(
                checks[0]
              )}`}
              symbol={getSymbolForCheck(checks[0])}
            />
            {checks.length} {group} {checks.length === 1 ? 'check' : 'checks'}
            <Octicon
              symbol={open ? octicons.chevronUp : octicons.chevronDown}
            />
          </Button>
          {open && <div id={id}>{this.renderListItems(checks, true)}</div>}
        </div>
      )
    })
  }

  private renderListItems = (
    checkRuns: ReadonlyArray<IRefCheck> | undefined,
    showWorkflow = false
  ) => {
    if (checkRuns === undefined) {
      // This shouldn't happen as the selection is based off the keys of the map
      return null
    }

    const list = checkRuns.map((c, i) => {
      const checkRunExpanded = this.state.checkRunExpanded === c.id.toString()
      const selectable = this.props.selectable === true

      return (
        <CICheckRunListItem
          checkRun={c}
          key={i}
          selectable={selectable}
          selected={selectable && checkRunExpanded}
          // Only expand check runs if the list is not selectable
          isCheckRunExpanded={!selectable && checkRunExpanded}
          notExpandable={this.props.notExpandable}
          onCheckRunExpansionToggleClick={this.onCheckRunClick}
          onViewCheckExternally={this.props.onViewCheckDetails}
          onViewJobStep={this.props.onViewJobStep}
          onRerunJob={this.props.onRerunJob}
          isCondensedView={this.props.isCondensedView}
          isHeader={false}
          hasStatusTooltip={this.props.hasStatusTooltip}
          workflowName={
            showWorkflow ? c.actionsWorkflow?.name ?? c.appName : undefined
          }
        />
      )
    })

    return (
      <FocusContainer className="list-focus-container">{list}</FocusContainer>
    )
  }

  private renderList = (): JSX.Element | null => {
    if (this.props.groupByResult) {
      return <>{this.renderResultGroups()}</>
    }

    const { checkRunGroups } = this.state
    const checkRunGroupNames = getCheckRunGroupNames(checkRunGroups)
    if (
      checkRunGroupNames.length === 1 &&
      (checkRunGroupNames[0] === 'Other' || this.props.isCondensedView)
    ) {
      return this.renderListItems(this.props.checkRuns)
    }

    const groupHeaderClasses = classNames('ci-check-run-list-group-header', {
      condensed: this.props.isCondensedView,
    })

    const groups = checkRunGroupNames.map((groupName, i) => {
      return (
        <div className="ci-check-run-list-group" key={i}>
          <h2 className={groupHeaderClasses}>{groupName}</h2>
          {this.renderListItems(checkRunGroups.get(groupName))}
        </div>
      )
    })

    return <>{groups}</>
  }

  public render() {
    return <div className="ci-check-run-list">{this.renderList()}</div>
  }
}
