import { ChildProcess, execFile, spawn } from 'child_process'
import * as fs from 'fs/promises'
import { promisify } from 'util'
import pLimit from 'p-limit'
import { GitError as DugiteError } from 'dugite'
import {
  BulkOperationKind,
  BulkRepositoryOperationReasonCode,
  BulkRepositoryOperationStatus,
  IBulkOperationState,
  IBulkRepositoryOperationItem,
} from '../../../models/bulk-operation'
import { Repository } from '../../../models/repository'
import { ErrorWithMetadata } from '../../error-with-metadata'
import { AssistedCommitError } from '../../git/assisted-commit/error'
import { GitError, isAuthFailureError } from '../../git/core'
import { coerceToString } from '../../git/coerce-to-string'
import { isErrnoException } from '../../errno-exception'

/**
 * Default number of repositories processed simultaneously during bulk
 * Fetch or Pull operations.
 */
export const DEFAULT_BULK_CONCURRENCY = 3

/**
 * Default per-row inactivity timeout (in milliseconds) before a stalled
 * Git subprocess tree is killed and marked as timed out.
 */
export const BULK_ROW_INACTIVITY_TIMEOUT_MS = 120_000

const PROCESS_KILL_GRACE_MS = 2_000

export class BulkRowTimeoutError extends Error {
  public readonly timeoutMs: number

  public constructor(timeoutMs: number) {
    const seconds = Math.round(timeoutMs / 1000)
    super(`Timed out after ${seconds} seconds with no activity.`)
    this.name = 'BulkRowTimeoutError'
    this.timeoutMs = timeoutMs
  }
}

export class BulkRowStoppedError extends Error {
  public constructor() {
    super('Stopped by user.')
    this.name = 'BulkRowStoppedError'
  }
}

export type BulkOperationTerminalStatus =
  | BulkRepositoryOperationStatus.Completed
  | BulkRepositoryOperationStatus.Failed
  | BulkRepositoryOperationStatus.Conflict
  | BulkRepositoryOperationStatus.NeedsManualAttention

export interface IBulkOperationOutcome {
  readonly status: BulkOperationTerminalStatus
  readonly errorMessage?: string
  readonly reasonCode?: BulkRepositoryOperationReasonCode
}

/**
 * Error thrown by pre-flight or non-interactive guards when a repository
 * cannot be processed automatically and requires manual user attention.
 */
export class BulkRepositoryAttentionError extends Error {
  public readonly reasonCode?: BulkRepositoryOperationReasonCode

  public constructor(
    message: string,
    reasonCode?: BulkRepositoryOperationReasonCode
  ) {
    super(message)
    this.name = 'BulkRepositoryAttentionError'
    this.reasonCode = reasonCode
  }
}

function unwrapError(error: unknown): unknown {
  if (error instanceof ErrorWithMetadata) {
    return error.underlyingError
  }
  return error
}

function getConciseGitErrorMessage(gitError: GitError): string {
  const description = gitError.result.gitErrorDescription?.trim()
  if (description) {
    return description
  }

  const stderr = coerceToString(gitError.result.stderr).trim()
  if (stderr.length > 0) {
    const lines = stderr
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => line.length > 0)

    // Bulk fetch enables --progress, so stderr often starts with
    // "remote: Enumerating objects...". Prefer actionable fatal/error lines.
    const actionableLine = [...lines]
      .reverse()
      .find(line => /^(fatal|error):/i.test(line))
    if (actionableLine !== undefined) {
      return actionableLine
    }

    const lastLine = lines.at(-1)
    if (lastLine !== undefined) {
      return lastLine
    }
  }
  return gitError.message
}

/**
 * Classify an error thrown during a bulk Fetch/Pull operation into a
 * non-interactive terminal status and user-facing reason.
 */
