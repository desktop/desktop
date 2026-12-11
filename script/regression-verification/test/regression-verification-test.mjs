import assert from 'node:assert'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import {
  determineBaselineAction,
  findLatestBaselineRun,
  formatBaselinePayload,
  parseBaselinePayload,
  selectLatestBaselineArtifact,
} from '../baseline.mjs'
import {
  extractJsonFromOutput,
  filterRuntimeFiles,
  isRuntimeAffectingFile,
  parseMaxScenarios,
  validateTestPlan,
} from '../plan.mjs'
import { aggregateResults, renderMarkdownReport } from '../report.mjs'
import {
  applySkillDelta,
  classifyScenarioResult,
  parseScenarioResult,
  quoteWindowsCmdArg,
} from '../run-verification.mjs'

describe('regression-verification baseline', () => {
  it('parses and formats valid baseline payloads', () => {
    const formatted = formatBaselinePayload({
      lastTestedSha: 'a1b2c3d4e5f60718293a',
      previousSha: '0123456789abcdef0123',
      runId: 42,
      updatedAt: '2026-12-10T06:00:00.000Z',
      initialized: false,
    })

    const parsed = parseBaselinePayload(JSON.stringify(formatted))
    assert.strictEqual(parsed.lastTestedSha, 'a1b2c3d4e5f60718293a')
    assert.strictEqual(parsed.previousSha, '0123456789abcdef0123')
    assert.strictEqual(parsed.runId, '42')
    assert.strictEqual(parsed.initialized, false)
  })

  it('rejects invalid baseline SHA payloads', () => {
    assert.throws(() => parseBaselinePayload('{"lastTestedSha":"not-a-sha"}'))
  })

  it('selects newest successful run with an unexpired baseline artifact', () => {
    const runs = [
      { id: 1, conclusion: 'success', created_at: '2026-12-08T06:00:00Z' },
      { id: 2, conclusion: 'failure', created_at: '2026-12-10T06:00:00Z' },
      { id: 3, conclusion: 'success', created_at: '2026-12-09T06:00:00Z' },
    ]
    const artifacts = new Map([
      [1, [{ name: 'regression-baseline', expired: false }]],
      [2, [{ name: 'regression-baseline', expired: false }]],
      [3, [{ name: 'regression-baseline', expired: true }]],
    ])

    const selected = selectLatestBaselineArtifact(runs, artifacts)
    assert.strictEqual(selected?.run.id, 1)
  })

  it('paginates workflow run history before falling back to bootstrap', () => {
    const nowMs = Date.parse('2026-12-10T06:00:00Z')
    const pages = {
      1: [
        { id: 101, conclusion: 'failure', created_at: '2026-12-10T05:00:00Z' },
        { id: 100, conclusion: 'success', created_at: '2026-12-09T06:00:00Z' },
      ],
      2: [
        { id: 99, conclusion: 'success', created_at: '2026-12-08T06:00:00Z' },
      ],
    }
    const artifactsByRun = {
      100: [], // e.g., dry run without baseline artifact
      99: [{ name: 'regression-baseline', expired: false }],
    }

    const selected = findLatestBaselineRun({
      fetchRunsPage: page => pages[page] ?? [],
      fetchRunArtifacts: runId => artifactsByRun[runId] ?? [],
      nowMs,
    })

    assert.strictEqual(selected?.run.id, 99)
  })

  it('chooses bootstrap on first run, noop on equal SHAs, verify otherwise', () => {
    assert.strictEqual(
      determineBaselineAction({ baseSha: null, headSha: 'aaaaaaa' }).action,
      'bootstrap'
    )
    assert.strictEqual(
      determineBaselineAction({ baseSha: 'aaaaaaa', headSha: 'aaaaaaa' })
        .action,
      'noop'
    )
    assert.strictEqual(
      determineBaselineAction({ baseSha: 'aaaaaaa', headSha: 'bbbbbbb' })
        .action,
      'verify'
    )
  })
})

