#!/usr/bin/env node

import { execFileSync, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const repoRoot = path.resolve(__dirname, '..', '..', '..', '..')
const require = createRequire(import.meta.url)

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
  return path.join(os.tmpdir(), `desktop-verify-${runId}`)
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
    if (id) {
      return id
    }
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

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(() => resolve(port))
    })
  })
}

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, res => {
      let body = ''
      res.on('data', chunk => {
        body += chunk
      })
      res.on('end', () => {
        try {
          resolve(JSON.parse(body))
        } catch (err) {
          reject(err)
        }
      })
    })
    req.on('error', reject)
    req.setTimeout(3000, () => {
      req.destroy(new Error(`Timed out fetching ${url}`))
    })
  })
}

async function waitForCdp(port, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const version = await fetchJson(`http://127.0.0.1:${port}/json/version`)
      if (version && version.webSocketDebuggerUrl) {
        return version
      }
    } catch {
      // keep polling
    }
    await new Promise(r => setTimeout(r, 250))
  }
  throw new Error(
    `CDP endpoint on 127.0.0.1:${port} did not become ready within ${timeoutMs}ms`
  )
}

function getElectronBinary() {
  const electronPkg = require(path.join(repoRoot, 'node_modules', 'electron'))
  if (typeof electronPkg === 'string' && fs.existsSync(electronPkg)) {
    return electronPkg
  }
  fail(
    'Could not resolve Electron binary from node_modules/electron. Run `npm ci` first.'
  )
}

function getPlaywright() {
  return require(path.join(repoRoot, 'node_modules', 'playwright'))
}

function getIsolatedGitEnv(homeDir) {
  return {
    ...process.env,
    HOME: homeDir,
    NODE_ENV: 'production',
    GIT_CONFIG_GLOBAL: path.join(homeDir, '.gitconfig'),
    GIT_CONFIG_SYSTEM: path.join(homeDir, '.gitconfig-system'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    XDG_CONFIG_HOME: path.join(homeDir, '.config'),
    SSH_AUTH_SOCK: '',
    GIT_SSH_COMMAND: 'false',
    DESKTOP_E2E_UPDATES_URL: 'http://127.0.0.1:51789/update',
  }
}

function seedRepository(repoDir, env) {
  fs.mkdirSync(repoDir, { recursive: true })
  const runGit = args =>
    execFileSync('git', args, { cwd: repoDir, env, stdio: 'ignore' })

  runGit(['init'])
  runGit(['config', 'user.name', 'GitHub Desktop Verify'])
  runGit(['config', 'user.email', 'desktop-verify@example.com'])
  fs.writeFileSync(
    path.join(repoDir, 'README.md'),
    '# GitHub Desktop Verify Repo\n'
  )
  runGit(['add', 'README.md'])
  runGit(['commit', '-m', 'Initial commit'])
  fs.writeFileSync(
    path.join(repoDir, SEED_FILE_NAME),
    `${SEED_FILE_CONTENTS}\n`
  )
}

async function connectMainWindow(state, timeoutMs = 30000) {
  const { chromium } = getPlaywright()
  const browser = await chromium.connectOverCDP(
    `http://127.0.0.1:${state.cdpPort}`
  )
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const contexts = browser.contexts()
    for (const ctx of contexts) {
      for (const page of ctx.pages()) {
        if (page.url().includes('index.html')) {
          return { browser, page }
        }
      }
    }
    await new Promise(r => setTimeout(r, 200))
  }
  await browser.close()
  throw new Error(
    `No Electron main BrowserWindow (index.html) found over CDP within ${timeoutMs}ms.`
  )
}

function buildLocator(page, flags) {
  let loc
  if (typeof flags.selector === 'string') {
    loc = page.locator(flags.selector)
  } else if (typeof flags.role === 'string') {
    const opts = {}
    if (typeof flags.name === 'string') {
      opts.name = flags.name
    }
    if (flags.exact === true) {
      opts.exact = true
    }
    loc = page.getByRole(flags.role, opts)
  } else if (typeof flags.text === 'string') {
    loc = page.getByText(flags.text)
  } else {
    fail(
      'Provide --selector <css>, --role <role> [--name <name>], or --text <text>.'
    )
  }
  return flags.first ? loc.first() : loc
}