export function classifyBulkOperationError(
  error: unknown,
  phase?: 'fetch' | 'pull'
): IBulkOperationOutcome {
  const underlying = unwrapError(error)

  if (underlying instanceof BulkRowTimeoutError) {
    return {
      status: BulkRepositoryOperationStatus.Failed,
      reasonCode: BulkRepositoryOperationReasonCode.FetchTimeout,
      errorMessage: underlying.message,
    }
  }

  if (underlying instanceof BulkRepositoryAttentionError) {
    return {
      status: BulkRepositoryOperationStatus.NeedsManualAttention,
      errorMessage: underlying.message,
      reasonCode: underlying.reasonCode,
    }
  }

  if (underlying instanceof AssistedCommitError && underlying.code === 'busy') {
    return {
      status: BulkRepositoryOperationStatus.NeedsManualAttention,
      reasonCode: BulkRepositoryOperationReasonCode.Busy,
      errorMessage: underlying.message,
    }
  }

  if (underlying instanceof GitError) {
    const dugiteError = underlying.result.gitError

    if (
      dugiteError === DugiteError.MergeConflicts ||
      dugiteError === DugiteError.RebaseConflicts
    ) {
      return {
        status: BulkRepositoryOperationStatus.Conflict,
        reasonCode: BulkRepositoryOperationReasonCode.Conflict,
        errorMessage:
          dugiteError === DugiteError.RebaseConflicts
            ? 'Rebase conflicts occurred. Open the repository to resolve them.'
            : 'Merge conflicts occurred. Open the repository to resolve them.',
      }
    }

    if (
      dugiteError === DugiteError.LocalChangesOverwritten ||
      dugiteError === DugiteError.MergeWithLocalChanges ||
      dugiteError === DugiteError.RebaseWithLocalChanges
    ) {
      return {
        status: BulkRepositoryOperationStatus.NeedsManualAttention,
        reasonCode: BulkRepositoryOperationReasonCode.LocalChangesBlock,
        errorMessage:
          'Uncommitted changes conflict with incoming updates. Commit or stash them, then pull again.',
      }
    }

    if (dugiteError !== null && isAuthFailureError(dugiteError)) {
      return {
        status: BulkRepositoryOperationStatus.NeedsManualAttention,
        reasonCode: BulkRepositoryOperationReasonCode.AuthRequired,
        errorMessage:
          'Authentication failed. Open the repository to sign in or update credentials.',
      }
    }

    if (dugiteError === DugiteError.NotAGitRepository) {
      return {
        status: BulkRepositoryOperationStatus.NeedsManualAttention,
        reasonCode: BulkRepositoryOperationReasonCode.MissingFolder,
        errorMessage:
          'The repository folder is missing or not a valid Git repository.',
      }
    }

    const stderrLower = coerceToString(underlying.result.stderr).toLowerCase()
    if (
      stderrLower.includes('unmerged files') ||
      stderrLower.includes('have not concluded your merge') ||
      stderrLower.includes('have not concluded your cherry-pick')
    ) {
      return {
        status: BulkRepositoryOperationStatus.Conflict,
        reasonCode: BulkRepositoryOperationReasonCode.Conflict,
        errorMessage:
          'Unresolved conflicts or an unfinished merge/cherry-pick exist. Open the repository to resolve them.',
      }
    }

    if (
      stderrLower.includes('not possible to fast-forward') ||
      stderrLower.includes('divergent branches') ||
      stderrLower.includes('need to specify how to reconcile')
    ) {
      return {
        status: BulkRepositoryOperationStatus.NeedsManualAttention,
        reasonCode: BulkRepositoryOperationReasonCode.Diverged,
        errorMessage: 'Branch has diverged. Merge or rebase manually.',
      }
    }

    if (
      stderrLower.includes('no tracking information') ||
      stderrLower.includes('no such ref was fetched')
    ) {
      return {
        status: BulkRepositoryOperationStatus.NeedsManualAttention,
        reasonCode: BulkRepositoryOperationReasonCode.NoUpstream,
        errorMessage: 'The current branch has no upstream tracking branch.',
      }
    }

    return {
      status: BulkRepositoryOperationStatus.Failed,
      reasonCode:
        phase === 'fetch'
          ? BulkRepositoryOperationReasonCode.FetchFailed
          : undefined,
      errorMessage: getConciseGitErrorMessage(underlying),
    }
  }

  if (isErrnoException(underlying) && underlying.code === 'ENOENT') {
    return {
      status: BulkRepositoryOperationStatus.NeedsManualAttention,
      reasonCode: BulkRepositoryOperationReasonCode.MissingFolder,
      errorMessage: 'The repository folder could not be found on disk.',
    }
  }

  if (underlying instanceof Error) {
    const errorMessage =
      underlying.message.trim().length > 0
        ? underlying.message
        : `${underlying.name}: ${String(underlying)}`
    return {
      status: BulkRepositoryOperationStatus.Failed,
      reasonCode:
        phase === 'fetch'
          ? BulkRepositoryOperationReasonCode.FetchFailed
          : undefined,
      errorMessage,
    }
  }

  const fallbackMessage =
    typeof underlying === 'string' && underlying.trim().length > 0
      ? underlying
      : underlying != null
      ? String(underlying)
      : 'An unknown error occurred.'

  return {
    status: BulkRepositoryOperationStatus.Failed,
    reasonCode:
      phase === 'fetch'
        ? BulkRepositoryOperationReasonCode.FetchFailed
        : undefined,
    errorMessage: fallbackMessage,
  }
}

