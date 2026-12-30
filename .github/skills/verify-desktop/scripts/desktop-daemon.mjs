#!/usr/bin/env node

import { execFileSync, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { MockGitHubApiServer, MockUpdateServer } from './mock-servers.mjs'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const repoRoot =
  process.env.DESKTOP_REPO_ROOT ||
  path.resolve(__dirname, '..', '..', '..', '..')
const require = createRequire(import.meta.url)

const SEED_FILE_NAME = 'verify-change.txt'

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
    throw new Error(
      'Provide --selector <css>, --role <role> [--name <name>], or --text <text>.'
    )
  }
  return flags.first ? loc.first() : loc
}

async function dismissMoveToApplications(page, timeoutMs = 1500) {
  if (process.platform !== 'darwin') return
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

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', c => chunks.push(c))
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8')
        resolve(raw ? JSON.parse(raw) : {})
      } catch (err) {
        reject(err)
      }
    })
    req.on('error', reject)
  })
}

async function main() {
  const configPath = process.argv[2]
  if (!configPath || !fs.existsSync(configPath)) {
    process.stderr.write('Usage: desktop-daemon.mjs <config-json-path>\n')
    process.exit(1)
  }
  const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'))

  const { _electron: electron } = require(path.join(
    repoRoot,
    'node_modules',
    'playwright'
  ))

  const mockUpdateServer = new MockUpdateServer()
  const mockApiServer = new MockGitHubApiServer()

  const updatesUrl = await mockUpdateServer.start()
  if (cfg.updateBehavior) {
    mockUpdateServer.setBehavior(cfg.updateBehavior)
  }

  mockApiServer.setBareRemotesDir(
    path.join(cfg.runDir, 'mock-remotes'),
    cfg.gitEnv
  )
  mockApiServer.setSandboxHomeDir(cfg.homeDir)
  if (cfg.mockPreset) {
    mockApiServer.setPreset(cfg.mockPreset)
  }
  if (cfg.copilotMode) {
    mockApiServer.setCopilotMode(cfg.copilotMode)
  }
  const mockApiUrl = await mockApiServer.start()
  const mockEnterpriseUrl = mockApiServer.httpsBaseUrl

  const isHeadless = cfg.headless !== false
  const windowWidth = Number(cfg.windowWidth) || 1280
  const windowHeight = Number(cfg.windowHeight) || 800
  const headlessEntry = path.join(__dirname, 'headless-entry.cjs')
  const launchEntry = isHeadless ? headlessEntry : cfg.entryPoint

  const launchArgs = [
    launchEntry,
    `--user-data-dir=${cfg.userDataDir}`,
    ...(mockEnterpriseUrl ? ['--ignore-certificate-errors'] : []),
  ]

  if (cfg.seedAccount) {
    launchArgs.push(`--test-seed-account=${JSON.stringify(cfg.seedAccount)}`)
  }
  if (cfg.addRepoPaths && cfg.addRepoPaths.length > 0) {
    for (const p of cfg.addRepoPaths) {
      launchArgs.push(`--test-add-repositories=${p}`)
    }
  } else if (cfg.cliOpenRepoPath) {
    launchArgs.push(`--cli-open=${cfg.cliOpenRepoPath}`)
  }

  const launchEnv = {
    ...cfg.gitEnv,
    DESKTOP_E2E: '1',
    ...(isHeadless
      ? {
          DESKTOP_E2E_HEADLESS: '1',
          DESKTOP_VERIFY_REAL_ENTRY: cfg.entryPoint,
          DESKTOP_VERIFY_WIDTH: String(windowWidth),
          DESKTOP_VERIFY_HEIGHT: String(windowHeight),
        }
      : {}),
    DESKTOP_E2E_DOCUMENTS_DIR: cfg.documentsDir,
    DESKTOP_E2E_UPDATES_URL: updatesUrl,
    ...(cfg.useMockApi
      ? { DESKTOP_GITHUB_DOTCOM_API_ENDPOINT: mockApiUrl }
      : {}),
    ...(cfg.useMockCopilot ? { DESKTOP_E2E_COPILOT_MOCK_URL: mockApiUrl } : {}),
    ...(mockEnterpriseUrl ? { NODE_TLS_REJECT_UNAUTHORIZED: '0' } : {}),
    ...(cfg.previewFeatures ? { GITHUB_DESKTOP_PREVIEW_FEATURES: '1' } : {}),
    ...(cfg.noEditors ? { DESKTOP_E2E_NO_EDITORS: '1' } : {}),
    ...(cfg.skipAccountRefresh
      ? { DESKTOP_E2E_SKIP_ACCOUNT_REFRESH: '1' }
      : {}),
    ...(cfg.notificationsPermission
      ? { DESKTOP_E2E_NOTIFICATIONS_PERMISSION: cfg.notificationsPermission }
      : {}),
  }

  const rawVideoDir = cfg.recordVideo
    ? path.join(cfg.runDir, 'raw-video')
    : null
  if (rawVideoDir) {
    fs.mkdirSync(rawVideoDir, { recursive: true })
  }

  const app = await electron.launch({
    args: launchArgs,
    env: launchEnv,
    ...(rawVideoDir
      ? {
          recordVideo: {
            dir: rawVideoDir,
            size: { width: windowWidth, height: windowHeight },
          },
        }
      : {}),
    timeout: 45000,
  })
  const appPid = app.process().pid
  const page = await app.firstWindow()
  const videoStartMs = Date.now()
  let welcomeDoneMs = null
  await page.waitForFunction(
    () =>
      (document.getElementById('desktop-app-container')?.innerHTML.length ??
        0) > 100,
    null,
    { timeout: 30000 }
  )

  // Resize actual BrowserWindow instead of page.setViewportSize()
  await app
    .evaluate(
      ({ BrowserWindow }, { headless, width, height }) => {
        const win = BrowserWindow.getAllWindows()[0]
        if (win) {
          win.setContentSize(width, height)
          if (!headless) {
            win.center()
          }
        }
      },
      { headless: isHeadless, width: windowWidth, height: windowHeight }
    )
    .catch(() => {})

  // Intercept shell.openExternal to capture OAuth URLs & CSRF state
  await app
    .evaluate(({ shell }) => {
      const g = globalThis
      if (g.__qaShellPatched) return
      g.__qaShellPatched = true
      g.__qaLastExternalUrl = null
      shell.openExternal = async url => {
        g.__qaLastExternalUrl = url
      }
    })
    .catch(() => {})

  // Intercept native Menu.prototype.popup so context menus don't block in OS modal loops
  await app
    .evaluate(({ Menu }) => {
      const g = globalThis
      if (g.__qaContextMenuPatched) return
      g.__qaContextMenuPatched = true
      g.__qaContextMenu = null

      const serialize = (items = []) => {
        const out = []
        for (const item of items) {
          if (item.visible === false) continue
          if (item.type === 'separator') {
            out.push({ label: '---', type: 'separator', enabled: false })
            continue
          }
          out.push({
            label: (item.label ?? '').replace(/&/g, ''),
            type: item.type ?? 'normal',
            enabled: item.enabled !== false,
            ...(item.type === 'checkbox' || item.type === 'radio'
              ? { checked: Boolean(item.checked) }
              : {}),
            ...(item.submenu?.items
              ? { submenu: serialize(item.submenu.items) }
              : {}),
          })
        }
        return out
      }

      Menu.prototype.popup = function (options) {
        const prev = g.__qaContextMenu
        if (prev?.open && typeof prev.options?.callback === 'function') {
          try {
            prev.options.callback()
          } catch {
            // ignore
          }
        }
        g.__qaContextMenu = {
          open: true,
          menu: this,
          options: options ?? {},
          items: serialize(this.items ?? []),
        }
      }
    })
    .catch(() => {})

  // Wait for toolbar when batch-adding repos
  if (cfg.addRepoPaths && cfg.addRepoPaths.length > 0) {
    const expectedName = path.basename(cfg.addRepoPaths[0])
    await page
      .waitForFunction(
        name =>
          Boolean(
            document
              .querySelector('#desktop-app-toolbar')
              ?.textContent?.includes(name)
          ),
        expectedName,
        { timeout: 15000 }
      )
      .catch(() => {})
  }

  const logs = []
  page.on('console', msg => {
    if (msg.type() === 'error' || msg.type() === 'warning') {
      logs.push({
        source: 'console',
        level: msg.type(),
        message: msg.text(),
        timestampMs: Date.now(),
      })
    }
  })
  page.on('pageerror', err => {
    logs.push({
      source: 'pageerror',
      level: 'error',
      message: err.stack ?? err.message,
      timestampMs: Date.now(),
    })
  })

  const notifyFocusRefresh = async () => {
    await app
      .evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0]
        if (win && !win.isDestroyed()) {
          win.webContents.send('focus')
        }
      })
      .catch(() => {})
  }

  const tryInvokeMenuAccelerator = async key => {
    if (
      !/(?:^|\+)(?:Meta|Control|Ctrl|Cmd|Command|CmdOrCtrl|CommandOrControl|Alt|Option)\+/i.test(
        key
      )
    ) {
      return false
    }
    return app
      .evaluate(
        ({ app: eApp, Menu, BrowserWindow }, { rawKey, headless }) => {
          const isDarwin = process.platform === 'darwin'
          const normalizeCombo = combo => {
            const parts = combo
              .split('+')
              .map(p => p.trim().toLowerCase())
              .filter(Boolean)
            const mods = new Set()
            let mainKey = ''
            for (const p of parts) {
              if (p === 'cmdorctrl' || p === 'commandorcontrol') {
                mods.add(isDarwin ? 'meta' : 'ctrl')
              } else if (
                p === 'meta' ||
                p === 'cmd' ||
                p === 'command' ||
                p === 'super'
              ) {
                mods.add('meta')
              } else if (p === 'ctrl' || p === 'control') {
                mods.add('ctrl')
              } else if (p === 'alt' || p === 'option') {
                mods.add('alt')
              } else if (p === 'shift') {
                mods.add('shift')
              } else {
                mainKey = p === 'plus' ? '=' : p === 'comma' ? ',' : p
              }
            }
            return `${[...mods].sort().join('+')}+${mainKey}`
          }

          const targetCombo = normalizeCombo(rawKey)
          const appMenu = Menu.getApplicationMenu()
          if (!appMenu) return false

          const skipRoles = new Set([
            'copy',
            'cut',
            'paste',
            'pasteandmatchstyle',
            'delete',
            'selectall',
            'undo',
            'redo',
          ])

          const findByAccel = items => {
            for (const item of items) {
              if (item.visible === false) continue
              if (item.submenu?.items) {
                const nested = findByAccel(item.submenu.items)
                if (nested) return nested
              }
              if (
                item.accelerator &&
                item.enabled !== false &&
                (!item.role || !skipRoles.has(item.role.toLowerCase())) &&
                normalizeCombo(item.accelerator) === targetCombo
              ) {
                return item
              }
            }
            return undefined
          }

          const match = findByAccel(appMenu.items)
          if (!match) return false

          const win =
            BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
          const role = match.role?.toLowerCase()
          if (role === 'quit') {
            setTimeout(() => eApp.quit(), 0)
            return true
          }
          if (role === 'close') {
            if (win) setTimeout(() => win.close(), 0)
            return true
          }
          if (typeof match.click !== 'function') return false
          if (!headless && win && !win.isVisible()) win.show()
          match.click(match, win, {})
          return true
        },
        { rawKey: key, headless: isHeadless }
      )
      .catch(() => false)
  }

  let shuttingDown = false
  const shutdown = async (opts = {}) => {
    if (shuttingDown) return { ok: true, videoPath: null }
    shuttingDown = true
    let rawVideoPath = null
    try {
      const video = page.video()
      if (video) {
        rawVideoPath = await video.path().catch(() => null)
      }
    } catch {
      // ignore
    }
    await app.close().catch(() => {})
    await killPidTree(appPid)

    let savedVideoPath = null
    let mp4Path = null
    let trimmedSec = null
    if (rawVideoPath && fs.existsSync(rawVideoPath)) {
      fs.mkdirSync(cfg.evidenceDir, { recursive: true })
      savedVideoPath = path.join(cfg.evidenceDir, `session-${cfg.runId}.webm`)
      fs.copyFileSync(rawVideoPath, savedVideoPath)

      const shouldTranscode = opts.transcode !== false
      const hasFfmpeg =
        shouldTranscode &&
        spawnSync('ffmpeg', ['-version'], {
          stdio: 'ignore',
          windowsHide: true,
        }).status === 0

      if (hasFfmpeg) {
        const shouldTrim = Boolean(cfg.trimWelcome || opts.trimWelcome)
        let ssArg = []
        if (shouldTrim && welcomeDoneMs !== null) {
          const candidateTrim = Math.max(
            0,
            (welcomeDoneMs - videoStartMs) / 1000
          )
          let durationSec = null
          const probe = spawnSync(
            'ffprobe',
            [
              '-v',
              'error',
              '-show_entries',
              'format=duration',
              '-of',
              'default=noprint_wrappers=1:nokey=1',
              savedVideoPath,
            ],
            {
              encoding: 'utf8',
              stdio: ['ignore', 'pipe', 'ignore'],
              windowsHide: true,
            }
          )
          if (probe.status === 0) {
            const parsed = Number.parseFloat((probe.stdout || '').trim())
            if (Number.isFinite(parsed) && parsed > 0) {
              durationSec = parsed
            }
          }
          // Only apply -ss when enough footage remains after the welcome flow
          if (
            candidateTrim > 0.25 &&
            (durationSec === null || candidateTrim < durationSec - 0.5)
          ) {
            trimmedSec = Number(candidateTrim.toFixed(2))
            ssArg = ['-ss', String(trimmedSec)]
          }
        }

        const targetMp4 = path.join(cfg.evidenceDir, `session-${cfg.runId}.mp4`)
        const conv = spawnSync(
          'ffmpeg',
          [
            '-y',
            ...ssArg,
            '-i',
            savedVideoPath,
            '-c:v',
            'libx264',
            '-pix_fmt',
            'yuv420p',
            '-movflags',
            '+faststart',
            '-crf',
            '19',
            '-vf',
            'pad=ceil(iw/2)*2:ceil(ih/2)*2',
            targetMp4,
          ],
          { stdio: 'ignore', windowsHide: true }
        )
        if (conv.status === 0 && fs.existsSync(targetMp4)) {
          mp4Path = targetMp4
        }
      }
    }

    await mockUpdateServer.close().catch(() => {})
    await mockApiServer.close().catch(() => {})
    return {
      ok: true,
      videoPath: mp4Path ?? savedVideoPath,
      rawVideoPath: savedVideoPath,
      trimmedSec,
    }
  }

  const token = crypto.randomBytes(24).toString('hex')
  const tokenBuf = Buffer.from(token)

  const handleRpc = async (action, payload) => {
    switch (action) {
      case 'doctor': {
        const pidAlive = isPidAlive(appPid)
        const buildMatches =
          fs.existsSync(cfg.entryPoint) &&
          fs.statSync(cfg.entryPoint).mtimeMs === cfg.buildMtimeMs
        let reactMounted = false
        let appErrorVisible = false
        let title = null
        if (pidAlive && !page.isClosed()) {
          title = await page.title().catch(() => null)
          reactMounted = await page
            .evaluate(
              () =>
                (document.getElementById('desktop-app-container')?.innerHTML
                  .length ?? 0) > 100
            )
            .catch(() => false)
          appErrorVisible = await page
            .locator('dialog#app-error')
            .isVisible()
            .catch(() => false)
        }
        const windowVisible = pidAlive
          ? await app
              .evaluate(
                ({ BrowserWindow }) =>
                  BrowserWindow.getAllWindows()[0]?.isVisible() ?? false
              )
              .catch(() => false)
          : false
        const repoExists = cfg.repoDir ? fs.existsSync(cfg.repoDir) : true
        const healthy =
          pidAlive &&
          buildMatches &&
          reactMounted &&
          !appErrorVisible &&
          repoExists
        return {
          runId: cfg.runId,
          pid: appPid,
          daemonPid: process.pid,
          pidAlive,
          headless: isHeadless,
          windowVisible,
          buildMatches,
          reactMounted,
          appErrorVisible,
          repoExists,
          evidenceDir: cfg.evidenceDir,
          title,
          updatesUrl,
          mockApiUrl,
          mockEnterpriseUrl,
          healthy,
        }
      }

      case 'complete-welcome': {
        const name = payload.name ?? 'GitHub Desktop Verify'
        const email = payload.email ?? 'desktop-verify@example.com'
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
        if (cfg.repoDir) {
          const repoReady =
            cfg.fixture === 'basic' || !cfg.fixture
              ? page
                  .locator(
                    `//*[contains(normalize-space(), "${SEED_FILE_NAME}")]`
                  )
                  .first()
              : page.locator('#changes-tab').first()
          const addDialog = page.locator('dialog#add-existing-repository')
          const addButton = page
            .locator(
              '//*[contains(normalize-space(), "Add an Existing Repository from your Local Drive") or contains(normalize-space(), "Add an Existing Repository from your local drive")]'
            )
            .first()
          await Promise.race([
            repoReady
              .waitFor({ state: 'visible', timeout: 10000 })
              .catch(() => {}),
            addDialog
              .waitFor({ state: 'visible', timeout: 10000 })
              .catch(() => {}),
            addButton
              .waitFor({ state: 'visible', timeout: 10000 })
              .catch(() => {}),
          ])
          if (!(await repoReady.isVisible().catch(() => false))) {
            if (!(await addDialog.isVisible().catch(() => false))) {
              await addButton.click()
            }
            await addDialog.waitFor({ state: 'visible', timeout: 10000 })
            const pathInput = addDialog.locator(
              'input[placeholder="repository path"]'
            )
            await pathInput.waitFor({ state: 'visible', timeout: 10000 })
            if ((await pathInput.inputValue()) !== cfg.repoDir) {
              await pathInput.fill(cfg.repoDir)
            }
            await addDialog
              .locator(
                'button:has-text("Add Repository"), button:has-text("Add repository")'
              )
              .click()
            await repoReady.waitFor({ state: 'visible', timeout: 15000 })
          }
        }
        await dismissMoveToApplications(page, 1500)
        welcomeDoneMs = Date.now()
        return { ok: true, repoDir: cfg.repoDir }
      }

      case 'click': {
        const timeout = Number(payload.timeout ?? 15000)
        await dismissMoveToApplications(page, 300)
        const loc = buildLocator(page, payload)
        const clickOpts = {
          timeout,
          button: payload.button ?? 'left',
          clickCount: Number(payload['click-count'] ?? 1),
          ...(payload.modifiers
            ? {
                modifiers: String(payload.modifiers)
                  .split(',')
                  .map(s => s.trim())
                  .filter(Boolean),
              }
            : {}),
        }
        const labelProxySelector = await loc
          .first()
          .evaluate(el => {
            if (!(el instanceof HTMLInputElement)) return null
            const rect = el.getBoundingClientRect()
            const isHidden =
              el.classList.contains('sr-only') ||
              rect.width <= 2 ||
              rect.height <= 2 ||
              window.getComputedStyle(el).clip === 'rect(0px, 0px, 0px, 0px)'
            if (!isHidden) return null
            const id = el.getAttribute('id')
            const label =
              (id
                ? document.querySelector(`label[for="${CSS.escape(id)}"]`)
                : null) ?? el.closest('label')
            if (!label) return null
            const lRect = label.getBoundingClientRect()
            if (lRect.width <= 0 || lRect.height <= 0) return null
            const marker = `dv-label-${Date.now()}`
            label.setAttribute('data-dv-label-proxy', marker)
            return `[data-dv-label-proxy="${marker}"]`
          })
          .catch(() => null)

        if (labelProxySelector) {
          await page.locator(labelProxySelector).first().click(clickOpts)
        } else {
          await loc.waitFor({ state: 'visible', timeout })
          await loc.click(clickOpts)
        }
        return { ok: true }
      }

      case 'fill': {
        const timeout = Number(payload.timeout ?? 15000)
        const loc = buildLocator(page, payload)
        await loc.waitFor({ state: 'visible', timeout })
        const reactFill = async () => {
          await loc.evaluate((el, value) => {
            const proto =
              el instanceof HTMLTextAreaElement
                ? HTMLTextAreaElement.prototype
                : HTMLInputElement.prototype
            Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(
              el,
              value
            )
            el.dispatchEvent(new Event('input', { bubbles: true }))
            el.dispatchEvent(new Event('change', { bubbles: true }))
          }, payload.value)
        }
        if (payload.react === true) {
          await reactFill()
        } else {
          await loc.fill(payload.value, { timeout })
          const actual = await loc
            .inputValue({ timeout: 2000 })
            .catch(() => null)
          if (actual !== null && actual !== payload.value) {
            await reactFill()
          }
        }
        return { ok: true }
      }

      case 'press': {
        const key = String(payload.key)
        if (key === 'Escape') {
          const closed = await app
            .evaluate(() => {
              const g = globalThis
              const st = g.__qaContextMenu
              if (!st || !st.open) return false
              st.open = false
              g.__qaContextMenu = null
              if (typeof st.options?.callback === 'function') {
                st.options.callback()
              }
              return true
            })
            .catch(() => false)
          if (closed) return { ok: true, dismissedContextMenu: true }
        }
        const handledByMenu = await tryInvokeMenuAccelerator(key)
        if (handledByMenu) {
          return { ok: true, handledByMenuAccelerator: true }
        }
        if (!isHeadless) {
          await page.bringToFront().catch(() => {})
        }
        await page.keyboard.press(key)
        return { ok: true }
      }

      case 'hover': {
        const timeout = Number(payload.timeout ?? 15000)
        const loc = buildLocator(page, payload)
        await loc.waitFor({ state: 'attached', timeout })
        await loc.hover({ force: payload.force === true, timeout })
        return { ok: true }
      }

      case 'select': {
        const timeout = Number(payload.timeout ?? 15000)
        const loc = buildLocator(page, payload)
        await loc.waitFor({ state: 'visible', timeout })
        let selected
        try {
          selected = await loc.selectOption(
            { label: payload.option },
            { timeout: 5000 }
          )
        } catch {
          try {
            selected = await loc.selectOption(
              { value: payload.option },
              { timeout: 5000 }
            )
          } catch {
            const matchedValue = await loc.evaluate((el, query) => {
              const norm = s =>
                s
                  .toLowerCase()
                  .replace(/\u2026/g, '...')
                  .trim()
              const target = norm(query)
              for (const opt of Array.from(el.options || [])) {
                const l = norm(opt.label || opt.textContent || '')
                const v = norm(opt.value)
                if (
                  l === target ||
                  v === target ||
                  l.includes(target) ||
                  v.includes(target)
                ) {
                  return opt.value
                }
              }
              return null
            }, payload.option)
            if (matchedValue === null) {
              throw new Error(`No option matching "${payload.option}" found.`)
            }
            selected = await loc.selectOption(
              { value: matchedValue },
              { timeout: 5000 }
            )
          }
        }
        return { ok: true, selected }
      }

      case 'drag': {
        const timeout = Number(payload.timeout ?? 15000)
        const position =
          payload.position === 'top' || payload.position === 'bottom'
            ? payload.position
            : 'center'
        const fromLoc = page.locator(payload['from-selector']).first()
        await fromLoc.waitFor({ state: 'visible', timeout })
        const fromBox = await fromLoc.boundingBox({ timeout })
        if (!fromBox) {
          throw new Error(
            `Source element "${payload['from-selector']}" has no bounding box.`
          )
        }
        const startX = fromBox.x + fromBox.width / 2
        const startY = fromBox.y + fromBox.height / 2

        await page.mouse.move(startX, startY)
        await page.mouse.down()
        await new Promise(r => setTimeout(r, 120))
        await page.mouse.move(startX + 10, startY + 10, { steps: 3 })
        await new Promise(r => setTimeout(r, 60))

        if (typeof payload['hover-selector'] === 'string') {
          const hoverLoc = page.locator(payload['hover-selector']).first()
          const hoverBox = await hoverLoc
            .boundingBox({ timeout: 5000 })
            .catch(() => null)
          if (hoverBox) {
            await page.mouse.move(
              hoverBox.x + hoverBox.width / 2,
              hoverBox.y + hoverBox.height / 2,
              { steps: 12 }
            )
            await new Promise(r => setTimeout(r, 450))
          }
        }

        const toLoc =
          typeof payload['to-selector'] === 'string'
            ? page.locator(payload['to-selector']).first()
            : page
                .locator(
                  '[role="option"], [role="listitem"], .branches-list-item'
                )
                .filter({ hasText: payload['to-text'] })
                .first()
        await toLoc.waitFor({ state: 'visible', timeout })
        const toBox = await toLoc.boundingBox({ timeout })
        if (!toBox) {
          await page.mouse.up()
          throw new Error('Drag target has no bounding box.')
        }
        const endX = toBox.x + toBox.width / 2
        const endY =
          position === 'top'
            ? toBox.y + 2
            : position === 'bottom'
            ? toBox.y + Math.max(2, toBox.height - 2)
            : toBox.y + toBox.height / 2

        await page.mouse.move(endX, endY, { steps: 16 })
        await new Promise(r => setTimeout(r, 150))
        await page.mouse.up()
        return { ok: true }
      }

      case 'wait': {
        const timeout = Number(payload.timeout ?? 15000)
        const waitState =
          typeof payload.state === 'string' ? payload.state : 'visible'
        const loc = buildLocator(page, payload)
        await loc.waitFor({ state: waitState, timeout })
        if (typeof payload.contains === 'string') {
          const deadline = Date.now() + timeout
          while (Date.now() < deadline) {
            const text = (await loc.textContent()) ?? ''
            if (text.includes(payload.contains)) {
              return { ok: true }
            }
            await new Promise(r => setTimeout(r, 200))
          }
          throw new Error(
            `Element did not contain "${payload.contains}" within ${timeout}ms.`
          )
        }
        return { ok: true }
      }

      case 'menu': {
        const eventName = payload.event
        const usedMainBridge = await app
          .evaluate((_, ev) => {
            const bridge = globalThis.__desktopE2E
            if (bridge && typeof bridge.sendMenuEvent === 'function') {
              bridge.sendMenuEvent(ev)
              return true
            }
            return false
          }, eventName)
          .catch(() => false)
        if (!usedMainBridge) {
          await page.evaluate(ev => {
            require('electron').ipcRenderer.emit('menu-event', {}, ev)
          }, eventName)
        }
        return { ok: true, event: eventName, viaMainBridge: usedMainBridge }
      }

      case 'menu-path': {
        const labels = payload.path ?? []
        const result = await app.evaluate(
          ({ app: eApp, Menu, BrowserWindow }, { menuLabels, headless }) => {
            const appMenu = Menu.getApplicationMenu()
            if (!appMenu) {
              return { invoked: false, detail: 'No application menu available' }
            }
            const normalize = s =>
              s
                .toLowerCase()
                .replace(/&/g, '')
                .replace(/(\u2026|\.\.\.)+$/g, '')
                .trim()
            let currentItems = appMenu.items
            let target
            for (const label of menuLabels) {
              const norm = normalize(label)
              target = currentItems.find(
                item => normalize(item.label ?? '') === norm
              )
              if (!target) {
                return {
                  invoked: false,
                  detail: `Menu item "${label}" not found`,
                }
              }
              if (target.submenu) {
                currentItems = target.submenu.items
              }
            }
            if (!target) return { invoked: false, detail: 'Empty menu path' }
            if (!target.enabled) {
              return {
                invoked: false,
                detail: `Menu item "${target.label}" is disabled`,
              }
            }
            const win =
              BrowserWindow.getFocusedWindow() ??
              BrowserWindow.getAllWindows()[0]
            const role = target.role?.toLowerCase()
            if (role === 'quit') {
              setTimeout(() => eApp.quit(), 0)
              return {
                invoked: true,
                detail: `Invoked ${menuLabels.join(' > ')}`,
              }
            }
            if (role === 'close') {
              if (win) setTimeout(() => win.close(), 0)
              return {
                invoked: true,
                detail: `Invoked ${menuLabels.join(' > ')}`,
              }
            }
            if (
              win &&
              role &&
              ['copy', 'cut', 'paste', 'selectall', 'undo', 'redo'].includes(
                role
              )
            ) {
              if (!headless && !win.isVisible()) win.show()
              const wc = win.webContents
              if (role === 'selectall') wc.selectAll()
              else wc[role]()
              return {
                invoked: true,
                detail: `Invoked ${menuLabels.join(
                  ' > '
                )} (webContents.${role})`,
              }
            }
            if (!headless && win && !win.isVisible()) win.show()
            target.click(undefined, win, {})
            return {
              invoked: true,
              detail: `Invoked ${menuLabels.join(' > ')}`,
            }
          },
          { menuLabels: labels, headless: isHeadless }
        )
        if (!result.invoked) {
          throw new Error(result.detail)
        }
        return { ok: true, ...result }
      }

      case 'context-menu-click': {
        const labels = payload.path ?? []
        const result = await app.evaluate(({ BrowserWindow }, menuLabels) => {
          const g = globalThis
          const state = g.__qaContextMenu
          if (!state || !state.open) {
            return { clicked: false, detail: 'No active context menu is open' }
          }
          const normalize = s =>
            s
              .toLowerCase()
              .replace(/&/g, '')
              .replace(/(\u2026|\.\.\.)+$/g, '')
              .trim()
          let currentItems = state.menu.items ?? []
          let target
          for (const label of menuLabels) {
            const norm = normalize(label)
            target = currentItems.find(
              item =>
                item.visible !== false && normalize(item.label ?? '') === norm
            )
            if (!target) {
              const available = currentItems
                .filter(i => i.visible !== false && i.label)
                .map(i => (i.label ?? '').replace(/&/g, ''))
              return {
                clicked: false,
                detail: `Context menu item "${label}" not found. Available: ${available.join(
                  ', '
                )}`,
              }
            }
            if (target.submenu?.items) {
              currentItems = target.submenu.items
            }
          }
          if (!target) return { clicked: false, detail: 'Empty menu path' }
          if (target.enabled === false) {
            return {
              clicked: false,
              detail: `Context menu item "${target.label}" is disabled`,
            }
          }
          const win =
            state.options?.window ??
            BrowserWindow.getFocusedWindow() ??
            BrowserWindow.getAllWindows()[0]
          state.open = false
          g.__qaContextMenu = null
          const role = target.role?.toLowerCase()
          const wc = win?.webContents
          if (
            wc &&
            role &&
            [
              'copy',
              'cut',
              'paste',
              'selectall',
              'undo',
              'redo',
              'delete',
            ].includes(role)
          ) {
            if (role === 'selectall') wc.selectAll()
            else wc[role]()
          } else {
            target.click?.(target, win, {})
          }
          return {
            clicked: true,
            detail: `Clicked context menu: ${menuLabels.join(' > ')}`,
          }
        }, labels)
        if (!result.clicked) {
          throw new Error(result.detail)
        }
        return { ok: true, ...result }
      }

      case 'context-menu-close': {
        const closed = await app.evaluate(() => {
          const g = globalThis
          const state = g.__qaContextMenu
          if (!state || !state.open) return false
          state.open = false
          g.__qaContextMenu = null
          if (typeof state.options?.callback === 'function') {
            state.options.callback()
          }
          return true
        })
        return { ok: true, closed }
      }

      case 'oauth-callback': {
        const result = await app.evaluate((_, rawUrl) => {
          const g = globalThis
          const bridge = g.__desktopE2E
          const lastExternalUrl =
            typeof g.__qaLastExternalUrl === 'string'
              ? g.__qaLastExternalUrl
              : null
          if (!bridge || typeof bridge.handleAppURL !== 'function') {
            return {
              ok: false,
              detail: '__desktopE2E.handleAppURL unavailable',
              capturedExternalUrl: lastExternalUrl,
            }
          }
          let capturedState = null
          if (lastExternalUrl) {
            try {
              capturedState = new URL(lastExternalUrl).searchParams.get('state')
            } catch {
              // ignore
            }
          }
          let finalUrl = (rawUrl ?? '').trim()
          if (!finalUrl) {
            if (!capturedState) {
              return {
                ok: false,
                detail:
                  'No OAuth URL captured via shell.openExternal yet; click Continue with browser first.',
                capturedExternalUrl: lastExternalUrl,
              }
            }
            finalUrl = `x-github-client://oauth?code=e2e-oauth-code&state=${encodeURIComponent(
              capturedState
            )}`
          } else if (capturedState && !/[?&]state=/i.test(finalUrl)) {
            finalUrl += `${
              finalUrl.includes('?') ? '&' : '?'
            }state=${encodeURIComponent(capturedState)}`
          }
          bridge.handleAppURL(finalUrl)
          return {
            ok: true,
            dispatchedUrl: finalUrl,
            capturedExternalUrl: lastExternalUrl,
          }
        }, payload.url ?? '')
        if (!result.ok) {
          throw new Error(result.detail)
        }
        return result
      }

      case 'trigger-notification': {
        const userInfo = payload.userInfo ?? {}
        const result = await app.evaluate(
          (_, opts) => {
            const bridge = globalThis.__desktopE2E
            if (!bridge || typeof bridge.triggerNotification !== 'function') {
              return {
                ok: false,
                detail: '__desktopE2E.triggerNotification unavailable',
              }
            }
            if (opts.permission && bridge.setNotificationsPermission) {
              bridge.setNotificationsPermission(opts.permission)
            }
            bridge.triggerNotification(
              'click',
              opts.id ?? `dv-notif-${Date.now()}`,
              opts.userInfo
            )
            return { ok: true }
          },
          { id: payload.id, permission: payload.permission, userInfo }
        )
        if (!result.ok) {
          throw new Error(result.detail)
        }
        return result
      }

      case 'git-delay': {
        const op = String(payload.operation ?? '*')
        const delayMs = Math.max(
          0,
          Math.min(30000, Math.round(Number(payload['delay-ms'] ?? 0)))
        )
        const skipCalls = Math.max(
          0,
          Math.min(20, Math.round(Number(payload['skip-calls'] ?? 0)))
        )
        await page.evaluate(
          ({ operation, ms, skip }) => {
            if (!globalThis.__desktopE2EGitDelays) {
              globalThis.__desktopE2EGitDelays = {}
            }
            if (ms <= 0) {
              if (operation === '*') {
                globalThis.__desktopE2EGitDelays = {}
              } else {
                delete globalThis.__desktopE2EGitDelays[operation]
              }
            } else if (skip > 0) {
              globalThis.__desktopE2EGitDelays[operation] = {
                delayMs: ms,
                skipCalls: skip,
              }
            } else {
              globalThis.__desktopE2EGitDelays[operation] = ms
            }
          },
          { operation: op, ms: delayMs, skip: skipCalls }
        )
        return { ok: true, operation: op, delayMs, skipCalls }
      }

      case 'no-editors': {
        const enabled = payload.enabled === true || payload.enabled === 'true'
        await page.evaluate(val => {
          globalThis.__desktopE2ENoEditors = val
        }, enabled)
        await notifyFocusRefresh()
        return { ok: true, noEditors: enabled }
      }

      case 'mock-server': {
        if (payload.service === 'update') {
          if (payload.behavior) {
            mockUpdateServer.setBehavior(payload.behavior)
          }
          return {
            ok: true,
            service: 'update',
            url: mockUpdateServer.url,
            behavior: mockUpdateServer.getBehavior(),
            requests: mockUpdateServer.getRequests(),
          }
        }
        if (payload.preset) {
          mockApiServer.setPreset(payload.preset)
          await notifyFocusRefresh()
        }
        if (payload['copilot-mode']) {
          mockApiServer.setCopilotMode(payload['copilot-mode'])
        }
        if (payload.method && payload['route-path']) {
          mockApiServer.setRoute(payload.method, payload['route-path'], {
            status: Number(payload.status ?? 200),
            body: payload.body ? JSON.parse(payload.body) : {},
            ...(payload['delay-ms']
              ? { delayMs: Number(payload['delay-ms']) }
              : {}),
          })
        }
        return {
          ok: true,
          service: 'github-api',
          baseUrl: mockApiServer.baseUrl,
          httpsBaseUrl: mockApiServer.httpsBaseUrl,
          preset: mockApiServer.getPreset(),
          copilotMode: mockApiServer.getCopilotMode(),
          requests: mockApiServer.getRequests(),
        }
      }

      case 'clipboard': {
        const text = await app.evaluate(({ clipboard }) => {
          const bridge = globalThis.__desktopE2E
          if (bridge && typeof bridge.readClipboardText === 'function') {
            return bridge.readClipboardText()
          }
          const virtual = globalThis.__verifyVirtualClipboard
          if (virtual && typeof virtual.readText === 'function') {
            return virtual.readText()
          }
          return clipboard.readText()
        })
        return { ok: true, text: String(text ?? '') }
      }

      case 'logs': {
        const sinceMs = payload['since-ms'] ? Number(payload['since-ms']) : 0
        return {
          ok: true,
          logs: sinceMs > 0 ? logs.filter(l => l.timestampMs >= sinceMs) : logs,
        }
      }

      case 'refresh': {
        await notifyFocusRefresh()
        return { ok: true }
      }

      case 'messages': {
        const messages = await page.evaluate(() => {
          const isVisible = el => {
            const style = window.getComputedStyle(el)
            if (
              style.display === 'none' ||
              style.visibility === 'hidden' ||
              Number.parseFloat(style.opacity || '1') === 0
            ) {
              return false
            }
            const rect = el.getBoundingClientRect()
            return rect.width > 0 && rect.height > 0
          }
          const selectors = [
            '.input-error',
            '.input-description-error',
            '.input-description-warning',
            '.form-error',
            '.dialog-error',
            '.warning-helper-text',
            '.diff-contents-warning',
            '.submodule-diff .item .content',
            '.commit-warning-component',
            '.assisted-commit-error',
            '#undo-commit .commit-info',
            '.changes-interstitial h1',
            'dialog[open] .dialog-content',
            '[role="alert"]',
            '[role="status"]',
          ].join(',')
          const out = []
          const seen = new Set()
          const push = text => {
            const normalized = String(text || '')
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, 300)
            if (normalized && !seen.has(normalized)) {
              seen.add(normalized)
              out.push(normalized)
            }
          }
          for (const el of Array.from(document.querySelectorAll(selectors))) {
            if (!isVisible(el)) continue
            const raw =
              el.innerText && el.innerText.trim().length > 0
                ? el.innerText
                : el.textContent
            push(raw)
          }
          for (const svg of Array.from(
            document.querySelectorAll('.header svg.status[aria-label]')
          )) {
            if (!isVisible(svg)) continue
            push(`Diff header status: ${svg.getAttribute('aria-label')}`)
          }
          for (const iframe of Array.from(
            document.querySelectorAll(
              '.comment-bubble iframe, .sandboxed-markdown-component'
            )
          )) {
            if (!isVisible(iframe)) continue
            let bodyText = ''
            try {
              if (iframe.contentDocument?.body) {
                bodyText =
                  iframe.contentDocument.body.innerText ??
                  iframe.contentDocument.body.textContent ??
                  ''
              }
            } catch {
              // sandboxed iframe without allow-same-origin
            }
            if (!bodyText) {
              const srcdoc = iframe.getAttribute('srcdoc') ?? ''
              const doc = new DOMParser().parseFromString(srcdoc, 'text/html')
              for (const el of doc.querySelectorAll('script, style')) {
                el.remove()
              }
              bodyText = doc.body?.textContent ?? ''
            }
            push(bodyText)
          }
          return out
        })
        return { ok: true, messages }
      }

      case 'snapshot': {
        const outPath =
          typeof payload.path === 'string'
            ? path.resolve(payload.path)
            : path.join(cfg.evidenceDir, `snapshot-${Date.now()}.aria.txt`)
        let aria = await page.locator('#desktop-app-container').ariaSnapshot()
        const ctxMenu = await app
          .evaluate(() => {
            const st = globalThis.__qaContextMenu
            return st && st.open
              ? { open: true, items: st.items }
              : { open: false, items: [] }
          })
          .catch(() => ({ open: false, items: [] }))
        if (ctxMenu.open && ctxMenu.items.length > 0) {
          const fmt = (items, indent = '') => {
            const lines = []
            for (const item of items) {
              if (item.type === 'separator') {
                lines.push(`${indent}- ---`)
                continue
              }
              const flags = []
              if (!item.enabled) flags.push('disabled')
              if (item.checked !== undefined)
                flags.push(`checked=${item.checked}`)
              if (item.submenu) flags.push('submenu')
              const suffix = flags.length > 0 ? ` (${flags.join(', ')})` : ''
              lines.push(
                `${indent}- menuitem ${JSON.stringify(item.label)}${suffix}`
              )
              if (item.submenu) {
                lines.push(...fmt(item.submenu, `${indent}  `))
              }
            }
            return lines
          }
          aria += `\n\n# Active Context Menu\n${fmt(ctxMenu.items).join('\n')}`
        }
        fs.mkdirSync(path.dirname(outPath), { recursive: true })
        fs.writeFileSync(outPath, `${aria}\n`)
        return { ok: true, path: outPath, contextMenuOpen: ctxMenu.open }
      }

      case 'screenshot': {
        const outPath =
          typeof payload.path === 'string'
            ? path.resolve(payload.path)
            : path.join(cfg.evidenceDir, `screenshot-${Date.now()}.png`)
        fs.mkdirSync(path.dirname(outPath), { recursive: true })
        await page.screenshot({ path: outPath })
        return { ok: true, path: outPath }
      }

      case 'record': {
        const durationMs = Number(payload['duration-ms'] ?? 3000)
        const fps = Number(payload.fps ?? 4)
        if (!Number.isFinite(durationMs) || durationMs <= 0) {
          throw new Error('--duration-ms must be a positive number.')
        }
        if (!Number.isFinite(fps) || fps <= 0) {
          throw new Error('--fps must be a positive number.')
        }
        const outPath =
          typeof payload.path === 'string'
            ? path.resolve(payload.path)
            : path.join(cfg.evidenceDir, `recording-${Date.now()}.mp4`)
        const framesDir = path.join(cfg.runDir, `record-frames-${Date.now()}`)
        fs.mkdirSync(framesDir, { recursive: true })
        fs.mkdirSync(path.dirname(outPath), { recursive: true })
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
            { stdio: 'pipe', windowsHide: true }
          )
          return { ok: true, path: outPath, frames: frameCount, fps }
        } finally {
          fs.rmSync(framesDir, { recursive: true, force: true })
        }
      }

      case 'shutdown': {
        const res = await shutdown(payload ?? {})
        setTimeout(() => process.exit(0), 50)
        return res
      }

      default:
        throw new Error(`Unknown daemon action: ${action}`)
    }
  }

  const rpcServer = http.createServer(async (req, res) => {
    const auth = req.headers.authorization ?? ''
    const expected = `Bearer ${token}`
    const authBuf = Buffer.from(auth)
    const expBuf = Buffer.from(expected)
    if (
      authBuf.length !== expBuf.length ||
      !crypto.timingSafeEqual(authBuf, expBuf)
    ) {
      res.writeHead(401, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'Unauthorized' }))
      return
    }
    const action = (req.url ?? '/').replace(/^\//, '').split('?')[0]
    try {
      const payload = await readJsonBody(req)
      const result = await handleRpc(action, payload)
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(result))
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          error: typeof err?.message === 'string' ? err.message : 'RPC error',
        })
      )
    }
  })

  await new Promise((resolve, reject) => {
    rpcServer.once('error', reject)
    rpcServer.listen(0, '127.0.0.1', () => resolve())
  })
  const controlPort = rpcServer.address().port

  const state = {
    runId: cfg.runId,
    pid: appPid,
    daemonPid: process.pid,
    controlPort,
    controlToken: token,
    runDir: cfg.runDir,
    userDataDir: cfg.userDataDir,
    homeDir: cfg.homeDir,
    documentsDir: cfg.documentsDir,
    repoDir: cfg.repoDir,
    fixture: cfg.fixture,
    evidenceDir: cfg.evidenceDir,
    logFile: cfg.logFile,
    buildPath: cfg.entryPoint,
    buildMtimeMs: cfg.buildMtimeMs,
    updatesUrl,
    mockApiUrl,
    mockEnterpriseUrl,
    headless: isHeadless,
    recordVideo: Boolean(cfg.recordVideo),
    launchedAt: new Date().toISOString(),
  }

  fs.writeFileSync(cfg.stateFile, JSON.stringify(state, null, 2), {
    mode: 0o600,
  })

  const onSignal = () => {
    void shutdown().finally(() => process.exit(0))
  }
  process.on('SIGTERM', onSignal)
  process.on('SIGINT', onSignal)
}

main().catch(err => {
  process.stderr.write(`Daemon fatal error: ${err?.stack ?? String(err)}\n`)
  process.exit(1)
})
