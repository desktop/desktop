#!/usr/bin/env node

import { execFileSync, spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const repoRoot =
  process.env.DESKTOP_REPO_ROOT ||
  path.resolve(__dirname, '..', '..', '..', '..')
const daemonScript = path.join(__dirname, 'desktop-daemon.mjs')

const CURRENT_RUN_FILE = path.join(os.tmpdir(), 'desktop-verify-current')
const SEED_FILE_NAME = 'verify-change.txt'
const SEED_FILE_CONTENTS = 'This file should appear in the changes list.'

function fail(message, code = 1) {
  process.stderr.write(`Error: ${message}\n`)
  process.exit(code)
}

function parseFlags(argv) {
  const flags = {}
  const positional = []
  let passthrough = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (passthrough) {
      positional.push(arg)
      continue
    }
    if (arg === '--') {
      passthrough = true
      continue
    }
    if (arg.startsWith('--')) {
      const key = arg.slice(2)
      const next = argv[i + 1]
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next
        i++
      } else {
        flags[key] = true
      }
    } else {
      positional.push(arg)
    }
  }
  return { flags, positional }
}

function getRunDir(runId) {
  return path.join(os.tmpdir(), `dv-${runId}`)
}

function getStateFile(runId) {
  return path.join(getRunDir(runId), 'state.json')
}

function resolveRunId(flags) {
  if (typeof flags['run-id'] === 'string' && flags['run-id'].length > 0) {
    return flags['run-id']
  }
  if (process.env.DESKTOP_VERIFY_RUN_ID) {
    return process.env.DESKTOP_VERIFY_RUN_ID
  }
  if (fs.existsSync(CURRENT_RUN_FILE)) {
    const id = fs.readFileSync(CURRENT_RUN_FILE, 'utf8').trim()
    if (id) return id
  }
  fail('No active verification run. Pass --run-id <id> or run `launch` first.')
}

function loadState(flags) {
  const runId = resolveRunId(flags)
  const stateFile = getStateFile(runId)
  if (!fs.existsSync(stateFile)) {
    fail(`Run state not found at ${stateFile}.`)
  }
  return JSON.parse(fs.readFileSync(stateFile, 'utf8'))
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function listChildPids(pid) {
  try {
    const out = execFileSync('pgrep', ['-P', String(pid)], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    if (!out) return []
    return out
      .split(/\s+/)
      .map(s => Number.parseInt(s, 10))
      .filter(n => Number.isInteger(n) && n > 0)
  } catch {
    return []
  }
}

function collectPidTree(pid, seen = new Set()) {
  if (!Number.isInteger(pid) || pid <= 0 || seen.has(pid)) {
    return []
  }
  seen.add(pid)
  const result = []
  for (const child of listChildPids(pid)) {
    result.push(...collectPidTree(child, seen))
  }
  result.push(pid)
  return result
}

async function killPidTree(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], {
      stdio: 'ignore',
      windowsHide: true,
    })
    return
  }
  const tree = collectPidTree(pid)
  for (const p of tree) {
    try {
      process.kill(p, 'SIGTERM')
    } catch {
      // already gone
    }
  }
  const deadline = Date.now() + 5000
  while (Date.now() < deadline && tree.some(isPidAlive)) {
    await new Promise(r => setTimeout(r, 200))
  }
  for (const p of new Set([...tree, ...collectPidTree(pid)])) {
    if (isPidAlive(p)) {
      try {
        process.kill(p, 'SIGKILL')
      } catch {
        // ignore
      }
    }
  }
}