describe('regression-verification planner', () => {
  it('extracts JSON wrapped in markdown code fences', () => {
    const parsed = extractJsonFromOutput(
      'Here is the plan:\n```json\n{"summary":"ok","scenarios":[]}\n```'
    )
    assert.deepStrictEqual(parsed, { summary: 'ok', scenarios: [] })
  })

  it('validates, deduplicates, and supports unlimited or capped scenarios', () => {
    const rawPlan = {
      summary: 'Test commit flow',
      scenarios: [
        {
          id: 'Commit Flow',
          title: 'Basic commit',
          commits: ['abc1234'],
          platforms: ['macos', 'linux'],
          steps: ['Open app', 'Commit file'],
          expectedBehavior: 'Commit appears in history',
        },
        {
          id: 'Commit Flow',
          title: 'Duplicate ID gets suffixed',
          steps: ['Step 1'],
        },
        {
          id: 'empty-steps',
          title: 'Should be skipped',
          steps: [],
        },
        {
          id: 'third-scenario',
          title: 'Kept when unlimited, capped when maxScenarios is 2',
          steps: ['Step 1'],
        },
      ],
    }

    const unlimited = validateTestPlan(rawPlan)
    assert.strictEqual(unlimited.scenarios.length, 3)
    assert.strictEqual(unlimited.scenarios[2].id, 'third-scenario')

    const capped = validateTestPlan(rawPlan, { maxScenarios: 2 })
    assert.strictEqual(capped.scenarios.length, 2)
    assert.strictEqual(capped.scenarios[0].id, 'commit-flow')
    assert.deepStrictEqual(capped.scenarios[0].platforms, ['macos'])
    assert.strictEqual(capped.scenarios[1].id, 'commit-flow-2')
    assert.deepStrictEqual(capped.scenarios[1].platforms, ['macos', 'windows'])
  })

  it('rejects planner responses without a scenarios array', () => {
    assert.throws(
      () => validateTestPlan({ error: 'could not inspect changes' }),
      /scenarios/i
    )
    assert.throws(() => validateTestPlan({ scenarios: null }), /scenarios/i)
  })

  it('validates max_scenarios as optional positive integer', () => {
    assert.strictEqual(parseMaxScenarios(undefined), 0)
    assert.strictEqual(parseMaxScenarios(''), 0)
    assert.strictEqual(parseMaxScenarios('  '), 0)
    assert.strictEqual(parseMaxScenarios('5'), 5)
    assert.throws(() => parseMaxScenarios('0'), /positive integer/i)
    assert.throws(() => parseMaxScenarios('-3'), /positive integer/i)
    assert.throws(() => parseMaxScenarios('2.5'), /positive integer/i)
    assert.throws(() => parseMaxScenarios('abc'), /positive integer/i)
  })

  it('filters changed files to runtime-affecting paths only', () => {
    const input = [
      'app/src/ui/app.tsx',
      'app/styles/_variables.scss',
      'app/static/common/logo.png',
      'app/package.json',
      'app/.npmrc',
      'app/webpack.common.ts',
      'package.json',
      'vendor/desktop-trampoline/src/main.rs',
      'gemoji/index.json',
      'app/test/unit/app-test.ts',
      'app/src/ui/README.md',
      'docs/technical/overview.md',
      '.github/workflows/regression-verification.yml',
      'script/regression-verification/plan.mjs',
      'eslint-rules/no-foo.js',
      'package-lock.json',
      'app/package-lock.json',
      'changelog.json',
    ]

    assert.deepStrictEqual(filterRuntimeFiles(input), [
      'app/src/ui/app.tsx',
      'app/styles/_variables.scss',
      'app/static/common/logo.png',
      'app/package.json',
      'app/.npmrc',
      'app/webpack.common.ts',
      'package.json',
      'vendor/desktop-trampoline/src/main.rs',
      'gemoji/index.json',
    ])
    assert.strictEqual(isRuntimeAffectingFile('app\\src\\lib\\git.ts'), true)
    assert.strictEqual(isRuntimeAffectingFile('app\\test\\unit\\git.ts'), false)
  })
})

