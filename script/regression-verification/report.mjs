import { existsSync, readFileSync, writeFileSync } from 'fs'
import { fileURLToPath } from 'url'

/**
 * Aggregate macOS and Windows verification results into a unified regression report.
 */
export function aggregateResults({
  plan,
  macosResults = null,
  windowsResults = null,
  baseSha,
  headSha,
  action,
  dryRun = false,
  isManualOverride = false,
}) {
  const infraErrors = []
  const platformResults = [
    { platform: 'macos', data: macosResults },
    { platform: 'windows', data: windowsResults },
  ]

  if (action === 'verify' && !dryRun) {
    for (const { platform, data } of platformResults) {
      if (!data) {
        infraErrors.push(`Missing verification results for ${platform}.`)
      } else if (data.infraError) {
        infraErrors.push(`${platform}: ${data.infraError}`)
      } else {
        const inconclusiveIds = (data.scenarios ?? [])
          .filter(
            e =>
              e.classification === 'inconclusive' ||
              e.classification === 'needs_triage'
          )
          .map(e => e.id)
        if (inconclusiveIds.length > 0) {
          infraErrors.push(
            `${platform}: inconclusive verification result(s) for ${inconclusiveIds.join(', ')}`
          )
        }
      }
    }
  }

  const confirmedRegressions = []
  const preExisting = []
  const needsTriage = []
  const passed = []

  const scenariosById = new Map()
  for (const scenario of plan?.scenarios ?? []) {
    scenariosById.set(scenario.id, {
      id: scenario.id,
      title: scenario.title,
      commits: scenario.commits ?? [],
      byPlatform: {},
    })
  }

  for (const { platform, data } of platformResults) {
    for (const entry of data?.scenarios ?? []) {
      if (!scenariosById.has(entry.id)) {
        scenariosById.set(entry.id, {
          id: entry.id,
          title: entry.title,
          commits: entry.commits ?? [],
          byPlatform: {},
        })
      }
      scenariosById.get(entry.id).byPlatform[platform] = entry
    }
  }

  for (const scenario of scenariosById.values()) {
    const entries = Object.entries(scenario.byPlatform)
    if (entries.length === 0) {
      continue
    }

    const regressionPlatforms = entries
      .filter(([, e]) => e.classification === 'confirmed_regression')
      .map(([p]) => p)

    const triagePlatforms = entries
      .filter(
        ([, e]) =>
          e.classification === 'needs_triage' ||
          e.classification === 'inconclusive'
      )
      .map(([p]) => p)

    const preExistingPlatforms = entries
      .filter(([, e]) => e.classification === 'pre_existing')
      .map(([p]) => p)

    if (regressionPlatforms.length > 0) {
      confirmedRegressions.push({
        ...scenario,
        platforms: regressionPlatforms,
      })
    } else if (triagePlatforms.length > 0) {
      needsTriage.push({
        ...scenario,
        platforms: triagePlatforms,
      })
    } else if (preExistingPlatforms.length > 0) {
      preExisting.push({
        ...scenario,
        platforms: preExistingPlatforms,
      })
    } else {
      passed.push(scenario)
    }
  }

  const shouldAdvanceBaseline =
    !dryRun &&
    !isManualOverride &&
    (action === 'no-scenarios' ||
      (action === 'verify' && infraErrors.length === 0))

  return {
    baseSha,
    headSha,
    action,
    dryRun,
    isManualOverride,
    planSummary: plan?.summary ?? '',
    skippedReason: plan?.skippedReason ?? null,
    confirmedRegressions,
    needsTriage,
    preExisting,
    passed,
    infraErrors,
    shouldAdvanceBaseline,
  }
}

/**
 * Render a Markdown summary suitable for $GITHUB_STEP_SUMMARY.
 */
