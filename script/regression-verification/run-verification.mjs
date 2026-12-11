import { execFileSync, spawn, spawnSync } from 'child_process'
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { fileURLToPath } from 'url'
import { extractJsonFromOutput } from './plan.mjs'

const VALID_STATUSES = new Set(['pass', 'fail', 'inconclusive'])
const DEFAULT_SCENARIO_TIMEOUT_MS = 12 * 60 * 1000

/**
 * Classify a scenario outcome given its HEAD run result and optional BASE run
 * result (from lazy A/B verification when HEAD failed).
 */
export function classifyScenarioResult(headResult, baseResult = null) {
  if (!headResult || !VALID_STATUSES.has(headResult.status)) {
    return 'inconclusive'
  }

  if (headResult.status === 'pass') {
    return 'passed'
  }

  if (headResult.status === 'inconclusive') {
    return 'inconclusive'
  }

  // headResult.status === 'fail'
  if (!baseResult) {
    return 'needs_triage'
  }

  if (baseResult.status === 'pass') {
    return 'confirmed_regression'
  }

  if (baseResult.status === 'fail') {
    return 'pre_existing'
  }

  return 'needs_triage'
}

/**
 * Safely parse a scenario execution result file written by the agent.
 */
export function parseScenarioResult(rawText, fallbackError = null) {
  try {
    const parsed = extractJsonFromOutput(rawText)
    const status = VALID_STATUSES.has(parsed.status)
      ? parsed.status
      : 'inconclusive'
    return {
      status,
      summary:
        typeof parsed.summary === 'string'
          ? parsed.summary.trim()
          : fallbackError || 'No summary provided',
      observed:
        typeof parsed.observed === 'string' ? parsed.observed.trim() : '',
      expected:
        typeof parsed.expected === 'string' ? parsed.expected.trim() : '',
      evidenceFiles: Array.isArray(parsed.evidenceFiles)
        ? parsed.evidenceFiles.map(String)
        : [],
    }
  } catch (error) {
    return {
      status: 'inconclusive',
      summary:
        fallbackError ||
        `Failed to parse scenario result JSON: ${error.message}`,
      observed: rawText ? rawText.slice(0, 1000) : '',
      expected: '',
      evidenceFiles: [],
    }
  }
}

/**
 * Build the verification prompt for a single scenario execution.
 */
export function buildScenarioPrompt({
  scenario,
  platform,
  phase,
  commitSha,
  evidenceDir,
  resultPath,
  runId,
}) {
  return [
    `You are running an automated GitHub Desktop verification scenario on **${platform}** (${phase.toUpperCase()} commit \`${commitSha}\`).`,
    ``,
    `## Instructions`,
    `1. Read \`.github/skills/verify-desktop/SKILL.md\` and any relevant feature docs under \`.github/skills/verify-desktop/features/\`.`,
    `2. The unpackaged app is ALREADY built (\`out/main.js\` exists). Do NOT rebuild the app.`,
    `3. Launch the isolated app using:`,
    `   \`node .github/skills/verify-desktop/scripts/control-desktop.mjs launch --run-id ${runId} --evidence-dir "${evidenceDir}" --fixture ${scenario.fixture} ${scenario.launchFlags.join(' ')}\``,
    `4. Run \`node .github/skills/verify-desktop/scripts/control-desktop.mjs doctor --run-id ${runId}\` and verify \`"healthy": true\`.`,
    `5. Execute the scenario steps faithfully through real UI controls, dialogs, menus, and \`control-desktop.mjs\`.`,
    `6. Capture proof artifacts (ARIA snapshot + PNG screenshot for pre-state and post-state, plus git/persisted side-effect verification) in \`${evidenceDir}\`.`,
    `7. ALWAYS run \`node .github/skills/verify-desktop/scripts/control-desktop.mjs cleanup --run-id ${runId}\` before finishing, even if the scenario fails.`,
    ``,
    `## Scenario: ${scenario.title} (\`${scenario.id}\`)`,
    `- **Rationale:** ${scenario.rationale || '(none)'}`,
    `- **Related commits:** ${scenario.commits.join(', ') || '(none)'}`,
    `- **Expected behavior:** ${scenario.expectedBehavior}`,
    `- **Steps:**`,
    ...scenario.steps.map((step, index) => `  ${index + 1}. ${step}`),
    ``,
    `## Verdict rules`,
    `- \`"pass"\`: Every step succeeded and observed behavior matches expected behavior.`,
    `- \`"fail"\`: The app launched and reached the scenario, but exhibited a real behavioral defect, error dialog, crash, or mismatch against expected behavior.`,
    `- \`"inconclusive"\`: Harness, environment, or setup error prevented testing the scenario (do NOT mark harness issues as \`"fail"\`).`,
    ``,
    `## Required output`,
    `Write ONLY a valid JSON file to \`${resultPath}\` with this exact shape:`,
    '```json',
    JSON.stringify(
      {
        status: 'pass | fail | inconclusive',
        summary: 'Concise 1-2 sentence explanation of the outcome',
        observed: 'What actually happened in the app (include error text if any)',
        expected: scenario.expectedBehavior,
        evidenceFiles: ['relative-or-absolute paths to captured evidence files'],
      },
      null,
      2
    ),
    '```',
  ].join('\n')
}

