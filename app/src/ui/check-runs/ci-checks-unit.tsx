import * as React from 'react'
import {
  FailingCheckConclusions,
  IRefCheck,
} from '../../lib/ci-checks/ci-checks'
import { Button } from '../lib/button'
import { Octicon } from '../octicons'
import * as octicons from '../octicons/octicons.generated'

interface ICIChecksUnitProps {
  readonly checkRuns: ReadonlyArray<IRefCheck>
  /** The status icon, title and counts shown in the disclosure button. */
  readonly summary: JSX.Element
  /** Re-run, kept as its own tab stop beside the disclosure. */
  readonly rerun: JSX.Element | null
  readonly children: React.ReactNode
}

interface ICIChecksUnitState {
  /** The user's open/closed choice, or null to open only for failures. */
  readonly expanded: boolean | null
}

/** A pull request's checks as one collapsible unit. */
export class CIChecksUnit extends React.Component<
  ICIChecksUnitProps,
  ICIChecksUnitState
> {
  public state: ICIChecksUnitState = { expanded: null }

  private toggle = () => this.setState({ expanded: !this.isExpanded() })

  private isExpanded() {
    const { checkRuns } = this.props
    return (
      this.state.expanded ??
      (checkRuns.length === 0 ||
        checkRuns.some(
          c =>
            c.conclusion !== null &&
            FailingCheckConclusions.includes(c.conclusion)
        ))
    )
  }

  public render() {
    const expanded = this.isExpanded()
    return (
      <>
        <div className="ci-check-run-list-header ci-checks-unit-header">
          <Button
            className="ci-checks-unit-summary"
            ariaExpanded={expanded}
            ariaControls={expanded ? 'ci-checks-unit-list' : undefined}
            onClick={this.toggle}
          >
            {this.props.summary}
            <Octicon
              symbol={expanded ? octicons.chevronUp : octicons.chevronDown}
            />
          </Button>
          {this.props.rerun}
        </div>
        {expanded && <div id="ci-checks-unit-list">{this.props.children}</div>}
      </>
    )
  }
}