function getIsolatedGitEnv(homeDir) {
  const appDataDir = path.join(homeDir, '.appdata')
  const localAppDataDir = path.join(homeDir, '.localappdata')
  return {
    ...process.env,
    HOME: homeDir,
    USERPROFILE: homeDir,
    APPDATA: appDataDir,
    LOCALAPPDATA: localAppDataDir,
    NODE_ENV: 'production',
    GIT_CONFIG_GLOBAL: path.join(homeDir, '.gitconfig'),
    GIT_CONFIG_SYSTEM: path.join(homeDir, '.gitconfig-system'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
    COPILOT_DISABLE_KEYTAR: '1',
    XDG_CONFIG_HOME: path.join(homeDir, '.config'),
    SSH_AUTH_SOCK: '',
    GIT_SSH_COMMAND: 'false',
  }
}

function initIsolatedHome(homeDir, documentsDir) {
  fs.mkdirSync(homeDir, { recursive: true })
  fs.mkdirSync(documentsDir, { recursive: true })
  fs.mkdirSync(path.join(homeDir, '.config'), { recursive: true })
  fs.mkdirSync(path.join(homeDir, '.appdata'), { recursive: true })
  fs.mkdirSync(path.join(homeDir, '.localappdata'), { recursive: true })
  const globalGitConfig = path.join(homeDir, '.gitconfig')
  if (!fs.existsSync(globalGitConfig)) {
    fs.writeFileSync(
      globalGitConfig,
      [
        '[init]',
        '\tdefaultBranch = main',
        '[core]',
        '\tautocrlf = false',
        '\tlongpaths = true',
        '',
      ].join('\n'),
      'utf8'
    )
  }
  const systemGitConfig = path.join(homeDir, '.gitconfig-system')
  if (!fs.existsSync(systemGitConfig)) {
    fs.writeFileSync(systemGitConfig, '', 'utf8')
  }
}

const VALID_FIXTURES = new Set([
  'basic',
  'conflict',
  'branch-conflict',
  'stashed',
  'diff-edge-cases',
  'history-multi',
  'diverged',
  'hook-failing',
  'push-failing',
  'github-repo',
])

function seedRepository(repoDir, env, fixture = 'basic') {
  if (!VALID_FIXTURES.has(fixture)) {
    fail(
      `Unknown --fixture "${fixture}". Valid values: ${[...VALID_FIXTURES].join(
        ', '
      )}`
    )
  }

  fs.mkdirSync(repoDir, { recursive: true })
  const runGit = (args, cwd = repoDir, allowFail = false) => {
    const res = spawnSync('git', args, {
      cwd,
      env,
      encoding: 'utf8',
      windowsHide: true,
    })
    if (!allowFail && res.status !== 0) {
      fail(`git ${args.join(' ')} failed: ${(res.stderr || '').trim()}`)
    }
    return res
  }

  runGit(['init', '-b', 'main'])
  runGit(['config', 'user.name', 'GitHub Desktop Verify'])
  runGit(['config', 'user.email', 'desktop-verify@example.com'])
  fs.writeFileSync(
    path.join(repoDir, 'README.md'),
    '# GitHub Desktop Verify Repo\n'
  )
  runGit(['add', 'README.md'])
  runGit(['commit', '-m', 'Initial commit'])

  if (fixture === 'basic') {
    fs.writeFileSync(
      path.join(repoDir, SEED_FILE_NAME),
      `${SEED_FILE_CONTENTS}\n`
    )
    return
  }

  if (fixture === 'conflict' || fixture === 'branch-conflict') {
    fs.writeFileSync(
      path.join(repoDir, 'shared.txt'),
      'line 1\noriginal value\nline 3\n'
    )
    runGit(['add', 'shared.txt'])
    runGit(['commit', '-m', 'Add shared base file'])

    runGit(['checkout', '-b', 'feature-conflict'])
    fs.writeFileSync(
      path.join(repoDir, 'shared.txt'),
      'line 1\nfeature value\nline 3\n'
    )
    runGit(['add', 'shared.txt'])
    runGit(['commit', '-m', 'Feature conflicting change'])

    runGit(['checkout', 'main'])
    if (fixture === 'branch-conflict') {
      runGit(['checkout', '-b', 'feature-clean'])
      fs.writeFileSync(
        path.join(repoDir, 'clean.txt'),
        'clean mergeable change\n'
      )
      runGit(['add', 'clean.txt'])
      runGit(['commit', '-m', 'Clean feature commit'])
      runGit(['checkout', 'main'])
    }
    fs.writeFileSync(
      path.join(repoDir, 'shared.txt'),
      'line 1\nmain value\nline 3\n'
    )
    runGit(['add', 'shared.txt'])
    runGit(['commit', '-m', 'Main conflicting change'])

    if (fixture === 'conflict') {
      runGit(['merge', 'feature-conflict'], repoDir, true)
    }
    return
  }

  if (fixture === 'stashed') {
    fs.writeFileSync(
      path.join(repoDir, 'notes.txt'),
      'original line 1\noriginal line 2\n'
    )
    runGit(['add', 'notes.txt'])
    runGit(['commit', '-m', 'Add notes baseline'])
    fs.writeFileSync(
      path.join(repoDir, 'notes.txt'),
      'stashed line 1\noriginal line 2\n'
    )
    runGit(['stash', 'push', '-m', '!!GitHub_Desktop<main>'])
    return
  }

  if (fixture === 'diff-edge-cases') {
    runGit(['config', 'core.autocrlf', 'input'])
    runGit([
      'config',
      'core.fileMode',
      process.platform === 'win32' ? 'false' : 'true',
    ])
    fs.writeFileSync(
      path.join(repoDir, 'crlf-file.txt'),
      'first line\nsecond line\nthird line\n'
    )
    fs.writeFileSync(
      path.join(repoDir, 'bidi-file.txt'),
      'const access = "user";\n'
    )
    const longLines = Array.from(
      { length: 120 },
      (_, idx) => `line ${String(idx + 1).padStart(3, '0')}: unchanged content`
    )
    fs.writeFileSync(
      path.join(repoDir, 'long-context.txt'),
      `${longLines.join('\n')}\n`
    )
    const modeFile = path.join(repoDir, 'mode-only.sh')
    fs.writeFileSync(modeFile, '#!/bin/sh\necho hello\n', { mode: 0o644 })
    const redPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    )
    const bluePng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPj/HwADBwIAMCbHYQAAAABJRU5ErkJggg==',
      'base64'
    )
    fs.writeFileSync(path.join(repoDir, 'modified-image.png'), redPng)
    runGit(['add', '.'])
    runGit(['commit', '-m', 'Add diff edge cases baseline'])

    fs.writeFileSync(
      path.join(repoDir, 'crlf-file.txt'),
      'first line\r\nsecond line updated\r\nthird line\r\n'
    )
    fs.writeFileSync(
      path.join(repoDir, 'bidi-file.txt'),
      'const access = "user"; // \u202eCheck if admin\u202c\n'
    )
    const editedLong = [...longLines]
    editedLong[4] = 'line 005: modified near top'
    editedLong[24] = 'line 025: modified after short gap'
    editedLong[114] = 'line 115: modified near bottom'
    fs.writeFileSync(
      path.join(repoDir, 'long-context.txt'),
      `${editedLong.join('\n')}\n`
    )
    if (process.platform === 'win32') {
      runGit(['update-index', '--chmod=+x', 'mode-only.sh'])
    } else {
      fs.chmodSync(modeFile, 0o755)
    }
    fs.writeFileSync(path.join(repoDir, 'modified-image.png'), bluePng)
    return
  }

  if (fixture === 'history-multi') {
    for (const label of ['a', 'b', 'c', 'd']) {
      fs.writeFileSync(
        path.join(repoDir, `file-${label}.txt`),
        `content for ${label}\n`
      )
      runGit(['add', `file-${label}.txt`])
      runGit(['commit', '-m', `Add file-${label}.txt`])
    }
    return
  }

  if (fixture === 'hook-failing') {
    const hookPath = path.join(repoDir, '.git', 'hooks', 'pre-commit')
    fs.writeFileSync(
      hookPath,
      '#!/bin/sh\necho "Simulated pre-commit hook failure" >&2\nexit 1\n',
      { mode: 0o755 }
    )
    fs.writeFileSync(
      path.join(repoDir, SEED_FILE_NAME),
      `${SEED_FILE_CONTENTS}\n`
    )
    return
  }

  if (fixture === 'github-repo') {
    const bareDir = `${repoDir}-remote.git`
    fs.rmSync(bareDir, { recursive: true, force: true })
    fs.mkdirSync(bareDir, { recursive: true })
    runGit(['init', '--bare', '-b', 'main'], bareDir)
    const repoName = path.basename(repoDir)
    runGit([
      'remote',
      'add',
      'origin',
      `https://github.com/desktop-qa-user/${repoName}.git`,
    ])
    runGit(['config', 'remote.origin.pushurl', bareDir])
    runGit(['push', '-u', 'origin', 'main'])
    const mainSha = runGit(['rev-parse', 'HEAD']).stdout.trim()
    runGit(['update-ref', 'refs/remotes/origin/main', mainSha])

    runGit(['checkout', '-b', 'feature-pr'])
    fs.writeFileSync(path.join(repoDir, 'feature.ts'), 'export const pr = 1\n')
    runGit(['add', 'feature.ts'])
    runGit(['commit', '-m', 'Add PR feature'])
    runGit(['push', '-u', 'origin', 'feature-pr'])
    const prSha = runGit(['rev-parse', 'HEAD']).stdout.trim()
    runGit(['update-ref', 'refs/remotes/origin/feature-pr', prSha])
    fs.writeFileSync(
      path.join(repoDir, SEED_FILE_NAME),
      `${SEED_FILE_CONTENTS}\n`
    )
    return
  }

  if (fixture === 'diverged' || fixture === 'push-failing') {
    const remoteDir = `${repoDir}-remote.git`
    fs.rmSync(remoteDir, { recursive: true, force: true })
    fs.mkdirSync(remoteDir, { recursive: true })
    runGit(['init', '--bare', '-b', 'main'], remoteDir)
    runGit(['remote', 'add', 'origin', remoteDir])
    runGit(['push', '-u', 'origin', 'main'])

    if (fixture === 'push-failing') {
      const hookPath = path.join(remoteDir, 'hooks', 'pre-receive')
      fs.writeFileSync(
        hookPath,
        '#!/bin/sh\necho "Simulated remote push rejection" >&2\nexit 1\n',
        { mode: 0o755 }
      )
      fs.writeFileSync(
        path.join(repoDir, SEED_FILE_NAME),
        `${SEED_FILE_CONTENTS}\n`
      )
      return
    }

    const remoteClone = `${repoDir}-remote-seed`
    fs.rmSync(remoteClone, { recursive: true, force: true })
    runGit(['clone', remoteDir, remoteClone], path.dirname(repoDir))
    runGit(['config', 'user.name', 'Remote Collaborator'], remoteClone)
    runGit(['config', 'user.email', 'remote@example.com'], remoteClone)
    fs.writeFileSync(path.join(remoteClone, 'remote.txt'), 'remote change\n')
    runGit(['add', 'remote.txt'], remoteClone)
    runGit(['commit', '-m', 'Remote commit'], remoteClone)
    runGit(['push', 'origin', 'main'], remoteClone)
    fs.rmSync(remoteClone, { recursive: true, force: true })

    fs.writeFileSync(path.join(repoDir, 'local.txt'), 'local change\n')
    runGit(['add', 'local.txt'])
    runGit(['commit', '-m', 'Local commit'])
  }
}

