import * as React from 'react'
import classNames from 'classnames'
import memoizeOne from 'memoize-one'
import {
  BulkRepositoryOperationStatus,
  getBulkOperationSummary,
  IBulkOperationState,
  IBulkRepositoryOperationItem,
} from '../../models/bulk-operation'
import { Repository } from '../../models/repository'
import { assertNever } from '../../lib/fatal-error'
import { Dialog, DialogContent, DialogFooter } from '../dialog'
import { Button } from '../lib/button'
import { Loading } from '../lib/loading'
import { Octicon } from '../octicons'
import * as octicons from '../octicons/octicons.generated'
import { AriaLiveContainer } from '../accessibility/aria-live-container'

interface IBulkOperationDialogProps {
  readonly bulkOperationState: IBulkOperationState | null
  readonly onCancelPending: () => void
  readonly onStop?: () => void
  readonly onStopAndStartNew?: () => void
  readonly onKeepWaiting?: () => void
  readonly onDismissed: () => void
  readonly onDone?: () => void
  readonly onRetryItem?: (repositoryId: number) => void
  readonly onOpenRepository?: (repository: Repository) => void
}

function getStatusLabel(status: BulkRepositoryOperationStatus): string {
  switch (status) {
    case BulkRepositoryOperationStatus.Waiting:
      return 'Waiting'
    case BulkRepositoryOperationStatus.Fetching:
      return 'Fetching'
    case BulkRepositoryOperationStatus.Pulling:
      return 'Pulling'
    case BulkRepositoryOperationStatus.Completed:
      return 'Completed'
    case BulkRepositoryOperationStatus.Failed:
      return 'Failed'
    case BulkRepositoryOperationStatus.Conflict:
      return 'Conflict'
    case BulkRepositoryOperationStatus.NeedsManualAttention:
      return 'Needs manual attention'
    case BulkRepositoryOperationStatus.Cancelled:
      return 'Cancelled'
    default:
      return assertNever(status, `Unknown bulk operation status: ${status}`)
  }
}

export class BulkOperationDialog extends React.Component<
  IBulkOperationDialogProps,
  {}
