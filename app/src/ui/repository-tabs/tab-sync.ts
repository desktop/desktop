import { FetchType } from '../../models/fetch'
import type { Repository } from '../../models/repository'
import type { IStatusResult } from '../../lib/git/status'
import type { Dispatcher } from '../dispatcher'

export type TabDispatcher = Pick<
  Dispatcher,
  'fetch' | 'pull' | 'refreshRepository'
>
export type SyncAction = 'fetch' | 'pull'

export function pullBlocker(status: IStatusResult | null): string | undefined {
  if (!status?.exists) {
    return 'Unavailable'
  }
  if (!status.currentBranch || !status.currentUpstreamBranch) {
    return 'No tracking branch'
  }
  if (
    status.mergeHeadFound ||
    status.rebaseInternalState ||
    status.isCherryPickingHeadFound ||
    status.squashMsgFound ||
    status.doConflictedFilesExist
  ) {
    return 'Git operation in progress'
  }
  if (status.workingDirectory.files.length) {
    return 'Local changes'
  }
  if (!status.branchAheadBehind) {
    return 'Upstream unavailable'
  }
  if (status.branchAheadBehind.ahead && status.branchAheadBehind.behind) {
    return 'Diverged'
  }
  return undefined
}

// Process a snapshot in tab order. Desktop owns authentication, locking and errors.
export async function syncTabs(
  repositories: ReadonlyArray<Repository>,
  action: SyncAction,
  dispatcher: TabDispatcher,
  readStatus: (repo: Repository) => Promise<IStatusResult | null>,
  hasRemote: (repo: Repository) => Promise<boolean>,
  progress: (index: number) => void
) {
  const results = new Array<{
    readonly path: string
    readonly message: string
  }>()
  for (const [index, repo] of repositories.entries()) {
    progress(index + 1)
    const record = (message: string) =>
      results.push({ path: repo.path, message })
    try {
      if (repo.missing || !(await hasRemote(repo))) {
        record(repo.missing ? 'Unavailable' : 'No remote')
        continue
      }
      // Restored tabs may never have been selected in this session.
      await dispatcher.refreshRepository(repo)
      if (action === 'fetch') {
        await dispatcher.fetch(repo, FetchType.UserInitiatedTask)
        record('Fetch requested')
        continue
      }
      const before = await readStatus(repo)
      const reason = pullBlocker(before)
      if (reason || !before) {
        record(reason ?? 'Unavailable')
        continue
      }
      await dispatcher.fetch(repo, FetchType.UserInitiatedTask)
      const current = await readStatus(repo)
      const blocker = pullBlocker(current)
      if (
        blocker ||
        !current ||
        before.currentBranch !== current.currentBranch ||
        before.currentUpstreamBranch !== current.currentUpstreamBranch
      ) {
        record(blocker ?? 'Branch changed')
        continue
      }
      if (!current.branchAheadBehind?.behind) {
        record('No incoming commits found')
        continue
      }
      await dispatcher.pull(repo)
      const after = await readStatus(repo)
      record(
        after &&
          after.currentBranch === current.currentBranch &&
          after.branchAheadBehind?.behind === 0 &&
          after.currentTip !== current.currentTip
          ? 'Updated'
          : 'Check repository'
      )
    } catch {
      record('Failed — check repository')
    }
  }
  return results
}