async function dismissMoveToApplications(page, timeoutMs = 1500) {
  if (process.platform !== 'darwin') {
    return
  }
  const btn = page.locator(
    'button:has-text("Not Now"), button:has-text("Not now")'
  )
  const visible = await btn
    .waitFor({ state: 'visible', timeout: timeoutMs })
    .then(() => true)
    .catch(() => false)
  if (visible) {
    await btn.click()
    await btn.waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {})
  }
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
  const repoDir = path.join(runDir, 'repo')
  const logFile = path.join(runDir, 'electron.log')
  const evidenceDir =
    typeof flags['evidence-dir'] === 'string'
      ? path.resolve(flags['evidence-dir'])
      : path.join(os.tmpdir(), `desktop-verify-evidence-${runId}`)

  fs.rmSync(runDir, { recursive: true, force: true })
  fs.mkdirSync(userDataDir, { recursive: true })
  fs.mkdirSync(homeDir, { recursive: true })
  fs.mkdirSync(evidenceDir, { recursive: true })

  const env = getIsolatedGitEnv(homeDir)
  if (flags['preview-features'] === true) {
    env.GITHUB_DESKTOP_PREVIEW_FEATURES = '1'
  }
  if (!flags['no-seed']) {
    seedRepository(repoDir, env)
  }

  const cdpPort = await getFreePort()
  const electronBin = getElectronBinary()
  const args = [
    entryPoint,
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${userDataDir}`,
  ]
  if (!flags['no-seed']) {
    args.push(`--cli-open=${repoDir}`)
  }

  const logFd = fs.openSync(logFile, 'w')
  const child = spawn(electronBin, args, {
    cwd: repoRoot,
    env,
    detached: true,
    stdio: ['ignore', logFd, logFd],
  })
  child.unref()
  fs.closeSync(logFd)

  const state = {
    runId,
    pid: child.pid,
    cdpPort,
    runDir,
    userDataDir,
    homeDir,
    repoDir: flags['no-seed'] ? null : repoDir,
    evidenceDir,
    logFile,
    buildPath: entryPoint,
    buildMtimeMs: fs.statSync(entryPoint).mtimeMs,
    launchedAt: new Date().toISOString(),
  }

  fs.writeFileSync(getStateFile(runId), JSON.stringify(state, null, 2))
  fs.writeFileSync(CURRENT_RUN_FILE, runId)

  try {
    await waitForCdp(cdpPort, 30000)
    const { browser, page } = await connectMainWindow(state)
    try {
      await page.waitForFunction(
        () =>
          (document.getElementById('desktop-app-container')?.innerHTML.length ??
            0) > 100,
        null,
        { timeout: 30000 }
      )
    } finally {
      await browser.close()
    }
  } catch (err) {
    fail(
      `Electron launched (PID ${child.pid}) but failed readiness check: ${err.message}. Run cleanup --run-id ${runId} and inspect ${logFile}.`
    )
  }

  process.stdout.write(`${JSON.stringify(state, null, 2)}\n`)
}

async function cmdDoctor(flags) {
  const state = loadState(flags)
  const checks = {
    runId: state.runId,
    pid: state.pid,
    pidAlive: isPidAlive(state.pid),
    cdpPort: state.cdpPort,
    cdpReachable: false,
    buildMatches: false,
    reactMounted: false,
    appErrorVisible: false,
    repoExists: state.repoDir ? fs.existsSync(state.repoDir) : true,
    evidenceDir: state.evidenceDir,
    title: null,
  }

  if (fs.existsSync(state.buildPath)) {
    checks.buildMatches =
      fs.statSync(state.buildPath).mtimeMs === state.buildMtimeMs
  }

  if (checks.pidAlive) {
    try {
      const version = await fetchJson(
        `http://127.0.0.1:${state.cdpPort}/json/version`
      )
      checks.cdpReachable = Boolean(version?.webSocketDebuggerUrl)
      checks.browserVersion = version?.Browser ?? null
    } catch {
      checks.cdpReachable = false
    }
  }

  if (checks.cdpReachable) {
    const { browser, page } = await connectMainWindow(state)
    try {
      checks.title = await page.title()
      checks.reactMounted = await page.evaluate(
        () =>
          (document.getElementById('desktop-app-container')?.innerHTML.length ??
            0) > 100
      )
      checks.appErrorVisible = await page
        .locator('dialog#app-error')
        .isVisible()
        .catch(() => false)
    } finally {
      await browser.close()
    }
  }

  const healthy =
    checks.pidAlive &&
    checks.cdpReachable &&
    checks.buildMatches &&
    checks.reactMounted &&
    !checks.appErrorVisible &&
    checks.repoExists

  checks.healthy = healthy
  process.stdout.write(`${JSON.stringify(checks, null, 2)}\n`)
  if (!healthy) {
    process.exit(1)
  }
}