function callDaemon(state, action, payload = {}, timeoutMs = 60000) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload)
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: state.controlPort,
        path: `/${action}`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          Authorization: `Bearer ${state.controlToken}`,
        },
        timeout: timeoutMs,
      },
      res => {
        const chunks = []
        res.on('data', c => chunks.push(c))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let parsed
          try {
            parsed = text ? JSON.parse(text) : {}
          } catch {
            reject(new Error(`Invalid JSON from daemon: ${text}`))
            return
          }
          if (res.statusCode && res.statusCode >= 400) {
            reject(
              new Error(parsed.error ?? `Daemon returned ${res.statusCode}`)
            )
            return
          }
          resolve(parsed)
        })
      }
    )
    req.on('error', reject)
    req.on('timeout', () => {
      req.destroy(
        new Error(`Daemon call '${action}' timed out after ${timeoutMs}ms`)
      )
    })
    req.write(body)
    req.end()
  })
}

async function cmdLaunch(flags) {
  const entryPoint = path.join(repoRoot, 'out', 'main.js')
  if (!fs.existsSync(entryPoint)) {
    fail(
      `Unpackaged build not found at ${entryPoint}. Build first with: npm run test:e2e:build:unpackaged`
    )
  }
  const indexHtmlPath = path.join(repoRoot, 'out', 'index.html')
  if (
    fs.existsSync(indexHtmlPath) &&
    fs
      .readFileSync(indexHtmlPath, 'utf8')
      .includes('localhost:3000/build/renderer.js')
  ) {
    fail(
      `out/ contains a dev build referencing localhost:3000. Rebuild unpackaged bundle with: npm run test:e2e:build:unpackaged`
    )
  }

  const runId =
    typeof flags['run-id'] === 'string'
      ? flags['run-id']
      : crypto.randomBytes(4).toString('hex')
  const runDir = getRunDir(runId)
  const userDataDir = path.join(runDir, 'user-data')
  const homeDir = path.join(runDir, 'home')
  const documentsDir = path.join(homeDir, 'Documents')
  const repoDir = path.join(runDir, 'repo')
  const logFile = path.join(runDir, 'daemon.log')
  const configFile = path.join(runDir, 'daemon-config.json')
  const stateFile = getStateFile(runId)
  const evidenceDir =
    typeof flags['evidence-dir'] === 'string'
      ? path.resolve(flags['evidence-dir'])
      : path.join(os.tmpdir(), `desktop-verify-evidence-${runId}`)

  const windowWidth =
    typeof flags.width === 'string' && Number.parseInt(flags.width, 10) > 0
      ? Number.parseInt(flags.width, 10)
      : 1280
  const windowHeight =
    typeof flags.height === 'string' && Number.parseInt(flags.height, 10) > 0
      ? Number.parseInt(flags.height, 10)
      : 800

  try {
    fs.mkdirSync(runDir, { mode: 0o700 })
  } catch (err) {
    if (err?.code === 'EEXIST') {
      throw new Error(
        `Run ID "${runId}" already exists at ${runDir}. Stop/clean up the existing run first or pass a different --run-id.`
      )
    }
    throw err
  }
  fs.mkdirSync(userDataDir, { recursive: true })
  // Pre-seed electron-window-state before BrowserWindow is constructed so frame 0
  // matches recordVideo.size (preventing 960x660 -> 1280x800 grey border padding).
  fs.writeFileSync(
    path.join(userDataDir, 'window-state.json'),
    JSON.stringify({
      width: windowWidth,
      height: windowHeight,
      x: 100,
      y: 100,
      isMaximized: false,
      isFullScreen: false,
    })
  )
  initIsolatedHome(homeDir, documentsDir)
  fs.mkdirSync(evidenceDir, { recursive: true })

  const gitEnv = getIsolatedGitEnv(homeDir)
  const fixture = typeof flags.fixture === 'string' ? flags.fixture : 'basic'
  if (!flags['no-seed']) {
    seedRepository(repoDir, gitEnv, fixture)
  }

  let seedAccount = null
  if (flags['seed-account'] === true) {
    seedAccount = {
      login: 'desktop-qa-user',
      email: 'desktop-qa@example.com',
      name: 'Desktop QA User',
      token: 'e2e-mock-oauth-token',
      plan: 'pro',
    }
  } else if (typeof flags['seed-account'] === 'string') {
    try {
      const parsed = JSON.parse(flags['seed-account'])
      seedAccount = {
        login: parsed.login ?? 'desktop-qa-user',
        email: parsed.email ?? 'desktop-qa@example.com',
        name: parsed.name ?? 'Desktop QA User',
        token: parsed.token ?? 'e2e-mock-oauth-token',
        ...(parsed.endpoint ? { endpoint: parsed.endpoint } : {}),
        plan: parsed.plan ?? 'pro',
      }
    } catch (e) {
      fail(`Invalid JSON for --seed-account: ${e.message}`)
    }
  }

  const addRepoPaths = []
  if (typeof flags['add-repos'] === 'string') {
    for (const p of flags['add-repos']
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)) {
      addRepoPaths.push(path.resolve(p))
    }
  }
  const autoOnboard =
    flags['auto-onboard'] === true ||
    addRepoPaths.length > 0 ||
    seedAccount !== null
  if (!flags['no-seed'] && autoOnboard && !addRepoPaths.includes(repoDir)) {
    addRepoPaths.unshift(repoDir)
  }

  const useMockApi =
    flags['mock-api'] === true ||
    seedAccount !== null ||
    typeof flags['mock-preset'] === 'string' ||
    flags['mock-copilot'] === true
  const useMockCopilot =
    flags['mock-copilot'] === true || typeof flags['copilot-mode'] === 'string'

  const daemonConfig = {
    runId,
    entryPoint,
    buildMtimeMs: fs.statSync(entryPoint).mtimeMs,
    runDir,
    userDataDir,
    homeDir,
    documentsDir,
    repoDir: flags['no-seed'] ? null : repoDir,
    fixture: flags['no-seed'] ? null : fixture,
    evidenceDir,
    logFile,
    stateFile,
    gitEnv,
    seedAccount,
    addRepoPaths,
    cliOpenRepoPath: !flags['no-seed'] && !autoOnboard ? repoDir : null,
    useMockApi,
    useMockCopilot,
    mockPreset:
      typeof flags['mock-preset'] === 'string' ? flags['mock-preset'] : null,
    copilotMode:
      typeof flags['copilot-mode'] === 'string' ? flags['copilot-mode'] : null,
    updateBehavior:
      typeof flags['update-behavior'] === 'string'
        ? flags['update-behavior']
        : null,
    previewFeatures: flags['preview-features'] === true,
    noEditors: flags['no-editors'] === true,
    skipAccountRefresh: flags['skip-account-refresh'] === true,
    notificationsPermission:
      typeof flags['notifications-permission'] === 'string'
        ? flags['notifications-permission']
        : null,
    headless: flags.headed !== true,
    windowWidth,
    windowHeight,
    recordVideo: flags['record-video'] === true,
    trimWelcome: flags['trim-welcome'] === true,
  }

  fs.writeFileSync(configFile, JSON.stringify(daemonConfig, null, 2), {
    mode: 0o600,
  })
  fs.writeFileSync(CURRENT_RUN_FILE, runId)

  const logFd = fs.openSync(logFile, 'w')
  const child = spawn(process.execPath, [daemonScript, configFile], {
    cwd: repoRoot,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', logFd, logFd],
  })
  child.unref()
  fs.closeSync(logFd)

  const deadline = Date.now() + 45000
  while (Date.now() < deadline) {
    if (fs.existsSync(stateFile)) {
      const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
      const publicState = { ...state }
      delete publicState.controlToken
      process.stdout.write(`${JSON.stringify(publicState, null, 2)}\n`)
      return
    }
    if (!isPidAlive(child.pid)) {
      const logTail = fs.existsSync(logFile)
        ? fs.readFileSync(logFile, 'utf8').slice(-1500)
        : ''
      fail(`Daemon exited prematurely.\n${logTail}`)
    }
    await new Promise(r => setTimeout(r, 200))
  }

  await killPidTree(child.pid)
  const logTail = fs.existsSync(logFile)
    ? fs.readFileSync(logFile, 'utf8').slice(-1500)
    : ''
  fail(`Timed out waiting for desktop-daemon readiness.\n${logTail}`)
}