export function quoteWindowsCmdArg(arg) {
  const str = String(arg)
  if (str.length === 0) {
    return '""'
  }
  if (!/[\s"&|<>^()]/.test(str)) {
    return str
  }
  let result = ''
  let backslashes = 0
  for (const ch of str) {
    if (ch === '\\') {
      backslashes++
    } else if (ch === '"') {
      result += '\\'.repeat(backslashes * 2 + 1) + '"'
      backslashes = 0
    } else {
      if (backslashes > 0) {
        result += '\\'.repeat(backslashes)
        backslashes = 0
      }
      result += ch
    }
  }
  if (backslashes > 0) {
    result += '\\'.repeat(backslashes * 2)
  }
  return `"${result}"`
}

function runCommand(command, args, options = {}) {
  const isWindows = process.platform === 'win32'
  if (isWindows && (command === 'npm' || command === 'copilot')) {
    const commandLine = [
      `${command}.cmd`,
      ...args.map(quoteWindowsCmdArg),
    ].join(' ')
    return spawnSync(commandLine, {
      encoding: 'utf8',
      shell: true,
      maxBuffer: 20 * 1024 * 1024,
      ...options,
    })
  }

  return spawnSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
    ...options,
  })
}

function safeCleanupRun(runId, cwd = process.cwd()) {
  const scriptPath = resolve(
    cwd,
    '.github/skills/verify-desktop/scripts/control-desktop.mjs'
  )
  if (!existsSync(scriptPath)) {
    return
  }
  spawnSync(process.execPath, [scriptPath, 'cleanup', '--run-id', runId], {
    cwd,
    env: { ...process.env, DESKTOP_REPO_ROOT: cwd },
    stdio: 'ignore',
    timeout: 60_000,
  })
}

function killProcessTree(pid) {
  if (!pid) {
    return
  }
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], {
        stdio: 'ignore',
        timeout: 15_000,
      })
    } else {
      // Negative PID kills the entire detached process group on POSIX.
      process.kill(-pid, 'SIGKILL')
    }
  } catch {
    // Process may have already exited.
  }
}

function listEvidenceFiles(dir) {
  if (!existsSync(dir)) {
    return []
  }
  return readdirSync(dir).map(name => join(dir, name))
}

function executeScenario({
  scenario,
  platform,
  phase,
  commitSha,
  evidenceRoot,
  model,
  autoTier,
  timeoutMs,
  cwd = process.cwd(),
}) {
  const scenarioEvidenceDir = resolve(evidenceRoot, phase, scenario.id)
  mkdirSync(scenarioEvidenceDir, { recursive: true })

  const runId = `${platform}-${phase}-${scenario.id}`.replace(
    /[^a-zA-Z0-9_-]/g,
    '-'
  )
  const promptPath = join(scenarioEvidenceDir, 'prompt.md')
  const resultPath = join(scenarioEvidenceDir, 'result.json')

  const prompt = buildScenarioPrompt({
    scenario,
    platform,
    phase,
    commitSha,
    evidenceDir: scenarioEvidenceDir,
    resultPath,
    runId,
  })
  writeFileSync(promptPath, prompt)

  const copilotArgs = [
    '-p',
    `Read and follow all instructions in ${promptPath}. Write the final JSON verdict to ${resultPath}.`,
    '--allow-all',
    '--no-ask-user',
    '--no-auto-update',
  ]
  if (model) {
    copilotArgs.push('--model', model)
  }
  if (autoTier && (!model || model === 'auto')) {
    copilotArgs.push('--auto-tier', autoTier)
  }

  const startedAt = Date.now()
  const proc = runCommand('copilot', copilotArgs, {
    cwd,
    env: { ...process.env, DESKTOP_REPO_ROOT: cwd },
    stdio: ['ignore', 'pipe', 'inherit'],
    timeout: timeoutMs,
  })
  const durationMs = Date.now() - startedAt

  // Always run cleanup as a safety net so no orphaned Electron processes linger.
  safeCleanupRun(runId, cwd)

  let fallbackError = null
  if (proc.error) {
    fallbackError = `Copilot CLI error: ${proc.error.message}`
  } else if (proc.status !== 0) {
    fallbackError = `Copilot CLI exited with code ${proc.status}`
  }

  const rawText = existsSync(resultPath)
    ? readFileSync(resultPath, 'utf8')
    : proc.stdout || ''

  const parsed = parseScenarioResult(rawText, fallbackError)
  const diskEvidence = listEvidenceFiles(scenarioEvidenceDir).filter(
    filePath => !filePath.endsWith('prompt.md') && !filePath.endsWith('result.json')
  )

  return {
    ...parsed,
    evidenceFiles:
      parsed.evidenceFiles.length > 0 ? parsed.evidenceFiles : diskEvidence,
    durationMs,
  }
}