async function cmdCompleteWelcome(flags) {
  const state = loadState(flags)
  const name =
    typeof flags.name === 'string' ? flags.name : 'GitHub Desktop Verify'
  const email =
    typeof flags.email === 'string' ? flags.email : 'desktop-verify@example.com'

  const { browser, page } = await connectMainWindow(state)
  try {
    const skipButton = page.locator('a.skip-button')
    if (await skipButton.isVisible({ timeout: 5000 }).catch(() => false)) {
      await skipButton.click()
      const nameInput = page.locator('input[placeholder="Your Name"]')
      await nameInput.waitFor({ state: 'visible', timeout: 15000 })
      if ((await nameInput.inputValue()) === '') {
        await nameInput.fill(name)
      }
      const emailInput = page.locator(
        'input[placeholder="your-email@example.com"]'
      )
      if ((await emailInput.inputValue()) === '') {
        await emailInput.fill(email)
      }
      await page.locator('button:has-text("Finish")').click()
      await page.waitForSelector('#welcome', {
        state: 'hidden',
        timeout: 15000,
      })
    }

    await dismissMoveToApplications(page)

    if (state.repoDir) {
      const repoFile = page
        .locator(`//*[contains(normalize-space(), "${SEED_FILE_NAME}")]`)
        .first()
      const addDialog = page.locator('dialog#add-existing-repository')
      const addButton = page
        .locator(
          '//*[contains(normalize-space(), "Add an Existing Repository from your Local Drive") or contains(normalize-space(), "Add an Existing Repository from your local drive")]'
        )
        .first()

      await Promise.race([
        repoFile.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {}),
        addDialog.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {}),
        addButton.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {}),
      ])

      if (!(await repoFile.isVisible().catch(() => false))) {
        if (!(await addDialog.isVisible().catch(() => false))) {
          await addButton.click()
        }
        await addDialog.waitFor({ state: 'visible', timeout: 10000 })
        const pathInput = addDialog.locator(
          'input[placeholder="repository path"]'
        )
        await pathInput.waitFor({ state: 'visible', timeout: 10000 })
        if ((await pathInput.inputValue()) !== state.repoDir) {
          await pathInput.fill(state.repoDir)
        }
        await addDialog
          .locator(
            'button:has-text("Add Repository"), button:has-text("Add repository")'
          )
          .click()
        await repoFile.waitFor({ state: 'visible', timeout: 15000 })
      }
    }

    await dismissMoveToApplications(page, 2500)

    process.stdout.write(
      `${JSON.stringify({ ok: true, repoDir: state.repoDir })}\n`
    )
  } finally {
    await browser.close()
  }
}

async function cmdClick(flags) {
  const state = loadState(flags)
  const timeout = Number(flags.timeout ?? 15000)
  const { browser, page } = await connectMainWindow(state)
  try {
    await dismissMoveToApplications(page, 300)
    const loc = buildLocator(page, flags)
    await loc.waitFor({ state: 'visible', timeout })
    await loc.click({ timeout })
    process.stdout.write(`${JSON.stringify({ ok: true })}\n`)
  } finally {
    await browser.close()
  }
}

