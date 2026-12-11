import { execFileSync } from 'child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { fileURLToPath } from 'url'

const VALID_PLATFORMS = new Set(['macos', 'windows'])

const RUNTIME_EXACT_FILES = new Set([
  'app/app-info.ts',
  'app/git-info.ts',
  'app/package-info.ts',
  'app/package.json',
  'app/.npmrc',
  'app/.prebuild-installrc',
  'package.json',
  'tsconfig.json',
])

const RUNTIME_DIR_PREFIXES = [
  'app/src/',
  'app/styles/',
  'app/static/',
  'gemoji/',
  'vendor/',
]

const RUNTIME_GIT_PATHSPECS = [
  'app/src',
  'app/styles',
  'app/static',
  'app/app-info.ts',
  'app/git-info.ts',
  'app/package-info.ts',
  'app/webpack.common.ts',
  'app/webpack.development.ts',
  'app/webpack.production.ts',
  'app/package.json',
  'app/.npmrc',
  'app/.prebuild-installrc',
  'package.json',
  'tsconfig.json',
  'gemoji',
  'vendor',
  ':(exclude)**/*.md',
]

/**
 * Determine whether a repository-relative file path can affect GitHub Desktop's
 * runtime behavior. Excludes unit tests, docs, CI workflows, scripts, lint
 * configs, and lockfiles so planner context stays focused on app behavior.
 */
export function isRuntimeAffectingFile(filePath) {
  if (typeof filePath !== 'string') {
    return false
  }
  const normalized = filePath.replace(/\\/g, '/').trim()
  if (!normalized || /\.md$/i.test(normalized)) {
    return false
  }
  if (RUNTIME_EXACT_FILES.has(normalized)) {
    return true
  }
  if (/^app\/webpack\.[^/]+\.ts$/.test(normalized)) {
    return true
  }
  return RUNTIME_DIR_PREFIXES.some(prefix => normalized.startsWith(prefix))
}

/**
 * Filter a list of changed file paths to only those affecting app runtime.
 */
export function filterRuntimeFiles(files) {
  return files.filter(isRuntimeAffectingFile)
}

/**
 * Extract the first valid JSON object from raw model output (handles optional
 * markdown code fences or leading/trailing prose).
 */
export function extractJsonFromOutput(rawText) {
  const trimmed = rawText.trim()
  try {
    return JSON.parse(trimmed)
  } catch {
    // Fall through to fenced or braced extraction.
  }

  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenceMatch) {
    return JSON.parse(fenceMatch[1].trim())
  }

  const firstBrace = trimmed.indexOf('{')
  const lastBrace = trimmed.lastIndexOf('}')
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1))
  }

  throw new Error('Could not extract JSON object from planner output')
}

/**
 * Parse and validate an optional --max-scenarios value. Empty/omitted means
 * unlimited (0); any non-empty value must be a positive integer.
 */
export function parseMaxScenarios(rawValue) {
  if (rawValue == null) {
    return 0
  }
  const trimmed = String(rawValue).trim()
  if (trimmed === '') {
    return 0
  }
  if (!/^[1-9]\d*$/.test(trimmed)) {
    throw new Error(
      `Invalid --max-scenarios value "${rawValue}": must be a positive integer`
    )
  }
  return Number.parseInt(trimmed, 10)
}

/**
 * Validate and normalize a test plan produced by the planner agent.
 */
export function validateTestPlan(rawPlan, { maxScenarios = 0 } = {}) {
  if (typeof rawPlan !== 'object' || rawPlan === null) {
    throw new Error('Test plan must be a JSON object')
  }

  if (!Array.isArray(rawPlan.scenarios)) {
    throw new Error('Test plan must contain a "scenarios" array')
  }

  const rawScenarios = rawPlan.scenarios
  const seenIds = new Set()
  const scenarios = []

  for (const item of rawScenarios) {
    if (maxScenarios > 0 && scenarios.length >= maxScenarios) {
      break
    }
    if (typeof item !== 'object' || item === null) {
      continue
    }

    const rawId =
      typeof item.id === 'string' && item.id.trim().length > 0
        ? item.id
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9-_]+/g, '-')
        : `scenario-${scenarios.length + 1}`

    let id = rawId
    let suffix = 2
    while (seenIds.has(id)) {
      id = `${rawId}-${suffix++}`
    }
    seenIds.add(id)

    const title =
      typeof item.title === 'string' && item.title.trim().length > 0
        ? item.title.trim()
        : id

    const platforms = Array.isArray(item.platforms)
      ? item.platforms
          .map(p => String(p).toLowerCase())
          .filter(p => VALID_PLATFORMS.has(p))
      : ['macos', 'windows']

    const normalizedPlatforms =
      platforms.length > 0 ? [...new Set(platforms)] : ['macos', 'windows']

    const steps = Array.isArray(item.steps)
      ? item.steps.map(s => String(s).trim()).filter(Boolean)
      : []

    if (steps.length === 0) {
      continue
    }

    scenarios.push({
      id,
      title,
      rationale:
        typeof item.rationale === 'string' ? item.rationale.trim() : '',
      commits: Array.isArray(item.commits)
        ? item.commits.map(c => String(c).trim()).filter(Boolean)
        : [],
      platforms: normalizedPlatforms,
      fixture:
        typeof item.fixture === 'string' && item.fixture.trim().length > 0
          ? item.fixture.trim()
          : 'basic',
      launchFlags: Array.isArray(item.launchFlags)
        ? item.launchFlags.map(f => String(f).trim()).filter(Boolean)
        : [],
      steps,
      expectedBehavior:
        typeof item.expectedBehavior === 'string'
          ? item.expectedBehavior.trim()
          : '',
    })
  }

  return {
    summary:
      typeof rawPlan.summary === 'string'
        ? rawPlan.summary.trim()
        : `Generated ${scenarios.length} verification scenario(s).`,
    skippedReason:
      typeof rawPlan.skippedReason === 'string'
        ? rawPlan.skippedReason.trim()
        : null,
    scenarios,
  }
}

