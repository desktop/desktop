import {
  IAssistedCommitHead,
  IAssistedCommitSnapshot,
} from '../../../models/assisted-commit'

/** Observable assisted-commit failures, never success-shaped fallbacks. */
export type AssistedCommitErrorCode =
  | 'cancelled'
  | 'selection-changed'
  | 'repository-changed'
  | 'index-changed'
  | 'invalid-plan'
  | 'unsafe-selection'
  | 'unsafe-plan'
  | 'commit-failed'
  | 'hook-aborted'
  | 'recovery-failed'
  | 'cleanup-failed'
  | 'disposed'
  | 'busy'

/** Exact recovery information for an interrupted Desktop-owned transaction. */
export interface IAssistedCommitRecovery {
  /** The original snapshot, including caller-owned selection restoration data. */
  readonly snapshot: IAssistedCommitSnapshot
  /** All verified commit objects created by this run, using full object IDs. */
  readonly createdCommits: ReadonlyArray<string>
  /** The last tip the run attempted to publish; rollback requires this exact tip. */
  readonly expectedTip: string | null
  /** HEAD observed after recovery, or null if it could not be read. */
  readonly observedHead: IAssistedCommitHead | null
  /** Whether the original history was restored without touching external commits. */
  readonly history: 'unchanged' | 'restored' | 'interfered'
  /** Whether the original real index was kept/restored, or left to an external writer. */
  readonly index: 'unchanged' | 'restored' | 'interfered'
  /** Recovery errors requiring manual attention. */
  readonly errors: ReadonlyArray<unknown>
  /** Opaque retained backup/ownership state when automatic recovery needs retry. */
  readonly retryToken?: IAssistedCommitRecoveryToken
}

/** A Desktop-owned backup and any unresolved resource-cleanup obligations. */
export interface IAssistedCommitRecoveryToken {
  /** Identity of the snapshot whose in-memory backup is retained. */
  readonly snapshotId: string
}

/**
 * An opaque capability for removing only Desktop-owned temporary snapshot files.
 *
 * This is not a transaction rollback capability and contains no filesystem path.
 */
export interface IAssistedCommitCleanupToken {
  /** Opaque identity; copying or deserializing this value does not grant cleanup. */
  readonly id: string
}

/** Bounded sub-reasons for `unsafe-selection` failures. */
export type AssistedCommitUnsafeSelectionDiagnostic =
  | 'no-commit-delta'
  | 'partial-conversion'
  | 'submodule-or-conflict'
  | 'repo-or-config'
  | 'selection-or-file'

/** Bounded diagnosis, preserving the existing transaction error code. */
export type AssistedCommitErrorDiagnostic =
  | 'commit-verification-failed'
  | 'plan-rejected'
  | 'repository-changed'
  | AssistedCommitUnsafeSelectionDiagnostic

/** A typed failure with its original cause and, when executing, recovery state. */
export class AssistedCommitError extends Error {
  /** The stable failure classification for integration callers. */
  public readonly code: AssistedCommitErrorCode
  /** The outcome of recovery, present for executor failures. */
  public readonly recovery: IAssistedCommitRecovery | undefined
  /** Retry owned temporary cleanup, including failures before capture completes. */
  public readonly cleanupToken: IAssistedCommitCleanupToken | undefined
  /** Bounded diagnosis, preserving the existing transaction error code. */
  public readonly diagnostic: AssistedCommitErrorDiagnostic | undefined

  public constructor(
    code: AssistedCommitErrorCode,
    message: string,
    options?: {
      readonly cause?: unknown
      readonly recovery?: IAssistedCommitRecovery
      readonly cleanupToken?: IAssistedCommitCleanupToken
      readonly diagnostic?: AssistedCommitErrorDiagnostic
    }
  ) {
    super(message, { cause: options?.cause })
    this.name = 'AssistedCommitError'
    this.code = code
    this.recovery = options?.recovery
    this.cleanupToken = options?.cleanupToken
    this.diagnostic = options?.diagnostic
  }
}

/** Stop at a safe boundary, without abandoning an in-flight Git operation. */
export function checkAssistedCommitCancellation(signal?: AbortSignal): void {
  if (signal?.aborted === true) {
    throw new AssistedCommitError('cancelled', 'Assisted commit cancelled')
  }
}
