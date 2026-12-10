import { execFileSync } from 'child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { fileURLToPath } from 'url'

export const DEFAULT_ARTIFACT_NAME = 'regression-baseline'
export const DEFAULT_BASELINE_FILENAME = 'regression-baseline.json'
const DEFAULT_MAX_RUN_PAGES = 10
const DEFAULT_RUNS_PER_PAGE = 100
const DEFAULT_BASELINE_RETENTION_DAYS = 90

/**
 * Parse a JSON baseline payload and validate that it has a valid commit SHA.
 */
export function parseBaselinePayload(rawText) {
  const parsed = JSON.parse(rawText)
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    typeof parsed.lastTestedSha !== 'string' ||
    !/^[0-9a-f]{7,40}$/i.test(parsed.lastTestedSha)
  ) {
    throw new Error('Baseline payload must contain a valid "lastTestedSha" SHA')
  }

  return {
    lastTestedSha: parsed.lastTestedSha,
    previousSha:
      typeof parsed.previousSha === 'string' ? parsed.previousSha : null,
    runId: parsed.runId != null ? String(parsed.runId) : null,
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
    initialized: Boolean(parsed.initialized),
  }
}

/**
 * Build a normalized baseline JSON payload.
 */
export function formatBaselinePayload({
  lastTestedSha,
  previousSha = null,
  runId = null,
  updatedAt = new Date().toISOString(),
  initialized = false,
}) {
  return {
    lastTestedSha,
    previousSha,
    runId: runId != null ? String(runId) : null,
    updatedAt,
    initialized: Boolean(initialized),
  }
}

/**
 * Select the newest completed successful workflow run that contains an
 * unexpired baseline artifact.
 */
export function selectLatestBaselineArtifact(
  runs,
  artifactsByRunId,
  artifactName = DEFAULT_ARTIFACT_NAME
) {
  const orderedRuns = [...runs].sort((a, b) => {
    const aTime = Date.parse(a.created_at ?? '') || 0
    const bTime = Date.parse(b.created_at ?? '') || 0
    return bTime - aTime
  })

  for (const run of orderedRuns) {
    if (run.conclusion !== 'success') {
      continue
    }
    const artifacts = artifactsByRunId.get(run.id) ?? []
    const match = artifacts.find(
      artifact => artifact.name === artifactName && !artifact.expired
    )
    if (match) {
      return { run, artifact: match }
    }
  }

  return null
}

/**
 * Decide the run mode from resolved base and head SHAs.
 */
export function determineBaselineAction({
  baseSha,
  headSha,
  isManualOverride = false,
}) {
  if (!baseSha) {
    return {
      action: 'bootstrap',
      baseSha: null,
      headSha,
      isManualOverride,
    }
  }

  if (baseSha === headSha) {
    return {
      action: 'noop',
      baseSha,
      headSha,
      isManualOverride,
    }
  }

  return {
    action: 'verify',
    baseSha,
    headSha,
    isManualOverride,
  }
}

