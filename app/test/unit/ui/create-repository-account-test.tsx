import assert from 'node:assert'
import { after, before, describe, it, mock, TestContext } from 'node:test'
import { writeFile } from 'fs/promises'
import { join } from 'node:path'
import * as React from 'react'
import { exec } from 'dugite'

import { Account } from '../../../src/models/account'
import { Repository } from '../../../src/models/repository'
import * as GitInitialization from '../../../src/lib/git/init'
import * as GitIgnores from '../../../src/ui/add-repository/gitignores'
import * as Licenses from '../../../src/ui/add-repository/licenses'
import type { Dispatcher } from '../../../src/ui/dispatcher'
import { pathExists } from '../../../src/lib/path-exists'
import type { GitObjectFormat } from '../../../src/lib/git/rev-parse'
import { getRepositoryObjectFormat } from '../../../src/lib/git'
import { withLocalGitEnvironment } from '../../../src/lib/git/execution-environment'
import { createTempDirectory } from '../../helpers/temp'
import { fireEvent, render, screen, waitFor } from '../../helpers/ui/render'
import { TopMostDialog } from '../../helpers/ui/top-most-dialog'

const alice = new Account(
  'alice',
  'https://api.github.com',
  'alice-token',
  [],
  '',
  1,
  ''
)
const carol = new Account(
  'carol',
  'https://ghe.example.com/api/v3',
  'carol-token',
  [],
  '',
  2,
  ''
)

let creation: typeof import('../../../src/ui/add-repository/create-repository')
let initializedObjectFormat: GitObjectFormat | undefined
const originalPreviewFeatures = process.env.GITHUB_DESKTOP_PREVIEW_FEATURES

before(async () => {
  process.env.GITHUB_DESKTOP_PREVIEW_FEATURES = '1'
  mock.module('../../../src/lib/git/init.ts', {
    namedExports: {
      ...GitInitialization,
      initGitRepository: async (
        path: string,
        objectFormat?: GitObjectFormat
      ) => {
        initializedObjectFormat = objectFormat
        await GitInitialization.initGitRepository(path, objectFormat)
      },
    },
  })
  mock.module('../../../src/ui/add-repository/gitignores.ts', {
    namedExports: { ...GitIgnores, getGitIgnoreNames: async () => [] },
  })
  mock.module('../../../src/ui/add-repository/licenses.ts', {
    namedExports: { ...Licenses, getLicenses: async () => [] },
  })
  creation = await import('../../../src/ui/add-repository/create-repository')
})

after(() => {
  if (originalPreviewFeatures === undefined) {
    delete process.env.GITHUB_DESKTOP_PREVIEW_FEATURES
  } else {
    process.env.GITHUB_DESKTOP_PREVIEW_FEATURES = originalPreviewFeatures
  }
})

/** Reports a fixed size so the virtualized account list renders its rows. */
class SizedResizeObserver implements ResizeObserver {
  public constructor(private readonly callback: ResizeObserverCallback) {}

  public observe(target: Element) {
    Object.defineProperty(target, 'offsetWidth', { value: 300 })
    Object.defineProperty(target, 'offsetHeight', { value: 300 })
    const contentRect = new DOMRectReadOnly(0, 0, 300, 300)
    this.callback(
      [
        {
          target,
          contentRect,
          borderBoxSize: [],
          contentBoxSize: [],
          devicePixelContentBoxSize: [],
        },
      ],
      this
    )
  }

  public unobserve() {}

  public disconnect() {}
}

