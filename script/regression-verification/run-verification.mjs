import { execFileSync, spawnSync } from 'child_process'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'fs'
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
  return /[\s"&|<>^()]/.test(str) ? `"${str.replace(/"/g, '\\"')}"` : str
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

function safeCleanupRun(runId) {
  const scriptPath = resolve(
    '.github/skills/verify-desktop/scripts/control-desktop.mjs'
  )
  if (!existsSync(scriptPath)) {
    return
  }
  spawnSync(process.execPath, [scriptPath, 'cleanup', '--run-id', runId], {
    stdio: 'ignore',
    timeout: 60_000,
  })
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
    stdio: ['ignore', 'pipe', 'inherit'],
    timeout: timeoutMs,
  })
  const durationMs = Date.now() - startedAt

  // Always run cleanup as a safety net so no orphaned Electron processes linger.
  safeCleanupRun(runId)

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

function checkoutAndMergeBase({ baseSha, headSha, skillRef }) {
  execFileSync('git', ['checkout', '--detach', '--force', baseSha], {
    stdio: 'inherit',
  })

  const mergeProc = spawnSync(
    'git',
    ['merge', '--no-edit', '--no-ff', skillRef],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  )

  if (mergeProc.status !== 0) {
    spawnSync('git', ['merge', '--abort'], { stdio: 'ignore' })
    return {
      ok: false,
      error: `Failed to merge ${skillRef} into baseline ${baseSha}:\n${mergeProc.stdout || ''}\n${mergeProc.stderr || ''}`.trim(),
    }
  }

  // Re-install dependencies only if lockfiles changed between HEAD and BASE.
  const lockDiff = execFileSync(
    'git',
    [
      'diff',
      '--name-only',
      headSha,
      baseSha,
      '--',
      'package-lock.json',
      'app/package-lock.json',
    ],
    { encoding: 'utf8' }
  ).trim()

  if (lockDiff.length > 0) {
    console.log(
      `Lockfiles changed between HEAD and BASE (${lockDiff}); running npm ci...`
    )
    const ciProc = runCommand('npm', ['ci'], { stdio: 'inherit' })
    if (ciProc.status !== 0) {
      return {
        ok: false,
        error: `npm ci failed on baseline ${baseSha} (exit code ${ciProc.status})`,
      }
    }
  }

  console.log(`Building unpackaged app for baseline ${baseSha}...`)
  const buildEnv = { ...process.env }
  delete buildEnv.GITHUB_ACTIONS
  const buildProc = runCommand('npm', ['run', 'test:e2e:build:unpackaged'], {
    stdio: 'inherit',
    env: buildEnv,
  })
  if (buildProc.status !== 0) {
    return {
      ok: false,
      error: `Unpackaged build failed on baseline ${baseSha} (exit code ${buildProc.status})`,
    }
  }

  return { ok: true, error: null }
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

function main() {
  const opts = parseArgs(process.argv.slice(2))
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

  // Phase 2: Lazy A/B — only build and run BASE_SHA for scenarios that failed on HEAD.
  const failedOnHead = scenarios.filter(
    s => headResults.get(s.id)?.status === 'fail'
  )
  const baseResults = new Map()
  let baseSetupError = null

  if (failedOnHead.length > 0) {
    console.log(
      `[${platform}] ${failedOnHead.length} scenario(s) failed on HEAD; verifying on BASE ${baseSha}...`
    )
    const setup = checkoutAndMergeBase({ baseSha, headSha, skillRef })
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
  main()
}