let nextOperationId = 1

export interface IBulkRepositoryWorkerContext {
  readonly signal: AbortSignal
  readonly registerChildProcess: (process: ChildProcess) => void
  readonly reportActivity: () => void
}

export type BulkRepositoryWorker = (
  repository: Repository,
  updateStatus: (status: BulkRepositoryOperationStatus) => void,
  context: IBulkRepositoryWorkerContext
) => Promise<IBulkOperationOutcome>

const execFileAsync = promisify(execFile)

async function getDirectChildPidsPosix(pid: number): Promise<number[]> {
  const children: number[] = []
  try {
    const taskDir = `/proc/${pid}/task`
    const tids = await fs.readdir(taskDir)
    for (const tid of tids) {
      try {
        const content = await fs.readFile(`${taskDir}/${tid}/children`, 'utf8')
        for (const token of content.trim().split(/\s+/)) {
          const parsed = Number.parseInt(token, 10)
          if (Number.isInteger(parsed) && parsed > 0) {
            children.push(parsed)
          }
        }
      } catch {
        // Task exited or /proc entry unavailable
      }
    }
    return children
  } catch {
    // Non-Linux POSIX (e.g. macOS): fall back to pgrep
    try {
      const { stdout } = await execFileAsync('pgrep', ['-P', String(pid)], {
        encoding: 'utf8',
      })
      for (const line of stdout.trim().split(/\r?\n/)) {
        const parsed = Number.parseInt(line.trim(), 10)
        if (Number.isInteger(parsed) && parsed > 0) {
          children.push(parsed)
        }
      }
    } catch {
      // No children or pgrep exited 1
    }
    return children
  }
}

async function getDescendantPidsPosix(rootPid: number): Promise<number[]> {
  const visited = new Set<number>()
  const result: number[] = []

  const visit = async (pid: number): Promise<void> => {
    for (const childPid of await getDirectChildPidsPosix(pid)) {
      if (!visited.has(childPid)) {
        visited.add(childPid)
        await visit(childPid)
        result.push(childPid)
      }
    }
  }

  await visit(rootPid)
  return result
}

function sendSignalSafely(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal)
  } catch {
    // Process already exited (ESRCH)
  }
}

async function getProcessIdentityPosix(pid: number): Promise<string | null> {
  try {
    const stat = await fs.readFile(`/proc/${pid}/stat`, 'utf8')
    const rparen = stat.lastIndexOf(')')
    if (rparen !== -1) {
      const fields = stat
        .slice(rparen + 2)
        .trim()
        .split(/\s+/)
      // Field 22 (1-based) in /proc/<pid>/stat is starttime; after ') ' it is index 19.
      return fields[19] ?? null
    }
  } catch {
    // Fall back to ps on non-Linux POSIX (e.g. macOS)
  }

  try {
    const { stdout } = await execFileAsync(
      'ps',
      ['-o', 'lstart=', '-p', String(pid)],
      { encoding: 'utf8' }
    )
    const trimmed = stdout.trim()
    return trimmed.length > 0 ? trimmed : null
  } catch {
    return null
  }
}

export interface IKillProcessTreePosixDeps {
  readonly getDescendantPids?: (
    rootPid: number
  ) => Promise<ReadonlyArray<number>>
  readonly getProcessIdentity?: (pid: number) => Promise<string | null>
  readonly sendSignal?: (pid: number, signal: NodeJS.Signals) => void
  readonly graceMs?: number
}

/**
 * Terminate a spawned child process and all of its descendants (e.g.
 * `git` -> `git-remote-http` -> `git-credential-desktop`).
 */