async function renderCreateRepository(
  t: TestContext,
  accounts: ReadonlyArray<Account>
) {
  const originalResizeObserver = window.ResizeObserver
  Object.assign(window, { ResizeObserver: SizedResizeObserver })
  t.after(() => {
    Object.assign(window, { ResizeObserver: originalResizeObserver })
  })
  const electron = await import('electron')
  const originalSend = electron.ipcRenderer.send
  electron.ipcRenderer.send = () => {}
  t.after(() => {
    electron.ipcRenderer.send = originalSend
  })

  const fullPath = join(await createTempDirectory(t), 'new-repository')
  const added = new Repository(fullPath, 1, null, false)
  const assignedBeforeTemplates = new Array<boolean>()
  const updateRepositoryAccount = t.mock.fn<
    Dispatcher['updateRepositoryAccount']
  >(async (repository, login, endpoint) => {
    assignedBeforeTemplates.push(
      !(await pathExists(join(fullPath, '.gitattributes')))
    )
    return new Repository(
      repository.path,
      repository.id,
      null,
      false,
      null,
      {},
      false,
      undefined,
      undefined,
      login,
      endpoint ?? null
    )
  })
  const selectRepository = t.mock.fn<Dispatcher['selectRepository']>(
    async () => null
  )
  const postError = t.mock.fn<Dispatcher['postError']>(async () => {})
  const dispatcher: Pick<
    Dispatcher,
    | 'createRepository'
    | 'addRepositories'
    | 'updateRepositoryAccount'
    | 'selectRepository'
    | 'closeFoldout'
    | 'recordCreateRepository'
    | 'postError'
  > = {
    createRepository: async (_, operation) => operation(),
    addRepositories: async () => [added],
    updateRepositoryAccount,
    selectRepository,
    closeFoldout: async () => {},
    recordCreateRepository: async () => {},
    postError,
  }
  const onDismissed = t.mock.fn()
  const view = render(
    <creation.CreateRepository
      dispatcher={dispatcher as Dispatcher}
      onDismissed={onDismissed}
      initialPath={fullPath}
      isTopMost={true}
      accounts={accounts}
    />,
    { wrapper: TopMostDialog }
  )
  const createButton = await waitFor(() => {
    const button = screen.getByRole('button', {
      name: __DARWIN__ ? 'Create Repository' : 'Create repository',
      hidden: true,
    })
    assert.ok(button instanceof HTMLButtonElement)
    assert.strictEqual(button.disabled, false)
    return button
  })
  const create = async () => {
    fireEvent.click(createButton)
    await waitFor(() => assert.strictEqual(onDismissed.mock.callCount(), 1), {
      timeout: 10_000,
    })
  }

  return {
    view,
    added,
    create,
    updateRepositoryAccount,
    assignedBeforeTemplates,
    selectRepository,
    postError,
  }
}

function pickerText(container: HTMLElement) {
  return container.querySelector('.account-picker .account')?.textContent
}

