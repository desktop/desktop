import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it, mock } from 'node:test'
import { mkdir, writeFile } from 'fs/promises'
import { join } from 'path'
import type { AppStore } from '../../../src/lib/stores/app-store'
import type { Dispatcher } from '../../../src/ui/dispatcher'
import type { TestStatsDatabase } from '../../helpers/databases/test-stats-database'
import {
  Repository,
  getRepositoryStateKey,
} from '../../../src/models/repository'
import {
  getRepositoryEditor,
  setRepositoryEditor,
} from '../../../src/lib/editors/repository-editor'
import { ICustomIntegration } from '../../../src/lib/custom-integration'
import { IFoundEditor } from '../../../src/lib/editors/found-editor'
import { createTempDirectory } from '../../helpers/temp'

const editors = [
  { editor: 'Visual Studio Code', path: '/editors/code' },
  { editor: 'Xcode', path: '/editors/xcode' },
]
const launch = mock.fn(
  async (_path: string, _editor: IFoundEditor<string>) => {}
)
const launchCustom = mock.fn(
  async (_path: string, _editor: ICustomIntegration) => {}
)

describe('repository editor AppStore/Dispatcher integration', () => {
  let appStore: AppStore
  let dispatcher: Dispatcher
  let statsDb: TestStatsDatabase

  before(async () => {
    mock.module('../../../src/lib/editors/index.ts', {
      namedExports: {
        getAvailableEditors: async () => editors,
        findEditorOrDefault: async (name: string | null) =>
          editors.find(editor => editor.editor === name) ?? editors[0],
        launchExternalEditor: launch,
        launchCustomExternalEditor: launchCustom,
      },
    })
    mock.module('../../../src/ui/main-process-proxy', {
      namedExports: {
        ...(await import('../../../src/ui/main-process-proxy')),
        getAppMenu: () => {},
      },
    })
    const { AppStore } = await import('../../../src/lib/stores/app-store')
    const { Dispatcher } = await import('../../../src/ui/dispatcher')
    const { AliveStore } = await import('../../../src/lib/stores/alive-store')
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
    mock.method(window, 'requestAnimationFrame', () => 0)
    mock.method(window, 'addEventListener', () => {})
    const stores = createTestStores()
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
      stores.commitStatusStore
    )
  })

  beforeEach(async () => {
    localStorage.clear()
    launch.mock.resetCalls()
    launchCustom.mock.resetCalls()
    appStore['selectedRepository'] = null
    appStore['useCustomEditor'] = false
    appStore['customEditor'] = null
    await appStore._setExternalEditor('Visual Studio Code')
  })

  after(() => {
    statsDb?.close()
    mock.restoreAll()
  })

  it('uses repository context for native roots but never replaces a file target', async t => {
    const root = await createTempDirectory(t)
    await mkdir(join(root, 'ios', 'App.xcworkspace'), { recursive: true })
    const repository = new Repository(root, 1, null, false)
    await dispatcher.openInExternalEditor(root, repository)
    assert.deepEqual(launch.mock.calls[0].arguments, [
      join(root, 'ios', 'App.xcworkspace'),
      editors[1],
    ])
    assert.equal(
      appStore
        .getState()
        .repositoryEditorLabels.get(getRepositoryStateKey(repository)),
      'Xcode'
    )

    const file = join(root, 'README.md')
    await dispatcher.openInExternalEditor(file, repository)
    assert.equal(launch.mock.calls[1].arguments[0], file)
  })

  it('leaves non-repository opening on the global editor', async t => {
    const root = await createTempDirectory(t)
    const config = join(root, 'global-config')
    await dispatcher.openInExternalEditor(config)
    assert.deepEqual(launch.mock.calls[0].arguments, [config, editors[0]])
  })

  it('remembers and resets overrides without changing global settings', async t => {
    const root = await createTempDirectory(t)
    await mkdir(join(root, 'App.xcodeproj'))
    const repository = new Repository(root, 1, null, false)
    await dispatcher.openWithRepositoryEditor(
      repository,
      { kind: 'editor', editor: 'Visual Studio Code' },
      true
    )
    assert.deepEqual(getRepositoryEditor(repository), {
      kind: 'editor',
      editor: 'Visual Studio Code',
    })
    assert.equal(
      appStore.getState().selectedExternalEditor,
      'Visual Studio Code'
    )
    await dispatcher.openWithRepositoryEditor(repository, null, true)
    assert.equal(getRepositoryEditor(repository), null)
    assert.equal(
      appStore
        .getState()
        .repositoryEditorLabels.get(getRepositoryStateKey(repository)),
      'Xcode'
    )
  })

  it('does not persist a failed choice or a one-time choice', async t => {
    const root = await createTempDirectory(t)
    const repository = new Repository(root, 1, null, false)
    await assert.rejects(
      dispatcher.openWithRepositoryEditor(
        repository,
        { kind: 'editor', editor: 'Missing IDE' },
        true
      ),
      /not installed/
    )
    assert.equal(getRepositoryEditor(repository), null)
    await writeFile(join(root, 'package.json'), '{"dependencies":{"expo":"*"}}')
    await dispatcher.openWithRepositoryEditor(
      repository,
      { kind: 'editor', editor: 'Visual Studio Code' },
      false
    )
    assert.equal(getRepositoryEditor(repository), null)
  })

  it('uses a saved custom editor for normal opening and publishes a generic label', async t => {
    const root = await createTempDirectory(t)
    const repository = new Repository(root, 1, null, false)
    const customEditor = { path: '/custom/editor', arguments: '%TARGET_PATH%' }
    setRepositoryEditor(repository, { kind: 'custom', customEditor })
    await dispatcher.openInExternalEditor(root, repository)
    assert.deepEqual(launchCustom.mock.calls[0].arguments, [root, customEditor])
    assert.equal(launch.mock.callCount(), 0)
    assert.equal(
      appStore
        .getState()
        .repositoryEditorLabels.get(getRepositoryStateKey(repository)),
      null
    )
  })
})
