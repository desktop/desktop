import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'
import type { TestContext } from 'node:test'
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  symlink,
  unlink,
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
import * as gitCore from '../../src/lib/git/core'

const executeGit = mock.fn(gitCore.git)
mock.module('../../src/lib/git/core', {
  namedExports: { ...gitCore, git: executeGit },
})

function directoryLookups() {
  return executeGit.mock.calls.filter(
    call => call.arguments[2] === 'externalAuthorshipDirectories'
  ).length
}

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
const managedDirectory = '.github-desktop-identities'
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
  const locateGlobalConfig = mock.fn(async () => globalPath)
  const createManager = () =>
    createExternalAuthorshipManager(storage, () => state, locateGlobalConfig)
  const manager = createManager()
  const git = async (
    args: string[],
    path = initial.path,
    configPath = globalPath
  ) => {
    const result = await exec(args, path, {
      env: {
        GIT_CONFIG_GLOBAL: configPath,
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
    locateGlobalConfig,
  }
}

describe('external authorship', () => {
  it('rejects invalid saved installations without changing global configuration', async t => {
    const { manager, storage, state, globalPath, home } = await setup(t)
    state.settings = { ...state.settings, manageExternalApplications: false }
    const original = await readFile(globalPath)
    for (const installation of [
      null,
      {},
      { globalPath: 'relative', routes: [] },
      { globalPath, routes: {} },
      { globalPath, routes: [null] },
      { globalPath, routes: [{ id: '1', path: home, commonDir: home }] },
      { globalPath, routes: [{ id: 1, commonDir: home }] },
      { globalPath, routes: [{ id: 1, path: home, commonDir: 'relative' }] },
    ]) {
      storage.setItem(
        'external-authorship-installation',
        JSON.stringify(installation)
      )
      await assert.rejects(
        manager.synchronize(),
        /Unable to read the external authorship installation/
      )
      assert.deepEqual(await readFile(globalPath), original)
    }
  })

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
      /path = "\.github-desktop-identities\/identities\.gitconfig"/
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

  it('installs a plain include and preserves ordinary Git edits when removing exact duplicate paths', async t => {
    const { manager, state, home, globalPath, git } = await setup(t)
    await manager.synchronize()
    assert.doesNotMatch(await readFile(globalPath, 'utf8'), /# (Begin|End)/)
    await writeFile(
      join(home, 'user-config'),
      '[user]\n\tname = User include\n'
    )
    for (const path of ['user-config', managedFile, `${managedFile}.backup`]) {
      await git(['config', '--file', globalPath, '--add', 'include.path', path])
    }
    state.settings = { ...state.settings, manageExternalApplications: false }
    await manager.synchronize()
    assert.equal(
      await git(['config', '--file', globalPath, '--get-all', 'include.path']),
      `user-config\n${managedFile}.backup`
    )
    assert.equal(await git(['config', 'user.name']), 'User include')
  })

  it('repairs precedence only when explicitly applying authorship changes', async t => {
    const { manager, state, globalPath, git, initial } = await setup(t)
    await manager.synchronize()
    const lookups = directoryLookups()
    await writeFile(
      globalPath,
      (await readFile(globalPath, 'utf8')) + '[user]\n\tname = Later choice\n'
    )
    state.repositories = [assigned(initial.path, 1, 'bob')]
    await manager.synchronize()
    assert.equal(await git(['config', 'user.name']), 'Later choice')
    await Promise.all([
      manager.synchronize({ retry: false }),
      manager.synchronize({ applyGlobalConfig: true }),
    ])
    assert.equal(await git(['config', 'user.name']), bob.name)
    assert.equal(directoryLookups(), lookups)
    assert.equal(
      await git(['config', '--file', globalPath, '--get-all', 'include.path']),
      managedFile
    )
    state.settings = { ...state.settings, manageExternalApplications: false }
    await manager.synchronize()
    assert.equal(await git(['config', 'user.name']), 'Later choice')
  })

  it('does not restore an externally removed include on routing updates or restart', async t => {
    const { manager, state, createManager, globalPath, git, initial } =
      await setup(t)
    await manager.synchronize()
    await git([
      'config',
      '--file',
      globalPath,
      '--fixed-value',
      '--unset-all',
      'include.path',
      managedFile,
    ])
    const withoutInclude = await readFile(globalPath)
    state.repositories = [assigned(initial.path, 1, 'bob')]
    await manager.synchronize()
    await createManager().synchronize()
    assert.deepEqual(await readFile(globalPath), withoutInclude)
    assert.equal(await git(['config', 'user.name']), 'Original')
    await manager.synchronize({ applyGlobalConfig: true })
    assert.equal(await git(['config', 'user.name']), bob.name)
  })

  it('repairs ordering after conditional and nested includes without altering their settings', async t => {
    const { manager, state, home, globalPath, git } = await setup(t)
    await manager.synchronize()
    await writeFile(
      join(home, 'nested-config'),
      '[user]\n\tname = Nested user\n'
    )
    await writeFile(
      join(home, 'user-config'),
      '[include]\n\tpath = nested-config\n'
    )
    await writeFile(
      globalPath,
      (await readFile(globalPath, 'utf8')) +
        '[includeIf "gitdir:**"]\n\tpath = user-config\n'
    )
    assert.equal(await git(['config', 'user.name']), 'Nested user')
    await manager.synchronize({ applyGlobalConfig: true })
    assert.equal(await git(['config', 'user.name']), alice.name)
    state.settings = { ...state.settings, manageExternalApplications: false }
    await manager.synchronize()
    assert.equal(await git(['config', 'user.name']), 'Nested user')
    assert.equal(
      await readFile(join(home, 'user-config'), 'utf8'),
      '[include]\n\tpath = nested-config\n'
    )
  })

  it('retries a failed explicit include repair after restart without repeating unchanged background failures', async t => {
    const { manager, state, createManager, globalPath, git } = await setup(t)
    await manager.synchronize()
    await writeFile(
      globalPath,
      (await readFile(globalPath, 'utf8')) + '[user]\n\tname = Later choice\n'
    )
    const previous = await readFile(globalPath)
    await writeFile(`${globalPath}.lock`, 'busy')
    await assert.rejects(
      manager.synchronize({ applyGlobalConfig: true }),
      /EEXIST/
    )
    await manager.synchronize({ retry: false })
    assert.deepEqual(await readFile(globalPath), previous)
    await unlink(`${globalPath}.lock`)
    await createManager().synchronize()
    assert.equal(await git(['config', 'user.name']), alice.name)
    state.settings = { ...state.settings, manageExternalApplications: false }
    await manager.synchronize()
    assert.equal(await git(['config', 'user.name']), 'Later choice')
  })

  it('removes its entry from legacy markers without removing user settings or comments', async t => {
    const { manager, state, home, globalPath, git } = await setup(t)
    const original = await readFile(globalPath, 'utf8')
    await manager.synchronize()
    const legacy = `${original}# Begin GitHub Desktop managed identities\r\n[include]\r\n\tpath = "${managedFile}"\r\n# End GitHub Desktop managed identities\r\n`
    await writeFile(globalPath, legacy)
    await writeFile(
      join(home, 'user-config'),
      '[user]\n\tname = User include\n'
    )
    await git([
      'config',
      '--file',
      globalPath,
      '--add',
      'include.path',
      'user-config',
    ])
    state.settings = { ...state.settings, manageExternalApplications: false }
    await manager.synchronize()
    const remaining = await readFile(globalPath, 'utf8')
    assert.match(remaining, /# Begin GitHub Desktop managed identities/)
    assert.match(remaining, /# End GitHub Desktop managed identities/)
    assert.doesNotMatch(remaining, /identities\.gitconfig/)
    assert.equal(await git(['config', 'user.name']), 'User include')
  })

  it('refuses an EOF append that changes the meaning of a continued user value', async t => {
    const { manager, globalPath } = await setup(t)
    const original = '[user]\n\tname = Original\\\n'
    await writeFile(globalPath, original)
    await assert.rejects(manager.synchronize(), /configuration/)
    assert.equal(await readFile(globalPath, 'utf8'), original)
  })

  it('refuses to publish a Git rewrite that removes an unrelated valueless entry', async t => {
    const { manager, state, globalPath, home } = await setup(t)
    await manager.synchronize()
    const contents = (await readFile(globalPath, 'utf8')) + '\tpath\n'
    await writeFile(globalPath, contents)
    state.settings = { ...state.settings, manageExternalApplications: false }
    await assert.rejects(manager.synchronize(), /unrelated Git configuration/)
    assert.equal(await readFile(globalPath, 'utf8'), contents)
    assert.ok((await readdir(join(home, managedDirectory))).includes('.owner'))
  })

  it('ignores unchanged routing and effective identities without accessing configuration', async t => {
    const { manager, home, globalPath, state, locateGlobalConfig } =
      await setup(t)
    await manager.synchronize()
    const lookups = directoryLookups()
    await writeFile(`${globalPath}.lock`, 'busy')
    const directory = join(home, managedDirectory)
    for (const file of await readdir(directory)) {
      await writeFile(join(directory, `${file}.lock`), 'busy')
    }
    state.repositories = [assigned(state.repositories[0].path, 99)]
    state.settings = {
      ...state.settings,
      identities: [...state.settings.identities].reverse().map(identity => ({
        ...identity,
        nameOverridden: !identity.nameOverridden,
      })),
    }
    await manager.synchronize()
    assert.equal(directoryLookups(), lookups)
    assert.equal(locateGlobalConfig.mock.callCount(), 1)
  })

  it('updates only the changed stable identity file without resolving Git directories or touching routing', async t => {
    const { manager, home, globalPath, state, git, locateGlobalConfig } =
      await setup(t)
    await manager.synchronize()
    const directory = join(home, managedDirectory)
    const before = await readdir(directory)
    const router = await readFile(join(home, managedFile))
    const lookups = directoryLookups()
    const identityFiles = before.filter(file =>
      /^[a-f0-9]{64}\.gitconfig$/.test(file)
    )
    const aliceFile = identityFiles.find(file => router.includes(file))
    assert.ok(aliceFile)
    const bobFile = identityFiles.find(file => file !== aliceFile)
    assert.ok(bobFile)
    await writeFile(`${globalPath}.lock`, 'busy')
    await writeFile(join(home, `${managedFile}.lock`), 'busy')
    await writeFile(join(directory, `${bobFile}.lock`), 'busy')
    state.settings = {
      ...state.settings,
      identities: [{ ...alice, name: 'Updated Alice' }, bob],
    }
    await manager.synchronize()
    assert.equal(await git(['config', 'user.name']), 'Updated Alice')
    assert.match(
      await readFile(join(directory, aliceFile), 'utf8'),
      /Updated Alice/
    )
    assert.deepEqual(await readFile(join(home, managedFile)), router)
    assert.equal(directoryLookups(), lookups)
    assert.equal(locateGlobalConfig.mock.callCount(), 1)
    assert.deepEqual(
      (await readdir(directory)).filter(file => !file.endsWith('.lock')).sort(),
      before.sort()
    )
  })

  it('looks up directories only for new paths, not reassignment, reordering, or removal', async t => {
    const { manager, state, home, initial, git } = await setup(t)
    await manager.synchronize()
    const lookups = directoryLookups()
    const second = await setupEmptyRepository(t)
    state.repositories = [
      assigned(initial.path),
      assigned(second.path, 2, 'bob'),
    ]
    await manager.synchronize()
    assert.equal(directoryLookups(), lookups + 1)
    state.repositories = [
      assigned(second.path, 2),
      assigned(initial.path, 1, 'bob'),
    ]
    await manager.synchronize()
    assert.equal(directoryLookups(), lookups + 1)
    assert.equal(await git(['config', 'user.name']), bob.name)
    const moved = join(home, 'moved')
    await rename(initial.path, moved)
    await mkdir(initial.path)
    state.repositories = [assigned(second.path, 2), assigned(moved, 1, 'bob')]
    await manager.synchronize()
    assert.equal(directoryLookups(), lookups + 2)
    assert.equal(await git(['config', 'user.name'], moved), bob.name)
    state.repositories = [state.repositories[1]]
    await manager.synchronize()
    assert.equal(directoryLookups(), lookups + 2)
    assert.equal(await git(['config', 'user.name'], second.path), 'Original')
  })

  it('retries failed identity writes without rebuilding routing or marking the identity synchronized', async t => {
    const { manager, state, home, globalPath, git } = await setup(t)
    await manager.synchronize()
    const router = await readFile(join(home, managedFile), 'utf8')
    const identityFile = router.match(/path = "([a-f0-9]{64}\.gitconfig)"/)?.[1]
    assert.ok(identityFile)
    const lockPath = join(home, managedDirectory, `${identityFile}.lock`)
    await writeFile(lockPath, 'busy')
    state.settings = {
      ...state.settings,
      identities: [{ ...alice, name: 'Retry' }, bob],
    }
    await assert.rejects(manager.synchronize(), /EEXIST/)
    assert.equal(await git(['config', 'user.name']), alice.name)
    await unlink(lockPath)
    await writeFile(`${globalPath}.lock`, 'unrelated global edit')
    await manager.synchronize()
    assert.equal(await git(['config', 'user.name']), 'Retry')
  })

  it('coalesces requests into one pending reconciliation and reads its latest snapshot', async t => {
    const { createExternalAuthorshipManager } = await import(
      '../../src/lib/external-authorship'
    )
    const { storage, state, globalPath, git } = await setup(t)
    let entered = () => {}
    let release = () => {}
    const started = new Promise<void>(resolve => {
      entered = resolve
    })
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    const snapshot = mock.fn(() => state)
    const manager = createExternalAuthorshipManager(
      storage,
      snapshot,
      async () => {
        entered()
        await gate
        return globalPath
      }
    )
    const first = manager.synchronize()
    await started
    const pending = Array.from({ length: 10 }, () => manager.synchronize())
    state.settings = {
      ...state.settings,
      identities: [{ ...alice, name: 'Latest' }, bob],
    }
    release()
    await Promise.all([first, ...pending])
    assert.equal(snapshot.mock.callCount(), 2)
    assert.equal(await git(['config', 'user.name']), 'Latest')
  })

  it('can revert a partially published identity edit after a later account file fails', async t => {
    const { manager, state, home, git } = await setup(t)
    await manager.synchronize()
    const directory = join(home, managedDirectory)
    const files = (await readdir(directory)).filter(file =>
      /^[a-f0-9]{64}\.gitconfig$/.test(file)
    )
    const bobFile = (
      await Promise.all(
        files.map(async file => ({
          file,
          contents: await readFile(join(directory, file), 'utf8'),
        }))
      )
    ).find(({ contents }) => contents.includes('bob@example.com'))?.file
    assert.ok(bobFile)
    const lockPath = join(directory, `${bobFile}.lock`)
    await writeFile(lockPath, 'busy')
    state.settings = {
      ...state.settings,
      identities: [
        { ...alice, name: 'Partial Alice' },
        { ...bob, name: 'Partial Bob' },
      ],
    }
    await assert.rejects(manager.synchronize(), /EEXIST/)
    assert.equal(await git(['config', 'user.name']), 'Partial Alice')
    state.settings = { ...state.settings, identities: [alice, bob] }
    await manager.synchronize()
    assert.equal(await git(['config', 'user.name']), alice.name)
  })

  it('rediscovers Git directories after restart and retries failed discovery', async t => {
    const { manager, createManager, state, home, git } = await setup(t)
    await manager.synchronize()
    const lookups = directoryLookups()
    await createManager().synchronize()
    assert.equal(directoryLookups(), lookups + 1)
    const path = join(home, 'new')
    await mkdir(path)
    state.repositories = [assigned(path)]
    await assert.rejects(manager.synchronize(), /not a git repository/)
    await git(['init'], path)
    await manager.synchronize()
    assert.equal(await git(['config', 'user.name'], path), alice.name)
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

  it('logs attribute failures but still installs working authorship and permits disable', async t => {
    const { home, globalPath, manager, state, git } = await setup(t)
    const original = await readFile(globalPath)
    const windows = __WIN32__
    Object.assign(globalThis, { __WIN32__: true })
    t.after(() => Object.assign(globalThis, { __WIN32__: windows }))
    const error = new Error('Unable to set Hidden attribute')
    const logger = t.mock.method(log, 'warn')
    let attempts = 0
    executeFile.mock.mockImplementation(async () => {
      attempts++
      throw error
    })
    t.after(() => executeFile.mock.mockImplementation(execFile))
    await manager.synchronize()
    assert.deepEqual(
      logger.mock.calls.map(call => call.arguments),
      [['Unable to hide the external authorship directory', error]]
    )
    assert.equal(await git(['config', 'user.name']), alice.name)
    assert.match(await readFile(globalPath, 'utf8'), /identities\.gitconfig/)
    assert.ok(
      (
        await readFile(join(home, managedDirectory, '.owner'), 'utf8')
      ).startsWith('# Generated by GitHub Desktop.')
    )
    state.settings = {
      ...state.settings,
      identities: [{ ...alice, name: 'Updated' }, bob],
    }
    await manager.synchronize()
    assert.equal(await git(['config', 'user.name']), 'Updated')
    assert.equal(attempts, 1)
    state.settings = { ...state.settings, manageExternalApplications: false }
    await manager.synchronize()
    assert.deepEqual(await readFile(globalPath), original)
    assert.deepEqual(await readdir(home), ['.gitconfig'])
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
    const restarted = createManager()
    await restarted.synchronize()
    assert.equal(await git(['config', 'user.name']), 'Original')
    state.settings = { ...state.settings, mode: 'desktop' }
    await restarted.synchronize()
    assert.equal(await git(['config', 'user.name']), bob.name)
    state.settings = { ...state.settings, manageExternalApplications: false }
    await restarted.synchronize()
    assert.equal(await git(['config', 'user.email']), 'original@example.com')
  })

  it('removes its include and every generated identity on disable while preserving other global edits', async t => {
    const { manager, state, home, globalPath, createManager, git } =
      await setup(t)
    const original = await readFile(globalPath)
    await manager.synchronize()
    state.settings = {
      ...state.settings,
      identities: [{ ...alice, name: 'Updated' }, bob],
    }
    await manager.synchronize()
    const directory = join(home, managedDirectory)
    assert.equal((await readdir(directory)).length, 4)
    const later = Buffer.from('# User edit\n[user]\n\tname = Later choice\n')
    await writeFile(
      globalPath,
      Buffer.concat([await readFile(globalPath), later])
    )
    state.settings = { ...state.settings, manageExternalApplications: false }
    await createManager().synchronize()
    assert.deepEqual(
      await readFile(globalPath),
      Buffer.concat([original, Buffer.from('[include]\n'), later])
    )
    await assert.rejects(lstat(directory), { code: 'ENOENT' })
    assert.equal(await git(['config', 'user.name']), 'Later choice')
    await writeFile(`${globalPath}.lock`, 'unrelated operation after uninstall')
    await createManager().synchronize()
    assert.equal(
      await readFile(`${globalPath}.lock`, 'utf8'),
      'unrelated operation after uninstall'
    )
    await unlink(`${globalPath}.lock`)
    assert.deepEqual(await readdir(home), ['.gitconfig'])
    state.settings = { ...state.settings, manageExternalApplications: true }
    await createManager().synchronize()
    assert.equal(await git(['config', 'user.name']), 'Updated')
  })

  it('does not delete any generated files until the global include has been removed', async t => {
    const { manager, state, home, globalPath, git } = await setup(t)
    await manager.synchronize()
    const installed = await readFile(globalPath)
    const directory = join(home, managedDirectory)
    const files = await readdir(directory)
    await writeFile(`${globalPath}.lock`, 'another process')
    state.settings = { ...state.settings, manageExternalApplications: false }
    await assert.rejects(manager.synchronize(), /EEXIST/)
    assert.deepEqual(await readFile(globalPath), installed)
    assert.deepEqual(await readdir(directory), files)
    assert.equal(await git(['config', 'user.name']), alice.name)
    assert.equal(
      await readFile(`${globalPath}.lock`, 'utf8'),
      'another process'
    )
    await unlink(`${globalPath}.lock`)
    await manager.synchronize()
    await assert.rejects(lstat(directory), { code: 'ENOENT' })
  })

  for (const trailingNewline of [true, false]) {
    it(`updates and removes a CRLF managed include ${
      trailingNewline ? 'with' : 'without'
    } a trailing newline`, async t => {
      const { manager, state, home, globalPath, createManager, git, initial } =
        await setup(t)
      const original =
        '# Caf\u00e9\r\n' +
        (await readFile(globalPath, 'utf8')).replace(/\n/g, '\r\n')
      await writeFile(globalPath, original)
      await manager.synchronize()
      const installed = (await readFile(globalPath, 'utf8'))
        .replace(/\r?\n/g, '\r\n')
        .replace(/\r\n$/, trailingNewline ? '\r\n' : '')
      await writeFile(globalPath, installed)
      state.repositories = [assigned(initial.path, 1, 'bob')]
      await createManager().synchronize()
      assert.equal(await git(['config', 'user.name']), bob.name)
      assert.equal(await readFile(globalPath, 'utf8'), installed)
      const later = trailingNewline
        ? '# User edit\r\n[user]\r\n\tname = Later choice\r\n'
        : ''
      await writeFile(globalPath, installed + later)
      state.settings = { ...state.settings, manageExternalApplications: false }
      await createManager().synchronize()
      assert.equal(
        await readFile(globalPath, 'utf8'),
        original + (trailingNewline ? '[include]\r\n' : '') + later
      )
      assert.equal(
        await git(['config', 'user.name']),
        trailingNewline ? 'Later choice' : 'Original'
      )
      await assert.rejects(lstat(join(home, managedDirectory)), {
        code: 'ENOENT',
      })
    })
  }

  for (const newline of ['\n', '\r\n']) {
    it(`preserves user include paths appended to the managed include section with ${JSON.stringify(
      newline
    )} line endings`, async t => {
      const { manager, state, home, globalPath, git } = await setup(t)
      await manager.synchronize()
      await writeFile(
        join(home, 'user-config'),
        '[user]\n\tname = User include\n'
      )
      await writeFile(
        globalPath,
        (
          (await readFile(globalPath, 'utf8')) +
          '# User include\n\tpath = user-config\n'
        ).replace(/\n/g, newline)
      )
      state.settings = { ...state.settings, manageExternalApplications: false }
      await manager.synchronize()
      assert.equal(await git(['config', 'user.name']), 'User include')
      assert.ok(!(await readFile(globalPath, 'utf8')).includes(managedFile))
      await assert.rejects(lstat(join(home, managedDirectory)), {
        code: 'ENOENT',
      })
      const remaining = await readFile(globalPath, 'utf8')
      assert.ok(
        remaining.endsWith(
          `[include]${newline}# User include${newline}\tpath = user-config${newline}`
        )
      )
    })
  }

  it('removes the include but preserves an unexpected file and retries cleanup after it is moved', async t => {
    const { manager, state, home, globalPath, git } = await setup(t)
    const original = await readFile(globalPath)
    await manager.synchronize()
    const directory = join(home, managedDirectory)
    const files = await readdir(directory)
    const userFile = join(directory, 'notes.txt')
    await writeFile(userFile, 'preserve me')
    state.settings = { ...state.settings, manageExternalApplications: false }
    await assert.rejects(manager.synchronize(), /unrecognized file/)
    assert.deepEqual(await readFile(globalPath), original)
    assert.equal(await git(['config', 'user.name']), 'Original')
    assert.equal(await readFile(userFile, 'utf8'), 'preserve me')
    assert.deepEqual(
      (await readdir(directory)).sort(),
      [...files, 'notes.txt'].sort()
    )
    await rename(userFile, join(home, 'notes.txt'))
    await manager.synchronize()
    await assert.rejects(lstat(directory), { code: 'ENOENT' })
  })

  it('does not retry unchanged failed background cleanup and keeps ownership for explicit retry', async t => {
    const { manager, state, home, storage, globalPath, createManager } =
      await setup(t)
    await manager.synchronize()
    const directory = join(home, managedDirectory)
    const userFile = join(directory, '.DS_Store')
    await writeFile(userFile, 'preserve me')
    state.settings = { ...state.settings, manageExternalApplications: false }
    await assert.rejects(manager.synchronize(), /unrecognized file/)
    assert.ok(storage.getItem('external-authorship-installation'))
    assert.ok(!(await readFile(globalPath, 'utf8')).includes(managedFile))
    await writeFile(`${globalPath}.lock`, 'another process')
    state.repositories = []
    state.settings = { ...state.settings, mode: 'git' }
    await manager.synchronize({ retry: false })
    await manager.synchronize({ retry: false })
    await assert.rejects(manager.synchronize(), /unrecognized file/)
    await assert.rejects(createManager().synchronize(), /unrecognized file/)
    assert.equal(await readFile(userFile, 'utf8'), 'preserve me')
    await rename(userFile, join(home, 'saved.DS_Store'))
    await manager.synchronize()
    assert.equal(
      storage.getItem('external-authorship-installation') ?? null,
      null
    )
    await assert.rejects(lstat(directory), { code: 'ENOENT' })
    assert.equal(
      await readFile(`${globalPath}.lock`, 'utf8'),
      'another process'
    )
  })

  it('suppresses unchanged failed background installs but retries changed inputs and explicit requests', async t => {
    const { manager, state, globalPath, locateGlobalConfig } = await setup(t)
    await writeFile(`${globalPath}.lock`, 'another process')
    await assert.rejects(manager.synchronize({ retry: false }), /EEXIST/)
    const discoveries = locateGlobalConfig.mock.callCount()
    state.repositories = [assigned(state.repositories[0].path, 99)]
    state.settings = {
      ...state.settings,
      identities: [...state.settings.identities].reverse().map(identity => ({
        ...identity,
        nameOverridden: !identity.nameOverridden,
      })),
    }
    await manager.synchronize({ retry: false })
    assert.equal(locateGlobalConfig.mock.callCount(), discoveries)
    state.repositories = [assigned(state.repositories[0].path, 99, 'bob')]
    await assert.rejects(manager.synchronize({ retry: false }), /EEXIST/)
    assert.equal(locateGlobalConfig.mock.callCount(), discoveries)
    state.settings = {
      ...state.settings,
      identities: [{ ...alice, name: 'Updated' }, bob],
    }
    await assert.rejects(manager.synchronize({ retry: false }), /EEXIST/)
    assert.equal(locateGlobalConfig.mock.callCount(), discoveries)
    await unlink(`${globalPath}.lock`)
    await manager.synchronize()
    assert.match(await readFile(globalPath, 'utf8'), /identities\.gitconfig/)
  })

  it('retries failed background routing when a missing repository returns at the same path', async t => {
    const { manager, state, initial, home, git } = await setup(t)
    const offlinePath = join(home, 'offline-repository')
    await rename(initial.path, offlinePath)
    state.repositories = [assigned(initial.path, 1, 'alice', true)]
    await assert.rejects(manager.synchronize({ retry: false }), /Locate/)
    await manager.synchronize({ retry: false })

    await rename(offlinePath, initial.path)
    state.repositories = [assigned(initial.path)]
    await manager.synchronize({ retry: false })
    assert.equal(await git(['config', 'user.name']), alice.name)
    assert.equal(await git(['config', 'user.email']), alice.email)
  })

  it('honors an explicit retry coalesced with a suppressed background request', async t => {
    const { manager, globalPath } = await setup(t)
    await writeFile(`${globalPath}.lock`, 'another process')
    await assert.rejects(manager.synchronize(), /EEXIST/)
    await unlink(`${globalPath}.lock`)
    await Promise.all([
      manager.synchronize({ retry: false }),
      manager.synchronize(),
    ])
    assert.match(await readFile(globalPath, 'utf8'), /identities\.gitconfig/)
  })

  for (const newline of ['\n', '\r\n']) {
    it(`preserves a user-replaced include while disabling with ${JSON.stringify(
      newline
    )} line endings`, async t => {
      const { manager, state, home, globalPath } = await setup(t)
      await manager.synchronize()
      const modified = (await readFile(globalPath, 'utf8'))
        .replace(managedFile, 'user-config')
        .replace(/\n/g, newline)
      await writeFile(globalPath, modified)
      const directory = join(home, managedDirectory)
      state.settings = { ...state.settings, manageExternalApplications: false }
      await manager.synchronize()
      assert.equal(await readFile(globalPath, 'utf8'), modified)
      await assert.rejects(lstat(directory), { code: 'ENOENT' })
    })
  }

  it('cleans up when the global include or config was already removed externally', async t => {
    const { manager, state, home, globalPath } = await setup(t)
    const original = await readFile(globalPath)
    await manager.synchronize()
    await writeFile(globalPath, original)
    state.settings = { ...state.settings, manageExternalApplications: false }
    await manager.synchronize()
    await assert.rejects(lstat(join(home, managedDirectory)), {
      code: 'ENOENT',
    })
    state.settings = { ...state.settings, manageExternalApplications: true }
    await manager.synchronize()
    await unlink(globalPath)
    state.settings = { ...state.settings, manageExternalApplications: false }
    await manager.synchronize()
    assert.deepEqual(await readdir(home), [])
  })

  it('keeps the recorded global location until disabling and re-enabling management', async t => {
    const { createExternalAuthorshipManager } = await import(
      '../../src/lib/external-authorship'
    )
    const { manager, state, storage, home, globalPath, git, initial } =
      await setup(t)
    const original = await readFile(globalPath)
    await manager.synchronize()
    const nextHome = await createTempDirectory(t)
    const nextGlobalPath = join(nextHome, '.gitconfig')
    await writeFile(nextGlobalPath, original)
    const locate = t.mock.fn(async () => nextGlobalPath)
    const createNextManager = () =>
      createExternalAuthorshipManager(storage, () => state, locate)
    const nextManager = createNextManager()
    await nextManager.synchronize()
    assert.ok((await readFile(globalPath, 'utf8')).includes(managedFile))
    assert.deepEqual(await readFile(nextGlobalPath), original)
    state.settings = {
      ...state.settings,
      identities: [{ ...alice, name: 'Updated Alice' }, bob],
    }
    await nextManager.synchronize({ applyGlobalConfig: true })
    await createNextManager().synchronize({ applyGlobalConfig: true })
    assert.equal(locate.mock.callCount(), 0)
    assert.equal(await git(['config', 'user.name']), 'Updated Alice')
    assert.deepEqual(await readFile(nextGlobalPath), original)
    assert.deepEqual(await readdir(nextHome), ['.gitconfig'])

    state.settings = { ...state.settings, manageExternalApplications: false }
    await nextManager.synchronize()
    assert.deepEqual(await readFile(globalPath), original)
    await assert.rejects(lstat(join(home, managedDirectory)), {
      code: 'ENOENT',
    })
    assert.deepEqual(await readFile(nextGlobalPath), original)
    assert.equal(locate.mock.callCount(), 0)

    state.settings = { ...state.settings, manageExternalApplications: true }
    await nextManager.synchronize({ applyGlobalConfig: true })
    assert.equal(locate.mock.callCount(), 1)
    assert.ok((await readFile(nextGlobalPath, 'utf8')).includes(managedFile))
    assert.equal(
      await git(['config', 'user.name'], initial.path, nextGlobalPath),
      'Updated Alice'
    )
    state.settings = { ...state.settings, manageExternalApplications: false }
    await nextManager.synchronize()
    assert.deepEqual(await readdir(nextHome), ['.gitconfig'])
    assert.deepEqual(await readFile(nextGlobalPath), original)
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

  for (const emptyDirectory of [false, true]) {
    it(`uses saved routing for an unavailable repository with missing=false and directory present=${emptyDirectory}`, async t => {
      const { manager, state, createManager, home, initial, storage, git } =
        await setup(t)
      await manager.synchronize()
      const originalRoutes = JSON.parse(
        storage.getItem('external-authorship-installation') ?? '{}'
      ).routes
      const moved = join(home, 'offline-repository')
      await rename(initial.path, moved)
      if (emptyDirectory) {
        await mkdir(initial.path)
      }
      const other = await setupEmptyRepository(t)
      state.repositories = [
        assigned(initial.path),
        assigned(other.path, 2, 'bob'),
      ]
      const warning = t.mock.method(log, 'warn')
      const restarted = createManager()
      await restarted.synchronize()
      assert.equal(await git(['config', 'user.name'], other.path), bob.name)
      assert.deepEqual(
        JSON.parse(storage.getItem('external-authorship-installation') ?? '{}')
          .routes[0],
        originalRoutes[0]
      )
      assert.equal(warning.mock.callCount(), 1)
      await restarted.synchronize()
      assert.equal(warning.mock.callCount(), 1)
      state.settings = { ...state.settings, manageExternalApplications: false }
      await restarted.synchronize()
      assert.equal(await git(['config', 'user.name'], other.path), 'Original')
      await mkdir(initial.path, { recursive: true })
    })
  }

  it('surfaces unrelated Git failures rather than silently using saved routing', async t => {
    const { manager, createManager, initial } = await setup(t)
    await manager.synchronize()
    await writeFile(join(initial.path, '.git', 'config'), '[invalid')
    await assert.rejects(createManager().synchronize(), /bad config line/)
  })

  for (const savedRoute of [true, false]) {
    it(`does not use an enclosing checkout for a deinitialized submodule with saved routing=${savedRoute}`, async t => {
      const { manager, state, createManager, initial, storage, home, git } =
        await setup(t)
      const source = await setupEmptyRepository(t)
      await git(['commit', '--allow-empty', '-m', 'Initial'], source.path)
      await git([
        '-c',
        'protocol.file.allow=always',
        'submodule',
        'add',
        '--',
        source.path,
        'nested',
      ])
      await git(['commit', '-am', 'Add submodule'])
      const nested = join(initial.path, 'nested')
      state.repositories = [
        assigned(initial.path, 1, 'bob'),
        assigned(nested, 2, 'alice'),
      ]
      if (savedRoute) {
        await manager.synchronize()
        assert.equal(await git(['config', 'user.name'], nested), alice.name)
      }
      const installation = storage.getItem('external-authorship-installation')
      await git(['submodule', 'deinit', '-f', '--', 'nested'])
      const linked = join(home, 'parent-worktree')
      await git(['worktree', 'add', '--detach', linked, 'HEAD'])
      const warning = t.mock.method(log, 'warn')
      if (savedRoute) {
        await createManager().synchronize()
        assert.equal(
          storage.getItem('external-authorship-installation'),
          installation
        )
        assert.equal(await git(['config', 'user.name']), bob.name)
        assert.equal(await git(['config', 'user.name'], linked), bob.name)
      } else {
        await assert.rejects(
          createManager().synchronize(),
          /Locate 'test' before enabling external authorship/
        )
        assert.equal(await git(['config', 'user.name']), 'Original')
        assert.equal(await git(['config', 'user.name'], linked), 'Original')
      }
      assert.equal(warning.mock.callCount(), 1)
    })
  }

  it('resolves a symlinked checkout root without treating it as an enclosing checkout', async t => {
    const { manager, state, home, initial, git } = await setup(t)
    const linked = join(home, 'repository-link')
    await symlink(initial.path, linked, __WIN32__ ? 'junction' : 'dir')
    state.repositories = [assigned(linked)]
    await manager.synchronize()
    assert.equal(await git(['config', 'user.name'], linked), alice.name)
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
    const special = join(home, __WIN32__ ? 'repo [a]' : 'repo [a]*?')
    await rename(initial.path, special)
    await mkdir(initial.path)
    state.repositories = [assigned(special)]
    await manager.synchronize()
    assert.equal(await git(['config', 'user.name'], special), alice.name)
    const neighbor = await setupEmptyRepository(t)
    assert.equal(await git(['config', 'user.name'], neighbor.path), 'Original')
  })

  it(
    'matches tabs, quotes, and backslashes in repository paths without affecting a neighbor',
    { skip: __WIN32__ },
    async t => {
      const { manager, state, home, initial, git } = await setup(t)
      const special = join(home, 'repo\t"work"\\name')
      const neighborPath = special.replace(/\t/g, 't')
      const neighbor = await setupEmptyRepository(t)
      await rename(initial.path, special)
      await rename(neighbor.path, neighborPath)
      await mkdir(initial.path)
      await mkdir(neighbor.path)
      state.repositories = [assigned(special)]
      await manager.synchronize()
      assert.equal(await git(['config', 'user.name'], neighborPath), 'Original')
      assert.equal(await git(['config', 'user.name'], special), alice.name)
      assert.equal(await git(['config', 'user.email'], special), alice.email)
    }
  )

  it('covers future linked worktrees and uses the last assigned entry for the entire network', async t => {
    const { manager, state, home, initial, git } = await setup(t)
    await manager.synchronize()
    await git(['commit', '--allow-empty', '-m', 'initial'])
    const linked = join(home, 'linked')
    await git(['worktree', 'add', '-b', 'linked', linked])
    assert.equal(await git(['config', 'user.name'], linked), alice.name)
    state.repositories = [...state.repositories, assigned(linked, 2, 'bob')]
    await manager.synchronize()
    assert.equal(await git(['config', 'user.name'], linked), bob.name)
    assert.equal(await git(['config', 'user.name'], initial.path), bob.name)
    state.repositories = [state.repositories[1], state.repositories[0]]
    await manager.synchronize()
    assert.equal(await git(['config', 'user.name'], linked), alice.name)
    assert.equal(await git(['config', 'user.name'], initial.path), alice.name)
    state.repositories = [assigned(initial.path), assigned(linked, 2, null)]
    await manager.synchronize()
    assert.equal(await git(['config', 'user.name'], linked), alice.name)
    assert.equal(await git(['config', 'user.name'], initial.path), alice.name)
    const future = join(home, 'future')
    await git(['worktree', 'add', '-b', 'future', future])
    assert.equal(await git(['config', 'user.name'], future), alice.name)
    state.repositories = [assigned(linked, 2, 'bob')]
    await manager.synchronize()
    assert.equal(await git(['config', 'user.name'], initial.path), bob.name)
    assert.equal(await git(['config', 'user.name'], future), bob.name)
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
    const { manager, createManager, home, globalPath } = await setup(t)
    const original = await readFile(globalPath)
    const router = join(home, managedFile)
    await manager.synchronize()
    const installed = await readFile(globalPath)
    await writeFile(router, 'user-owned file')
    await assert.rejects(createManager().synchronize(), /unrecognized file/)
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
    await unlink(`${globalPath}.lock`)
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
    const { manager, createManager, home, globalPath, state } = await setup(t)
    const original = await readFile(globalPath)
    await manager.synchronize()
    const userFile = join(home, 'user-owned')
    await writeFile(userFile, 'original')
    const router = join(home, managedFile)
    await rename(router, join(home, 'saved-router'))
    await symlink(userFile, router)
    await assert.rejects(
      createManager().synchronize(),
      /regular configuration file/
    )
    assert.equal(await readFile(userFile, 'utf8'), 'original')
    assert.ok((await readFile(globalPath, 'utf8')).includes(managedFile))
    state.settings = { ...state.settings, manageExternalApplications: false }
    await assert.rejects(manager.synchronize(), /regular configuration file/)
    assert.deepEqual(await readFile(globalPath), original)
    assert.equal(await readFile(userFile, 'utf8'), 'original')
    assert.ok((await lstat(router)).isSymbolicLink())
  })

  it('refuses to use an existing unowned directory', async t => {
    const { manager, home, globalPath, state, storage, createManager } =
      await setup(t)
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
    assert.equal(
      storage.getItem('external-authorship-installation') ?? null,
      null
    )
    state.settings = { ...state.settings, manageExternalApplications: false }
    await manager.synchronize()
    await createManager().synchronize()
    assert.equal(
      await readFile(join(directory, 'user-file'), 'utf8'),
      'preserve me'
    )
  })

  for (const location of ['home', 'xdg', 'explicit', 'home-and-xdg']) {
    it(`discovers the logical ${location} global config path and preserves its symlink`, async t => {
      const { createExternalAuthorshipManager } = await import(
        '../../src/lib/external-authorship'
      )
      const { home, globalPath, state, storage, git } = await setup(t)
      const original = await readFile(globalPath)
      const physicalDirectory = join(home, 'dotfiles')
      await mkdir(physicalDirectory)
      const physical = join(physicalDirectory, 'config')
      await rename(globalPath, physical)
      const logicalDirectory =
        location === 'xdg' ? join(home, 'xdg', 'git') : home
      await mkdir(logicalDirectory, { recursive: true })
      const logicalPath = join(
        logicalDirectory,
        location === 'xdg'
          ? 'config'
          : location === 'explicit'
          ? 'custom.gitconfig'
          : '.gitconfig'
      )
      await symlink(physical, logicalPath)
      if (location === 'home-and-xdg') {
        await mkdir(join(home, 'xdg', 'git'), { recursive: true })
        await symlink(physical, join(home, 'xdg', 'git', 'config'))
      }
      const previousEnv = process.env
      process.env = {
        ...previousEnv,
        HOME: home,
        XDG_CONFIG_HOME: join(home, 'xdg'),
        GIT_CONFIG_NOSYSTEM: '1',
      }
      if (location === 'explicit') {
        process.env.GIT_CONFIG_GLOBAL = logicalPath
      } else {
        delete process.env.GIT_CONFIG_GLOBAL
      }
      t.after(() => {
        process.env = previousEnv
      })
      const manager = createExternalAuthorshipManager(storage, () => state)
      await manager.synchronize()
      assert.equal(
        await git(['config', 'user.name'], undefined, logicalPath),
        alice.name
      )
      assert.ok((await readFile(physical, 'utf8')).includes(managedFile))
      assert.ok((await lstat(logicalPath)).isSymbolicLink())
      assert.deepEqual(await readdir(physicalDirectory), ['config'])
      assert.equal(
        JSON.parse(storage.getItem('external-authorship-installation') ?? '{}')
          .globalPath,
        logicalPath
      )
      state.settings = { ...state.settings, manageExternalApplications: false }
      await manager.synchronize()
      assert.ok((await lstat(logicalPath)).isSymbolicLink())
      assert.deepEqual(await readFile(physical), original)
      await assert.rejects(lstat(join(logicalDirectory, managedDirectory)), {
        code: 'ENOENT',
      })
    })
  }
})
