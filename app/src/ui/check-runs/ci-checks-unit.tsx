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

/** The IDs of failing checks, whose arrival resets remembered choices. */
export function getFailingCheckIds(checkRuns: ReadonlyArray<IRefCheck>) {
  return new Set(
    checkRuns
      .filter(
        c =>
          c.conclusion !== null &&
          FailingCheckConclusions.includes(c.conclusion)
      )
      .map(c => c.id)
  )
}

/** Open/closed choices per pull request for this app session. */
const choices = new Map<string, IDisclosureChoice>()

interface ICIChecksUnitProps {
  /** Identifies the pull request whose open/closed choice is remembered. */
  readonly memoryKey: string
  readonly checkRuns: ReadonlyArray<IRefCheck>
  /** The status icon, title and counts shown in the disclosure button. */
  readonly summary: JSX.Element
  readonly children: React.ReactNode
}

/** A pull request's checks as one collapsible unit. */
export class CIChecksUnit extends React.Component<
  ICIChecksUnitProps,
  { readonly announcement: string }
> {
  public state = { announcement: '' }

  public componentDidUpdate(prevProps: ICIChecksUnitProps) {
    // New failures open the unit without moving focus, so say so.
    if (
      prevProps.memoryKey === this.props.memoryKey &&
      !this.isExpanded(prevProps) &&
      this.isExpanded()
    ) {
      this.setState({ announcement: 'Checks expanded to show failed checks.' })
    }
  }

  private toggle = () => {
    const expanded = !this.isExpanded()
    choices.set(this.props.memoryKey, {
      expanded,
      failures: getFailingCheckIds(this.props.checkRuns),
    })
    this.setState({ announcement: '' })
  }

  private isExpanded({ memoryKey, checkRuns } = this.props) {
    const failures = getFailingCheckIds(checkRuns)
    const choice = choices.get(memoryKey)
    return choice !== undefined &&
      [...failures].every(id => choice.failures.has(id))
      ? choice.expanded
      : checkRuns.length === 0 || failures.size > 0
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
          <span className="sr-only" aria-live="polite">
            {this.state.announcement}
          </span>
        </div>
        {expanded && <div id="ci-checks-unit-list">{this.props.children}</div>}
      </>
    )
  }
}