export async function killProcessTree(
  pid: number | undefined,
  deps?: IKillProcessTreePosixDeps
): Promise<void> {
  if (pid === undefined || pid <= 0) {
    return
  }

  if (process.platform === 'win32') {
    await new Promise<void>(resolve => {
      try {
        const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        })
        killer.once('error', () => {
          resolve()
        })
        killer.once('close', () => {
          resolve()
        })
        killer.unref()
      } catch {
        // Ignore if taskkill cannot spawn
        resolve()
      }
    })
    return
  }

  const getDescendantPids = deps?.getDescendantPids ?? getDescendantPidsPosix
  const getProcessIdentity = deps?.getProcessIdentity ?? getProcessIdentityPosix
  const sendSignal = deps?.sendSignal ?? sendSignalSafely
  const graceMs = deps?.graceMs ?? PROCESS_KILL_GRACE_MS

  const descendants = await getDescendantPids(pid)
  const targets = [...descendants, pid]
  const capturedIdentities = new Map<number, string | null>()
  await Promise.all(
    targets.map(async targetPid => {
      capturedIdentities.set(targetPid, await getProcessIdentity(targetPid))
    })
  )

  const validTargets = new Set<number>()
  for (const [targetPid, expectedIdentity] of capturedIdentities) {
    if (expectedIdentity !== null) {
      const currentIdentity = await getProcessIdentity(targetPid)
      if (currentIdentity !== expectedIdentity) {
        capturedIdentities.delete(targetPid)
        continue
      }
    }
    validTargets.add(targetPid)
  }

  if (validTargets.size === 0) {
    return
  }

  for (const targetPid of validTargets) {
    sendSignal(targetPid, 'SIGTERM')
  }

  await new Promise<void>(resolve => {
    setTimeout(async () => {
      try {
        const rootExpectedIdentity = capturedIdentities.get(pid) ?? null
        let rootMatchesExpected = false
        if (rootExpectedIdentity !== null) {
          const currentRootIdentity = await getProcessIdentity(pid)
          rootMatchesExpected = currentRootIdentity === rootExpectedIdentity
        }

        const liveDescendants = rootMatchesExpected
          ? await getDescendantPids(pid)
          : []
        const liveSet = new Set<number>(
          rootMatchesExpected ? [...liveDescendants, pid] : liveDescendants
        )
        if (rootMatchesExpected) {
          for (const livePid of liveDescendants) {
            if (!capturedIdentities.has(livePid)) {
              capturedIdentities.set(livePid, await getProcessIdentity(livePid))
            }
          }
        }

        for (const [targetPid, expectedIdentity] of capturedIdentities) {
          if (expectedIdentity !== null) {
            const currentIdentity = await getProcessIdentity(targetPid)
            if (currentIdentity === expectedIdentity) {
              sendSignal(targetPid, 'SIGKILL')
            }
          } else if (liveSet.has(targetPid)) {
            sendSignal(targetPid, 'SIGKILL')
          }
        }
      } finally {
        resolve()
      }
    }, graceMs)
  })
}

/**
 * Execute a bulk row operation with an inactivity timeout and external abort
 * support. Kills any registered child process trees on abort or timeout.
 */