export function renderMarkdownReport(report) {
  const lines = []
  const shortBase = report.baseSha ? report.baseSha.slice(0, 10) : 'none'
  const shortHead = report.headSha ? report.headSha.slice(0, 10) : 'none'

  lines.push(`## Regression Verification Summary`)
  lines.push(``)
  lines.push(`- **Range:** \`${shortBase}..${shortHead}\``)
  lines.push(`- **Mode:** \`${report.action}\`${report.dryRun ? ' (dry run)' : ''}`)
  lines.push(
    `- **Baseline advance:** ${report.shouldAdvanceBaseline ? `Yes → \`${shortHead}\`` : 'No'}`
  )
  lines.push(``)

  if (report.planSummary) {
    lines.push(`### Change Summary`)
    lines.push(report.planSummary)
    lines.push(``)
  }

  if (report.action === 'no-scenarios') {
    lines.push(`### Result`)
    lines.push(
      `No user-facing E2E scenarios required verification. ${report.skippedReason ?? ''}`.trim()
    )
    return lines.join('\n')
  }

  if (report.dryRun) {
    lines.push(`### Dry Run — Planned Scenarios`)
    if (report.passed.length === 0 && !report.planSummary) {
      lines.push(`See uploaded \`test-plan\` artifact.`)
    }
    return lines.join('\n')
  }

  if (report.infraErrors.length > 0) {
    lines.push(`### Infrastructure / Merge Errors`)
    for (const err of report.infraErrors) {
      lines.push(`- ${err}`)
    }
    lines.push(``)
  }

  lines.push(`### Confirmed Regressions (${report.confirmedRegressions.length})`)
  if (report.confirmedRegressions.length === 0) {
    lines.push(`No regressions detected between \`${shortBase}\` and \`${shortHead}\`.`)
  } else {
    lines.push(`| Scenario | Platforms | Suspected Commits | Summary |`)
    lines.push(`| --- | --- | --- | --- |`)
    for (const reg of report.confirmedRegressions) {
      const commits =
        reg.commits.length > 0 ? reg.commits.map(c => `\`${c}\``).join(', ') : '—'
      const summaries = reg.platforms
        .map(p => `**${p}**: ${reg.byPlatform[p]?.head?.summary ?? ''}`)
        .join('<br>')
      lines.push(
        `| \`${reg.id}\` — ${reg.title} | ${reg.platforms.join(', ')} | ${commits} | ${summaries} |`
      )
    }
    lines.push(``)
    for (const reg of report.confirmedRegressions) {
      lines.push(`#### \`${reg.id}\`: ${reg.title}`)
      for (const platform of reg.platforms) {
        const entry = reg.byPlatform[platform]
        lines.push(`- **${platform} HEAD (fail):** ${entry?.head?.observed || entry?.head?.summary || '(no details)'}`)
        lines.push(`- **${platform} BASE (pass):** ${entry?.base?.observed || entry?.base?.summary || '(no details)'}`)
      }
      lines.push(``)
    }
  }
  lines.push(``)

  if (report.needsTriage.length > 0) {
    lines.push(`### Needs Triage / Inconclusive (${report.needsTriage.length})`)
    for (const item of report.needsTriage) {
      const details = item.platforms
        .map(p => `${p}: ${item.byPlatform[p]?.head?.summary ?? 'inconclusive'}`)
        .join('; ')
      lines.push(`- \`${item.id}\` (${item.title}) — ${details}`)
    }
    lines.push(``)
  }

  if (report.preExisting.length > 0) {
    lines.push(`### Pre-existing Failures (Failed on both BASE and HEAD) (${report.preExisting.length})`)
    for (const item of report.preExisting) {
      lines.push(`- \`${item.id}\` (${item.title}) on ${item.platforms.join(', ')}`)
    }
    lines.push(``)
  }

  lines.push(`### Passed Scenarios (${report.passed.length})`)
  if (report.passed.length === 0) {
    lines.push(`(none)`)
  } else {
    for (const item of report.passed) {
      const platforms = Object.keys(item.byPlatform).join(', ')
      lines.push(`- \`${item.id}\` — ${item.title} (${platforms})`)
    }
  }

  return lines.join('\n')
}

function readJsonIfExists(filePath) {
  if (!filePath || !existsSync(filePath)) {
    return null
  }
  return JSON.parse(readFileSync(filePath, 'utf8'))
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
  const plan = readJsonIfExists(opts.plan)
  const macosResults = readJsonIfExists(opts['macos-results'])
  const windowsResults = readJsonIfExists(opts['windows-results'])

  const report = aggregateResults({
    plan,
    macosResults,
    windowsResults,
    baseSha: opts['base-sha'] || '',
    headSha: opts['head-sha'] || '',
    action: opts.action || 'verify',
    dryRun: opts['dry-run'] === 'true' || opts['dry-run'] === true,
    isManualOverride:
      opts['manual-override'] === 'true' || opts['manual-override'] === true,
  })

  const markdown = renderMarkdownReport(report)

  if (opts['summary-output']) {
    writeFileSync(opts['summary-output'], `${markdown}\n`)
  }
  if (opts['json-output']) {
    writeFileSync(opts['json-output'], `${JSON.stringify(report, null, 2)}\n`)
  }

  const githubOutput = opts['github-output'] || process.env.GITHUB_OUTPUT
  if (githubOutput) {
    writeFileSync(
      githubOutput,
      [
        `should_advance_baseline=${report.shouldAdvanceBaseline ? 'true' : 'false'}`,
        `regression_count=${report.confirmedRegressions.length}`,
        `infra_error_count=${report.infraErrors.length}`,
      ].join('\n') + '\n',
      { flag: 'a' }
    )
  }

  console.log(markdown)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main()
}