/**
 * Apply only the isolated skill/hook delta (`merge-base(baseBranchRef, skillRef)..skillRef`)
 * onto the current checkout in `repoDir`, preserving the target application revision
 * without pulling in newer development commits from `skillRef`'s ancestry.
 */
export function applySkillDelta({
  repoDir,
  skillRef,
  baseBranchRef = 'origin/development',
}) {
  const skillBase = execFileSync(
    'git',
    ['-C', repoDir, 'merge-base', baseBranchRef, skillRef],
    { encoding: 'utf8' }
  ).trim()

  const patch = execFileSync(
    'git',
    ['-C', repoDir, 'diff', '--binary', `${skillBase}..${skillRef}`],
    { maxBuffer: 50 * 1024 * 1024 }
  )

  if (patch.length === 0) {
    return { ok: true, skillBase, error: null }
  }

  const applyProc = spawnSync(
    'git',
    ['-C', repoDir, 'apply', '--3way', '--index'],
    {
      input: patch,
      encoding: 'utf8',
      maxBuffer: 50 * 1024 * 1024,
    }
  )

  if (applyProc.status !== 0) {
    spawnSync('git', ['-C', repoDir, 'reset', '--hard', 'HEAD'], {
      stdio: 'ignore',
    })
    spawnSync('git', ['-C', repoDir, 'clean', '-fd'], {
      stdio: 'ignore',
    })
    return {
      ok: false,
      skillBase,
      error: `Failed to apply skill delta ${skillBase.slice(0, 10)}..${skillRef}:\n${applyProc.stdout || ''}\n${applyProc.stderr || ''}`.trim(),
    }
  }

  const commitProc = spawnSync(
    'git',
    [
      '-C',
      repoDir,
      '-c',
      'user.name=github-actions[bot]',
      '-c',
      'user.email=41898282+github-actions[bot]@users.noreply.github.com',
      'commit',
      '--no-verify',
      '-m',
      `Apply verification skill delta from ${skillRef}`,
    ],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  )

  if (commitProc.status !== 0) {
    return {
      ok: false,
      skillBase,
      error: `Failed to commit applied skill delta from ${skillRef}:\n${commitProc.stdout || ''}\n${commitProc.stderr || ''}`.trim(),
    }
  }

  return { ok: true, skillBase, error: null }
}

function prepareBaseWorktree({
  repoDir,
  worktreeDir,
  baseSha,
  skillRef,
  baseBranchRef = 'origin/development',
  statusFile,
}) {
  const writeStatus = payload => {
    writeFileSync(statusFile, `${JSON.stringify(payload, null, 2)}\n`)
  }

  try {
    console.log(`Creating baseline worktree at ${worktreeDir} (${baseSha})...`)
    execFileSync(
      'git',
      ['-C', repoDir, 'worktree', 'add', '--detach', worktreeDir, baseSha],
      { stdio: 'inherit' }
    )

    console.log(`Applying isolated skill delta from ${skillRef} onto baseline ${baseSha}...`)
    const applied = applySkillDelta({
      repoDir: worktreeDir,
      skillRef,
      baseBranchRef,
    })

    if (!applied.ok) {
      writeStatus({
        ok: false,
        worktreeDir,
        error: applied.error,
      })
      process.exitCode = 1
      return
    }

    console.log(`Initializing submodules in baseline worktree...`)
    execFileSync(
      'git',
      ['-C', worktreeDir, 'submodule', 'update', '--init', '--recursive'],
      { stdio: 'inherit' }
    )

    console.log(`Installing dependencies in baseline worktree...`)
    const ciProc = runCommand('npm', ['ci'], {
      cwd: worktreeDir,
      stdio: 'inherit',
    })
    if (ciProc.status !== 0) {
      writeStatus({
        ok: false,
        worktreeDir,
        error: `npm ci failed on baseline ${baseSha} (exit code ${ciProc.status})`,
      })
      process.exitCode = 1
      return
    }

    console.log(`Building unpackaged app for baseline ${baseSha}...`)
    const buildEnv = { ...process.env }
    delete buildEnv.GITHUB_ACTIONS
    const buildProc = runCommand('npm', ['run', 'test:e2e:build:unpackaged'], {
      cwd: worktreeDir,
      stdio: 'inherit',
      env: buildEnv,
    })
    if (buildProc.status !== 0) {
      writeStatus({
        ok: false,
        worktreeDir,
        error: `Unpackaged build failed on baseline ${baseSha} (exit code ${buildProc.status})`,
      })
      process.exitCode = 1
      return
    }

    writeStatus({ ok: true, worktreeDir, error: null })
  } catch (error) {
    writeStatus({
      ok: false,
      worktreeDir,
      error: `Baseline worktree preparation failed: ${error.message}`,
    })
    process.exitCode = 1
  }
}