export async function executeBulkRowWithGuard<T>(options: {
  readonly timeoutMs: number
  readonly externalSignal?: AbortSignal
  readonly run: (context: IBulkRepositoryWorkerContext) => Promise<T>
}): Promise<T> {
  const { timeoutMs, externalSignal, run } = options
  const controller = new AbortController()
  const children = new Set<ChildProcess>()
  const teardownPromises = new Set<Promise<void>>()
  let inactivityTimer: ReturnType<typeof setTimeout> | undefined

  const trackTeardown = (pid: number | undefined) => {
    const teardown = killProcessTree(pid)
    teardownPromises.add(teardown)
    void teardown.finally(() => {
      teardownPromises.delete(teardown)
    })
  }

  const clearInactivityTimer = () => {
    if (inactivityTimer !== undefined) {
      clearTimeout(inactivityTimer)
      inactivityTimer = undefined
    }
  }

  const resetInactivityTimer = () => {
    if (controller.signal.aborted || timeoutMs <= 0) {
      return
    }
    clearInactivityTimer()
    inactivityTimer = setTimeout(() => {
      controller.abort(new BulkRowTimeoutError(timeoutMs))
    }, timeoutMs)
    if (
      typeof inactivityTimer === 'object' &&
      inactivityTimer !== null &&
      'unref' in inactivityTimer
    ) {
      inactivityTimer.unref()
    }
  }

  const onAbort = () => {
    clearInactivityTimer()
    for (const child of children) {
      trackTeardown(child.pid)
    }
  }

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason ?? new BulkRowStoppedError())
  }

  if (externalSignal?.aborted) {
    throw externalSignal.reason ?? new BulkRowStoppedError()
  }

  controller.signal.addEventListener('abort', onAbort, { once: true })
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true })

  const registerChildProcess = (child: ChildProcess) => {
    if (controller.signal.aborted) {
      trackTeardown(child.pid)
      return
    }
    children.add(child)
    child.stdout?.on('data', resetInactivityTimer)
    child.stderr?.on('data', resetInactivityTimer)
    child.once('close', () => {
      children.delete(child)
    })
  }

  resetInactivityTimer()

  const abortPromise = new Promise<never>((_, reject) => {
    const rejectWithReason = () => {
      reject(controller.signal.reason ?? new BulkRowStoppedError())
    }
    if (controller.signal.aborted) {
      rejectWithReason()
    } else {
      controller.signal.addEventListener('abort', rejectWithReason, {
        once: true,
      })
    }
  })

  const runPromise = run({
    signal: controller.signal,
    registerChildProcess,
    reportActivity: resetInactivityTimer,
  })
  // Prevent unhandled rejection if abortPromise wins the race first.
  runPromise.catch(() => {})

  try {
    return await Promise.race([runPromise, abortPromise])
  } finally {
    clearInactivityTimer()
    controller.signal.removeEventListener('abort', onAbort)
    externalSignal?.removeEventListener('abort', onExternalAbort)
    if (teardownPromises.size > 0) {
      await Promise.allSettled([...teardownPromises])
    }
  }
}

/**
 * Coordinates a bulk Fetch or Pull across multiple repositories with bounded
 * concurrency, independent per-repository error isolation, and safe
 * cancellation of pending items (without killing in-flight Git processes).
 */
export class BulkRepositoryOperationRunner {
  private readonly operationId: number
  private readonly kind: BulkOperationKind
  private readonly items: IBulkRepositoryOperationItem[]
  private readonly worker: BulkRepositoryWorker
  private readonly onStateChange: (state: IBulkOperationState) => void
  private readonly concurrency: number
  private readonly timeoutMs: number
  private readonly stopController = new AbortController()
  private readonly inFlightCleanupPromises = new Set<Promise<void>>()
  private cancelled = false
  private stopped = false
  private running = false

  public constructor(
    kind: BulkOperationKind,
    repositories: ReadonlyArray<Repository>,
    worker: BulkRepositoryWorker,
    onStateChange: (state: IBulkOperationState) => void,
    concurrency: number = DEFAULT_BULK_CONCURRENCY,
    timeoutMs: number = BULK_ROW_INACTIVITY_TIMEOUT_MS
  ) {
    this.operationId = nextOperationId++
    this.kind = kind
    this.worker = worker
    this.onStateChange = onStateChange
    this.concurrency = Math.max(1, concurrency)
    this.timeoutMs = timeoutMs

    // Deduplicate by repository id while preserving order.
    const seenIds = new Set<number>()
    this.items = []
    for (const repository of repositories) {
      if (!seenIds.has(repository.id)) {
        seenIds.add(repository.id)
        this.items.push({
          repository,
          status: BulkRepositoryOperationStatus.Waiting,
        })
      }
    }
  }

  public getState(): IBulkOperationState {
    return {
      id: this.operationId,
      kind: this.kind,
      items: this.items.slice(),
      isRunning: this.running,
      isCancelling: this.cancelled && !this.stopped && this.running,
    }
  }

  /**
   * Cancel any repositories that are still waiting in the queue.
   * Repositories already in-flight are allowed to finish safely.
   */
  public cancelPending(): void {
    if (!this.running || this.cancelled) {
      return
    }

    this.cancelled = true

    for (let i = 0; i < this.items.length; i++) {
      if (this.items[i].status === BulkRepositoryOperationStatus.Waiting) {
        this.items[i] = {
          repository: this.items[i].repository,
          status: BulkRepositoryOperationStatus.Cancelled,
          errorMessage: 'Cancelled before starting.',
        }
      }
    }

    this.emitState()
  }

