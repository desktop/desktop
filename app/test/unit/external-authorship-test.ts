import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'
import type { TestContext } from 'node:test'
import {
  mkdir,
  readFile,
  readdir,
  rename,
  symlink,
  writeFile,
} from 'fs/promises'
import { join } from 'path'
import { exec } from 'dugite'
import type { ICommitIdentitySettings } from '../../src/lib/managed-commit-identity'
import { Repository } from '../../src/models/repository'
import { GitHubRepository } from '../../src/models/github-repository'
import { Owner } from '../../src/models/owner'
import { createTempDirectory } from '../helpers/temp'
import { InMemoryStore } from '../helpers/stores'
import { setupEmptyRepository } from '../helpers/repositories'
import { execFile } from '../../src/lib/exec-file'

const executeFile = mock.fn(
  async (
    file: string,
    args: ReadonlyArray<string>,
    options: { windowsHide: boolean }
  ) => execFile(file, args, options)
)
mock.module('../../src/lib/exec-file', {
  namedExports: { execFile: executeFile },
})

const endpoint = 'https://api.github.com'
const alice = {
  endpoint,
  login: 'alice',
  name: 'Alice "Work" \\ Test',
  email: 'alice@example.com',
  nameOverridden: true,
  emailOverridden: true,
}
const bob = { ...alice, login: 'bob', name: 'Bob', email: 'bob@example.com' }
const managedDirectory = '.github-desktop'
const managedFile = `${managedDirectory}/identities.gitconfig`

function assigned(
  path: string,
  id = 1,
  login: string | null = 'alice',
  missing = false
) {
  return new Repository(
    path,
    id,
    new GitHubRepository('test', new Owner('owner', endpoint, 1), 1),
    missing,
    null,
    {},
    false,
    undefined,
    undefined,
    login
  )
}

async function setup(t: TestContext) {
  const { createExternalAuthorshipManager } = await import(
    '../../src/lib/external-authorship'
  )
  const home = await createTempDirectory(t)
  const initial = await setupEmptyRepository(t)
  const globalPath = join(home, '.gitconfig')
  await writeFile(
    globalPath,
    '[user]\n\tname = Original\n\temail = original@example.com\n'
  )
  const state: {
    settings: ICommitIdentitySettings
    repositories: ReadonlyArray<Repository>
  } = {
    settings: {
      mode: 'desktop',
      identities: [alice, bob],
      manageExternalApplications: true,
    },
    repositories: [assigned(initial.path)],
  }
  const storage = new InMemoryStore()
  const createManager = () =>
    createExternalAuthorshipManager(
      storage,
      () => state,
      async () => globalPath
    )
  const manager = createManager()
  const git = async (args: string[], path = initial.path) => {
    const result = await exec(args, path, {
      env: {
        GIT_CONFIG_GLOBAL: globalPath,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: undefined,
        GIT_AUTHOR_EMAIL: undefined,
        GIT_COMMITTER_NAME: undefined,
        GIT_COMMITTER_EMAIL: undefined,
      },
    })
    assert.equal(result.exitCode, 0, result.stderr)
    return result.stdout.trim()
  }
  return {
    home,
    globalPath,
    state,
    storage,
    manager,
    createManager,
    git,
    initial,
  }
}