async function cmdFill(flags) {
  if (typeof flags.value !== 'string') {
    fail('Provide --value <text>.')
  }
  const state = loadState(flags)
  const timeout = Number(flags.timeout ?? 15000)
  const { browser, page } = await connectMainWindow(state)
  try {
    const loc = buildLocator(page, flags)
    await loc.waitFor({ state: 'visible', timeout })
    if (flags.react === true) {
      await loc.evaluate((el, value) => {
        const proto =
          el instanceof HTMLTextAreaElement
            ? HTMLTextAreaElement.prototype
            : HTMLInputElement.prototype
        Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value)
        el.dispatchEvent(new Event('input', { bubbles: true }))
        el.dispatchEvent(new Event('change', { bubbles: true }))
      }, flags.value)
    } else {
      await loc.fill(flags.value, { timeout })
    }
    process.stdout.write(`${JSON.stringify({ ok: true })}\n`)
  } finally {
    await browser.close()
  }
}

async function cmdPress(flags) {
  if (typeof flags.key !== 'string') {
    fail('Provide --key <key>.')
  }
  const state = loadState(flags)
  const { browser, page } = await connectMainWindow(state)
  try {
    await page.keyboard.press(flags.key)
    process.stdout.write(`${JSON.stringify({ ok: true })}\n`)
  } finally {
    await browser.close()
  }
}

async function cmdWait(flags) {
  const state = loadState(flags)
  const timeout = Number(flags.timeout ?? 15000)
  const waitState = typeof flags.state === 'string' ? flags.state : 'visible'
  const { browser, page } = await connectMainWindow(state)
  try {
    const loc = buildLocator(page, flags)
    await loc.waitFor({ state: waitState, timeout })
    if (typeof flags.contains === 'string') {
      const deadline = Date.now() + timeout
      while (Date.now() < deadline) {
        const text = (await loc.textContent()) ?? ''
        if (text.includes(flags.contains)) {
          process.stdout.write(`${JSON.stringify({ ok: true })}\n`)
          return
        }
        await new Promise(r => setTimeout(r, 200))
      }
      fail(`Element did not contain "${flags.contains}" within ${timeout}ms.`)
    }
    process.stdout.write(`${JSON.stringify({ ok: true })}\n`)
  } finally {
    await browser.close()
  }
}

async function cmdMenu(flags, positional) {
  const eventName = positional[0]
  if (!eventName) {
    fail('Provide a menu event name, e.g. `menu show-about`.')
  }
  const state = loadState(flags)
  const { browser, page } = await connectMainWindow(state)
  try {
    await page.evaluate(ev => {
      require('electron').ipcRenderer.emit('menu-event', {}, ev)
    }, eventName)
    process.stdout.write(`${JSON.stringify({ ok: true, event: eventName })}\n`)
  } finally {
    await browser.close()
  }
}

async function cmdSnapshot(flags) {
  const state = loadState(flags)
  const outPath =
    typeof flags.path === 'string'
      ? path.resolve(flags.path)
      : path.join(state.evidenceDir, `snapshot-${Date.now()}.aria.txt`)
  const { browser, page } = await connectMainWindow(state)
  try {
    const aria = await page.locator('#desktop-app-container').ariaSnapshot()
    fs.mkdirSync(path.dirname(outPath), { recursive: true })
    fs.writeFileSync(outPath, `${aria}\n`)
    process.stdout.write(`${JSON.stringify({ ok: true, path: outPath })}\n`)
  } finally {
    await browser.close()
  }
}

async function cmdScreenshot(flags) {
  const state = loadState(flags)
  const outPath =
    typeof flags.path === 'string'
      ? path.resolve(flags.path)
      : path.join(state.evidenceDir, `screenshot-${Date.now()}.png`)
  const { browser, page } = await connectMainWindow(state)
  try {
    fs.mkdirSync(path.dirname(outPath), { recursive: true })
    await page.screenshot({ path: outPath })
    process.stdout.write(`${JSON.stringify({ ok: true, path: outPath })}\n`)
  } finally {
    await browser.close()
  }
}