  /**
   * Immediately abort all in-flight repositories (killing their Git process
   * trees), cancel any waiting items, and release the runner.
   */
  public stop(): void {
    if (this.stopped) {
      return
    }

    this.stopped = true
    this.cancelled = true
    this.running = false

    for (let i = 0; i < this.items.length; i++) {
      const status = this.items[i].status
      if (
        status === BulkRepositoryOperationStatus.Waiting ||
        status === BulkRepositoryOperationStatus.Fetching ||
        status === BulkRepositoryOperationStatus.Pulling
      ) {
        this.items[i] = {
          repository: this.items[i].repository,
          status: BulkRepositoryOperationStatus.Cancelled,
          errorMessage: 'Stopped by user.',
        }
      }
    }

    this.stopController.abort(new BulkRowStoppedError())
    this.emitState()
  }

  /**
   * Wait for all in-flight worker promises (and their repository lock
   * `finally` cleanup) to settle after `stop()` has been called.
   */
  public async waitForCleanup(): Promise<void> {
    if (this.inFlightCleanupPromises.size === 0) {
      return
    }
    await Promise.allSettled([...this.inFlightCleanupPromises])
  }

  public async start(): Promise<IBulkOperationState> {
    if (this.running || this.stopped) {
      return this.getState()
    }

    this.running = true
    this.emitState()

    const limit = pLimit(this.concurrency)

    const tasks = this.items.map((item, index) =>
      limit(async () => {
        if (this.stopped || this.cancelled) {
          if (
            this.items[index].status === BulkRepositoryOperationStatus.Waiting
          ) {
            this.updateItem(index, {
              repository: item.repository,
              status: BulkRepositoryOperationStatus.Cancelled,
              errorMessage: this.stopped
                ? 'Stopped by user.'
                : 'Cancelled before starting.',
            })
          }
          return
        }

        // Both fetch and pull start in Fetching (pull transitions to Pulling
        // after its fetch phase completes).
        this.updateItem(index, {
          repository: item.repository,
          status: BulkRepositoryOperationStatus.Fetching,
        })

        try {
          const outcome = await executeBulkRowWithGuard({
            timeoutMs: this.timeoutMs,
            externalSignal: this.stopController.signal,
            run: context => {
              const workerPromise = this.worker(
                item.repository,
                status => {
                  if (this.stopped || context.signal.aborted) {
                    return
                  }
                  context.reportActivity()
                  this.updateItem(index, {
                    repository: item.repository,
                    status,
                  })
                },
                context
              )
              const cleanup = workerPromise
                .then(
                  () => undefined,
                  () => undefined
                )
                .finally(() => {
                  this.inFlightCleanupPromises.delete(cleanup)
                })
              this.inFlightCleanupPromises.add(cleanup)
              return workerPromise
            },
          })

          if (this.stopped) {
            return
          }

          this.updateItem(index, {
            repository: item.repository,
            status: outcome.status,
            errorMessage: outcome.errorMessage,
            reasonCode: outcome.reasonCode,
          })
        } catch (error) {
          if (this.stopped || error instanceof BulkRowStoppedError) {
            this.updateItem(index, {
              repository: item.repository,
              status: BulkRepositoryOperationStatus.Cancelled,
              errorMessage: 'Stopped by user.',
            })
            return
          }

          const outcome = classifyBulkOperationError(error, this.kind)
          if (outcome.status === BulkRepositoryOperationStatus.Failed) {
            log.error(
              `Bulk ${this.kind} failed for '${item.repository.name}'`,
              error
            )
          }
          this.updateItem(index, {
            repository: item.repository,
            status: outcome.status,
            errorMessage: outcome.errorMessage,
            reasonCode: outcome.reasonCode,
          })
        }
      })
    )

    await Promise.all(tasks)

    this.running = false
    const finalState = this.getState()
    this.onStateChange(finalState)
    return finalState
  }

  private updateItem(
    index: number,
    nextItem: IBulkRepositoryOperationItem
  ): void {
    this.items[index] = nextItem
    this.emitState()
  }

  private emitState(): void {
    this.onStateChange(this.getState())
  }
}
