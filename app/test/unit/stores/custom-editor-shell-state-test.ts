import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it, mock } from 'node:test'
import type { AppStore } from '../../../src/lib/stores/app-store'
import type { TestStatsDatabase } from '../../helpers/databases/test-stats-database'
import type { MenuLabelsEvent } from '../../../src/models/menu-labels'
import { Default as DefaultShell } from '../../../src/lib/shells'
import { ICustomIntegration } from '../../../src/lib/custom-integration'

const customEditorFixture: ICustomIntegration = {
  path: '/usr/local/bin/custom-editor',
  arguments: '%TARGET_PATH%',
}

const customShellFixture: ICustomIntegration = {
  path: '/usr/local/bin/custom-shell',
  arguments: '--dir %TARGET_PATH%',
}

describe('AppStore externalEditor and shell configuration state', () => {
  let appStore: AppStore
  let statsDb: TestStatsDatabase | undefined
  let menuLabelUpdates: Array<MenuLabelsEvent> = []
  let createAppStore: () => Promise<AppStore>

  after(() => {
    statsDb?.close()
    mock.restoreAll()
  })

  before(async () => {
    mock.module('../../../src/ui/main-process-proxy', {
      namedExports: {
        ...(await import('../../../src/ui/main-process-proxy')),
        getAppMenu: () => {},
        updateMenuState: () => {},
        updatePreferredAppMenuItemLabels: (labels: MenuLabelsEvent) => {
          menuLabelUpdates.push(labels)
        },
        getCurrentWindowState: async () => 'normal',
        getCurrentWindowZoomFactor: async () => 1,
        isWindowFocused: async () => true,
        setNativeThemeSource: () => {},
        shouldUseDarkColors: async () => false,
        isHighContrastTheme: async () => false,
        getSharedProcessPath: async () => '',
      },
    })
    mock.module('../../../src/lib/editors/lookup', {
      namedExports: {
        ...(await import('../../../src/lib/editors/lookup')),
        getAvailableEditors: async () => [
          { editor: 'Visual Studio Code', path: '/usr/bin/code' },
        ],
        findEditorOrDefault: async (name: string | null) =>
          name === null
            ? { editor: 'Visual Studio Code', path: '/usr/bin/code' }
            : { editor: name, path: `/usr/bin/${name}` },
      },
    })

    const { AppStore } = await import('../../../src/lib/stores/app-store')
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
    mock.method(window, 'addEventListener', () => {})

    createAppStore = async () => {
      statsDb?.close()
      const stores = createTestStores()
      statsDb = new TestStatsDatabase()
      await statsDb.reset()
      const statsStore = new StatsStore(
        statsDb,
        new TestActivityMonitor(),
        fakePost
      )
      const pullRequestCoordinator = new PullRequestCoordinator(
        stores.pullRequestStore,
        stores.repositoriesStore
      )
      const notificationsStore = new NotificationsStore(
        stores.accountsStore,
        new AliveStore(stores.accountsStore),
        pullRequestCoordinator,
        statsStore,
        stores.repositoriesStore
      )
      return new AppStore(
        stores.gitHubUserStore,
        stores.cloningRepositoriesStore,
        stores.issuesStore,
        statsStore,
        stores.signInStore,
        stores.accountsStore,
        stores.repositoriesStore,
        pullRequestCoordinator,
        stores.repositoryStateCache,
        stores.apiRepositoriesStore,
        notificationsStore,
        new CopilotStore(stores.accountsStore)
      )
    }
  })

  beforeEach(async () => {
    localStorage.clear()
    menuLabelUpdates = []
    appStore = await createAppStore()
  })

  it('starts in standard mode for both externalEditor and shell', () => {
    const state = appStore.getState()

    assert.deepEqual(state.externalEditor, {
      kind: 'standard',
      editor: null,
      savedCustomEditor: null,
    })
    assert.deepEqual(state.shell, {
      kind: 'standard',
      shell: DefaultShell,
      savedCustomShell: null,
    })
  })

  it('transitions externalEditor atomically between standard and custom modes and persists localStorage keys', async () => {
    await appStore._setExternalEditorConfiguration({
      kind: 'standard',
      editor: 'Visual Studio Code',
      savedCustomEditor: null,
    })

    assert.deepEqual(appStore.getState().externalEditor, {
      kind: 'standard',
      editor: 'Visual Studio Code',
      savedCustomEditor: null,
    })
    assert.equal(localStorage.getItem('use-custom-editor'), '0')
    assert.equal(localStorage.getItem('custom-editor'), null)
    assert.equal(localStorage.getItem('externalEditor'), 'Visual Studio Code')
    assert.equal(
      menuLabelUpdates.at(-1)?.selectedExternalEditor,
      'Visual Studio Code'
    )

    await appStore._setExternalEditorConfiguration({
      kind: 'custom',
      customEditor: customEditorFixture,
      savedStandardEditor: 'Visual Studio Code',
    })

    assert.deepEqual(appStore.getState().externalEditor, {
      kind: 'custom',
      customEditor: customEditorFixture,
      savedStandardEditor: 'Visual Studio Code',
    })
    assert.equal(localStorage.getItem('use-custom-editor'), '1')
    assert.deepEqual(
      JSON.parse(localStorage.getItem('custom-editor') ?? 'null'),
      customEditorFixture
    )
    assert.equal(localStorage.getItem('externalEditor'), 'Visual Studio Code')
    assert.equal(menuLabelUpdates.at(-1)?.selectedExternalEditor, null)

    await appStore._setExternalEditorConfiguration({
      kind: 'standard',
      editor: 'Sublime Text',
      savedCustomEditor: customEditorFixture,
    })

    assert.deepEqual(appStore.getState().externalEditor, {
      kind: 'standard',
      editor: 'Sublime Text',
      savedCustomEditor: customEditorFixture,
    })
    assert.equal(localStorage.getItem('use-custom-editor'), '0')
    assert.deepEqual(
      JSON.parse(localStorage.getItem('custom-editor') ?? 'null'),
      customEditorFixture
    )
    assert.equal(localStorage.getItem('externalEditor'), 'Sublime Text')
    assert.equal(
      menuLabelUpdates.at(-1)?.selectedExternalEditor,
      'Sublime Text'
    )
  })

  it('transitions shell atomically between standard and custom modes and persists localStorage keys', async () => {
    await appStore._setShellConfiguration({
      kind: 'standard',
      shell: DefaultShell,
      savedCustomShell: null,
    })

    assert.deepEqual(appStore.getState().shell, {
      kind: 'standard',
      shell: DefaultShell,
      savedCustomShell: null,
    })
    assert.equal(localStorage.getItem('use-custom-shell'), '0')
    assert.equal(localStorage.getItem('custom-shell'), null)
    assert.equal(localStorage.getItem('shell'), DefaultShell)
    assert.equal(menuLabelUpdates.at(-1)?.selectedShell, DefaultShell)

    await appStore._setShellConfiguration({
      kind: 'custom',
      customShell: customShellFixture,
      savedStandardShell: DefaultShell,
    })

    assert.deepEqual(appStore.getState().shell, {
      kind: 'custom',
      customShell: customShellFixture,
      savedStandardShell: DefaultShell,
    })
    assert.equal(localStorage.getItem('use-custom-shell'), '1')
    assert.deepEqual(
      JSON.parse(localStorage.getItem('custom-shell') ?? 'null'),
      customShellFixture
    )
    assert.equal(localStorage.getItem('shell'), DefaultShell)
    assert.equal(menuLabelUpdates.at(-1)?.selectedShell, null)

    await appStore._setShellConfiguration({
      kind: 'standard',
      shell: DefaultShell,
      savedCustomShell: customShellFixture,
    })

    assert.deepEqual(appStore.getState().shell, {
      kind: 'standard',
      shell: DefaultShell,
      savedCustomShell: customShellFixture,
    })
    assert.equal(localStorage.getItem('use-custom-shell'), '0')
    assert.deepEqual(
      JSON.parse(localStorage.getItem('custom-shell') ?? 'null'),
      customShellFixture
    )
    assert.equal(menuLabelUpdates.at(-1)?.selectedShell, DefaultShell)
  })

  it('loads custom editor and custom shell configurations from localStorage', async () => {
    localStorage.setItem('externalEditor', 'Visual Studio Code')
    localStorage.setItem('use-custom-editor', '1')
    localStorage.setItem('custom-editor', JSON.stringify(customEditorFixture))
    localStorage.setItem('shell', DefaultShell)
    localStorage.setItem('use-custom-shell', '1')
    localStorage.setItem('custom-shell', JSON.stringify(customShellFixture))

    await appStore.loadInitialState()

    assert.deepEqual(appStore.getState().externalEditor, {
      kind: 'custom',
      customEditor: customEditorFixture,
      savedStandardEditor: 'Visual Studio Code',
    })
    assert.deepEqual(appStore.getState().shell, {
      kind: 'custom',
      customShell: customShellFixture,
      savedStandardShell: DefaultShell,
    })
  })

  it('falls back to standard mode when use-custom flags are set without custom integration data', async () => {
    localStorage.setItem('externalEditor', 'Visual Studio Code')
    localStorage.setItem('use-custom-editor', '1')
    localStorage.setItem('shell', DefaultShell)
    localStorage.setItem('use-custom-shell', '1')

    await appStore.loadInitialState()

    assert.deepEqual(appStore.getState().externalEditor, {
      kind: 'standard',
      editor: 'Visual Studio Code',
      savedCustomEditor: null,
    })
    assert.deepEqual(appStore.getState().shell, {
      kind: 'standard',
      shell: DefaultShell,
      savedCustomShell: null,
    })
  })

  it('preserves saved custom integrations in standard mode when use-custom flags are false', async () => {
    localStorage.setItem('externalEditor', 'Visual Studio Code')
    localStorage.setItem('use-custom-editor', '0')
    localStorage.setItem('custom-editor', JSON.stringify(customEditorFixture))
    localStorage.setItem('shell', DefaultShell)
    localStorage.setItem('use-custom-shell', '0')
    localStorage.setItem('custom-shell', JSON.stringify(customShellFixture))

    await appStore.loadInitialState()

    assert.deepEqual(appStore.getState().externalEditor, {
      kind: 'standard',
      editor: 'Visual Studio Code',
      savedCustomEditor: customEditorFixture,
    })
    assert.deepEqual(appStore.getState().shell, {
      kind: 'standard',
      shell: DefaultShell,
      savedCustomShell: customShellFixture,
    })
  })

  it('migrates legacy array-format custom integration arguments on load and persists migrated format', async () => {
    localStorage.setItem('externalEditor', 'Visual Studio Code')
    localStorage.setItem('use-custom-editor', '1')
    localStorage.setItem(
      'custom-editor',
      JSON.stringify({
        path: '/usr/local/bin/legacy-editor',
        arguments: ['--wait', '%TARGET_PATH%'],
      })
    )
    localStorage.setItem('shell', DefaultShell)
    localStorage.setItem('use-custom-shell', '0')
    localStorage.setItem(
      'custom-shell',
      JSON.stringify({
        path: '/usr/local/bin/legacy-shell',
        arguments: ['-c', '%TARGET_PATH%'],
      })
    )

    await appStore.loadInitialState()

    const expectedMigratedEditor: ICustomIntegration = {
      path: '/usr/local/bin/legacy-editor',
      arguments: '--wait %TARGET_PATH%',
    }
    const expectedMigratedShell: ICustomIntegration = {
      path: '/usr/local/bin/legacy-shell',
      arguments: '-c %TARGET_PATH%',
    }

    assert.deepEqual(appStore.getState().externalEditor, {
      kind: 'custom',
      customEditor: expectedMigratedEditor,
      savedStandardEditor: 'Visual Studio Code',
    })
    assert.deepEqual(appStore.getState().shell, {
      kind: 'standard',
      shell: DefaultShell,
      savedCustomShell: expectedMigratedShell,
    })
    assert.deepEqual(
      JSON.parse(localStorage.getItem('custom-editor') ?? 'null'),
      expectedMigratedEditor
    )
    assert.deepEqual(
      JSON.parse(localStorage.getItem('custom-shell') ?? 'null'),
      expectedMigratedShell
    )
  })
})