/**
 * Build the planner prompt for Copilot CLI.
 */
export function buildPlannerPrompt({
  baseSha,
  headSha,
  commitsSummary,
  diffStat,
  changedFiles,
  excludedFileCount = 0,
  skillOverview,
  featureDocs,
  maxScenarios,
  outputPath,
}) {
  return [
    `You are planning automated regression verification tests for GitHub Desktop.`,
    `Compare changes in \`development\` from baseline \`${baseSha}\` to \`${headSha}\`.`,
    ``,
    `## Goal`,
    `Create an exhaustive regression test plan that covers every potential user-facing code path affected by these changes, executable on both macOS and Windows using the \`verify-desktop\` skill.`,
    `Inspect the git diff ONLY for the runtime files listed below (e.g. \`git diff ${baseSha}..${headSha} -- <path>\`) and affected source files before finalizing the plan. Do NOT waste context reading unit tests (\`app/test/\`), docs, CI workflows, scripts, or lockfiles. Trace every modified function, conditional branch, feature flag/entitlement gate, UI state transition, error/fallback path, persisted setting, and caller/interaction impacted by the changes. Plan dedicated scenarios for each distinct code path (happy paths, edge cases, boundary conditions, negative/disabled states, and platform-specific branches) rather than sampling only a few highlights.`,
    ``,
    `## Constraints`,
    maxScenarios > 0
      ? `- Return at most ${maxScenarios} scenarios, prioritized by regression risk and code-path coverage.`
      : `- Do NOT artificially cap the number of scenarios; include as many distinct scenarios as needed to exhaustively cover every affected user-facing code path (avoiding redundant duplicates that exercise the exact same path).`,
    `- Skip changes that have no user-facing runtime impact (internal refactors with no observable behavior change, comments, dead code). If nothing warrants E2E verification, return \`"scenarios": []\` with a clear \`"skippedReason"\`.`,
    `- Every scenario must be executable headlessly via \`.github/skills/verify-desktop/scripts/control-desktop.mjs\` (the target commit will be merged with \`verify-desktop-skill-backup\`, so all E2E hooks like \`--seed-account\`, \`--mock-api\`, \`--mock-copilot\`, \`--preview-features\`, \`oauth-callback\`, \`git-delay\`, \`no-editors\`, and \`trigger-notification\` are available).`,
    `- Only include scenarios whose expected behavior is clear and deterministic (avoid live external network dependencies).`,
    `- Specify \`platforms\` as \`["macos", "windows"]\` unless a change is strictly OS-specific (e.g. macOS menu bar or Windows-only shell/path handling).`,
    ``,
    `## Commits touching runtime files (${baseSha.slice(0, 10)}..${headSha.slice(0, 10)})`,
    '```',
    commitsSummary || '(no non-merge commits)',
    '```',
    ``,
    `## Runtime diff stat`,
    '```',
    diffStat || '(empty)',
    '```',
    ``,
    excludedFileCount > 0
      ? `## Changed runtime files (${excludedFileCount} non-runtime file(s) excluded)`
      : `## Changed runtime files`,
    '```',
    changedFiles.slice(0, 200).join('\n') || '(none)',
    '```',
    ``,
    `## verify-desktop skill reference`,
    skillOverview,
    ``,
    `## verify-desktop feature map`,
    featureDocs,
    ``,
    `## Output requirements`,
    `Write ONLY a valid JSON file to \`${outputPath}\` with this exact schema:`,
    '```json',
    JSON.stringify(
      {
        summary: 'One-paragraph summary of what changed and what will be tested',
        skippedReason: null,
        scenarios: [
          {
            id: 'kebab-case-id',
            title: 'Short scenario title',
            rationale: 'Why this could regress based on the diff',
            commits: ['abc1234'],
            platforms: ['macos', 'windows'],
            fixture: 'basic',
            launchFlags: ['--auto-onboard'],
            steps: [
              'Launch with fixture and flags, verify doctor is healthy',
              'Perform user-facing UI actions via control-desktop.mjs',
              'Verify UI state and git/persisted side effects',
            ],
            expectedBehavior:
              'Exact observable behavior expected when no regression exists',
          },
        ],
      },
      null,
      2
    ),
    '```',
    `You may inspect specific changed files in the repo using git or file reading tools if you need more detail before finalizing \`${outputPath}\`.`,
  ].join('\n')
}