function startParallelBaseBuild({ repoDir, baseSha, skillRef }) {
  const scratchDir = mkdtempSync(join(tmpdir(), 'regression-base-'))
  const worktreeDir = join(scratchDir, 'worktree')
  const statusFile = join(scratchDir, 'status.json')
  const logFile = join(scratchDir, 'build.log')
  const logFd = openSync(logFile, 'w')

  const child = spawn(
    process.execPath,
    [
      fileURLToPath(import.meta.url),
      '--prepare-base',
      '--repo-dir',
      repoDir,
      '--worktree-dir',
      worktreeDir,
      '--base-sha',
      baseSha,
      '--skill-ref',
      skillRef,
      '--status-file',
      statusFile,
    ],
    {
      stdio: ['ignore', logFd, logFd],
      detached: process.platform !== 'win32',
    }
  )
  closeSync(logFd)

  let finished = false
  const completion = new Promise(resolvePromise => {
    child.once('close', code => {
      finished = true
      resolvePromise({ code })
    })
    child.once('error', error => {
      finished = true
      resolvePromise({ code: 1, error })
    })
  })

  // Do not keep Node alive if HEAD scenarios succeed and we cancel/ignore the base build.
  child.unref()

  return {
    worktreeDir,
    statusFile,
    logFile,
    isFinished: () => finished,
    wait: () => completion,
    cancel: () => {
      if (!finished) {
        killProcessTree(child.pid)
      }
    },
  }
}