async function cmdDoctor(flags) {
  const state = loadState(flags)
  if (!isPidAlive(state.daemonPid)) {
    const result = {
      runId: state.runId,
      pid: state.pid,
      daemonPid: state.daemonPid,
      pidAlive: isPidAlive(state.pid),
      daemonAlive: false,
      healthy: false,
    }
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    process.exit(1)
  }
  const checks = await callDaemon(state, 'doctor', {})
  process.stdout.write(`${JSON.stringify(checks, null, 2)}\n`)
  if (!checks.healthy) {
    process.exit(1)
  }
}

async function cmdGit(flags, positional) {
  const state = loadState(flags)
  if (!state.repoDir || !fs.existsSync(state.repoDir)) {
    fail('No seeded repository directory for this run.')
  }
  const env = getIsolatedGitEnv(state.homeDir)
  try {
    const output = execFileSync('git', positional, {
      cwd: state.repoDir,
      env,
      encoding: 'utf8',
      windowsHide: true,
    })
    process.stdout.write(output)
    if (flags.refresh === true) {
      await callDaemon(state, 'refresh', {}).catch(() => {})
    }
  } catch (err) {
    if (err.stdout) process.stdout.write(err.stdout)
    if (err.stderr) process.stderr.write(err.stderr)
    process.exit(typeof err.status === 'number' ? err.status : 1)
  }
}