> {
  private getOnOpenRepositoryFn = memoizeOne((repository: Repository) => () => {
    this.props.onOpenRepository?.(repository)
  })

  private getOnRetryItemFn = memoizeOne((repositoryId: number) => () => {
    this.props.onRetryItem?.(repositoryId)
  })

  private onSubmit = () => {
    if (
      this.props.bulkOperationState &&
      !this.props.bulkOperationState.isRunning &&
      this.props.onDone
    ) {
      this.props.onDone()
      return
    }
    this.props.onDismissed()
  }

  private renderStatusIcon(status: BulkRepositoryOperationStatus) {
    switch (status) {
      case BulkRepositoryOperationStatus.Fetching:
      case BulkRepositoryOperationStatus.Pulling:
        return <Loading />
      case BulkRepositoryOperationStatus.Waiting:
        return <Octicon symbol={octicons.clock} />
      case BulkRepositoryOperationStatus.Completed:
        return <Octicon symbol={octicons.check} />
      case BulkRepositoryOperationStatus.Failed:
        return <Octicon symbol={octicons.x} />
      case BulkRepositoryOperationStatus.Conflict:
        return <Octicon symbol={octicons.alert} />
      case BulkRepositoryOperationStatus.NeedsManualAttention:
        return <Octicon symbol={octicons.skip} />
      case BulkRepositoryOperationStatus.Cancelled:
        return <Octicon symbol={octicons.circleSlash} />
      default:
        return assertNever(status, `Unknown bulk operation status: ${status}`)
    }
  }

  private renderItemRow = (item: IBulkRepositoryOperationItem) => {
    const statusLabel = getStatusLabel(item.status)
    const rowClassName = classNames(
      'bulk-operation-row',
      `status-${item.status}`
    )
    const isActionableFailure =
      item.status === BulkRepositoryOperationStatus.Failed ||
      item.status === BulkRepositoryOperationStatus.Conflict ||
      item.status === BulkRepositoryOperationStatus.NeedsManualAttention
    const isBusy = this.props.bulkOperationState?.isRunning === true
    const showActions =
      isActionableFailure &&
      (this.props.onOpenRepository !== undefined ||
        this.props.onRetryItem !== undefined)

    return (
      <li
        key={item.repository.id}
        className={rowClassName}
        aria-label={`${item.repository.name}: ${statusLabel}`}
      >
        <div className="bulk-operation-row-main">
          <span className="bulk-operation-status-icon" aria-hidden="true">
            {this.renderStatusIcon(item.status)}
          </span>
          <span className="bulk-operation-repo-name">
            {item.repository.name}
          </span>
          <span className="bulk-operation-status-label">{statusLabel}</span>
        </div>
        {item.errorMessage && (
          <div className="bulk-operation-row-reason" role="note">
            {item.errorMessage}
          </div>
        )}
        {showActions && (
          <div className="bulk-operation-row-actions">
            {this.props.onOpenRepository && (
              <Button
                size="small"
                onClick={this.getOnOpenRepositoryFn(item.repository)}
              >
                Open repository
              </Button>
            )}
            {this.props.onRetryItem && (
              <Button
                size="small"
                disabled={isBusy}
                onClick={this.getOnRetryItemFn(item.repository.id)}
              >
                Retry
              </Button>
            )}
          </div>
        )}
      </li>
    )
  }

  private getLiveAnnouncement(state: IBulkOperationState): string {
    const summary = getBulkOperationSummary(state.items)
    const actionLabel = state.kind === 'fetch' ? 'Bulk fetch' : 'Bulk pull'

    if (state.isRunning) {
      const done =
        summary.completed +
        summary.failed +
        summary.conflicts +
        summary.needsManualAttention +
        summary.cancelled
      if (state.isCancelling) {
        return `${actionLabel} cancelling pending repositories. ${done} of ${summary.total} finished.`
      }
      return `${actionLabel} in progress: ${done} of ${summary.total} finished.`
    }

    return (
      `${actionLabel} finished. ` +
      `${summary.completed} succeeded, ` +
      `${summary.failed} failed, ` +
      `${summary.conflicts} conflicts, ` +
      `${summary.needsManualAttention} skipped, ` +
      `${summary.cancelled} cancelled.`
    )
  }

  public render() {
    const state = this.props.bulkOperationState
    const actionTitle =
      state?.kind === 'pull' ? 'Pulling Repositories' : 'Fetching Repositories'
    const title =
      state && !state.isRunning
        ? state.kind === 'pull'
          ? 'Bulk Pull Results'
          : 'Bulk Fetch Results'
        : actionTitle

    if (state === null) {
      return (
        <Dialog
          id="bulk-operation-dialog"
          title={title}
          onDismissed={this.props.onDismissed}
          onSubmit={this.onSubmit}
        >
          <DialogContent>
            <p>No bulk operation is currently active.</p>
          </DialogContent>
          <DialogFooter>
            <Button type="submit">Close</Button>
          </DialogFooter>
        </Dialog>
      )
    }

    const summary = getBulkOperationSummary(state.items)
    const liveAnnouncement = this.getLiveAnnouncement(state)
    const isRetryingOnly = (state.retryingRepositoryIds?.length ?? 0) > 0

    return (
      <Dialog
        id="bulk-operation-dialog"
        title={title}
        onDismissed={this.props.onDismissed}
        onSubmit={this.onSubmit}
      >
        <DialogContent>
          <AriaLiveContainer message={liveAnnouncement} />

          <div
            className="bulk-operation-summary"
            role="region"
            aria-label="Operation summary"
          >
            <span>Succeeded: {summary.completed}</span>
            <span>Failed: {summary.failed}</span>
            <span>Conflicts: {summary.conflicts}</span>
            <span>Skipped: {summary.needsManualAttention}</span>
            <span>Cancelled: {summary.cancelled}</span>
          </div>

          {state.pendingStartRequest && state.isRunning && (
            <div className="bulk-operation-pending-start" role="alert">
              <p>
                A bulk operation is already in progress. Stop the current run
                and start {state.pendingStartRequest.kind} for{' '}
                {state.pendingStartRequest.repositories.length}{' '}
                {state.pendingStartRequest.repositories.length === 1
                  ? 'repository'
                  : 'repositories'}
                , or keep waiting?
              </p>
              <div className="bulk-operation-pending-start-actions">
                {this.props.onStopAndStartNew && (
                  <Button size="small" onClick={this.props.onStopAndStartNew}>
                    Stop &amp; Start New
                  </Button>
                )}
                {this.props.onKeepWaiting && (
                  <Button size="small" onClick={this.props.onKeepWaiting}>
                    Keep Waiting
                  </Button>
                )}
              </div>
            </div>
          )}

          {state.notice && (
            <p className="bulk-operation-notice" role="status">
              {state.notice}
            </p>
          )}

          {state.isRunning && !isRetryingOnly && (
            <p className="bulk-operation-cancel-note">
              {state.isCancelling
                ? 'Cancelling waiting repositories. Operations already in progress will finish safely.'
                : 'Closing or cancelling only cancels waiting repositories. Operations already in progress are not killed and will finish safely.'}
            </p>
          )}

          <ul
            className="bulk-operation-list"
            aria-label="Repository operation statuses"
          >
            {state.items.map(this.renderItemRow)}
          </ul>
        </DialogContent>
        <DialogFooter>
          <div className="button-group">
            {state.isRunning && !isRetryingOnly && (
              <Button
                onClick={this.props.onCancelPending}
                disabled={state.isCancelling}
              >
                {state.isCancelling ? 'Cancelling…' : 'Cancel Pending'}
              </Button>
            )}
            {state.isRunning && this.props.onStop && (
              <Button onClick={this.props.onStop}>Stop</Button>
            )}
            <Button type="submit">{state.isRunning ? 'Close' : 'Done'}</Button>
          </div>
        </DialogFooter>
      </Dialog>
    )
  }
}
