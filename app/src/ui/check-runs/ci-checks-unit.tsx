import * as React from 'react'
import {
  FailingCheckConclusions,
  IRefCheck,
} from '../../lib/ci-checks/ci-checks'
import { Button } from '../lib/button'
import { Octicon } from '../octicons'
import * as octicons from '../octicons/octicons.generated'

interface IDisclosureChoice {
  readonly expanded: boolean
  /** Failing check IDs when the choice was made; a new failure resets it. */
  readonly failures: ReadonlySet<number>
}

/** Open/closed choices per pull request for this app session. */
const choices = new Map<string, IDisclosureChoice>()

interface ICIChecksUnitProps {
  /** Identifies the pull request whose open/closed choice is remembered. */
  readonly memoryKey: string
  readonly checkRuns: ReadonlyArray<IRefCheck>
  /** The status icon, title and counts shown in the disclosure button. */
  readonly summary: JSX.Element
  /** Re-run, kept as its own tab stop beside the disclosure. */
  readonly rerun: JSX.Element | null
  readonly children: React.ReactNode
}

/** A pull request's checks as one collapsible unit. */
export class CIChecksUnit extends React.Component<ICIChecksUnitProps> {
  private getFailures() {
    return new Set(
      this.props.checkRuns
        .filter(
          c =>
            c.conclusion !== null &&
            FailingCheckConclusions.includes(c.conclusion)
        )
        .map(c => c.id)
    )
  }

  private toggle = () => {
    const expanded = !this.isExpanded()
    choices.set(this.props.memoryKey, {
      expanded,
      failures: this.getFailures(),
    })
    this.forceUpdate()
  }

  private isExpanded() {
    const failures = this.getFailures()
    const choice = choices.get(this.props.memoryKey)
    return choice !== undefined &&
      [...failures].every(id => choice.failures.has(id))
      ? choice.expanded
      : this.props.checkRuns.length === 0 || failures.size > 0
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