describe('external authorship', () => {
  it('does not discover or create configuration until explicitly enabled', async () => {
    const { createExternalAuthorshipManager } = await import(
      '../../src/lib/external-authorship'
    )
    let discoveries = 0
    const manager = createExternalAuthorshipManager(
      new InMemoryStore(),
      () => ({
        settings: { mode: 'desktop', identities: [alice] },
        repositories: [],
      }),
      async () => {
        discoveries++
        throw new Error('must not discover global config')
      }
    )
    await manager.synchronize()
    assert.equal(discoveries, 0)
  })

  it('installs after earlier includes, creates actual external commits, and preserves local overrides', async t => {
    const { home, globalPath, manager, git, initial } = await setup(t)
    await writeFile(join(home, 'early'), '[user]\n\tname = Earlier include\n')
    const original =
      '[include]\n\tpath = early\n[user]\n\tname = Original\n\temail = original@example.com\n'
    await writeFile(globalPath, original)
    const localConfig = await readFile(join(initial.path, '.git/config'))
    await manager.synchronize()
    assert.equal(await git(['config', 'user.name']), alice.name)
    await git(['commit', '--allow-empty', '-m', 'external commit'])
    assert.equal(
      await git(['show', '-s', '--format=%an <%ae>|%cn <%ce>', 'HEAD']),
      `${alice.name} <${alice.email}>|${alice.name} <${alice.email}>`
    )
    assert.deepEqual(
      await readFile(join(initial.path, '.git/config')),
      localConfig
    )
    const installed = await readFile(globalPath, 'utf8')
    assert.ok(installed.startsWith(original))
    await manager.synchronize()
    assert.equal(await readFile(globalPath, 'utf8'), installed)
    await git(['config', '--local', 'user.name', 'Local override'])
    assert.match(await git(['var', 'GIT_AUTHOR_IDENT']), /^Local override </)
    await git(['config', '--local', 'author.email', 'explicit@example.com'])
    assert.match(
      await git(['var', 'GIT_AUTHOR_IDENT']),
      /<explicit@example.com>/
    )
  })

  it('contains every generated file in one directory and resolves includes relative to it', async t => {
    const { home, globalPath, manager, git } = await setup(t)
    await manager.synchronize()
    assert.deepEqual(
      (await readdir(home)).sort(),
      ['.gitconfig', managedDirectory].sort()
    )
    assert.match(
      await readFile(globalPath, 'utf8'),
      /path = "\.github-desktop\/identities\.gitconfig"/
    )
    const directory = join(home, managedDirectory)
    const files = await readdir(directory)
    assert.ok(files.includes('.owner'))
    assert.ok(files.includes('identities.gitconfig'))
    assert.equal(
      files.filter(file => /^[a-f0-9]{64}\.gitconfig$/.test(file)).length,
      2
    )
    const router = await readFile(join(home, managedFile), 'utf8')
    assert.match(router, /path = "[a-f0-9]{64}\.gitconfig"/)
    assert.equal(await git(['config', 'user.name']), alice.name)
  })

  it(
    'hides a newly created directory on Windows without re-hiding it on later updates',
    { skip: !__WIN32__ },
    async t => {
      const { home, manager } = await setup(t)
      const directory = join(home, managedDirectory)
      const attrib = join(
        process.env.SystemRoot || 'C:\\Windows',
        'System32',
        'attrib.exe'
      )
      await manager.synchronize()
      assert.match((await execFile(attrib, [directory])).stdout, /^.{0,12}H/)
      await execFile(attrib, ['-H', directory])
      await manager.synchronize()
      assert.doesNotMatch(
        (await execFile(attrib, [directory])).stdout,
        /^.{0,12}H/
      )
    }
  )

  it('invokes the system attrib executable only when creating the Windows directory', async t => {
    const { home, manager, state } = await setup(t)
    state.repositories = []
    const windows = __WIN32__
    Object.assign(globalThis, { __WIN32__: true })
    t.after(() => Object.assign(globalThis, { __WIN32__: windows }))
    const calls: unknown[][] = []
    executeFile.mock.mockImplementation(async (...args) => {
      calls.push(args)
      return { stdout: '', stderr: '' }
    })
    t.after(() => executeFile.mock.mockImplementation(execFile))
    await manager.synchronize()
    await manager.synchronize()
    assert.deepEqual(calls, [
      [
        join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'attrib.exe'),
        ['+H', join(home, managedDirectory)],
        { windowsHide: true },
      ],
    ])
  })

  it('surfaces attribute failures without activating the include and permits a retry or disable', async t => {
    const { home, globalPath, manager, state } = await setup(t)
    const original = await readFile(globalPath)
    state.repositories = []
    const windows = __WIN32__
    Object.assign(globalThis, { __WIN32__: true })
    t.after(() => Object.assign(globalThis, { __WIN32__: windows }))
    executeFile.mock.mockImplementation(async () => {
      throw new Error('Unable to set Hidden attribute')
    })
    t.after(() => executeFile.mock.mockImplementation(execFile))
    await assert.rejects(
      manager.synchronize(),
      /Unable to set Hidden attribute/
    )
    assert.deepEqual(await readFile(globalPath), original)
    assert.deepEqual(await readdir(home), ['.gitconfig'])
    state.settings = { ...state.settings, manageExternalApplications: false }
    await manager.synchronize()
    state.settings = { ...state.settings, manageExternalApplications: true }
    executeFile.mock.mockImplementation(async () => ({
      stdout: '',
      stderr: '',
    }))
    await manager.synchronize()
    assert.match(await readFile(globalPath, 'utf8'), /identities\.gitconfig/)
  })

  it('updates identities and assignments, suspends in Git mode, restores defaults, and remembers opt-in', async t => {
    const { manager, state, git, createManager } = await setup(t)
    await manager.synchronize()
    state.settings = {
      ...state.settings,
      identities: [{ ...alice, name: 'Updated' }, bob],
    }
    await manager.synchronize()
    assert.equal(await git(['config', 'user.name']), 'Updated')
    state.repositories = [assigned(state.repositories[0].path, 1, 'bob')]
    await manager.synchronize()
    assert.equal(await git(['config', 'user.name']), bob.name)
    state.settings = { ...state.settings, mode: 'git' }
    await createManager().synchronize()
    assert.equal(await git(['config', 'user.name']), 'Original')
    state.settings = { ...state.settings, mode: 'desktop' }
    await manager.synchronize()
    assert.equal(await git(['config', 'user.name']), bob.name)
    state.settings = { ...state.settings, manageExternalApplications: false }
    await manager.synchronize()
    assert.equal(await git(['config', 'user.email']), 'original@example.com')
  })

  it('retains offline routing after restart but disables without accessing the repository', async t => {
    const { manager, state, createManager, home, initial, git } = await setup(t)
    await manager.synchronize()
    const moved = join(home, 'offline-repository')
    await rename(initial.path, moved)
    await mkdir(initial.path)
    state.repositories = [assigned(initial.path, 1, 'bob', true)]
    await createManager().synchronize()
    state.settings = { ...state.settings, manageExternalApplications: false }
    await createManager().synchronize()
    assert.equal(await git(['config', 'user.name'], moved), 'Original')
  })

  it('removes routes on unassignment and removal without restoring stale global values', async t => {
    const { manager, state, globalPath, git } = await setup(t)
    await manager.synchronize()
    state.repositories = [assigned(state.repositories[0].path, 1, null)]
    await manager.synchronize()
    assert.equal(await git(['config', 'user.name']), 'Original')
    state.repositories = []
    await manager.synchronize()
    await writeFile(
      globalPath,
      (await readFile(globalPath, 'utf8')) +
        '[user]\n name = Later external edit\n'
    )
    await manager.synchronize()
    assert.equal(await git(['config', 'user.name']), 'Later external edit')
  })

  it('matches literal glob characters in repository paths without affecting a neighbor', async t => {
    const { manager, state, home, initial, git } = await setup(t)
    const special = join(home, 'repo [a]*?')
    await rename(initial.path, special)
    await mkdir(initial.path)
    state.repositories = [assigned(special)]
    await manager.synchronize()
    assert.equal(await git(['config', 'user.name'], special), alice.name)
    const neighbor = await setupEmptyRepository(t)
    assert.equal(await git(['config', 'user.name'], neighbor.path), 'Original')
  })

  it('covers future linked worktrees and gives separately tracked assignments priority', async t => {
    const { manager, state, home, initial, git } = await setup(t)
    await manager.synchronize()
    await git(['commit', '--allow-empty', '-m', 'initial'])
    const linked = join(home, 'linked')
    await git(['worktree', 'add', '-b', 'linked', linked])
    assert.equal(await git(['config', 'user.name'], linked), alice.name)
    state.repositories = [...state.repositories, assigned(linked, 2, 'bob')]
    await manager.synchronize()
    assert.equal(await git(['config', 'user.name'], linked), bob.name)
    assert.equal(await git(['config', 'user.name'], initial.path), alice.name)
    state.repositories = [state.repositories[0], assigned(linked, 2, null)]
    await manager.synchronize()
    assert.equal(await git(['config', 'user.name'], linked), 'Original')
    assert.equal(await git(['config', 'user.name'], initial.path), alice.name)
    await git(['config', 'extensions.worktreeConfig', 'true'])
    await git(
      ['config', '--worktree', 'user.name', 'Worktree override'],
      linked
    )
    assert.equal(
      await git(['config', 'user.name'], linked),
      'Worktree override'
    )
  })

  it('rejects unowned file collisions and preserves other processes locks', async t => {
    const { manager, home, globalPath } = await setup(t)
    const original = await readFile(globalPath)
    const router = join(home, managedFile)
    await manager.synchronize()
    const installed = await readFile(globalPath)
    await writeFile(router, 'user-owned file')
    await assert.rejects(manager.synchronize(), /unrecognized file/)
    assert.equal(await readFile(router, 'utf8'), 'user-owned file')
    assert.deepEqual(await readFile(globalPath), installed)
    assert.ok(installed.subarray(0, original.length).equals(original))
  })

  it('fails safely on a global lock and can retry or disable after failure', async t => {
    const { manager, globalPath, createManager, state, git } = await setup(t)
    await writeFile(`${globalPath}.lock`, 'another process')
    await assert.rejects(manager.synchronize(), /EEXIST/)
    assert.equal(
      await readFile(`${globalPath}.lock`, 'utf8'),
      'another process'
    )
    state.settings = { ...state.settings, manageExternalApplications: false }
    await createManager().synchronize()
    assert.equal(await git(['config', 'user.name']), 'Original')
  })

  it('does not move the include to defeat later global edits', async t => {
    const { manager, globalPath, git } = await setup(t)
    await manager.synchronize()
    await writeFile(
      globalPath,
      (await readFile(globalPath, 'utf8')) +
        '[user]\n name = Later global choice\n'
    )
    await manager.synchronize()
    assert.equal(await git(['config', 'user.name']), 'Later global choice')
  })

  it('a queued disable cannot be overtaken by an older identity synchronization', async t => {
    const { createExternalAuthorshipManager } = await import(
      '../../src/lib/external-authorship'
    )
    const { state, storage, globalPath, git } = await setup(t)
    let release = () => {}
    let entered = () => {}
    const started = new Promise<void>(resolve => {
      entered = resolve
    })
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    const manager = createExternalAuthorshipManager(
      storage,
      () => state,
      async () => {
        entered()
        await gate
        return globalPath
      }
    )
    const enabling = manager.synchronize()
    await started
    state.settings = { ...state.settings, manageExternalApplications: false }
    const disabling = manager.synchronize()
    release()
    await Promise.all([enabling, disabling])
    assert.equal(await git(['config', 'user.name']), 'Original')
  })

  it('rejects generated-file symlinks and unowned identity directories', async t => {
    const { manager, home, globalPath } = await setup(t)
    await manager.synchronize()
    const userFile = join(home, 'user-owned')
    await writeFile(userFile, 'original')
    const router = join(home, managedFile)
    await rename(router, join(home, 'saved-router'))
    await symlink(userFile, router)
    await assert.rejects(manager.synchronize(), /regular configuration file/)
    assert.equal(await readFile(userFile, 'utf8'), 'original')
    assert.ok((await readFile(globalPath, 'utf8')).includes(managedFile))
  })

  it('refuses to use an existing unowned directory', async t => {
    const { manager, home, globalPath } = await setup(t)
    const original = await readFile(globalPath)
    const directory = join(home, managedDirectory)
    await mkdir(directory)
    await writeFile(join(directory, 'user-file'), 'preserve me')
    await assert.rejects(manager.synchronize(), /unrecognized directory/)
    assert.equal(
      await readFile(join(directory, 'user-file'), 'utf8'),
      'preserve me'
    )
    assert.deepEqual(await readFile(globalPath), original)
  })

  it('preserves a symlinked global config and resolves its include from the logical directory', async t => {
    const { manager, home, globalPath, git } = await setup(t)
    const physicalDirectory = join(home, 'dotfiles')
    await mkdir(physicalDirectory)
    const physical = join(physicalDirectory, 'config')
    await rename(globalPath, physical)
    await symlink(physical, globalPath)
    await manager.synchronize()
    assert.equal(await git(['config', 'user.name']), alice.name)
    assert.ok((await readFile(physical, 'utf8')).includes(managedFile))
  })
})