describe('regression-verification A/B classification & report', () => {
  it('classifies HEAD vs BASE outcomes accurately', () => {
    assert.strictEqual(classifyScenarioResult({ status: 'pass' }), 'passed')
    assert.strictEqual(
      classifyScenarioResult({ status: 'fail' }, { status: 'pass' }),
      'confirmed_regression'
    )
    assert.strictEqual(
      classifyScenarioResult({ status: 'fail' }, { status: 'fail' }),
      'pre_existing'
    )
    assert.strictEqual(
      classifyScenarioResult({ status: 'fail' }, { status: 'inconclusive' }),
      'needs_triage'
    )
    assert.strictEqual(
      classifyScenarioResult({ status: 'inconclusive' }, null),
      'inconclusive'
    )
  })

  it('falls back to inconclusive when agent result JSON is malformed', () => {
    const res = parseScenarioResult('not json at all', 'CLI timed out')
    assert.strictEqual(res.status, 'inconclusive')
    assert.strictEqual(res.summary, 'CLI timed out')
  })

  it('quotes Windows .cmd arguments with spaces or shell metacharacters', () => {
    assert.strictEqual(quoteWindowsCmdArg('--no-ask-user'), '--no-ask-user')
    assert.strictEqual(quoteWindowsCmdArg(''), '""')
    assert.strictEqual(
      quoteWindowsCmdArg('Read and follow all instructions in C:\\tmp\\p.md.'),
      '"Read and follow all instructions in C:\\tmp\\p.md."'
    )
    assert.strictEqual(
      quoteWindowsCmdArg('say "hello" & bye'),
      '"say \\"hello\\" & bye"'
    )
    assert.strictEqual(
      quoteWindowsCmdArg('C:\\path with spaces\\'),
      '"C:\\path with spaces\\\\"'
    )
    assert.strictEqual(
      quoteWindowsCmdArg('escaped \\"quote\\" here'),
      '"escaped \\\\\\"quote\\\\\\" here"'
    )
  })

  it('aggregates cross-OS results, renders summary, and guards baseline advance', () => {
    const plan = {
      summary: 'Diff touched commit button and branch picker.',
      scenarios: [
        { id: 'commit-flow', title: 'Commit flow', commits: ['111aaaa'] },
        { id: 'branch-switch', title: 'Branch switch', commits: ['222bbbb'] },
      ],
    }

    const macosResults = {
      platform: 'macos',
      infraError: null,
      scenarios: [
        {
          id: 'commit-flow',
          title: 'Commit flow',
          commits: ['111aaaa'],
          classification: 'confirmed_regression',
          head: { status: 'fail', summary: 'Commit button disabled' },
          base: { status: 'pass', summary: 'Commit succeeded' },
        },
        {
          id: 'branch-switch',
          title: 'Branch switch',
          commits: ['222bbbb'],
          classification: 'passed',
          head: { status: 'pass', summary: 'Switched branch' },
          base: null,
        },
      ],
    }

    const windowsResults = {
      platform: 'windows',
      infraError: null,
      scenarios: [
        {
          id: 'commit-flow',
          title: 'Commit flow',
          commits: ['111aaaa'],
          classification: 'passed',
          head: { status: 'pass', summary: 'Commit succeeded' },
          base: null,
        },
        {
          id: 'branch-switch',
          title: 'Branch switch',
          commits: ['222bbbb'],
          classification: 'passed',
          head: { status: 'pass', summary: 'Switched branch' },
          base: null,
        },
      ],
    }

    const report = aggregateResults({
      plan,
      macosResults,
      windowsResults,
      baseSha: '0000000000',
      headSha: '1111111111',
      action: 'verify',
    })

    assert.strictEqual(report.confirmedRegressions.length, 1)
    assert.deepStrictEqual(report.confirmedRegressions[0].platforms, ['macos'])
    assert.strictEqual(report.passed.length, 1)
    assert.strictEqual(report.shouldAdvanceBaseline, true)

    const md = renderMarkdownReport(report)
    assert.ok(md.includes('Confirmed Regressions (1)'))
    assert.ok(md.includes('commit-flow'))
    assert.ok(md.includes('Commit button disabled'))

    // Missing Windows results must block baseline advancement.
    const partial = aggregateResults({
      plan,
      macosResults,
      windowsResults: null,
      baseSha: '0000000000',
      headSha: '1111111111',
      action: 'verify',
    })
    assert.strictEqual(partial.infraErrors.length, 1)
    assert.strictEqual(partial.shouldAdvanceBaseline, false)

    // Inconclusive HEAD or BASE results must also block baseline advancement.
    const inconclusive = aggregateResults({
      plan,
      macosResults: {
        platform: 'macos',
        infraError: null,
        scenarios: [
          {
            id: 'commit-flow',
            title: 'Commit flow',
            commits: ['111aaaa'],
            classification: 'inconclusive',
            head: { status: 'inconclusive', summary: 'CLI timed out' },
            base: null,
          },
        ],
      },
      windowsResults: {
        platform: 'windows',
        infraError: null,
        scenarios: [
          {
            id: 'commit-flow',
            title: 'Commit flow',
            commits: ['111aaaa'],
            classification: 'needs_triage',
            head: { status: 'fail', summary: 'Button missing' },
            base: { status: 'inconclusive', summary: 'BASE CLI timed out' },
          },
        ],
      },
      baseSha: '0000000000',
      headSha: '1111111111',
      action: 'verify',
    })
    assert.strictEqual(inconclusive.infraErrors.length, 2)
    assert.strictEqual(inconclusive.shouldAdvanceBaseline, false)
  })

  it('applies only the isolated skill delta without importing newer development commits into BASE', () => {
    const repoDir = mkdtempSync(join(tmpdir(), 'regression-skill-delta-'))
    const git = args =>
      execFileSync('git', ['-C', repoDir, ...args], {
        encoding: 'utf8',
      }).trim()

    try {
      git(['init', '-b', 'development'])
      git(['config', 'core.autocrlf', 'false'])
      git(['config', 'user.name', 'Test User'])
      git(['config', 'user.email', 'test@example.com'])

      // Commit 1 (BASE): app behavior is good.
      writeFileSync(join(repoDir, 'app.txt'), 'base-good\n')
      git(['add', 'app.txt'])
      git(['commit', '-m', 'BASE commit'])
      const baseSha = git(['rev-parse', 'HEAD'])

      // Commit 2 (HEAD on development): introduces a regression in app.txt.
      writeFileSync(join(repoDir, 'app.txt'), 'head-regressed\n')
      git(['add', 'app.txt'])
      git(['commit', '-m', 'HEAD regression commit'])

      // Skill branch created from newer development tip, adding only skill files.
      git(['checkout', '-b', 'verify-desktop-skill-backup'])
      writeFileSync(join(repoDir, 'skill.txt'), 'verify-hook\n')
      git(['add', 'skill.txt'])
      git(['commit', '-m', 'Add verification skill'])

      // Check out older BASE_SHA and apply isolated skill delta.
      git(['checkout', '--detach', baseSha])
      const result = applySkillDelta({
        repoDir,
        skillRef: 'verify-desktop-skill-backup',
        baseBranchRef: 'development',
      })

      assert.strictEqual(result.ok, true)
      assert.strictEqual(
        readFileSync(join(repoDir, 'skill.txt'), 'utf8').trim(),
        'verify-hook'
      )
      assert.strictEqual(
        readFileSync(join(repoDir, 'app.txt'), 'utf8').trim(),
        'base-good'
      )
    } finally {
      rmSync(repoDir, { recursive: true, force: true })
    }
  })
})