describe('Create Repository account picker', () => {
  it('defaults to no account without commit name or email controls', async t => {
    const { view } = await renderCreateRepository(t, [alice, carol])
    assert.strictEqual(pickerText(view.container), 'No account')
    assert.strictEqual(screen.queryByLabelText(/email/i), null)
    assert.strictEqual(screen.queryByLabelText(/author|committer/i), null)
  })

  it('hides the account picker when no account is signed in', async t => {
    const { view } = await renderCreateRepository(t, [])
    assert.strictEqual(view.container.querySelector('.account-picker'), null)
  })

  it('creates an unassociated repository with no account selected', async t => {
    const h = await renderCreateRepository(t, [alice, carol])
    await h.create()
    assert.strictEqual(h.updateRepositoryAccount.mock.callCount(), 0)
    assert.strictEqual(h.postError.mock.callCount(), 0)
    assert.strictEqual(h.selectRepository.mock.calls[0].arguments[0], h.added)
    assert.strictEqual(h.added.login, null)
  })

  it('associates the repository with the selected account before writing its files', async t => {
    const h = await renderCreateRepository(t, [alice, carol])
    fireEvent.click(
      screen.getByRole('button', { name: 'Account', hidden: true })
    )
    fireEvent.click(
      await waitFor(() =>
        screen.getByRole('option', { name: /@carol/, hidden: true })
      )
    )
    await waitFor(() =>
      assert.strictEqual(
        pickerText(h.view.container),
        '@carol - ghe.example.com'
      )
    )
    await h.create()
    assert.strictEqual(h.postError.mock.callCount(), 0)
    assert.deepStrictEqual(h.updateRepositoryAccount.mock.calls[0].arguments, [
      h.added,
      'carol',
      carol.endpoint,
    ])
    assert.deepStrictEqual(h.assignedBeforeTemplates, [true])
    const selected = h.selectRepository.mock.calls[0].arguments[0]
    assert.ok(selected instanceof Repository)
    assert.strictEqual(selected.login, 'carol')
    assert.strictEqual(selected.accountEndpoint, carol.endpoint)
  })

  it('returns to no account after choosing one', async t => {
    const h = await renderCreateRepository(t, [alice, carol])
    fireEvent.click(
      screen.getByRole('button', { name: 'Account', hidden: true })
    )
    fireEvent.click(
      await waitFor(() =>
        screen.getByRole('option', { name: /@alice/, hidden: true })
      )
    )
    fireEvent.click(
      screen.getByRole('button', { name: 'Account', hidden: true })
    )
    fireEvent.click(
      await waitFor(() =>
        screen.getByRole('option', { name: 'No account', hidden: true })
      )
    )
    await waitFor(() =>
      assert.strictEqual(pickerText(h.view.container), 'No account')
    )
    await h.create()
    assert.strictEqual(h.updateRepositoryAccount.mock.callCount(), 0)
  })

  it('creates a SHA-256 repository when selected', async t => {
    const h = await renderCreateRepository(t, [alice])
    const select = screen.getByRole<HTMLSelectElement>('combobox', {
      name: 'Hash algorithm',
      hidden: true,
    })
    assert.strictEqual(select.value, 'git-default')
    assert.strictEqual(select.selectedOptions[0].textContent, 'Use Git default')
    const hashAlgorithmLink = screen.getByRole('link', {
      name: 'Hash algorithms',
      hidden: true,
    })
    assert.strictEqual(
      hashAlgorithmLink.closest('#hash-algorithm-caption')?.textContent,
      'Hash algorithms cannot be changed after creation.'
    )
    assert.strictEqual(
      screen.queryByRole('link', { name: /learn more/i, hidden: true }),
      null
    )

    fireEvent.change(select, { target: { value: 'sha256' } })
    assert.strictEqual(
      h.view.container.querySelector('#sha256-repository-warning'),
      null
    )
    assert.strictEqual(
      select.getAttribute('aria-describedby'),
      'hash-algorithm-caption'
    )
    await h.create()

    const format = await exec(
      ['rev-parse', '--show-object-format'],
      h.added.path
    )
    assert.strictEqual(format.exitCode, 0)
    assert.strictEqual(format.stdout.trim(), 'sha256')
    const head = await exec(['rev-parse', 'HEAD'], h.added.path)
    assert.strictEqual(head.exitCode, 0)
    assert.strictEqual(head.stdout.trim().length, 64)
    assert.strictEqual(h.postError.mock.callCount(), 0)
  })

  it('uses an included SHA-256 Git default when the selector says Use Git default', async t => {
    const configPath = await createTempDirectory(t)
    const globalConfig = join(configPath, 'global-config')
    const includedConfig = join(configPath, 'included-config')
    await writeFile(globalConfig, '[include]\n\tpath = included-config\n')
    await writeFile(includedConfig, '[init]\n\tdefaultObjectFormat = sha256\n')
    t.after(() => {
      initializedObjectFormat = undefined
    })

    const h = await withLocalGitEnvironment(
      {
        GIT_CONFIG_GLOBAL: globalConfig,
        GIT_CONFIG_NOSYSTEM: '1',
      },
      async () => {
        const handle = await renderCreateRepository(t, [])
        const select = screen.getByRole<HTMLSelectElement>('combobox', {
          name: 'Hash algorithm',
          hidden: true,
        })
        assert.strictEqual(select.value, 'git-default')
        await handle.create()
        return handle
      }
    )

    assert.strictEqual(initializedObjectFormat, undefined)
    assert.strictEqual(await getRepositoryObjectFormat(h.added.path), 'sha256')
  })

  it('creates SHA-1 when explicitly selected over an included SHA-256 Git default', async t => {
    const configPath = await createTempDirectory(t)
    const globalConfig = join(configPath, 'global-config')
    const includedConfig = join(configPath, 'included-config')
    await writeFile(globalConfig, '[include]\n\tpath = included-config\n')
    await writeFile(includedConfig, '[init]\n\tdefaultObjectFormat = sha256\n')
    t.after(() => {
      initializedObjectFormat = undefined
    })

    const h = await withLocalGitEnvironment(
      {
        GIT_CONFIG_GLOBAL: globalConfig,
        GIT_CONFIG_NOSYSTEM: '1',
      },
      async () => {
        const handle = await renderCreateRepository(t, [])
        const select = screen.getByRole<HTMLSelectElement>('combobox', {
          name: 'Hash algorithm',
          hidden: true,
        })
        fireEvent.change(select, { target: { value: 'sha1' } })
        await handle.create()
        return handle
      }
    )

    assert.strictEqual(initializedObjectFormat, 'sha1')
    assert.strictEqual(await getRepositoryObjectFormat(h.added.path), 'sha1')
  })
})