function git(args) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  }).trim()
}

function readSkillDocsFromRef(skillRef) {
  const skillOverview = git([
    'show',
    `${skillRef}:.github/skills/verify-desktop/SKILL.md`,
  ])

  const featureList = git([
    'ls-tree',
    '--name-only',
    skillRef,
    '.github/skills/verify-desktop/features/',
  ])
    .split('\n')
    .filter(p => p.endsWith('.md'))

  const featureDocs = featureList
    .map(filePath => {
      const content = git(['show', `${skillRef}:${filePath}`])
      return `### ${filePath}\n${content}`
    })
    .join('\n\n')

  return { skillOverview, featureDocs }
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
  const baseSha = opts['base-sha']
  const headSha = opts['head-sha']
  const skillRef = opts['skill-ref'] || 'origin/verify-desktop-skill-backup'
  const outputPath = opts.output || 'test-plan.json'
  const maxScenarios = parseMaxScenarios(opts['max-scenarios'])
  const model = opts.model || ''
  const autoTier = opts['auto-tier'] || ''

  if (!baseSha || !headSha) {
    throw new Error('--base-sha and --head-sha are required')
  }

  const allChangedFiles = git([
    'diff',
    '--name-only',
    `${baseSha}..${headSha}`,
  ])
    .split('\n')
    .filter(Boolean)

  const changedFiles = filterRuntimeFiles(allChangedFiles)
  const excludedFileCount = allChangedFiles.length - changedFiles.length

  if (changedFiles.length === 0) {
    const finalPlan = {
      baseSha,
      headSha,
      generatedAt: new Date().toISOString(),
      summary: `No app-runtime files changed between ${baseSha.slice(0, 10)} and ${headSha.slice(0, 10)} (${excludedFileCount} non-runtime file(s) excluded).`,
      skippedReason:
        'Only non-runtime files changed (tests, docs, CI workflows, scripts, or lockfiles).',
      scenarios: [],
    }

    writeFileSync(outputPath, `${JSON.stringify(finalPlan, null, 2)}\n`)

    const githubOutput = opts['github-output'] || process.env.GITHUB_OUTPUT
    if (githubOutput) {
      writeFileSync(githubOutput, `scenario_count=0\n`, { flag: 'a' })
    }

    console.log(
      `Skipped planner invocation: 0 runtime files changed (${excludedFileCount} non-runtime file(s) excluded).`
    )
    return
  }

  const diffScope =
    changedFiles.length <= 200 ? changedFiles : RUNTIME_GIT_PATHSPECS

  const commitsSummary =
    git([
      'log',
      '--no-merges',
      '--format=%h %s',
      `${baseSha}..${headSha}`,
      '--',
      ...diffScope,
    ]) ||
    git(['log', '--format=%h %s', `${baseSha}..${headSha}`, '--', ...diffScope])

  const diffStat = git([
    'diff',
    '--stat',
    `${baseSha}..${headSha}`,
    '--',
    ...diffScope,
  ])

  const { skillOverview, featureDocs } = readSkillDocsFromRef(skillRef)

  const prompt = buildPlannerPrompt({
    baseSha,
    headSha,
    commitsSummary,
    diffStat,
    changedFiles,
    excludedFileCount,
    skillOverview,
    featureDocs,
    maxScenarios,
    outputPath,
  })

  const promptDir = mkdtempSync(join(tmpdir(), 'regression-plan-'))
  const promptPath = join(promptDir, 'planner-prompt.md')
  writeFileSync(promptPath, prompt)

  const copilotArgs = [
    '-p',
    `Read and follow all instructions in ${promptPath}. Write the final JSON plan to ${outputPath}.`,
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

  let stdout = ''
  try {
    stdout = execFileSync('copilot', copilotArgs, {
      encoding: 'utf8',
      maxBuffer: 20 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'inherit'],
    })
  } finally {
    rmSync(promptDir, { recursive: true, force: true })
  }

  const rawText = existsSync(outputPath)
    ? readFileSync(outputPath, 'utf8')
    : stdout

  const rawPlan = extractJsonFromOutput(rawText)
  const validated = validateTestPlan(rawPlan, { maxScenarios })

  const finalPlan = {
    baseSha,
    headSha,
    generatedAt: new Date().toISOString(),
    ...validated,
  }

  writeFileSync(outputPath, `${JSON.stringify(finalPlan, null, 2)}\n`)

  const githubOutput = opts['github-output'] || process.env.GITHUB_OUTPUT
  if (githubOutput) {
    writeFileSync(
      githubOutput,
      `scenario_count=${finalPlan.scenarios.length}\n`,
      { flag: 'a' }
    )
  }

  console.log(
    `Generated test plan with ${finalPlan.scenarios.length} scenario(s) at ${outputPath}`
  )
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main()
}