function ghApiJson(endpoint) {
  const stdout = execFileSync('gh', ['api', endpoint], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return JSON.parse(stdout)
}

function downloadBaselineFromRun({ repo, runId, artifactName }) {
  const tempDir = mkdtempSync(join(tmpdir(), 'regression-baseline-'))
  try {
    execFileSync(
      'gh',
      [
        'run',
        'download',
        String(runId),
        '--repo',
        repo,
        '--name',
        artifactName,
        '--dir',
        tempDir,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    )
    const content = readFileSync(
      join(tempDir, DEFAULT_BASELINE_FILENAME),
      'utf8'
    )
    return parseBaselinePayload(content)
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
}

/**
 * Paginate completed workflow runs until the newest successful run containing
 * an unexpired baseline artifact is found, or history exceeds retention bounds.
 */
export function findLatestBaselineRun({
  fetchRunsPage,
  fetchRunArtifacts,
  artifactName = DEFAULT_ARTIFACT_NAME,
  currentRunId = null,
  maxPages = DEFAULT_MAX_RUN_PAGES,
  maxAgeDays = DEFAULT_BASELINE_RETENTION_DAYS,
  nowMs = Date.now(),
}) {
  const cutoffMs = nowMs - maxAgeDays * 24 * 60 * 60 * 1000

  for (let page = 1; page <= maxPages; page++) {
    const runs = fetchRunsPage(page) ?? []
    if (runs.length === 0) {
      break
    }

    const candidateRuns = runs.filter(
      run =>
        run.conclusion === 'success' &&
        (currentRunId == null || String(run.id) !== String(currentRunId))
    )

    const artifactsByRunId = new Map()
    for (const run of candidateRuns) {
      const artifacts = fetchRunArtifacts(run.id) ?? []
      artifactsByRunId.set(run.id, artifacts)
      const selected = selectLatestBaselineArtifact(
        [run],
        artifactsByRunId,
        artifactName
      )
      if (selected) {
        return selected
      }
    }

    const oldestRunTime = Math.min(
      ...runs.map(r => Date.parse(r.created_at ?? '') || nowMs)
    )
    if (oldestRunTime < cutoffMs) {
      break
    }
  }

  return null
}

function resolveBaselineFromGitHub({
  repo,
  workflow,
  headSha,
  baseShaOverride,
  headShaOverride = '',
  artifactName,
  currentRunId,
}) {
  const isManualOverride = Boolean(baseShaOverride || headShaOverride)
  if (baseShaOverride) {
    return determineBaselineAction({
      baseSha: baseShaOverride,
      headSha,
      isManualOverride: true,
    })
  }

  const selected = findLatestBaselineRun({
    artifactName,
    currentRunId,
    fetchRunsPage: page => {
      try {
        const runsResponse = ghApiJson(
          `repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/runs?status=completed&per_page=${DEFAULT_RUNS_PER_PAGE}&page=${page}`
        )
        return runsResponse.workflow_runs ?? []
      } catch (error) {
        const stderr = String(error.stderr ?? error.message ?? '')
        if (stderr.includes('404')) {
          return []
        }
        throw error
      }
    },
    fetchRunArtifacts: runId => {
      const artifactsResponse = ghApiJson(
        `repos/${repo}/actions/runs/${runId}/artifacts?per_page=50`
      )
      return artifactsResponse.artifacts ?? []
    },
  })

  if (selected) {
    const payload = downloadBaselineFromRun({
      repo,
      runId: selected.run.id,
      artifactName,
    })
    return {
      ...determineBaselineAction({
        baseSha: payload.lastTestedSha,
        headSha,
        isManualOverride,
      }),
      sourceRunId: String(selected.run.id),
    }
  }

  return determineBaselineAction({
    baseSha: null,
    headSha,
    isManualOverride,
  })
}

function parseArgs(argv) {
  const [command, ...rest] = argv
  const opts = {}
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]
    if (!arg.startsWith('--')) {
      continue
    }
    const key = arg.slice(2)
    const next = rest[i + 1]
    if (next == null || next.startsWith('--')) {
      opts[key] = true
    } else {
      opts[key] = next
      i++
    }
  }
  return { command, opts }
}

function appendGitHubOutputs(githubOutputPath, pairs) {
  if (!githubOutputPath) {
    return
  }
  const lines = Object.entries(pairs).map(
    ([key, value]) => `${key}=${value ?? ''}`
  )
  writeFileSync(githubOutputPath, `${lines.join('\n')}\n`, { flag: 'a' })
}

function main() {
  const { command, opts } = parseArgs(process.argv.slice(2))

  if (command === 'resolve') {
    const result = resolveBaselineFromGitHub({
      repo: opts.repo,
      workflow: opts.workflow,
      headSha: opts['head-sha'],
      baseShaOverride: opts['base-sha-override'] || '',
      headShaOverride: opts['head-sha-override'] || '',
      artifactName: opts['artifact-name'] || DEFAULT_ARTIFACT_NAME,
      currentRunId: opts['current-run-id'] || process.env.GITHUB_RUN_ID,
    })

    if (opts.output) {
      writeFileSync(opts.output, `${JSON.stringify(result, null, 2)}\n`)
    }

    appendGitHubOutputs(opts['github-output'] || process.env.GITHUB_OUTPUT, {
      action: result.action,
      base_sha: result.baseSha ?? '',
      head_sha: result.headSha,
      is_manual_override: result.isManualOverride ? 'true' : 'false',
      source_run_id: result.sourceRunId ?? '',
    })

    console.log(JSON.stringify(result, null, 2))
    return
  }

  if (command === 'write') {
    const payload = formatBaselinePayload({
      lastTestedSha: opts['head-sha'],
      previousSha: opts['previous-sha'] || null,
      runId: opts['run-id'] || process.env.GITHUB_RUN_ID || null,
      initialized: Boolean(opts.initialized),
    })
    const outputPath = opts.output || DEFAULT_BASELINE_FILENAME
    writeFileSync(outputPath, `${JSON.stringify(payload, null, 2)}\n`)
    console.log(`Wrote baseline payload to ${outputPath}`)
    return
  }

  throw new Error(`Unknown command: ${command ?? '(none)'}`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main()
}