async function cmdCleanup(flags) {
  const state = loadState(flags)
  let videoPath = null
  let rawVideoPath = null
  let trimmedSec = null
  if (isPidAlive(state.daemonPid)) {
    try {
      const res = await callDaemon(
        state,
        'shutdown',
        {
          trimWelcome: flags['trim-welcome'] === true,
          transcode: flags['no-mp4'] !== true,
        },
        45000
      )
      videoPath = res.videoPath ?? null
      rawVideoPath = res.rawVideoPath ?? null
      trimmedSec = res.trimmedSec ?? null
    } catch {
      // fall through to PID-tree kill
    }
    const deadline = Date.now() + 5000
    while (Date.now() < deadline && isPidAlive(state.daemonPid)) {
      await new Promise(r => setTimeout(r, 150))
    }
  }
  await killPidTree(state.pid)
  await killPidTree(state.daemonPid)

  fs.rmSync(state.runDir, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 150,
  })

  if (fs.existsSync(CURRENT_RUN_FILE)) {
    const current = fs.readFileSync(CURRENT_RUN_FILE, 'utf8').trim()
    if (current === state.runId) {
      fs.rmSync(CURRENT_RUN_FILE, { force: true })
    }
  }

  process.stdout.write(
    `${JSON.stringify(
      {
        ok: true,
        runId: state.runId,
        killedPid: state.pid,
        killedDaemonPid: state.daemonPid,
        removedRunDir: state.runDir,
        preservedEvidenceDir: state.evidenceDir,
        ...(videoPath ? { videoPath } : {}),
        ...(rawVideoPath && rawVideoPath !== videoPath ? { rawVideoPath } : {}),
        ...(trimmedSec !== null ? { trimmedSec } : {}),
      },
      null,
      2
    )}\n`
  )
}