function parseArgs(argv) {
  const opts = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith('--')) {
      continue
    }
    const key = arg.slice(2)
    const next = argv[i + 1]
    if (next == null || next.startsWith('--')) {
      opts[key] = true
    } else {
      opts[key] = next
      i++
    }
  }
  return opts
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))

  if (opts['apply-skill']) {
    const result = applySkillDelta({
      repoDir: opts['repo-dir'] || process.cwd(),
      skillRef: opts['skill-ref'] || 'origin/verify-desktop-skill-backup',
      baseBranchRef: opts['base-branch-ref'] || 'origin/development',
    })
    if (!result.ok) {
      console.error(result.error)
      process.exitCode = 1
    } else {
      console.log(
        `Applied isolated skill delta (${result.skillBase.slice(0, 10)}..${opts['skill-ref'] || 'origin/verify-desktop-skill-backup'})`
      )
    }
    return
  }

  if (opts['prepare-base']) {
    prepareBaseWorktree({
      repoDir: opts['repo-dir'],
      worktreeDir: opts['worktree-dir'],
      baseSha: opts['base-sha'],
      skillRef: opts['skill-ref'],
      baseBranchRef: opts['base-branch-ref'] || 'origin/development',
      statusFile: opts['status-file'],
    })
    return
  }

  const planPath = opts.plan
  const platform = opts.platform
  const baseSha = opts['base-sha']
  const headSha = opts['head-sha']
  const skillRef = opts['skill-ref'] || 'origin/verify-desktop-skill-backup'
  const outputPath = opts.output || `results-${platform}.json`
  const evidenceDir = opts['evidence-dir'] || join('evidence', platform)
  const model = opts.model || ''
  const autoTier = opts['auto-tier'] || ''
  const timeoutMs = Number(opts['timeout-ms'] || DEFAULT_SCENARIO_TIMEOUT_MS)

  if (!planPath || !platform || !baseSha || !headSha) {
    throw new Error(
      '--plan, --platform, --base-sha, and --head-sha are required'
    )
  }

  const plan = JSON.parse(readFileSync(planPath, 'utf8'))
  const scenarios = (plan.scenarios ?? []).filter(s =>
    (s.platforms ?? ['macos', 'windows']).includes(platform)
  )

  mkdirSync(evidenceDir, { recursive: true })

  // Start building BASE_SHA in a separate worktree in parallel with HEAD scenarios.
  // Any failure is completely ignored unless at least one HEAD scenario actually fails.
  let baseBuild = null
  let baseBuildStartError = null
  if (scenarios.length > 0 && baseSha !== headSha) {
    try {
      baseBuild = startParallelBaseBuild({
        repoDir: process.cwd(),
        baseSha,
        skillRef,
      })
      console.log(
        `[${platform}] Started parallel BASE ${baseSha} build in ${baseBuild.worktreeDir}`
      )
    } catch (error) {
      baseBuildStartError = `Failed to start parallel BASE ${baseSha} build: ${error.message}`
      console.warn(`[${platform}] ${baseBuildStartError}`)
    }
  }

  // Phase 1: Run all matching scenarios on HEAD_SHA.
  const headResults = new Map()
  for (const scenario of scenarios) {
    console.log(`[${platform}] Running HEAD scenario: ${scenario.id}`)
    const result = executeScenario({
      scenario,
      platform,
      phase: 'head',
      commitSha: headSha,
      evidenceRoot: evidenceDir,
      model,
      autoTier,
      timeoutMs,
    })
    headResults.set(scenario.id, result)
    console.log(
      `[${platform}] HEAD ${scenario.id} => ${result.status} (${result.durationMs}ms)`
    )
  }

  // Phase 2: Lazy A/B — only await BASE_SHA build if any scenario failed on HEAD.
  const failedOnHead = scenarios.filter(
    s => headResults.get(s.id)?.status === 'fail'
  )
  const baseResults = new Map()
  let baseSetupError = null

  if (failedOnHead.length === 0) {
    if (baseBuild) {
      if (baseBuild.isFinished()) {
        console.log(
          `[${platform}] No HEAD failures; ignoring completed parallel BASE build.`
        )
      } else {
        console.log(
          `[${platform}] No HEAD failures; cancelling in-progress parallel BASE build.`
        )
        baseBuild.cancel()
      }
    }
  } else if (baseBuildStartError) {
    baseSetupError = baseBuildStartError
    console.error(`[${platform}] ${baseSetupError}`)
  } else if (baseBuild) {
    console.log(
      `[${platform}] ${failedOnHead.length} scenario(s) failed on HEAD; awaiting parallel BASE ${baseSha} build...`
    )
    const { code } = await baseBuild.wait()
    let setup = null
    if (existsSync(baseBuild.statusFile)) {
      try {
        setup = JSON.parse(readFileSync(baseBuild.statusFile, 'utf8'))
      } catch (error) {
        setup = {
          ok: false,
          error: `Parallel BASE build wrote invalid status JSON: ${error.message}`,
        }
      }
    } else {
      const logTail = existsSync(baseBuild.logFile)
        ? readFileSync(baseBuild.logFile, 'utf8').slice(-2000)
        : ''
      setup = {
        ok: false,
        error: `Parallel BASE build exited with code ${code} without status file.\n${logTail}`.trim(),
      }
    }

    if (!setup.ok) {
      baseSetupError = setup.error
      console.error(`[${platform}] ${baseSetupError}`)
    } else {
      for (const scenario of failedOnHead) {
        console.log(`[${platform}] Running BASE scenario: ${scenario.id}`)
        const result = executeScenario({
          scenario,
          platform,
          phase: 'base',
          commitSha: baseSha,
          evidenceRoot: evidenceDir,
          model,
          autoTier,
          timeoutMs,
          cwd: baseBuild.worktreeDir,
        })
        baseResults.set(scenario.id, result)
        console.log(
          `[${platform}] BASE ${scenario.id} => ${result.status} (${result.durationMs}ms)`
        )
      }
    }
  }

  const scenarioReports = scenarios.map(scenario => {
    const head = headResults.get(scenario.id)
    const base = baseResults.get(scenario.id) ?? null
    const classification = classifyScenarioResult(head, base)
    return {
      id: scenario.id,
      title: scenario.title,
      commits: scenario.commits,
      classification,
      head,
      base,
    }
  })

  const output = {
    platform,
    baseSha,
    headSha,
    completedAt: new Date().toISOString(),
    infraError: baseSetupError,
    scenarios: scenarioReports,
  }

  writeFileSync(outputPath, `${JSON.stringify(output, null, 2)}\n`)
  console.log(`Wrote ${platform} verification results to ${outputPath}`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(error => {
    console.error(error)
    process.exitCode = 1
  })
}