async function cmdRecord(flags) {
  const state = loadState(flags)
  const durationMs = Number(flags['duration-ms'] ?? 3000)
  const fps = Number(flags.fps ?? 4)
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    fail('--duration-ms must be a positive number.')
  }
  if (!Number.isFinite(fps) || fps <= 0) {
    fail('--fps must be a positive number.')
  }
  const outPath =
    typeof flags.path === 'string'
      ? path.resolve(flags.path)
      : path.join(state.evidenceDir, `recording-${Date.now()}.mp4`)
  const framesDir = path.join(state.runDir, `record-frames-${Date.now()}`)
  fs.mkdirSync(framesDir, { recursive: true })
  fs.mkdirSync(path.dirname(outPath), { recursive: true })

  const { browser, page } = await connectMainWindow(state)
  try {
    const intervalMs = Math.round(1000 / fps)
    const frameCount = Math.max(1, Math.round(durationMs / intervalMs))
    for (let i = 0; i < frameCount; i++) {
      const framePath = path.join(
        framesDir,
        `frame-${String(i).padStart(4, '0')}.png`
      )
      await page.screenshot({ path: framePath })
      if (i + 1 < frameCount) {
        await new Promise(r => setTimeout(r, intervalMs))
      }
    }
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-framerate',
        String(fps),
        '-i',
        path.join(framesDir, 'frame-%04d.png'),
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-vf',
        'pad=ceil(iw/2)*2:ceil(ih/2)*2',
        outPath,
      ],
      { stdio: 'pipe' }
    )
    process.stdout.write(
      `${JSON.stringify({ ok: true, path: outPath, frames: frameCount, fps })}\n`
    )
  } finally {
    await browser.close()
    fs.rmSync(framesDir, { recursive: true, force: true })
  }
}

function cmdGit(flags, positional) {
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
    })
    process.stdout.write(output)
  } catch (err) {
    if (err.stdout) {
      process.stdout.write(err.stdout)
    }
    if (err.stderr) {
      process.stderr.write(err.stderr)
    }
    process.exit(typeof err.status === 'number' ? err.status : 1)
  }
}

async function cmdCleanup(flags) {
  const state = loadState(flags)
  if (isPidAlive(state.pid)) {
    try {
      process.kill(state.pid, 'SIGTERM')
    } catch {
      // already gone
    }
    const deadline = Date.now() + 5000
    while (Date.now() < deadline && isPidAlive(state.pid)) {
      await new Promise(r => setTimeout(r, 200))
    }
    if (isPidAlive(state.pid)) {
      try {
        process.kill(state.pid, 'SIGKILL')
      } catch {
        // ignore
      }
    }
  }

  fs.rmSync(state.runDir, { recursive: true, force: true })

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
        removedRunDir: state.runDir,
        preservedEvidenceDir: state.evidenceDir,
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
        '  launch [--run-id <id>] [--evidence-dir <dir>] [--no-seed] [--preview-features]',
        '  doctor [--run-id <id>]',
        '  complete-welcome [--run-id <id>] [--name <name>] [--email <email>]',
        '  click [--run-id <id>] (--selector <css> | --role <role> [--name <name>] | --text <text>) [--first]',
        '  fill [--run-id <id>] (--selector <css> | --role <role> [--name <name>]) --value <text> [--react]',
        '  press [--run-id <id>] --key <key>',
        '  wait [--run-id <id>] (--selector <css> | --role <role> [--name <name>]) [--state visible|hidden] [--contains <text>]',
        '  menu [--run-id <id>] <menu-event>',
        '  snapshot [--run-id <id>] [--path <file>]',
        '  screenshot [--run-id <id>] [--path <file>]',
        '  record [--run-id <id>] [--path <file>] [--duration-ms <ms>] [--fps <n>]',
        '  git [--run-id <id>] -- <git-args...>',
        '  cleanup [--run-id <id>]',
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
    case 'complete-welcome':
      await cmdCompleteWelcome(flags)
      break
    case 'click':
      await cmdClick(flags)
      break
    case 'fill':
      await cmdFill(flags)
      break
    case 'press':
      await cmdPress(flags)
      break
    case 'wait':
      await cmdWait(flags)
      break
    case 'menu':
      await cmdMenu(flags, positional)
      break
    case 'snapshot':
      await cmdSnapshot(flags)
      break
    case 'screenshot':
      await cmdScreenshot(flags)
      break
    case 'record':
      await cmdRecord(flags)
      break
    case 'git':
      cmdGit(flags, positional)
      break
    case 'cleanup':
      await cmdCleanup(flags)
      break
    default:
      fail(`Unknown command: ${command}`)
  }
}

main().catch(err => {
  fail(err?.stack ?? String(err))
})
