import assert from 'node:assert'
import { after, before, describe, it, mock } from 'node:test'
import { chmod, mkdir, readFile, writeFile } from 'fs/promises'
import * as Path from 'path'
import { exec } from 'dugite'
import type { AppStore } from '../../../src/lib/stores/app-store'
import type { Dispatcher } from '../../../src/ui/dispatcher'
import type { TestStatsDatabase } from '../../helpers/databases/test-stats-database'
import { BannerType } from '../../../src/models/banner'
import {
  MultiCommitOperationKind,
  MultiCommitOperationStepKind,
} from '../../../src/models/multi-commit-operation'
import {
  getCommit,
  getCommits,
  getCommitterIdentity,
  RebaseResult,
} from '../../../src/lib/git'
import { PopupType } from '../../../src/models/popup'
import { setupEmptyRepositoryDefaultMain } from '../../helpers/repositories'
import { makeCommit } from '../../helpers/repository-scaffolding'
import { TipState } from '../../../src/models/tip'

describe('AppStore & Dispatcher reword flow', () => {
  let appStore: AppStore
  let dispatcher: Dispatcher
  let repositoriesStore: ReturnType<
    typeof import('../../helpers/app-store-test-harness').createTestStores
  >['repositoriesStore']
  let statsDb: TestStatsDatabase

  before(async () => {
    mock.module('../../../src/lib/promise', {
      namedExports: {
        ...(await import('../../../src/lib/promise')),
        sleep: async () => {},
      },
    })
    mock.module('../../../src/ui/main-process-proxy', {
      namedExports: {
        ...(await import('../../../src/ui/main-process-proxy')),
        getAppMenu: () => {},
        updatePreferredAppMenuItemLabels: () => {},
        updateMenuState: () => {},
      },
    })
    const { AppStore } = await import('../../../src/lib/stores/app-store')
    const { defaultErrorHandler, Dispatcher } = await import(
      '../../../src/ui/dispatcher'
    )
    const { AliveStore } = await import('../../../src/lib/stores/alive-store')
    const { CommitStatusStore } = await import(
      '../../../src/lib/stores/commit-status-store'
    )
    const { CopilotStore } = await import(
      '../../../src/lib/stores/copilot-store'
    )
    const { NotificationsStore } = await import(
      '../../../src/lib/stores/notifications-store'
    )
    const { PullRequestCoordinator } = await import(
      '../../../src/lib/stores/pull-request-coordinator'
    )
    const { createTestStores } = await import(
      '../../helpers/app-store-test-harness'
    )
    const { StatsStore } = await import('../../../src/lib/stats')
    const { TestStatsDatabase } = await import(
      '../../helpers/databases/test-stats-database'
    )
    const { TestActivityMonitor } = await import(
      '../../helpers/test-activity-monitor'
    )
    const { fakePost } = await import('../../fake-stats-post')

    mock.method(window, 'setTimeout', () => 0)
    mock.method(window, 'setInterval', () => 0)
    mock.method(window, 'requestAnimationFrame', () => 0)
    mock.method(window, 'addEventListener', () => {})

    const stores = createTestStores()
    repositoriesStore = stores.repositoriesStore
    statsDb = new TestStatsDatabase()
    await statsDb.reset()
    const statsStore = new StatsStore(
      statsDb,
      new TestActivityMonitor(),
      fakePost
    )
    const coordinator = new PullRequestCoordinator(
      stores.pullRequestStore,
      stores.repositoriesStore
    )
    appStore = new AppStore(
      stores.gitHubUserStore,
      stores.cloningRepositoriesStore,
      stores.issuesStore,
      statsStore,
      stores.signInStore,
      stores.accountsStore,
      stores.repositoriesStore,
      coordinator,
      stores.repositoryStateCache,
      stores.apiRepositoriesStore,
      new NotificationsStore(
        stores.accountsStore,
        new AliveStore(stores.accountsStore),
        coordinator,
        statsStore,
        stores.repositoriesStore
      ),
      new CopilotStore(stores.accountsStore)
    )
    dispatcher = new Dispatcher(
      appStore,
      stores.repositoryStateCache,
      statsStore,
      new CommitStatusStore(stores.accountsStore)
    )
    dispatcher.registerErrorHandler(defaultErrorHandler)
  })

  after(() => {
    statsDb?.close()
    mock.restoreAll()
  })

  async function initRepo(
    t: Parameters<typeof setupEmptyRepositoryDefaultMain>[0]
  ) {
    const rawRepo = await setupEmptyRepositoryDefaultMain(t)
    const repository = await repositoriesStore.addRepository(
      rawRepo.path,
      undefined
    )
    t.after(() => appStore['gitStoreCache'].remove(repository))
    await makeCommit(repository, {
      commitMessage: 'Initial commit',
      entries: [{ path: 'a.txt', contents: 'a\n' }],
    })
    await makeCommit(repository, {
      commitMessage: 'Second commit\n\nSecond body',
      entries: [{ path: 'b.txt', contents: 'b\n' }],
    })
    await makeCommit(repository, {
      commitMessage: 'Third commit',
      entries: [{ path: 'c.txt', contents: 'c\n' }],
    })
    await appStore._loadStatus(repository)
    await appStore._refreshRepository(repository)
    return repository
  }

  it('skips rewriting history when submitted message is unchanged', async t => {
    const repository = await initRepo(t)
    const headBefore = await getCommit(repository, 'HEAD')
    assert.ok(headBefore)

    await dispatcher.reword(
      repository,
      headBefore,
      headBefore.parentSHAs[0],
      { summary: 'Third commit', description: null },
      true
    )

    const headAfter = await getCommit(repository, 'HEAD')
    assert.equal(headAfter?.sha, headBefore.sha)
    assert.equal(appStore.getState().currentBanner, null)
  })

  it('rewords HEAD with dirty working tree and soft-resets cleanly on Undo without data loss', async t => {
    const repository = await initRepo(t)
    const headBefore = await getCommit(repository, 'HEAD')
    assert.ok(headBefore)

    await writeFile(Path.join(repository.path, 'c.txt'), 'dirty edit\n')
    await writeFile(
      Path.join(repository.path, 'staged.txt'),
      'staged content\n'
    )
    await exec(['add', 'staged.txt'], repository.path)
    await appStore._loadStatus(repository)

    await dispatcher.reword(
      repository,
      headBefore,
      headBefore.parentSHAs[0],
      { summary: 'Third commit renamed', description: 'Extra detail' },
      true
    )

    const headAfter = await getCommit(repository, 'HEAD')
    assert.ok(headAfter)
    assert.notEqual(headAfter.sha, headBefore.sha)
    assert.equal(headAfter.summary, 'Third commit renamed')
    assert.equal(headAfter.body, 'Extra detail\n')

    const banner = appStore.getState().currentBanner
    assert.ok(banner && banner.type === BannerType.SuccessfulReword)

    // Invoke Undo while working tree is still dirty
    const tip =
      appStore['repositoryStateCache'].get(repository).branchesState.tip
    if (tip.kind !== TipState.Valid) {
      assert.fail(`Expected valid tip, got ${tip.kind}`)
    }
    const undoOk = await appStore._undoMultiCommitOperation(
      {
        step: { kind: MultiCommitOperationStepKind.ShowProgress },
        operationDetail: {
          kind: MultiCommitOperationKind.Reword,
          targetCommit: headBefore,
          lastRetainedCommitRef: headBefore.parentSHAs[0],
          commitContext: {
            summary: 'Third commit renamed',
            description: 'Extra detail',
          },
          commits: [headBefore],
          currentTip: headBefore.sha,
        },
        progress: {
          kind: 'multiCommitOperation',
          value: 1,
          position: 1,
          totalCommitCount: 1,
          currentCommitSummary: '',
        },
        targetBranch: tip.branch,
        originalBranchTip: headBefore.sha,
        userHasResolvedConflicts: false,
        useCopilotConflictResolution: false,
        copilotResolutions: null,
        copilotSkippedFiles: null,
        copilotResolutionProgress: null,
        copilotResolutionSummary: null,
        copilotResolutionAbortController: null,
        copilotResolutionModel: null,
      },
      repository,
      1
    )

    assert.equal(undoOk, true)
    const headRestored = await getCommit(repository, 'HEAD')
    assert.equal(headRestored?.sha, headBefore.sha)
    assert.equal(
      await readFile(Path.join(repository.path, 'c.txt'), 'utf8'),
      'dirty edit\n'
    )
    const staged = await exec(
      ['diff', '--cached', '--name-only'],
      repository.path
    )
    assert.equal(staged.stdout.trim(), 'staged.txt')
    assert.equal(
      appStore.getState().currentBanner?.type,
      BannerType.RewordUndone
    )
  })

  it('refuses Reword Undo if HEAD moved after reword completed', async t => {
    const repository = await initRepo(t)
    const headBefore = await getCommit(repository, 'HEAD')
    assert.ok(headBefore)

    await dispatcher.reword(
      repository,
      headBefore,
      headBefore.parentSHAs[0],
      { summary: 'Third renamed', description: null },
      true
    )

    // Make a new commit on top of the reworded commit
    await makeCommit(repository, {
      commitMessage: 'Fourth commit',
      entries: [{ path: 'd.txt', contents: 'd\n' }],
    })
    await appStore._loadStatus(repository)
    await appStore._refreshRepository(repository)
    const fourth = await getCommit(repository, 'HEAD')
    assert.ok(fourth)

    const tip =
      appStore['repositoryStateCache'].get(repository).branchesState.tip
    if (tip.kind !== TipState.Valid) {
      assert.fail(`Expected valid tip, got ${tip.kind}`)
    }

    const undoOk = await appStore._undoMultiCommitOperation(
      {
        step: { kind: MultiCommitOperationStepKind.ShowProgress },
        operationDetail: {
          kind: MultiCommitOperationKind.Reword,
          targetCommit: headBefore,
          lastRetainedCommitRef: headBefore.parentSHAs[0],
          commitContext: { summary: 'Third renamed', description: null },
          commits: [headBefore],
          currentTip: headBefore.sha,
        },
        progress: {
          kind: 'multiCommitOperation',
          value: 1,
          position: 1,
          totalCommitCount: 1,
          currentCommitSummary: '',
        },
        targetBranch: tip.branch,
        originalBranchTip: headBefore.sha,
        userHasResolvedConflicts: false,
        useCopilotConflictResolution: false,
        copilotResolutions: null,
        copilotSkippedFiles: null,
        copilotResolutionProgress: null,
        copilotResolutionSummary: null,
        copilotResolutionAbortController: null,
        copilotResolutionModel: null,
      },
      repository,
      1
    )

    assert.equal(undoOk, false)
    assert.equal((await getCommit(repository, 'HEAD'))?.sha, fourth.sha)
  })

  it('rewords an older commit and keeps the newly reworded commit selected after history refresh', async t => {
    const repository = await initRepo(t)
    const commitsBefore = await getCommits(repository, 'HEAD', 5)
    const secondCommit = commitsBefore[1]
    const firstCommit = commitsBefore[2]

    // Ensure History section is active with pre-existing commitSHAs so
    // refreshHistorySection runs during completeMultiCommitOperation.
    await appStore._changeRepositorySection(repository, 1)
    await appStore._initializeCompare(repository)

    await dispatcher.reword(
      repository,
      secondCommit,
      firstCommit.sha,
      { summary: 'Second commit edited', description: 'New body' },
      true
    )

    const commitsAfter = await getCommits(repository, 'HEAD', 5)
    assert.equal(commitsAfter.length, 3)
    assert.equal(commitsAfter[0].summary, 'Third commit')
    assert.equal(commitsAfter[1].summary, 'Second commit edited')
    assert.equal(commitsAfter[1].body, 'New body\n')
    assert.equal(commitsAfter[2].sha, firstCommit.sha)

    const selected =
      appStore['repositoryStateCache'].get(repository).commitSelection.shas
    assert.deepEqual(selected, [commitsAfter[1].sha])
  })

  it('refuses Reword Undo when an external same-tree empty commit advances live HEAD before cache refresh', async t => {
    const repository = await initRepo(t)
    const headBefore = await getCommit(repository, 'HEAD')
    assert.ok(headBefore)

    await dispatcher.reword(
      repository,
      headBefore,
      headBefore.parentSHAs[0],
      { summary: 'Third renamed', description: null },
      true
    )

    // Create an external empty commit (identical tree!) WITHOUT refreshing Desktop's cache
    await exec(
      ['commit', '--allow-empty', '-m', 'External empty commit'],
      repository.path
    )
    const externalHead = await getCommit(repository, 'HEAD')
    assert.ok(externalHead)
    assert.equal(externalHead.summary, 'External empty commit')

    const tip =
      appStore['repositoryStateCache'].get(repository).branchesState.tip
    if (tip.kind !== TipState.Valid) {
      assert.fail(`Expected valid tip, got ${tip.kind}`)
    }

    const undoOk = await appStore._undoMultiCommitOperation(
      {
        step: { kind: MultiCommitOperationStepKind.ShowProgress },
        operationDetail: {
          kind: MultiCommitOperationKind.Reword,
          targetCommit: headBefore,
          lastRetainedCommitRef: headBefore.parentSHAs[0],
          commitContext: { summary: 'Third renamed', description: null },
          commits: [headBefore],
          currentTip: headBefore.sha,
        },
        progress: {
          kind: 'multiCommitOperation',
          value: 1,
          position: 1,
          totalCommitCount: 1,
          currentCommitSummary: '',
        },
        targetBranch: tip.branch,
        originalBranchTip: headBefore.sha,
        userHasResolvedConflicts: false,
        useCopilotConflictResolution: false,
        copilotResolutions: null,
        copilotSkippedFiles: null,
        copilotResolutionProgress: null,
        copilotResolutionSummary: null,
        copilotResolutionAbortController: null,
        copilotResolutionModel: null,
      },
      repository,
      1
    )

    assert.equal(undoOk, false)
    assert.equal((await getCommit(repository, 'HEAD'))?.sha, externalHead.sha)
    const popup = appStore.getState().currentPopup
    assert.ok(
      popup !== null &&
        popup.type === PopupType.Error &&
        popup.error.message.includes('branch has changed')
    )
  })

  it('appends Signed-off-by trailer even when body prose mentions Signed-off-by', async t => {
    const repository = await initRepo(t)
    const committer = await getCommitterIdentity(repository)
    assert.ok(committer)
    const signOffLine = `Signed-off-by: ${committer.name} <${committer.email}>`
    appStore['repositoryStateCache'].update(repository, () => ({
      signOffCommits: true,
    }))

    const commitsBefore = await getCommits(repository, 'HEAD', 5)
    const secondCommit = commitsBefore[1]
    const firstCommit = commitsBefore[2]

    await dispatcher.reword(
      repository,
      secondCommit,
      firstCommit.sha,
      {
        summary: 'Document signoff example',
        description: `Example: ${signOffLine}\n\nThis paragraph follows the example.`,
      },
      true
    )

    const commitsAfter = await getCommits(repository, 'HEAD', 5)
    assert.ok(
      commitsAfter[1].body.trimEnd().endsWith(signOffLine),
      `Expected trailing ${signOffLine} trailer, got:\n${commitsAfter[1].body}`
    )
  })

  it('triggers WarnForcePush for a pushed commit even when a local branch named origin/main shadows the remote ref', async t => {
    const repository = await initRepo(t)
    const commits = await getCommits(repository, 'HEAD', 5)
    const secondCommit = commits[1]
    const firstCommit = commits[2]

    // Create a bare remote tracking up to secondCommit
    const bareRemote = await setupEmptyRepositoryDefaultMain(t)
    await exec(['config', '--bool', 'core.bare', 'true'], bareRemote.path)
    await exec(['remote', 'add', 'origin', bareRemote.path], repository.path)
    await exec(
      ['push', 'origin', `${secondCommit.sha}:refs/heads/main`],
      repository.path
    )
    await exec(['config', 'branch.main.remote', 'origin'], repository.path)
    await exec(
      ['config', 'branch.main.merge', 'refs/heads/main'],
      repository.path
    )
    await exec(
      ['update-ref', 'refs/remotes/origin/main', secondCommit.sha],
      repository.path
    )
    // Create a shadowing local branch literally named "origin/main" at firstCommit
    await exec(['branch', 'origin/main', firstCommit.sha], repository.path)

    await appStore._loadStatus(repository)
    await appStore._refreshRepository(repository)

    // Ensure force-push confirmation is enabled
    await appStore._setConfirmForcePushSetting(true)

    await dispatcher.reword(
      repository,
      secondCommit,
      firstCommit.sha,
      { summary: 'Second pushed renamed', description: null },
      false
    )

    const mcos =
      appStore['repositoryStateCache'].get(repository).multiCommitOperationState
    assert.ok(mcos !== null)
    assert.equal(mcos.step.kind, MultiCommitOperationStepKind.WarnForcePush)
  })

  it('refuses Reword Undo when expectedTipSha is missing and records it on conflict-resolved completion', async t => {
    const repository = await initRepo(t)
    const headBefore = await getCommit(repository, 'HEAD')
    assert.ok(headBefore)

    const tip =
      appStore['repositoryStateCache'].get(repository).branchesState.tip
    if (tip.kind !== TipState.Valid) {
      assert.fail(`Expected valid tip, got ${tip.kind}`)
    }

    // Set undo state WITHOUT expectedTipSha (missing post-operation tip)
    appStore._setMultiCommitOperationUndoState(repository, tip)

    const mcos = {
      step: { kind: MultiCommitOperationStepKind.ShowProgress as const },
      operationDetail: {
        kind: MultiCommitOperationKind.Reword as const,
        targetCommit: headBefore,
        lastRetainedCommitRef: headBefore.parentSHAs[0],
        commitContext: { summary: 'Edited', description: null },
        commits: [headBefore],
        currentTip: headBefore.sha,
      },
      progress: {
        kind: 'multiCommitOperation' as const,
        value: 1,
        position: 1,
        totalCommitCount: 1,
        currentCommitSummary: '',
      },
      targetBranch: tip.branch,
      originalBranchTip: headBefore.sha,
      userHasResolvedConflicts: false,
      useCopilotConflictResolution: false,
      copilotResolutions: null,
      copilotSkippedFiles: null,
      copilotResolutionProgress: null,
      copilotResolutionSummary: null,
      copilotResolutionAbortController: null,
      copilotResolutionModel: null,
    }

    // Must fail closed when expectedTipSha is undefined
    const undoMissing = await appStore._undoMultiCommitOperation(
      mcos,
      repository,
      1
    )
    assert.equal(undoMissing, false)

    // Completing via processMultiCommitOperationRebaseResult must record expectedTipSha
    dispatcher.initializeMultiCommitOperation(
      repository,
      mcos.operationDetail,
      tip.branch,
      [headBefore],
      headBefore.sha
    )
    appStore._setMultiCommitOperationUndoState(repository, tip)

    await dispatcher.processMultiCommitOperationRebaseResult(
      MultiCommitOperationKind.Reword,
      repository,
      RebaseResult.CompletedWithoutError,
      1,
      tip.branch.name,
      'reword commit'
    )

    const undoState =
      appStore['repositoryStateCache'].get(
        repository
      ).multiCommitOperationUndoState
    assert.equal(undoState?.expectedTipSha, headBefore.sha)
  })

  it('captures live HEAD as Undo target when an external empty commit advances HEAD before submit', async t => {
    const repository = await initRepo(t)
    const commitsBefore = await getCommits(repository, 'HEAD', 5)
    const secondCommit = commitsBefore[1]
    const firstCommit = commitsBefore[2]

    // Advance live HEAD externally with an empty commit WITHOUT refreshing Desktop cache
    await exec(
      ['commit', '--allow-empty', '-m', 'External empty before submit'],
      repository.path
    )
    const livePreRewordHead = await getCommit(repository, 'HEAD')
    assert.ok(livePreRewordHead)
    assert.equal(livePreRewordHead.summary, 'External empty before submit')

    await dispatcher.reword(
      repository,
      secondCommit,
      firstCommit.sha,
      { summary: 'Second edited with external empty', description: null },
      true
    )

    const undoState =
      appStore['repositoryStateCache'].get(
        repository
      ).multiCommitOperationUndoState
    assert.equal(undoState?.undoSha, livePreRewordHead.sha)

    const tip =
      appStore['repositoryStateCache'].get(repository).branchesState.tip
    if (tip.kind !== TipState.Valid) {
      assert.fail(`Expected valid tip, got ${tip.kind}`)
    }

    const undoOk = await appStore._undoMultiCommitOperation(
      {
        step: { kind: MultiCommitOperationStepKind.ShowProgress },
        operationDetail: {
          kind: MultiCommitOperationKind.Reword,
          targetCommit: secondCommit,
          lastRetainedCommitRef: firstCommit.sha,
          commitContext: {
            summary: 'Second edited with external empty',
            description: null,
          },
          commits: [secondCommit],
          currentTip: livePreRewordHead.sha,
        },
        progress: {
          kind: 'multiCommitOperation',
          value: 1,
          position: 1,
          totalCommitCount: 1,
          currentCommitSummary: '',
        },
        targetBranch: tip.branch,
        originalBranchTip: livePreRewordHead.sha,
        userHasResolvedConflicts: false,
        useCopilotConflictResolution: false,
        copilotResolutions: null,
        copilotSkippedFiles: null,
        copilotResolutionProgress: null,
        copilotResolutionSummary: null,
        copilotResolutionAbortController: null,
        copilotResolutionModel: null,
      },
      repository,
      1
    )

    assert.equal(undoOk, true)
    const restoredHead = await getCommit(repository, 'HEAD')
    assert.equal(restoredHead?.sha, livePreRewordHead.sha)
    assert.equal(restoredHead?.summary, 'External empty before submit')
  })

  it('rejects force-push confirmation retry if branch or HEAD changed while WarnForcePush was open', async t => {
    const repository = await initRepo(t)
    const commits = await getCommits(repository, 'HEAD', 5)
    const secondCommit = commits[1]
    const firstCommit = commits[2]

    // Push up to secondCommit so editing secondCommit opens WarnForcePush
    const bareRemote = await setupEmptyRepositoryDefaultMain(t)
    await exec(['config', '--bool', 'core.bare', 'true'], bareRemote.path)
    await exec(['remote', 'add', 'origin', bareRemote.path], repository.path)
    await exec(
      ['push', 'origin', `${secondCommit.sha}:refs/heads/main`],
      repository.path
    )
    await exec(['config', 'branch.main.remote', 'origin'], repository.path)
    await exec(
      ['config', 'branch.main.merge', 'refs/heads/main'],
      repository.path
    )
    await exec(
      ['update-ref', 'refs/remotes/origin/main', secondCommit.sha],
      repository.path
    )
    await exec(['branch', 'other'], repository.path)

    await appStore._loadStatus(repository)
    await appStore._refreshRepository(repository)
    await appStore._setConfirmForcePushSetting(true)

    const origMainSha = (await getCommit(repository, 'refs/heads/main'))?.sha
    const origOtherSha = (await getCommit(repository, 'refs/heads/other'))?.sha
    assert.ok(origMainSha && origOtherSha)

    await dispatcher.reword(
      repository,
      secondCommit,
      firstCommit.sha,
      { summary: 'Second renamed', description: null },
      false
    )

    const mcos =
      appStore['repositoryStateCache'].get(repository).multiCommitOperationState
    assert.ok(
      mcos !== null &&
        mcos.targetBranch !== null &&
        mcos.originalBranchTip !== null
    )
    assert.equal(mcos.step.kind, MultiCommitOperationStepKind.WarnForcePush)
    assert.equal(mcos.targetBranch.name, 'main')
    assert.equal(mcos.originalBranchTip, origMainSha)

    // Switch externally to `other` (same commit) and refresh Desktop cache
    await exec(['checkout', 'other'], repository.path)
    await appStore._loadStatus(repository)
    await appStore._refreshRepository(repository)

    // Retry from WarnForcePush passing the originally validated branch & HEAD
    await dispatcher.reword(
      repository,
      secondCommit,
      firstCommit.sha,
      { summary: 'Second renamed', description: null },
      true,
      {
        branchName: mcos.targetBranch.name,
        headSha: mcos.originalBranchTip,
      }
    )

    assert.equal(
      (await getCommit(repository, 'refs/heads/other'))?.sha,
      origOtherSha
    )
    assert.equal(
      (await getCommit(repository, 'refs/heads/main'))?.sha,
      origMainSha
    )
    const popupAfterBranchSwitch = appStore.getState().currentPopup
    assert.ok(
      popupAfterBranchSwitch !== null &&
        popupAfterBranchSwitch.type === PopupType.Error &&
        popupAfterBranchSwitch.error.message.includes(
          'checked-out branch or commit changed'
        )
    )

    // Also verify advancing `main` while WarnForcePush is open rejects the retry
    await exec(['checkout', 'main'], repository.path)
    await exec(
      ['commit', '--allow-empty', '-m', 'Moved during warning'],
      repository.path
    )
    const movedMainSha = (await getCommit(repository, 'refs/heads/main'))?.sha
    await appStore._loadStatus(repository)
    await appStore._refreshRepository(repository)

    await dispatcher.reword(
      repository,
      secondCommit,
      firstCommit.sha,
      { summary: 'Second renamed', description: null },
      true,
      {
        branchName: 'main',
        headSha: origMainSha,
      }
    )

    assert.equal(
      (await getCommit(repository, 'refs/heads/main'))?.sha,
      movedMainSha
    )
  })

  it('disables Undo when a concurrent same-tree commit lands between reword and status reload (HEAD and non-HEAD)', async t => {
    if (process.platform === 'win32') {
      return
    }

    // Part 1: HEAD reword with a concurrent empty commit landing right after amend
    const headRepo = await initRepo(t)
    const headBefore = await getCommit(headRepo, 'HEAD')
    assert.ok(headBefore)

    const headHooksDir = Path.join(headRepo.path, '.git', 'hooks')
    await mkdir(headHooksDir, { recursive: true })
    const postCommitHook = Path.join(headHooksDir, 'post-commit')
    await writeFile(
      postCommitHook,
      '#!/bin/sh\nif [ ! -f .git/head-race-ran ]; then\n  touch .git/head-race-ran\n  git commit --allow-empty --no-verify -m "Concurrent empty after HEAD amend" >/dev/null 2>&1\nfi\n'
    )
    await chmod(postCommitHook, 0o755)

    await dispatcher.reword(
      headRepo,
      headBefore,
      headBefore.parentSHAs[0],
      { summary: 'Third edited with race', description: null },
      true
    )

    const headBanner = appStore.getState().currentBanner
    assert.ok(headBanner && headBanner.type === BannerType.SuccessfulReword)
    assert.equal(
      headBanner.onUndo,
      undefined,
      'Undo must be disabled when live HEAD moved past exact HEAD reword tip'
    )
    assert.equal(
      appStore['repositoryStateCache'].get(headRepo)
        .multiCommitOperationUndoState,
      null
    )
    assert.equal(
      (await getCommit(headRepo, 'HEAD'))?.summary,
      'Concurrent empty after HEAD amend'
    )

    // Part 2: Non-HEAD reword with a concurrent empty commit landing right after rebase
    const rebaseRepo = await initRepo(t)
    const commits = await getCommits(rebaseRepo, 'HEAD', 5)
    const secondCommit = commits[1]
    const firstCommit = commits[2]

    const rebaseHooksDir = Path.join(rebaseRepo.path, '.git', 'hooks')
    await mkdir(rebaseHooksDir, { recursive: true })
    const postRewriteHook = Path.join(rebaseHooksDir, 'post-rewrite')
    await writeFile(
      postRewriteHook,
      '#!/bin/sh\nif [ "$1" = "rebase" ] && [ ! -f .git/rebase-race-ran ]; then\n  touch .git/rebase-race-ran\n  git commit --allow-empty --no-verify -m "Concurrent empty after rebase" >/dev/null 2>&1\nfi\n'
    )
    await chmod(postRewriteHook, 0o755)

    await dispatcher.reword(
      rebaseRepo,
      secondCommit,
      firstCommit.sha,
      { summary: 'Second edited with race', description: null },
      true
    )

    const rebaseBanner = appStore.getState().currentBanner
    assert.ok(rebaseBanner && rebaseBanner.type === BannerType.SuccessfulReword)
    assert.equal(
      rebaseBanner.onUndo,
      undefined,
      'Undo must be disabled when live HEAD moved past exact non-HEAD rebase tip'
    )
    assert.equal(
      appStore['repositoryStateCache'].get(rebaseRepo)
        .multiCommitOperationUndoState,
      null
    )
    assert.equal(
      (await getCommit(rebaseRepo, 'HEAD'))?.summary,
      'Concurrent empty after rebase'
    )
  })

  it('prevents TOCTOU loss when a concurrent commit advances HEAD after pre-checks during Reword Undo', async t => {
    const repository = await initRepo(t)
    const headBefore = await getCommit(repository, 'HEAD')
    assert.ok(headBefore)

    await dispatcher.reword(
      repository,
      headBefore,
      headBefore.parentSHAs[0],
      { summary: 'Third renamed for TOCTOU test', description: null },
      true
    )

    const tip =
      appStore['repositoryStateCache'].get(repository).branchesState.tip
    if (tip.kind !== TipState.Valid) {
      assert.fail(`Expected valid tip, got ${tip.kind}`)
    }

    // Intercept gitStore.performFailableOperation so a concurrent external empty
    // commit lands AFTER the cached/live pre-checks pass and RIGHT BEFORE the
    // branch mutation executes.
    const gitStore = appStore['gitStoreCache'].get(repository)
    const origPerform = gitStore.performFailableOperation.bind(gitStore)
    let concurrentSha: string | null = null
    let injected = false
    gitStore.performFailableOperation = (async fn => {
      if (!injected) {
        injected = true
        await exec(
          ['commit', '--allow-empty', '-m', 'Concurrent TOCTOU commit'],
          repository.path
        )
        concurrentSha = (await getCommit(repository, 'HEAD'))?.sha ?? null
      }
      return origPerform(fn)
    }) as typeof gitStore.performFailableOperation

    const undoOk = await appStore._undoMultiCommitOperation(
      {
        step: { kind: MultiCommitOperationStepKind.ShowProgress },
        operationDetail: {
          kind: MultiCommitOperationKind.Reword,
          targetCommit: headBefore,
          lastRetainedCommitRef: headBefore.parentSHAs[0],
          commitContext: {
            summary: 'Third renamed for TOCTOU test',
            description: null,
          },
          commits: [headBefore],
          currentTip: headBefore.sha,
        },
        progress: {
          kind: 'multiCommitOperation',
          value: 1,
          position: 1,
          totalCommitCount: 1,
          currentCommitSummary: '',
        },
        targetBranch: tip.branch,
        originalBranchTip: headBefore.sha,
        userHasResolvedConflicts: false,
        useCopilotConflictResolution: false,
        copilotResolutions: null,
        copilotSkippedFiles: null,
        copilotResolutionProgress: null,
        copilotResolutionSummary: null,
        copilotResolutionAbortController: null,
        copilotResolutionModel: null,
      },
      repository,
      1
    )

    assert.ok(concurrentSha !== null)
    assert.equal(
      undoOk,
      false,
      'Atomic CAS Undo must fail closed on concurrent commit'
    )
    assert.equal(
      (await getCommit(repository, 'HEAD'))?.sha,
      concurrentSha,
      'Concurrent TOCTOU commit must NOT be dropped'
    )
  })
})
