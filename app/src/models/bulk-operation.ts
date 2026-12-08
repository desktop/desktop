import { Repository } from './repository'

export type BulkOperationKind = 'fetch' | 'pull'

export enum BulkRepositoryOperationStatus {
  Waiting = 'waiting',
  Fetching = 'fetching',
  Pulling = 'pulling',
  Completed = 'completed',
  Failed = 'failed',
  Conflict = 'conflict',
  NeedsManualAttention = 'needs-manual-attention',
  Cancelled = 'cancelled',
}

export enum BulkRepositoryOperationReasonCode {
  LocalChangesBlock = 'local-changes-block',
  Diverged = 'diverged',
  Conflict = 'conflict',
  AuthRequired = 'auth-required',
  NoUpstream = 'no-upstream',
  DetachedHead = 'detached-head',
  Busy = 'busy',
  MissingFolder = 'missing-folder',
  OperationInProgress = 'operation-in-progress',
  FetchFailed = 'fetch-failed',
  FetchTimeout = 'fetch-timeout',
}

export interface IBulkRepositoryOperationItem {
  readonly repository: Repository
  readonly status: BulkRepositoryOperationStatus
  readonly errorMessage?: string
  readonly reasonCode?: BulkRepositoryOperationReasonCode
}

export interface IBulkOperationSummary {
  readonly total: number
  readonly waiting: number
  readonly inProgress: number
  readonly completed: number
  readonly failed: number
  readonly conflicts: number
  readonly needsManualAttention: number
  readonly cancelled: number
}

export interface IBulkOperationPendingStartRequest {
  readonly kind: BulkOperationKind
  readonly repositories: ReadonlyArray<Repository>
}

export interface IBulkOperationState {
  readonly id: number
  readonly kind: BulkOperationKind
  readonly items: ReadonlyArray<IBulkRepositoryOperationItem>
  readonly isRunning: boolean
  readonly isCancelling: boolean
  readonly notice?: string
  readonly retryingRepositoryIds?: ReadonlyArray<number>
  readonly pendingStartRequest?: IBulkOperationPendingStartRequest
}

export function getBulkOperationSummary(
  items: ReadonlyArray<IBulkRepositoryOperationItem>
): IBulkOperationSummary {
  let waiting = 0
  let inProgress = 0
  let completed = 0
  let failed = 0
  let conflicts = 0
  let needsManualAttention = 0
  let cancelled = 0

  for (const item of items) {
    switch (item.status) {
      case BulkRepositoryOperationStatus.Waiting:
        waiting++
        break
      case BulkRepositoryOperationStatus.Fetching:
      case BulkRepositoryOperationStatus.Pulling:
        inProgress++
        break
      case BulkRepositoryOperationStatus.Completed:
        completed++
        break
      case BulkRepositoryOperationStatus.Failed:
        failed++
        break
      case BulkRepositoryOperationStatus.Conflict:
        conflicts++
        break
      case BulkRepositoryOperationStatus.NeedsManualAttention:
        needsManualAttention++
        break
      case BulkRepositoryOperationStatus.Cancelled:
        cancelled++
        break
    }
  }

  return {
    total: items.length,
    waiting,
    inProgress,
    completed,
    failed,
    conflicts,
    needsManualAttention,
    cancelled,
  }
}
