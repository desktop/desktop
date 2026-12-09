import { Stats } from 'fs'
import { FileHandle, lstat, open, unlink } from 'fs/promises'
import { isErrnoException } from '../errno-exception'

/** Ownership registered immediately after exclusive creation, before stat. */
export interface IOwnedFileLease {
  /** Absolute filesystem lock path. */
  readonly path: string
  /** Exclusively created handle, owned until cleanup finishes. */
  readonly handle: FileHandle
  /** Device/inode identity used to avoid removing a replacement lock. */
  stat: Stats | undefined
  /** Whether the owned handle was successfully closed. */
  closed: boolean
  /** Whether this process removed/installed the path or lost ownership of it. */
  consumed: boolean
}

/** An initialized exclusive lock with a known owned inode. */
export interface IOwnedFileLock extends IOwnedFileLease {
  /** Device/inode identity established during initialization. */
  stat: Stats
}

/** Close and remove only an owned lock, retaining failed steps for retry. */
export async function releaseOwnedFileLock(
  lock: IOwnedFileLease
): Promise<void> {
  const errors: unknown[] = []
  if (!lock.consumed && lock.stat === undefined) {
    try {
      lock.stat = await lock.handle.stat()
    } catch (error) {
      throw new AggregateError(
        [error],
        `Could not establish owned file lock identity for cleanup: ${lock.path}`
      )
    }
  }
  if (!lock.closed) {
    try {
      await lock.handle.close()
      lock.closed = true
    } catch (error) {
      errors.push(error)
    }
  }
  if (!lock.consumed) {
    try {
      const current = await lstat(lock.path)
      if (
        lock.stat === undefined ||
        current.ino !== lock.stat.ino ||
        current.dev !== lock.stat.dev
      ) {
        lock.consumed = true
        throw new Error(`Owned file lock was replaced: ${lock.path}`)
      }
      await unlink(lock.path)
      lock.consumed = true
    } catch (error) {
      if (isErrnoException(error) && error.code === 'ENOENT') {
        lock.consumed = true
      }
      errors.push(error)
    }
  }
  if (errors.length > 0) {
    throw new AggregateError(
      errors,
      `Could not release owned file lock completely: ${lock.path}`
    )
  }
}

/** Options for acquiring an exclusive owned file lock. */
export interface IOwnedFileLockOptions {
  /**
   * Maximum time in milliseconds to retry transient `EEXIST` lock contention.
   * Defaults to `0` (single attempt, no retry).
   */
  readonly timeoutMs?: number
  /** Optional abort signal to cancel waiting between retries. */
  readonly signal?: AbortSignal
}

const initialRetryDelayMs = 10
const maxRetryDelayMs = 100

function createAbortError(signal: AbortSignal): unknown {
  if (signal.reason !== undefined) {
    return signal.reason
  }
  const error = new Error('The operation was aborted')
  error.name = 'AbortError'
  return error
}

function waitForRetry(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError(signal))
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(createAbortError(signal!))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, delayMs)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

async function openExclusiveLock(
  path: string,
  mode: number,
  options?: IOwnedFileLockOptions
): Promise<FileHandle> {
  const timeoutMs = Math.max(0, options?.timeoutMs ?? 0)
  const signal = options?.signal
  if (signal?.aborted) {
    throw createAbortError(signal)
  }
  const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : 0
  let delayMs = initialRetryDelayMs
  while (true) {
    try {
      return await open(path, 'wx', mode)
    } catch (error) {
      if (
        !isErrnoException(error) ||
        error.code !== 'EEXIST' ||
        timeoutMs <= 0
      ) {
        throw error
      }
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        throw error
      }
      await waitForRetry(Math.min(delayMs, remaining), signal)
      delayMs = Math.min(delayMs * 2, maxRetryDelayMs)
    }
  }
}

/** Acquire an exclusive lock, safely unwinding failures during initialization. */
export async function acquireOwnedFileLock(
  path: string,
  mode: number = 0o666,
  onOwnershipAcquired?: (lease: IOwnedFileLease) => void,
  options?: IOwnedFileLockOptions
): Promise<IOwnedFileLock> {
  const handle = await openExclusiveLock(path, mode, options)
  const lease: IOwnedFileLease = {
    path,
    handle,
    stat: undefined,
    closed: false,
    consumed: false,
  }
  try {
    onOwnershipAcquired?.(lease)
    return Object.assign(lease, { stat: await handle.stat() })
  } catch (error) {
    try {
      await releaseOwnedFileLock(lease)
    } catch (cleanup) {
      throw new AggregateError(
        [error, cleanup],
        `Could not unwind lock initialization: ${path}`
      )
    }
    throw error
  }
}
