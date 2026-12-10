import * as React from 'react'
import {
  WorktreeEntry,
  getWorktreeDescription,
  getWorktreeDisplayName,
} from '../../models/worktree'
import { IMatches } from '../../lib/fuzzy-find'
import { Octicon } from '../octicons'
import * as octicons from '../octicons/octicons.generated'
import { HighlightText } from '../lib/highlight-text'
import classNames from 'classnames'
import { createObservableRef } from '../lib/observable-ref'
import { Tooltip } from '../lib/tooltip'
import { enableAccessibleListToolTips } from '../../lib/feature-flag'

interface IWorktreeListItemProps {
  readonly worktree: WorktreeEntry
  readonly isCurrentWorktree: boolean
  readonly matches: IMatches
}

/**
 * Renders the tooltip content for a worktree list item.
 *
 * Shows the full worktree name (including a missing indicator when prunable),
 * the full path on disk, and the branch name or full HEAD commit SHA when
 * detached.
 */
export function renderWorktreeListItemTooltip(
  worktree: WorktreeEntry
): JSX.Element {
  return (
    <div className="worktree-list-item-tooltip list-item-tooltip">
      <div>
        <div className="label">Name: </div>
        <div className="value">
          {getWorktreeDisplayName(worktree)}
          {worktree.isPrunable && ' (missing)'}
        </div>
      </div>
      <div>
        <div className="label">Path: </div>
        <div className="value">{worktree.path}</div>
      </div>
      {(worktree.branch || worktree.head) && (
        <div>
          <div className="label">
            {worktree.branch ? 'Branch: ' : 'Commit: '}
          </div>
          <div className="value">
            {worktree.branch ? getWorktreeDescription(worktree) : worktree.head}
          </div>
        </div>
      )}
    </div>
  )
}

export class WorktreeListItem extends React.Component<IWorktreeListItemProps> {
  private readonly listItemRef = createObservableRef<HTMLDivElement>()

  public render() {
    const { worktree, isCurrentWorktree, matches } = this.props
    const name = getWorktreeDisplayName(worktree)
    const description = getWorktreeDescription(worktree)
    const isMissing = worktree.isPrunable
    const icon = isCurrentWorktree
      ? octicons.check
      : isMissing
      ? octicons.alert
      : octicons.fileDirectory
    const className = classNames('worktrees-list-item', {
      'current-worktree': isCurrentWorktree,
      'missing-worktree': isMissing,
    })

    return (
      <div className={className} ref={this.listItemRef}>
        <Tooltip
          target={this.listItemRef}
          disabled={enableAccessibleListToolTips()}
        >
          {renderWorktreeListItemTooltip(worktree)}
        </Tooltip>
        <Octicon className="icon" symbol={icon} />
        <div className="name">
          <HighlightText text={name} highlight={matches.title} />
        </div>
        {isMissing && <div className="missing-indicator">(missing)</div>}
        <div className="description">{description}</div>
      </div>
    )
  }
}
