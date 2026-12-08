import assert from 'node:assert/strict'
import { before, describe, it, mock } from 'node:test'
import { ipcRenderer } from 'electron'
import * as React from 'react'
import { fireEvent, render, screen, within } from '../../helpers/ui/render'
import { BulkOperationDialog } from '../../../src/ui/bulk-operation/bulk-operation-dialog'
import {
  BulkRepositoryOperationStatus,
  IBulkOperationState,
} from '../../../src/models/bulk-operation'
import { Repository } from '../../../src/models/repository'

function makeRepo(id: number, name: string): Repository {
  return new Repository(`/repos/${name}`, id, null, false)
}

function renderDialog(
  state: IBulkOperationState,
  onCancelPending: () => void = () => {},
  onDismissed: () => void = () => {}
) {
  return render(
    <BulkOperationDialog
      bulkOperationState={state}
      onCancelPending={onCancelPending}
      onDismissed={onDismissed}
    />
  )
}

describe('BulkOperationDialog', () => {
  before(() => {
    if (typeof (ipcRenderer as any).send !== 'function') {
      ;(ipcRenderer as any).send = () => {}
    }
  })

  it('renders Waiting status row', () => {
    renderDialog({
      id: 1,
      kind: 'fetch',
      isRunning: true,
      isCancelling: false,
      items: [
        {
          repository: makeRepo(1, 'repo-waiting'),
          status: BulkRepositoryOperationStatus.Waiting,
        },
      ],
    })

    assert.ok(
      screen.getByRole('listitem', {
        hidden: true,
        name: 'repo-waiting: Waiting',
      })
    )
  })

  it('renders Fetching status row', () => {
    renderDialog({
      id: 1,
      kind: 'fetch',
      isRunning: true,
      isCancelling: false,
      items: [
        {
          repository: makeRepo(2, 'repo-fetching'),
          status: BulkRepositoryOperationStatus.Fetching,
        },
      ],
    })

    assert.ok(
      screen.getByRole('listitem', {
        hidden: true,
        name: 'repo-fetching: Fetching',
      })
    )
  })

  it('renders Pulling status row', () => {
    renderDialog({
      id: 1,
      kind: 'pull',
      isRunning: true,
      isCancelling: false,
      items: [
        {
          repository: makeRepo(3, 'repo-pulling'),
          status: BulkRepositoryOperationStatus.Pulling,
        },
      ],
    })

    assert.ok(
      screen.getByRole('listitem', {
        hidden: true,
        name: 'repo-pulling: Pulling',
      })
    )
  })

  it('renders Completed status row', () => {
    renderDialog({
      id: 1,
      kind: 'fetch',
      isRunning: false,
      isCancelling: false,
      items: [
        {
          repository: makeRepo(4, 'repo-completed'),
          status: BulkRepositoryOperationStatus.Completed,
        },
      ],
    })

    assert.ok(
      screen.getByRole('listitem', {
        hidden: true,
        name: 'repo-completed: Completed',
      })
    )
  })

  it('renders Failed status row', () => {
    renderDialog({
      id: 1,
      kind: 'fetch',
      isRunning: false,
      isCancelling: false,
      items: [
        {
          repository: makeRepo(5, 'repo-failed'),
          status: BulkRepositoryOperationStatus.Failed,
          errorMessage: 'Network timeout',
        },
      ],
    })

    assert.ok(
      screen.getByRole('listitem', {
        hidden: true,
        name: 'repo-failed: Failed',
      })
    )
  })

  it('renders Conflict status row', () => {
    renderDialog({
      id: 1,
      kind: 'pull',
      isRunning: false,
      isCancelling: false,
      items: [
        {
          repository: makeRepo(6, 'repo-conflict'),
          status: BulkRepositoryOperationStatus.Conflict,
          errorMessage: 'Merge conflict in README.md',
        },
      ],
    })

    assert.ok(
      screen.getByRole('listitem', {
        hidden: true,
        name: 'repo-conflict: Conflict',
      })
    )
  })

  it('renders Needs manual attention status row', () => {
    renderDialog({
      id: 1,
      kind: 'pull',
      isRunning: false,
      isCancelling: false,
      items: [
        {
          repository: makeRepo(7, 'repo-skipped'),
          status: BulkRepositoryOperationStatus.NeedsManualAttention,
          errorMessage: 'Repository has no upstream branch',
        },
      ],
    })

    assert.ok(
      screen.getByRole('listitem', {
        hidden: true,
        name: 'repo-skipped: Needs manual attention',
      })
    )
  })

  it('renders Cancelled status row', () => {
    renderDialog({
      id: 1,
      kind: 'fetch',
      isRunning: false,
      isCancelling: false,
      items: [
        {
          repository: makeRepo(8, 'repo-cancelled'),
          status: BulkRepositoryOperationStatus.Cancelled,
        },
      ],
    })

    assert.ok(
      screen.getByRole('listitem', {
        hidden: true,
        name: 'repo-cancelled: Cancelled',
      })
    )
  })

  it('renders spinner only on Fetching and Pulling rows', () => {
    renderDialog({
      id: 1,
      kind: 'pull',
      isRunning: true,
      isCancelling: false,
      items: [
        {
          repository: makeRepo(1, 'repo-waiting'),
          status: BulkRepositoryOperationStatus.Waiting,
        },
        {
          repository: makeRepo(2, 'repo-fetching'),
          status: BulkRepositoryOperationStatus.Fetching,
        },
        {
          repository: makeRepo(3, 'repo-pulling'),
          status: BulkRepositoryOperationStatus.Pulling,
        },
        {
          repository: makeRepo(4, 'repo-completed'),
          status: BulkRepositoryOperationStatus.Completed,
        },
        {
          repository: makeRepo(5, 'repo-failed'),
          status: BulkRepositoryOperationStatus.Failed,
        },
        {
          repository: makeRepo(6, 'repo-conflict'),
          status: BulkRepositoryOperationStatus.Conflict,
        },
        {
          repository: makeRepo(7, 'repo-skipped'),
          status: BulkRepositoryOperationStatus.NeedsManualAttention,
        },
        {
          repository: makeRepo(8, 'repo-cancelled'),
          status: BulkRepositoryOperationStatus.Cancelled,
        },
      ],
    })

    const waitingRow = screen.getByRole('listitem', {
      hidden: true,
      name: 'repo-waiting: Waiting',
    })
    const fetchingRow = screen.getByRole('listitem', {
      hidden: true,
      name: 'repo-fetching: Fetching',
    })
    const pullingRow = screen.getByRole('listitem', {
      hidden: true,
      name: 'repo-pulling: Pulling',
    })
    const completedRow = screen.getByRole('listitem', {
      hidden: true,
      name: 'repo-completed: Completed',
    })
    const failedRow = screen.getByRole('listitem', {
      hidden: true,
      name: 'repo-failed: Failed',
    })
    const conflictRow = screen.getByRole('listitem', {
      hidden: true,
      name: 'repo-conflict: Conflict',
    })
    const skippedRow = screen.getByRole('listitem', {
      hidden: true,
      name: 'repo-skipped: Needs manual attention',
    })
    const cancelledRow = screen.getByRole('listitem', {
      hidden: true,
      name: 'repo-cancelled: Cancelled',
    })

    assert.equal(waitingRow.querySelector('svg.spin'), null)
    assert.ok(fetchingRow.querySelector('svg.spin'))
    assert.ok(pullingRow.querySelector('svg.spin'))
    assert.equal(completedRow.querySelector('svg.spin'), null)
    assert.equal(failedRow.querySelector('svg.spin'), null)
    assert.equal(conflictRow.querySelector('svg.spin'), null)
    assert.equal(skippedRow.querySelector('svg.spin'), null)
    assert.equal(cancelledRow.querySelector('svg.spin'), null)
  })

  it('displays error and reason text for failed, conflict, and skipped rows', () => {
    renderDialog({
      id: 1,
      kind: 'pull',
      isRunning: false,
      isCancelling: false,
      items: [
        {
          repository: makeRepo(1, 'repo-failed'),
          status: BulkRepositoryOperationStatus.Failed,
          errorMessage: 'Network timeout',
        },
        {
          repository: makeRepo(2, 'repo-conflict'),
          status: BulkRepositoryOperationStatus.Conflict,
          errorMessage: 'Merge conflict in README.md',
        },
        {
          repository: makeRepo(3, 'repo-skipped'),
          status: BulkRepositoryOperationStatus.NeedsManualAttention,
          errorMessage: 'Repository has no upstream branch',
        },
      ],
    })

    assert.ok(screen.getByText('Network timeout'))
    assert.ok(screen.getByText('Merge conflict in README.md'))
    assert.ok(screen.getByText('Repository has no upstream branch'))
  })

  it('renders summary counts for all terminal statuses', () => {
    renderDialog({
      id: 1,
      kind: 'pull',
      isRunning: false,
      isCancelling: false,
      items: [
        {
          repository: makeRepo(1, 'r1'),
          status: BulkRepositoryOperationStatus.Completed,
        },
        {
          repository: makeRepo(2, 'r2'),
          status: BulkRepositoryOperationStatus.Completed,
        },
        {
          repository: makeRepo(3, 'r3'),
          status: BulkRepositoryOperationStatus.Failed,
        },
        {
          repository: makeRepo(4, 'r4'),
          status: BulkRepositoryOperationStatus.Conflict,
        },
        {
          repository: makeRepo(5, 'r5'),
          status: BulkRepositoryOperationStatus.NeedsManualAttention,
        },
        {
          repository: makeRepo(6, 'r6'),
          status: BulkRepositoryOperationStatus.Cancelled,
        },
      ],
    })

    const summary = screen.getByLabelText('Operation summary')
    assert.ok(within(summary).getByText('Succeeded: 2'))
    assert.ok(within(summary).getByText('Failed: 1'))
    assert.ok(within(summary).getByText('Conflicts: 1'))
    assert.ok(within(summary).getByText('Skipped: 1'))
    assert.ok(within(summary).getByText('Cancelled: 1'))
  })

  it('calls onCancelPending when Cancel Pending is clicked while running and disables button while cancelling', () => {
    const onCancelPending = mock.fn()
    const onDismissed = mock.fn()

    const state: IBulkOperationState = {
      id: 1,
      kind: 'fetch',
      isRunning: true,
      isCancelling: false,
      items: [
        {
          repository: makeRepo(1, 'alpha'),
          status: BulkRepositoryOperationStatus.Fetching,
        },
        {
          repository: makeRepo(2, 'beta'),
          status: BulkRepositoryOperationStatus.Waiting,
        },
      ],
    }

    const view = renderDialog(state, onCancelPending, onDismissed)

    const cancelButton = screen.getByRole('button', {
      hidden: true,
      name: 'Cancel Pending',
    })
    fireEvent.click(cancelButton)
    assert.equal(onCancelPending.mock.callCount(), 1)
    assert.equal(onDismissed.mock.callCount(), 0)

    view.rerender(
      <BulkOperationDialog
        bulkOperationState={{ ...state, isCancelling: true }}
        onCancelPending={onCancelPending}
        onDismissed={onDismissed}
      />
    )

    const cancellingButton = screen.getByRole('button', {
      hidden: true,
      name: 'Cancelling…',
    })
    assert.equal(cancellingButton.getAttribute('aria-disabled'), 'true')
  })

  it('calls onDismissed when Close is clicked while running and shows safe-cancel explanation', () => {
    const onDismissed = mock.fn()
    renderDialog(
      {
        id: 1,
        kind: 'fetch',
        isRunning: true,
        isCancelling: false,
        items: [
          {
            repository: makeRepo(1, 'alpha'),
            status: BulkRepositoryOperationStatus.Fetching,
          },
        ],
      },
      () => {},
      onDismissed
    )

    assert.ok(screen.getByText(/only cancels waiting repositories/i))

    const closeButtons = screen.getAllByRole('button', {
      hidden: true,
      name: 'Close',
    })
    fireEvent.click(closeButtons[1])
    assert.equal(onDismissed.mock.callCount(), 1)
  })

  it('shows Done button after finish, hides Cancel Pending, and calls onDismissed on Done', () => {
    const onDismissed = mock.fn()
    renderDialog(
      {
        id: 1,
        kind: 'fetch',
        isRunning: false,
        isCancelling: false,
        items: [
          {
            repository: makeRepo(1, 'alpha'),
            status: BulkRepositoryOperationStatus.Completed,
          },
        ],
      },
      () => {},
      onDismissed
    )

    assert.ok(
      screen.getByRole('heading', {
        hidden: true,
        name: 'Bulk Fetch Results',
      })
    )
    assert.equal(
      screen.queryByRole('button', { hidden: true, name: /cancel/i }),
      null
    )

    const doneButton = screen.getByRole('button', {
      hidden: true,
      name: 'Done',
    })
    fireEvent.click(doneButton)
    assert.equal(onDismissed.mock.callCount(), 1)
  })

  it('announces progress, cancelling, and completion in the aria-live region', () => {
    const repo1 = makeRepo(1, 'alpha')
    const repo2 = makeRepo(2, 'beta')
    const view = renderDialog({
      id: 1,
      kind: 'fetch',
      isRunning: true,
      isCancelling: false,
      items: [
        { repository: repo1, status: BulkRepositoryOperationStatus.Completed },
        { repository: repo2, status: BulkRepositoryOperationStatus.Fetching },
      ],
    })

    const liveRegion = view.container.querySelector('[aria-live="polite"]')
    assert.ok(
      liveRegion?.textContent?.includes(
        'Bulk fetch in progress: 1 of 2 finished.'
      )
    )

    view.rerender(
      <BulkOperationDialog
        bulkOperationState={{
          id: 1,
          kind: 'fetch',
          isRunning: true,
          isCancelling: true,
          items: [
            {
              repository: repo1,
              status: BulkRepositoryOperationStatus.Completed,
            },
            {
              repository: repo2,
              status: BulkRepositoryOperationStatus.Fetching,
            },
          ],
        }}
        onCancelPending={() => {}}
        onDismissed={() => {}}
      />
    )
    assert.ok(
      liveRegion?.textContent?.includes(
        'Bulk fetch cancelling pending repositories. 1 of 2 finished.'
      )
    )

    view.rerender(
      <BulkOperationDialog
        bulkOperationState={{
          id: 1,
          kind: 'fetch',
          isRunning: false,
          isCancelling: true,
          items: [
            {
              repository: repo1,
              status: BulkRepositoryOperationStatus.Completed,
            },
            {
              repository: repo2,
              status: BulkRepositoryOperationStatus.Cancelled,
            },
          ],
        }}
        onCancelPending={() => {}}
        onDismissed={() => {}}
      />
    )
    assert.ok(
      liveRegion?.textContent?.includes(
        'Bulk fetch finished. 1 succeeded, 0 failed, 0 conflicts, 0 skipped, 1 cancelled.'
      )
    )
  })

  it('updates rows and summary when bulkOperationState rerenders', () => {
    const repo1 = makeRepo(1, 'alpha')
    const repo2 = makeRepo(2, 'beta')

    const view = renderDialog({
      id: 1,
      kind: 'fetch',
      isRunning: true,
      isCancelling: false,
      items: [
        { repository: repo1, status: BulkRepositoryOperationStatus.Fetching },
        { repository: repo2, status: BulkRepositoryOperationStatus.Waiting },
      ],
    })

    assert.ok(
      screen.getByRole('listitem', {
        hidden: true,
        name: 'alpha: Fetching',
      })
    )
    assert.ok(
      screen.getByRole('listitem', {
        hidden: true,
        name: 'beta: Waiting',
      })
    )

    view.rerender(
      <BulkOperationDialog
        bulkOperationState={{
          id: 1,
          kind: 'fetch',
          isRunning: false,
          isCancelling: false,
          items: [
            {
              repository: repo1,
              status: BulkRepositoryOperationStatus.Completed,
            },
            {
              repository: repo2,
              status: BulkRepositoryOperationStatus.Failed,
              errorMessage: 'Remote error',
            },
          ],
        }}
        onCancelPending={() => {}}
        onDismissed={() => {}}
      />
    )

    assert.ok(
      screen.getByRole('listitem', {
        hidden: true,
        name: 'alpha: Completed',
      })
    )
    assert.ok(
      screen.getByRole('listitem', {
        hidden: true,
        name: 'beta: Failed',
      })
    )
    assert.ok(screen.getByText('Remote error'))

    const summary = screen.getByLabelText('Operation summary')
    assert.ok(within(summary).getByText('Succeeded: 1'))
    assert.ok(within(summary).getByText('Failed: 1'))
  })

  it('renders an explicit notice banner when state.notice is set', () => {
    renderDialog({
      id: 1,
      kind: 'fetch',
      isRunning: true,
      isCancelling: false,
      notice:
        'A bulk operation is already in progress. The new selection was not queued.',
      items: [
        {
          repository: makeRepo(1, 'alpha'),
          status: BulkRepositoryOperationStatus.Fetching,
        },
      ],
    })

    const notice = screen.getByRole('status', { hidden: true })
    assert.match(
      notice.textContent ?? '',
      /A bulk operation is already in progress/i
    )
  })

  it('renders Open repository and Retry buttons for actionable failures and invokes callbacks', () => {
    const repo1 = makeRepo(1, 'alpha-diverged')
    const repo2 = makeRepo(2, 'beta-ok')
    const onOpenRepository = mock.fn()
    const onRetryItem = mock.fn()

    render(
      <BulkOperationDialog
        bulkOperationState={{
          id: 1,
          kind: 'pull',
          isRunning: false,
          isCancelling: false,
          items: [
            {
              repository: repo1,
              status: BulkRepositoryOperationStatus.NeedsManualAttention,
              errorMessage: 'Branch has diverged. Merge or rebase manually.',
            },
            {
              repository: repo2,
              status: BulkRepositoryOperationStatus.Completed,
            },
          ],
        }}
        onCancelPending={() => {}}
        onDismissed={() => {}}
        onOpenRepository={onOpenRepository}
        onRetryItem={onRetryItem}
      />
    )

    const openButtons = screen.getAllByRole('button', {
      hidden: true,
      name: 'Open repository',
    })
    assert.equal(openButtons.length, 1)
    fireEvent.click(openButtons[0])
    assert.equal(onOpenRepository.mock.callCount(), 1)
    assert.equal(
      ((onOpenRepository.mock.calls[0].arguments as any)[0] as Repository).id,
      repo1.id
    )

    const retryButtons = screen.getAllByRole('button', {
      hidden: true,
      name: 'Retry',
    })
    assert.equal(retryButtons.length, 1)
    fireEvent.click(retryButtons[0])
    assert.equal(onRetryItem.mock.callCount(), 1)
    assert.equal((onRetryItem.mock.calls[0].arguments as any)[0], repo1.id)
  })

  it('hides Cancel Pending when the only active work is a single-row retry', () => {
    renderDialog({
      id: 1,
      kind: 'pull',
      isRunning: true,
      isCancelling: false,
      retryingRepositoryIds: [1],
      items: [
        {
          repository: makeRepo(1, 'alpha'),
          status: BulkRepositoryOperationStatus.Pulling,
        },
        {
          repository: makeRepo(2, 'beta'),
          status: BulkRepositoryOperationStatus.Completed,
        },
      ],
    })

    assert.equal(
      screen.queryByRole('button', { hidden: true, name: 'Cancel Pending' }),
      null
    )
    assert.equal(screen.queryByText(/only cancels waiting repositories/i), null)
  })

  it('renders Stop while running and invokes onStop', () => {
    const onStop = mock.fn()
    render(
      <BulkOperationDialog
        bulkOperationState={{
          id: 1,
          kind: 'fetch',
          isRunning: true,
          isCancelling: false,
          items: [
            {
              repository: makeRepo(1, 'alpha'),
              status: BulkRepositoryOperationStatus.Fetching,
            },
          ],
        }}
        onCancelPending={mock.fn()}
        onStop={onStop}
        onDismissed={mock.fn()}
      />
    )

    const stopButton = screen.getByRole('button', {
      hidden: true,
      name: 'Stop',
    })
    fireEvent.click(stopButton)
    assert.equal(onStop.mock.callCount(), 1)
  })

  it('renders Stop & Start New and Keep Waiting choices when pendingStartRequest is set', () => {
    const onStopAndStartNew = mock.fn()
    const onKeepWaiting = mock.fn()

    render(
      <BulkOperationDialog
        bulkOperationState={{
          id: 1,
          kind: 'fetch',
          isRunning: true,
          isCancelling: false,
          pendingStartRequest: {
            kind: 'pull',
            repositories: [makeRepo(2, 'beta'), makeRepo(3, 'gamma')],
          },
          items: [
            {
              repository: makeRepo(1, 'alpha'),
              status: BulkRepositoryOperationStatus.Fetching,
            },
          ],
        }}
        onCancelPending={mock.fn()}
        onStopAndStartNew={onStopAndStartNew}
        onKeepWaiting={onKeepWaiting}
        onDismissed={mock.fn()}
      />
    )

    assert.ok(screen.getByText(/start pull for 2 repositories/i))
    fireEvent.click(
      screen.getByRole('button', { hidden: true, name: 'Stop & Start New' })
    )
    assert.equal(onStopAndStartNew.mock.callCount(), 1)

    fireEvent.click(
      screen.getByRole('button', { hidden: true, name: 'Keep Waiting' })
    )
    assert.equal(onKeepWaiting.mock.callCount(), 1)
  })
})