async function main() {
  const [command, ...rest] = process.argv.slice(2)
  if (!command || command === '--help' || command === '-h') {
    process.stdout.write(
      [
        'Usage: control-desktop.mjs <command> [options]',
        '',
        'Commands:',
        '  launch [--run-id <id>] [--evidence-dir <dir>] [--no-seed] [--fixture <name>] [--preview-features]',
        '         [--auto-onboard] [--add-repos <p1,p2>] [--seed-account [json]]',
        '         [--mock-api] [--mock-copilot] [--mock-preset <p>] [--copilot-mode <m>] [--update-behavior <b>]',
        '         [--no-editors] [--skip-account-refresh] [--notifications-permission <p>] [--width <px>] [--height <px>] [--record-video] [--trim-welcome] [--headed]',
        '  doctor [--run-id <id>]',
        '  complete-welcome [--run-id <id>] [--name <name>] [--email <email>]',
        '  click [--run-id <id>] (--selector <css> | --role <role> [--name <name>] | --text <text>) [--first] [--button left|right|middle] [--click-count <n>] [--modifiers <m1,m2>]',
        '  fill [--run-id <id>] (--selector <css> | --role <role> [--name <name>]) --value <text> [--react]',
        '  press [--run-id <id>] --key <key>',
        '  hover [--run-id <id>] (--selector <css> | --role <role> [--name <name>] | --text <text>) [--first] [--force]',
        '  select [--run-id <id>] (--selector <css> | --role <role> [--name <name>]) --option <label-or-value>',
        '  drag [--run-id <id>] --from-selector <css> (--to-selector <css> | --to-text <text>) [--hover-selector <css>] [--position top|center|bottom]',
        '  wait [--run-id <id>] (--selector <css> | --role <role> [--name <name>]) [--state visible|hidden] [--contains <text>] [--first]',
        '  menu [--run-id <id>] <menu-event>',
        '  menu-path [--run-id <id>] <Menu> <Item...>',
        '  context-menu-click [--run-id <id>] <Item...>',
        '  context-menu-close [--run-id <id>]',
        '  oauth-callback [--run-id <id>] [--url <url>]',
        '  trigger-notification [--run-id <id>] --json <userInfoJson> [--permission <granted|denied|default>]',
        '  git-delay [--run-id <id>] --operation <op> --delay-ms <ms> [--skip-calls <n>]',
        '  no-editors [--run-id <id>] --enabled <true|false>',
        '  mock-server [--run-id <id>] --service <github-api|update> [--preset <p>] [--copilot-mode <m>] [--behavior <b>] [--method <M> --route-path <P> --status <S> --body <json> --delay-ms <ms>]',
        '  clipboard [--run-id <id>]',
        '  logs [--run-id <id>] [--since-ms <ms>]',
        '  refresh [--run-id <id>]',
        '  messages [--run-id <id>]',
        '  snapshot [--run-id <id>] [--path <file>]',
        '  screenshot [--run-id <id>] [--path <file>]',
        '  record [--run-id <id>] [--path <file>] [--duration-ms <ms>] [--fps <n>]',
        '  git [--run-id <id>] [--refresh] -- <git-args...>',
        '  cleanup [--run-id <id>] [--trim-welcome] [--no-mp4]',
        '',
        `Fixtures (--fixture): ${[...VALID_FIXTURES].join(', ')}`,
        '',
      ].join('\n')
    )
    process.exit(0)
  }

  const { flags, positional } = parseFlags(rest)

  switch (command) {
    case 'launch':
      await cmdLaunch(flags)
      break
    case 'doctor':
      await cmdDoctor(flags)
      break
    case 'git':
      await cmdGit(flags, positional)
      break
    case 'cleanup':
      await cmdCleanup(flags)
      break
    case 'menu': {
      const eventName = positional[0]
      if (!eventName) fail('Provide a menu event name, e.g. `menu show-about`.')
      const res = await callDaemon(loadState(flags), 'menu', {
        event: eventName,
      })
      process.stdout.write(`${JSON.stringify(res)}\n`)
      break
    }
    case 'menu-path': {
      if (positional.length === 0)
        fail('Provide menu labels, e.g. `menu-path "File" "New Repository"`.')
      const res = await callDaemon(loadState(flags), 'menu-path', {
        path: positional,
      })
      process.stdout.write(`${JSON.stringify(res)}\n`)
      break
    }
    case 'context-menu-click': {
      if (positional.length === 0)
        fail(
          'Provide context menu item labels, e.g. `context-menu-click "Copy SHA"`.'
        )
      const res = await callDaemon(loadState(flags), 'context-menu-click', {
        path: positional,
      })
      process.stdout.write(`${JSON.stringify(res)}\n`)
      break
    }
    case 'context-menu-close': {
      const res = await callDaemon(loadState(flags), 'context-menu-close', {})
      process.stdout.write(`${JSON.stringify(res)}\n`)
      break
    }
    case 'trigger-notification': {
      if (typeof flags.json !== 'string') fail('Provide --json <userInfoJson>.')
      const userInfo = JSON.parse(flags.json)
      const res = await callDaemon(loadState(flags), 'trigger-notification', {
        userInfo,
        ...(typeof flags.permission === 'string'
          ? { permission: flags.permission }
          : {}),
        ...(typeof flags.id === 'string' ? { id: flags.id } : {}),
      })
      process.stdout.write(`${JSON.stringify(res)}\n`)
      break
    }
    case 'complete-welcome':
    case 'click':
    case 'fill':
    case 'press':
    case 'hover':
    case 'select':
    case 'drag':
    case 'wait':
    case 'oauth-callback':
    case 'git-delay':
    case 'no-editors':
    case 'mock-server':
    case 'clipboard':
    case 'logs':
    case 'refresh':
    case 'messages':
    case 'snapshot':
    case 'screenshot':
    case 'record': {
      const timeoutMs = command === 'record' ? 120000 : 60000
      const res = await callDaemon(loadState(flags), command, flags, timeoutMs)
      process.stdout.write(`${JSON.stringify(res, null, 2)}\n`)
      break
    }
    default:
      fail(`Unknown command: ${command}`)
  }
}

main().catch(err => {
  fail(err?.stack ?? String(err))
})
