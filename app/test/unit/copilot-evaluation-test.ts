import assert from 'node:assert'
import { describe, it } from 'node:test'
import { join } from 'path'
import { mkdir, readFile, writeFile } from 'fs/promises'
import { CopilotClient } from '@github/copilot-sdk'
import type { SessionConfig } from '@github/copilot-sdk'
import {
  getCopilotEvaluationIntegrationId,
  listCopilotEvaluationModels,
  runCopilotEvaluation,
} from '../../src/lib/copilot-evaluation'
import { CopilotAssistedCommitResponseSchema } from '../../src/lib/copilot-assisted-commit'
import { CopilotCommitMessageResponseSchema } from '../../src/lib/copilot-commit-message'
import { isolateGitConfig } from '../helpers/git-config'
import { createTempDirectory } from '../helpers/temp'
import { deferred } from '../helpers/copilot-assisted-commit'
import {
  ICopilotEvaluationRequest,
  IEvaluationRepositoryInput,
} from '../../src/lib/copilot-evaluation-protocol'

const analysis = {
  snapshotId: 'fixture-snapshot',
  changes: [
    {
      id: 'fixture-change',
      kind: 'text-hunk' as const,
      path: 'file.txt',
      diff: '@@ -1 +1 @@\n-old\n+new\n',
    },
  ],
}

function request(
  input: ICopilotEvaluationRequest['input'] = {
    kind: 'analysis',
    analysis,
  }
): ICopilotEvaluationRequest {
  return {
    protocolVersion: 1,
    feature: 'assisted-commit',
    model: 'offline-fixture',
    input,
    transport: {
      kind: 'fixture',
      responses: [
        { type: 'plan', groups: [{ title: 'Update the selected change' }] },
      ],
    },
  }
}

const repository: IEvaluationRepositoryInput = {
  kind: 'repository',
  baseFiles: { 'file.txt': 'old\n' },
  files: { 'file.txt': 'new\n' },
  selection: [{ path: 'file.txt' }],
}

describe('Copilot evaluation adapter', () => {
  it('rejects escaping paths and Git metadata before materializing fixtures', async () => {
    for (const path of [
      '../outside',
      '/absolute',
      'nested/../outside',
      'nested\\outside',
      '.git/config',
      '.GIT/config',
      '.git./config',
      'git~1/config',
      'C:/outside',
    ]) {
      const result = await runCopilotEvaluation(
        request({
          ...repository,
          baseFiles: { [path]: 'unsafe' },
        })
      )
      assert.strictEqual(result.error?.code, 'invalid-request')
      assert.strictEqual(result.turns.length, 0)
    }
  })

  it('validates actual Git trees without altering real fixture state', async () => {
    const result = await runCopilotEvaluation(request(repository))
    assert.strictEqual(result.status, 'ok', result.error?.message)
    assert.strictEqual(result.transport, 'fixture')
    assert.strictEqual(result.turns.length, 1)
    assert.deepStrictEqual(
      result.turns[0].responseSchema,
      CopilotAssistedCommitResponseSchema
    )
    const raw: unknown = JSON.parse(result.turns[0].content ?? '')
    assert.deepStrictEqual(raw, {
      result: {
        ...result.response,
        commits:
          result.response?.kind === 'plan'
            ? result.response.commits.map(commit => ({
                ...commit,
                partialChanges: commit.partialChanges ?? [],
              }))
            : [],
        title: '',
        description: '',
      },
    })
    assert.strictEqual(result.response?.kind, 'plan')
    assert.deepStrictEqual(result.validation, {
      kind: 'repository',
      trees: [result.validation?.selectedTree],
      selectedTree: result.validation?.selectedTree,
      preservedHead: true,
      preservedIndex: true,
      preservedWorktree: true,
    })
  })

  it('does not seed an inherited external index', async t => {
    const index = join(await createTempDirectory(t), 'external-index')
    const previous = process.env
    t.after(() => {
      process.env = previous
    })
    process.env = { ...previous, GIT_INDEX_FILE: index }

    const result = await runCopilotEvaluation(request(repository))
    await assert.rejects(readFile(index), { code: 'ENOENT' })
    assert.strictEqual(result.status, 'ok', result.error?.message)
    assert.strictEqual(result.validation?.preservedIndex, true)
  })

  it('does not capture inherited attribute or history sources', async t => {
    const source = join(await createTempDirectory(t), 'external-source')
    await writeFile(source, 'not-a-fixture-object\n')
    const previous = process.env
    t.after(() => {
      process.env = previous
    })
    for (const name of [
      'GIT_ATTR_SOURCE',
      'GIT_GRAFT_FILE',
      'GIT_SHALLOW_FILE',
    ]) {
      process.env = { ...previous, [name]: source }
      const result = await runCopilotEvaluation(request(repository))
      assert.strictEqual(
        result.status,
        'ok',
        `${name}: ${result.error?.message}`
      )
      assert.strictEqual(result.validation?.preservedIndex, true)
    }
  })

  it('passes only selected hunks and excludes unselected files from prompts', async () => {
    const lines = Array.from({ length: 40 }, (_, i) => `line ${i}\n`)
    const changed = [...lines]
    changed[1] = 'selected change\n'
    changed[30] = 'UNSELECTED_HUNK_SENTINEL\n'
    const result = await runCopilotEvaluation(
      request({
        kind: 'repository',
        baseFiles: { 'file.txt': lines.join(''), other: 'old\n' },
        files: {
          'file.txt': changed.join(''),
          other: 'UNSELECTED_FILE_SENTINEL\n',
        },
        selection: [{ path: 'file.txt', hunks: [0] }],
      })
    )
    assert.strictEqual(result.status, 'ok', result.error?.message)
    assert.strictEqual(result.analysis?.changes.length, 1)
    assert.ok(result.turns[0].userPrompt.includes('selected change'))
    assert.ok(!result.turns[0].userPrompt.includes('UNSELECTED_'))
  })

  it('keeps hunk selection consistent when ambient Git changes diff context', async t => {
    await isolateGitConfig(t)
    const config = process.env.GIT_CONFIG_GLOBAL
    assert.ok(config)
    await writeFile(config, '[diff]\n\tcontext = 100\n')
    const lines = Array.from({ length: 40 }, (_, i) => `line ${i}\n`)
    const changed = [...lines]
    changed[1] = 'UNSELECTED_HUNK_SENTINEL\n'
    changed[30] = 'selected change\n'
    const result = await runCopilotEvaluation(
      request({
        kind: 'repository',
        baseFiles: { 'file.txt': lines.join('') },
        files: { 'file.txt': changed.join('') },
        selection: [{ path: 'file.txt', hunks: [1] }],
      })
    )
    assert.strictEqual(result.status, 'ok', result.error?.message)
    assert.ok(result.turns[0].userPrompt.includes('+selected change'))
    assert.ok(!result.turns[0].userPrompt.includes('UNSELECTED_'))
  })

  it('ignores inherited command configuration during diff and snapshot capture', async t => {
    const hooks = await createTempDirectory(t)
    await writeFile(join(hooks, 'pre-commit'), '#!/bin/sh\nexit 1\n', {
      mode: 0o755,
    })
    const previous = process.env
    t.after(() => {
      process.env = previous
    })
    const lines = Array.from({ length: 40 }, (_, i) => `line ${i}\n`)
    const changed = [...lines]
    changed[1] = 'UNSELECTED_HUNK_SENTINEL\n'
    changed[30] = 'selected change\n'
    for (const configuration of [
      {
        GIT_CONFIG_PARAMETERS: `'diff.context=100' 'core.hooksPath=${hooks}'`,
      },
      {
        GIT_CONFIG_COUNT: '2',
        GIT_CONFIG_KEY_0: 'diff.context',
        GIT_CONFIG_VALUE_0: '100',
        GIT_CONFIG_KEY_1: 'core.hooksPath',
        GIT_CONFIG_VALUE_1: hooks,
      },
    ]) {
      process.env = { ...previous, ...configuration }
      const result = await runCopilotEvaluation(
        request({
          kind: 'repository',
          baseFiles: { 'file.txt': lines.join('') },
          files: { 'file.txt': changed.join('') },
          selection: [{ path: 'file.txt', hunks: [1] }],
        })
      )
      assert.strictEqual(result.status, 'ok', result.error?.message)
      assert.ok(result.turns[0].userPrompt.includes('+selected change'))
      assert.ok(!result.turns[0].userPrompt.includes('UNSELECTED_'))
    }
  })

  it('does not use ambient XDG ignore rules when seeding a fixture', async t => {
    const xdg = await createTempDirectory(t)
    await mkdir(join(xdg, 'git'))
    await writeFile(join(xdg, 'git', 'ignore'), 'file.txt\n')
    const previous = process.env.XDG_CONFIG_HOME
    t.after(() => {
      if (previous === undefined) {
        delete process.env.XDG_CONFIG_HOME
      } else {
        process.env.XDG_CONFIG_HOME = previous
      }
    })
    process.env.XDG_CONFIG_HOME = xdg
    const result = await runCopilotEvaluation(request(repository))
    assert.strictEqual(result.status, 'ok', result.error?.message)
    assert.ok(result.analysis?.changes[0].diff?.includes('-old'))
  })

  it('tracks declared baseline files even when fixture ignore rules match them', async () => {
    for (const ignore of ['file.txt\n', '*\n']) {
      const result = await runCopilotEvaluation(
        request({
          ...repository,
          baseFiles: { ...repository.baseFiles, '.gitignore': ignore },
        })
      )
      assert.strictEqual(result.status, 'ok', result.error?.message)
      assert.ok(result.analysis?.changes[0].diff?.includes('-old'))
      assert.ok(result.analysis?.changes[0].diff?.includes('+new'))
      assert.strictEqual(result.validation?.preservedIndex, true)
    }
  })

  it('handles binary fixture changes as indivisible atomic units', async () => {
    const result = await runCopilotEvaluation(
      request({
        kind: 'repository',
        baseFiles: { binary: '\0old' },
        files: { binary: '\0new' },
        selection: [{ path: 'binary' }],
      })
    )
    assert.strictEqual(result.status, 'ok', result.error?.message)
    assert.strictEqual(result.analysis?.changes[0].kind, 'atomic')
  })

  it('rejects empty analysis and invalid deadlines before making model calls', async () => {
    const empty = await runCopilotEvaluation(
      request({
        kind: 'analysis',
        analysis: { snapshotId: 'empty', changes: [] },
      })
    )
    assert.strictEqual(empty.error?.code, 'empty-selection')
    assert.strictEqual(empty.turns.length, 0)
    const timeout = await runCopilotEvaluation({
      ...request(),
      timeoutMs: 0,
    })
    assert.strictEqual(timeout.error?.code, 'invalid-request')
    assert.strictEqual(timeout.turns.length, 0)
  })

  it('resolves evaluation integration ID only from DESKTOP_EVAL_COPILOT_INTEGRATION_ID', async () => {
    assert.strictEqual(
      getCopilotEvaluationIntegrationId({}),
      'copilot-desktop-dev'
    )
    assert.strictEqual(
      getCopilotEvaluationIntegrationId({
        GITHUB_COPILOT_INTEGRATION_ID: 'agentic-workflows',
      }),
      'copilot-desktop-dev'
    )
    assert.strictEqual(
      getCopilotEvaluationIntegrationId({
        DESKTOP_EVAL_COPILOT_INTEGRATION_ID: '   ',
        GITHUB_COPILOT_INTEGRATION_ID: 'agentic-workflows',
      }),
      'copilot-desktop-dev'
    )
    assert.strictEqual(
      getCopilotEvaluationIntegrationId({
        DESKTOP_EVAL_COPILOT_INTEGRATION_ID: ' agentic-workflows ',
      }),
      'agentic-workflows'
    )
  })

  it('skips empty token env vars when falling back to GITHUB_TOKEN', async t => {
    const previous = {
      COPILOT_GITHUB_TOKEN: process.env.COPILOT_GITHUB_TOKEN,
      GH_TOKEN: process.env.GH_TOKEN,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    }
    process.env.COPILOT_GITHUB_TOKEN = ''
    process.env.GH_TOKEN = '   '
    process.env.GITHUB_TOKEN = 'synthetic-fallback-token'
    t.after(() => {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) {
          delete process.env[key]
        } else {
          process.env[key] = value
        }
      }
    })
    t.mock.method(CopilotClient.prototype, 'start', async () => {})
    t.mock.method(CopilotClient.prototype, 'listModels', async () => [
      { id: 'auto' },
    ])
    t.mock.method(CopilotClient.prototype, 'stop', async () => [])
    const models = await listCopilotEvaluationModels()
    assert.deepStrictEqual(models, ['auto'])
  })

  it('redacts normalized fallback and padded tokens in evaluation errors', async t => {
    const previous = {
      COPILOT_GITHUB_TOKEN: process.env.COPILOT_GITHUB_TOKEN,
      GH_TOKEN: process.env.GH_TOKEN,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    }
    t.after(() => {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) {
          delete process.env[key]
        } else {
          process.env[key] = value
        }
      }
    })

    process.env.COPILOT_GITHUB_TOKEN = ''
    process.env.GH_TOKEN = '   '
    process.env.GITHUB_TOKEN = '  synthetic-fallback-secret  '
    const fallbackResult = await runCopilotEvaluation(
      request({
        ...repository,
        selection: [{ path: '../synthetic-fallback-secret' }],
      })
    )
    assert.strictEqual(fallbackResult.status, 'error')
    assert.ok(fallbackResult.error?.message.includes('[REDACTED]'))
    assert.ok(
      !fallbackResult.error?.message.includes('synthetic-fallback-secret')
    )

    process.env.COPILOT_GITHUB_TOKEN = '  synthetic-padded-secret  '
    delete process.env.GH_TOKEN
    delete process.env.GITHUB_TOKEN
    const paddedResult = await runCopilotEvaluation(
      request({
        ...repository,
        selection: [{ path: '../synthetic-padded-secret' }],
      })
    )
    assert.strictEqual(paddedResult.status, 'error')
    assert.ok(paddedResult.error?.message.includes('[REDACTED]'))
    assert.ok(!paddedResult.error?.message.includes('synthetic-padded-secret'))
  })

  it('cancels model preflight during startup without requesting model metadata', async t => {
    const previous = process.env.COPILOT_GITHUB_TOKEN
    process.env.COPILOT_GITHUB_TOKEN = 'synthetic-evaluation-token'
    t.after(() => {
      if (previous === undefined) {
        delete process.env.COPILOT_GITHUB_TOKEN
      } else {
        process.env.COPILOT_GITHUB_TOKEN = previous
      }
    })
    const controller = new AbortController()
    const start = t.mock.method(CopilotClient.prototype, 'start', async () => {
      controller.abort()
    })
    const list = t.mock.method(
      CopilotClient.prototype,
      'listModels',
      async () => assert.fail('Cancelled preflight requested model metadata')
    )
    const stop = t.mock.method(
      CopilotClient.prototype,
      'forceStop',
      async () => {}
    )
    await assert.rejects(
      listCopilotEvaluationModels(controller.signal),
      /Model preflight cancelled/
    )
    assert.strictEqual(start.mock.callCount(), 1)
    assert.strictEqual(list.mock.callCount(), 0)
    assert.strictEqual(stop.mock.callCount(), 1)
  })

  it('uses evaluation attribution for initial and whole-selection planning sessions', async t => {
    const previous = process.env.COPILOT_GITHUB_TOKEN
    process.env.COPILOT_GITHUB_TOKEN = 'synthetic-evaluation-token'
    t.after(() => {
      if (previous === undefined) {
        delete process.env.COPILOT_GITHUB_TOKEN
      } else {
        process.env.COPILOT_GITHUB_TOKEN = previous
      }
    })
    const captured = new Error('Session configuration captured')
    const createSession = t.mock.method(
      CopilotClient.prototype,
      'createSession',
      async (_config: SessionConfig) => {
        throw captured
      }
    )
    t.mock.method(CopilotClient.prototype, 'stop', async () => [])
    for (const mode of ['plan', 'single-commit'] as const) {
      const result = await runCopilotEvaluation({
        ...request(),
        mode,
        transport: { kind: 'copilot' },
      })
      assert.strictEqual(result.status, 'error')
      assert.strictEqual(result.error?.message, captured.message)
    }
    assert.strictEqual(createSession.mock.callCount(), 2)
    for (const call of createSession.mock.calls) {
      assert.strictEqual(
        call.arguments[0].clientName,
        'github/desktop-evals/assisted-commit'
      )
    }
  })

  for (const cancel of [true, false]) {
    const code = cancel ? 'cancelled' : 'timed-out'
    it(`records elapsed turn time when planning is ${code}`, async t => {
      const previous = process.env.COPILOT_GITHUB_TOKEN
      process.env.COPILOT_GITHUB_TOKEN = 'synthetic-evaluation-token'
      t.after(() => {
        if (previous === undefined) {
          delete process.env.COPILOT_GITHUB_TOKEN
        } else {
          process.env.COPILOT_GITHUB_TOKEN = previous
        }
      })
      if (!cancel) {
        t.mock.timers.enable({ apis: ['setTimeout'] })
      }
      const sent = deferred<void>()
      const disconnect = t.mock.fn(async () => {})
      t.mock.method(CopilotClient.prototype, 'createSession', async () => ({
        on: () => () => {},
        send: async () => {
          sent.resolve()
          return 'synthetic-request'
        },
        disconnect,
      }))
      const stop = t.mock.method(
        CopilotClient.prototype,
        'forceStop',
        async () => {}
      )
      const controller = new AbortController()
      const pending = runCopilotEvaluation(
        {
          ...request(),
          timeoutMs: 100,
          transport: { kind: 'copilot' },
        },
        controller.signal
      )
      await sent.promise
      if (cancel) {
        controller.abort()
      } else {
        t.mock.timers.tick(100)
      }
      const result = await pending
      assert.strictEqual(result.error?.code, code)
      assert.strictEqual(result.turns.length, 1)
      assert.ok(result.turns[0].durationMs > 0)
      assert.strictEqual(disconnect.mock.callCount(), 0)
      assert.strictEqual(stop.mock.callCount(), 1)
    })
  }

  it('preserves malformed output and never retries it into a pass', async () => {
    const result = await runCopilotEvaluation({
      ...request(repository),
      transport: {
        kind: 'fixture',
        responses: [{ type: 'raw', content: '{' }],
      },
    })

    assert.strictEqual(result.error?.code, 'invalid-response')
    assert.strictEqual(result.turns.length, 1)
    assert.strictEqual(result.turns[0].content, '{')
    assert.strictEqual(result.validation?.preservedWorktree, true)
  })

  it('rejects legacy bare outcomes instead of bypassing the structured envelope', async () => {
    const result = await runCopilotEvaluation({
      ...request(),
      transport: {
        kind: 'fixture',
        responses: [
          {
            type: 'raw',
            content: JSON.stringify({
              kind: 'plan',
              snapshotId: analysis.snapshotId,
              commits: [
                {
                  title: 'Update file',
                  description: '',
                  changeIds: [analysis.changes[0].id],
                },
              ],
            }),
          },
        ],
      },
    })
    assert.strictEqual(result.status, 'error')
    assert.strictEqual(result.error?.code, 'invalid-response')
    assert.strictEqual(result.turns.length, 1)
    assert.ok(result.turns[0].content?.includes(analysis.snapshotId))
  })

  it('rejects a raw refusal instead of accepting it or inventing a whole-selection message', async () => {
    const content = JSON.stringify({
      result: {
        kind: 'unsafe',
        snapshotId: analysis.snapshotId,
        reason: 'Changes not analyzable',
      },
    })
    const result = await runCopilotEvaluation({
      ...request(),
      transport: {
        kind: 'fixture',
        responses: [{ type: 'raw', content }],
      },
    })
    assert.strictEqual(result.status, 'error')
    assert.strictEqual(result.error?.code, 'invalid-response')
    assert.strictEqual(result.response, undefined)
    assert.strictEqual(result.turns.length, 1)
    assert.strictEqual(result.turns[0].content, content)
  })

  it('distinguishes semantically invalid schema envelopes from invalid JSON', async () => {
    const result = await runCopilotEvaluation({
      ...request(),
      transport: {
        kind: 'fixture',
        responses: [
          {
            type: 'raw',
            content: JSON.stringify({
              result: {
                kind: 'plan',
                snapshotId: analysis.snapshotId,
                commits: [
                  {
                    title: 'Duplicate ownership',
                    description: '',
                    changeIds: [analysis.changes[0].id, analysis.changes[0].id],
                  },
                ],
              },
            }),
          },
        ],
      },
    })
    assert.strictEqual(result.error?.code, 'invalid-response')
    assert.ok(!result.error.message.includes('invalid or incomplete JSON'))
    assert.strictEqual(result.turns.length, 1)
  })

  it('materializes a replacement child before its parent deletion in the file map', async () => {
    const result = await runCopilotEvaluation(
      request({
        kind: 'repository',
        baseFiles: { replaced: 'old file\n' },
        files: { 'replaced/child': 'new child\n', replaced: null },
        selection: [{ path: 'replaced' }, { path: 'replaced/child' }],
      })
    )
    assert.strictEqual(result.status, 'ok', result.error?.message)
    assert.deepStrictEqual(
      result.analysis?.changes.map(change => change.path).sort(),
      ['replaced', 'replaced/child']
    )
    assert.strictEqual(result.validation?.preservedHead, true)
    assert.strictEqual(result.validation?.preservedIndex, true)
    assert.strictEqual(result.validation?.preservedWorktree, true)
  })

  it('records both turns of the canonical unsafe-split fallback', async () => {
    const result = await runCopilotEvaluation({
      ...request({
        kind: 'repository',
        baseFiles: { replaced: 'old file\n' },
        files: { replaced: null, 'replaced/child': 'new child\n' },
        selection: [{ path: 'replaced' }, { path: 'replaced/child' }],
      }),
      transport: {
        kind: 'fixture',
        responses: [
          {
            type: 'plan',
            groups: [
              { title: 'Add child', paths: ['replaced/child'] },
              { title: 'Remove file', paths: ['replaced'] },
            ],
          },
          {
            type: 'plan',
            groups: [{ title: 'Replace file with directory and child' }],
          },
        ],
      },
    })
    assert.strictEqual(result.status, 'ok', result.error?.message)
    assert.deepStrictEqual(
      result.turns.map(turn => turn.mode),
      ['plan', 'single-commit']
    )
    assert.strictEqual(result.response?.kind, 'plan')
    if (result.response?.kind === 'plan') {
      assert.strictEqual(
        result.response.commits[0].title,
        'Replace file with directory and child'
      )
    }
    assert.ok(!result.turns[1].userPrompt.includes('Add child'))
    assert.ok(
      result.turns.every(
        turn =>
          JSON.stringify(turn.responseSchema) ===
          JSON.stringify(CopilotAssistedCommitResponseSchema)
      )
    )
  })

  it('rejects unmatched and duplicate hunk selections explicitly', async () => {
    for (const hunks of [[99], [0, 0]]) {
      const result = await runCopilotEvaluation(
        request({
          ...repository,
          selection: [{ path: 'file.txt', hunks }],
        })
      )
      assert.strictEqual(result.error?.code, 'invalid-request')
      assert.strictEqual(result.turns.length, 0)
    }
  })

  it('rejects unmatched partialPaths selectors instead of falling back to whole selection', async () => {
    for (const partialPath of [
      { path: 'missing.txt', lineRanges: [{ start: 1, end: 1 }] },
      { path: 'file.txt', hunkIndex: 99, lineRanges: [{ start: 1, end: 1 }] },
    ]) {
      const result = await runCopilotEvaluation({
        ...request(repository),
        transport: {
          kind: 'fixture',
          responses: [
            {
              type: 'plan',
              groups: [
                {
                  title: 'Partial split',
                  partialPaths: [partialPath],
                },
              ],
            },
          ],
        },
      })
      assert.strictEqual(result.status, 'error')
      assert.strictEqual(result.error?.code, 'invalid-request')
    }
  })

  it('runs commit-message evaluation with partial hunks and enforced rules', async () => {
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i}\n`)
    const changed = [...lines]
    changed[1] = 'selected change\n'
    changed[25] = 'UNSELECTED_HUNK_SENTINEL\n'
    const result = await runCopilotEvaluation({
      protocolVersion: 1,
      feature: 'commit-message',
      model: 'offline-fixture',
      input: {
        kind: 'repository',
        baseFiles: { 'file.txt': lines.join(''), other: 'old\n' },
        files: {
          'file.txt': changed.join(''),
          other: 'UNSELECTED_FILE_SENTINEL\n',
        },
        selection: [{ path: 'file.txt', hunks: [0] }],
      },
      commitMessageRules: [
        { enforced: true, humanDescription: 'Start with fix: ' },
        { enforced: false, humanDescription: 'IGNORED_UNENFORCED_RULE' },
      ],
      transport: {
        kind: 'fixture',
        responses: [
          {
            type: 'commit-message',
            title: 'fix: update selected hunk',
            description: '',
          },
        ],
      },
    })
    assert.strictEqual(result.status, 'ok', result.error?.message)
    assert.strictEqual(result.feature, 'commit-message')
    assert.strictEqual(result.response?.kind, 'commit-message')
    assert.strictEqual(result.response.title, 'fix: update selected hunk')
    assert.strictEqual(result.response.description, '')
    assert.ok(result.diff?.includes('+selected change'))
    assert.ok(!result.diff?.includes('UNSELECTED_'))
    assert.strictEqual(result.turns.length, 1)
    assert.strictEqual(result.turns[0].mode, 'commit-message')
    assert.deepStrictEqual(
      result.turns[0].responseSchema,
      CopilotCommitMessageResponseSchema
    )
    assert.ok(result.turns[0].userPrompt.includes('Start with fix:'))
    assert.ok(!result.turns[0].userPrompt.includes('IGNORED_UNENFORCED_RULE'))
    assert.deepStrictEqual(result.validation, {
      kind: 'repository',
      preservedHead: true,
      preservedIndex: true,
      preservedWorktree: true,
    })
  })

  it('rejects markdown-wrapped commit-message responses', async () => {
    const result = await runCopilotEvaluation({
      protocolVersion: 1,
      feature: 'commit-message',
      model: 'offline-fixture',
      input: repository,
      transport: {
        kind: 'fixture',
        responses: [
          {
            type: 'raw',
            content: '```json\n{"title":"Bad","description":""}\n```',
          },
        ],
      },
    })
    assert.strictEqual(result.status, 'error')
    assert.strictEqual(result.feature, 'commit-message')
    assert.strictEqual(result.turns.length, 1)
  })

  it('filters dependency lockfiles from commit-message prompt diff when non-lockfile files are selected', async () => {
    const mixedResult = await runCopilotEvaluation({
      protocolVersion: 1,
      feature: 'commit-message',
      model: 'offline-fixture',
      input: {
        kind: 'repository',
        baseFiles: {
          'src/app.ts': 'export const timeout = 1000\n',
          'package-lock.json': '{"name":"demo","version":"1.0.0"}\n',
        },
        files: {
          'src/app.ts': 'export const timeout = 5000\n',
          'package-lock.json': '{"name":"demo","version":"1.0.1"}\n',
        },
        selection: [{ path: 'src/app.ts' }, { path: 'package-lock.json' }],
      },
      transport: {
        kind: 'fixture',
        responses: [
          {
            type: 'commit-message',
            title: 'Increase timeout to 5000ms',
            description: '',
          },
        ],
      },
    })
    assert.strictEqual(mixedResult.status, 'ok', mixedResult.error?.message)
    assert.ok(mixedResult.turns[0].userPrompt.includes('src/app.ts'))
    assert.ok(!mixedResult.turns[0].userPrompt.includes('package-lock.json'))
    assert.ok(mixedResult.diff?.includes('package-lock.json'))

    const lockfileOnlyResult = await runCopilotEvaluation({
      protocolVersion: 1,
      feature: 'commit-message',
      model: 'offline-fixture',
      input: {
        kind: 'repository',
        baseFiles: {
          'package-lock.json': '{"name":"demo","version":"1.0.0"}\n',
        },
        files: {
          'package-lock.json': '{"name":"demo","version":"1.0.1"}\n',
        },
        selection: [{ path: 'package-lock.json' }],
      },
      transport: {
        kind: 'fixture',
        responses: [
          {
            type: 'commit-message',
            title: 'Update package-lock.json',
            description: '',
          },
        ],
      },
    })
    assert.strictEqual(
      lockfileOnlyResult.status,
      'ok',
      lockfileOnlyResult.error?.message
    )
    assert.ok(
      lockfileOnlyResult.turns[0].userPrompt.includes('package-lock.json')
    )
  })

  it('rejects invalid timeoutMs and analysis input for commit-message evaluation', async () => {
    const invalidTimeout = await runCopilotEvaluation({
      protocolVersion: 1,
      feature: 'commit-message',
      model: 'offline-fixture',
      timeoutMs: 0,
      input: repository,
      transport: {
        kind: 'fixture',
        responses: [
          {
            type: 'commit-message',
            title: 'Unused',
            description: '',
          },
        ],
      },
    })
    assert.strictEqual(invalidTimeout.status, 'error')
    assert.strictEqual(invalidTimeout.error?.code, 'invalid-request')
    assert.strictEqual(invalidTimeout.turns.length, 0)

    const unsupportedAnalysis = await runCopilotEvaluation({
      protocolVersion: 1,
      feature: 'commit-message',
      model: 'offline-fixture',
      input: {
        kind: 'analysis',
        analysis: {
          snapshotId: 'snap-1',
          changes: [],
        },
      },
      transport: {
        kind: 'fixture',
        responses: [
          {
            type: 'commit-message',
            title: 'Unused',
            description: '',
          },
        ],
      },
    })
    assert.strictEqual(unsupportedAnalysis.status, 'error')
    assert.strictEqual(unsupportedAnalysis.error?.code, 'invalid-request')
    assert.strictEqual(unsupportedAnalysis.turns.length, 0)
  })

  it('fails commit-message evaluation when disconnect stays pending past force-stop join', async t => {
    const previous = process.env.COPILOT_GITHUB_TOKEN
    process.env.COPILOT_GITHUB_TOKEN = 'synthetic-evaluation-token'
    t.after(() => {
      if (previous === undefined) {
        delete process.env.COPILOT_GITHUB_TOKEN
      } else {
        process.env.COPILOT_GITHUB_TOKEN = previous
      }
    })
    const disconnectPending = deferred<void>()
    const handlers = new Set<(event: any) => void>()
    t.mock.method(CopilotClient.prototype, 'start', async () => {})
    t.mock.method(CopilotClient.prototype, 'listModels', async () => [])
    t.mock.method(CopilotClient.prototype, 'createSession', async () => ({
      on: (handler: (event: any) => void) => {
        handlers.add(handler)
        return () => handlers.delete(handler)
      },
      send: async () => {
        queueMicrotask(() => {
          handlers.forEach(handler => {
            handler({
              type: 'assistant.message',
              id: 'msg-1',
              parentId: null,
              timestamp: new Date().toISOString(),
              data: {
                messageId: 'msg-1',
                originatingMessageId: 'req-1',
                content: '{"title":"Update file","description":""}',
              },
            })
            handler({
              type: 'session.idle',
              id: 'idle-1',
              parentId: null,
              timestamp: new Date().toISOString(),
              ephemeral: true,
              data: {},
            })
          })
        })
        return 'req-1'
      },
      disconnect: async () => {
        await disconnectPending.promise
      },
    }))
    const stop = t.mock.method(CopilotClient.prototype, 'stop', async () => [])
    const forceStop = t.mock.method(
      CopilotClient.prototype,
      'forceStop',
      async () => {}
    )

    const result = await runCopilotEvaluation({
      protocolVersion: 1,
      feature: 'commit-message',
      model: 'gpt-5.6-sol',
      input: repository,
      transport: { kind: 'copilot' },
    })

    assert.strictEqual(result.status, 'error')
    assert.strictEqual(forceStop.mock.callCount(), 1)
    assert.strictEqual(stop.mock.callCount(), 0)
    const recordedDuration = result.turns[0].durationMs
    assert.ok(recordedDuration > 0)

    // Settling the hung disconnect afterwards must not call stop() or mutate durationMs.
    disconnectPending.resolve()
    await Promise.resolve()
    await Promise.resolve()
    assert.strictEqual(stop.mock.callCount(), 0)
    assert.strictEqual(result.turns[0].durationMs, recordedDuration)
  })

  it('fails commit-message evaluation if cancelled during graceful teardown', async t => {
    const previous = process.env.COPILOT_GITHUB_TOKEN
    process.env.COPILOT_GITHUB_TOKEN = 'synthetic-evaluation-token'
    t.after(() => {
      if (previous === undefined) {
        delete process.env.COPILOT_GITHUB_TOKEN
      } else {
        process.env.COPILOT_GITHUB_TOKEN = previous
      }
    })
    const controller = new AbortController()
    const handlers = new Set<(event: any) => void>()
    t.mock.method(CopilotClient.prototype, 'start', async () => {})
    t.mock.method(CopilotClient.prototype, 'listModels', async () => [])
    t.mock.method(CopilotClient.prototype, 'createSession', async () => ({
      on: (handler: (event: any) => void) => {
        handlers.add(handler)
        return () => handlers.delete(handler)
      },
      send: async () => {
        queueMicrotask(() => {
          handlers.forEach(handler => {
            handler({
              type: 'assistant.message',
              id: 'msg-1',
              parentId: null,
              timestamp: new Date().toISOString(),
              data: {
                messageId: 'msg-1',
                originatingMessageId: 'req-1',
                content: '{"title":"Update file","description":""}',
              },
            })
            handler({
              type: 'session.idle',
              id: 'idle-1',
              parentId: null,
              timestamp: new Date().toISOString(),
              ephemeral: true,
              data: {},
            })
          })
        })
        return 'req-1'
      },
      disconnect: async () => {
        controller.abort()
      },
    }))
    t.mock.method(CopilotClient.prototype, 'stop', async () => [])

    const result = await runCopilotEvaluation(
      {
        protocolVersion: 1,
        feature: 'commit-message',
        model: 'gpt-5.6-sol',
        input: repository,
        transport: { kind: 'copilot' },
      },
      controller.signal
    )

    assert.strictEqual(result.status, 'error')
    assert.strictEqual(result.error?.code, 'cancelled')
    assert.match(result.error?.message ?? '', /cancelled/i)
  })

  it('reports timed-out error code when commit-message evaluation exceeds timeoutMs', async t => {
    const previous = process.env.COPILOT_GITHUB_TOKEN
    process.env.COPILOT_GITHUB_TOKEN = 'synthetic-evaluation-token'
    t.after(() => {
      if (previous === undefined) {
        delete process.env.COPILOT_GITHUB_TOKEN
      } else {
        process.env.COPILOT_GITHUB_TOKEN = previous
      }
    })
    t.mock.method(CopilotClient.prototype, 'start', async () => {})
    t.mock.method(CopilotClient.prototype, 'listModels', async () => [])
    t.mock.method(CopilotClient.prototype, 'createSession', async () => ({
      on: () => () => {},
      send: async () => 'req-1',
      disconnect: async () => {},
    }))
    t.mock.method(CopilotClient.prototype, 'forceStop', async () => {})

    const result = await runCopilotEvaluation({
      protocolVersion: 1,
      feature: 'commit-message',
      model: 'gpt-5.6-sol',
      timeoutMs: 25,
      input: repository,
      transport: { kind: 'copilot' },
    })

    assert.strictEqual(result.status, 'error')
    assert.strictEqual(result.error?.code, 'timed-out')
    assert.match(result.error?.message ?? '', /timed out/i)
  })

  it('does not fail a successful commit-message generation when teardown exceeds timeoutMs', async t => {
    const previous = process.env.COPILOT_GITHUB_TOKEN
    process.env.COPILOT_GITHUB_TOKEN = 'synthetic-evaluation-token'
    t.after(() => {
      if (previous === undefined) {
        delete process.env.COPILOT_GITHUB_TOKEN
      } else {
        process.env.COPILOT_GITHUB_TOKEN = previous
      }
    })
    const handlers = new Set<(event: any) => void>()
    t.mock.method(CopilotClient.prototype, 'start', async () => {})
    t.mock.method(CopilotClient.prototype, 'listModels', async () => [])
    t.mock.method(CopilotClient.prototype, 'createSession', async () => ({
      on: (handler: (event: any) => void) => {
        handlers.add(handler)
        return () => handlers.delete(handler)
      },
      send: async () => {
        queueMicrotask(() => {
          handlers.forEach(handler => {
            handler({
              type: 'assistant.message',
              id: 'msg-1',
              parentId: null,
              timestamp: new Date().toISOString(),
              data: {
                messageId: 'msg-1',
                originatingMessageId: 'req-1',
                content: '{"title":"Update file","description":""}',
              },
            })
            handler({
              type: 'session.idle',
              id: 'idle-1',
              parentId: null,
              timestamp: new Date().toISOString(),
              ephemeral: true,
              data: {},
            })
          })
        })
        return 'req-1'
      },
      disconnect: async () => {
        await new Promise(resolve => setTimeout(resolve, 120))
      },
    }))
    t.mock.method(CopilotClient.prototype, 'stop', async () => [])

    const result = await runCopilotEvaluation({
      protocolVersion: 1,
      feature: 'commit-message',
      model: 'gpt-5.6-sol',
      timeoutMs: 50,
      input: repository,
      transport: { kind: 'copilot' },
    })

    assert.strictEqual(result.status, 'ok', result.error?.message)
    assert.deepStrictEqual(result.response, {
      kind: 'commit-message',
      title: 'Update file',
      description: '',
    })
  })

  it('resolves lowest supported reasoning effort for live commit-message evaluations', async t => {
    const previous = process.env.COPILOT_GITHUB_TOKEN
    process.env.COPILOT_GITHUB_TOKEN = 'synthetic-evaluation-token'
    t.after(() => {
      if (previous === undefined) {
        delete process.env.COPILOT_GITHUB_TOKEN
      } else {
        process.env.COPILOT_GITHUB_TOKEN = previous
      }
    })

    t.mock.method(CopilotClient.prototype, 'start', async () => {})
    t.mock.method(
      CopilotClient.prototype,
      'listModels',
      async () =>
        [
          {
            id: 'model-with-medium-min',
            name: 'Model With Medium Min',
            capabilities: { supports: { vision: false }, limits: {} },
            supportedReasoningEfforts: ['medium', 'high'],
          },
          {
            id: 'model-without-reasoning',
            name: 'Model Without Reasoning',
            capabilities: { supports: { vision: false }, limits: {} },
          },
        ] as any
    )
    const capturedEfforts: Array<SessionConfig['reasoningEffort']> = []
    t.mock.method(
      CopilotClient.prototype,
      'createSession',
      async (config: SessionConfig) => {
        capturedEfforts.push(config.reasoningEffort)
        throw new Error('Session configuration captured')
      }
    )
    t.mock.method(CopilotClient.prototype, 'stop', async () => [])

    for (const model of [
      'model-with-medium-min',
      'model-without-reasoning',
      'auto',
      'unknown-model',
    ]) {
      const result = await runCopilotEvaluation({
        protocolVersion: 1,
        feature: 'commit-message',
        model,
        input: repository,
        transport: { kind: 'copilot' },
      })
      assert.strictEqual(result.status, 'error')
      assert.strictEqual(
        result.error?.message,
        'Session configuration captured'
      )
    }

    assert.deepStrictEqual(capturedEfforts, [
      'medium',
      undefined,
      undefined,
      'low',
    ])
  })

  it('surfaces full selected diff collection failures instead of substituting promptDiff', async () => {
    const oversizedLockfile = `${'x'.repeat(1024)}\n`.repeat(11 * 1024)
    const result = await runCopilotEvaluation({
      protocolVersion: 1,
      feature: 'commit-message',
      model: 'offline-fixture',
      input: {
        kind: 'repository',
        baseFiles: {
          'src/app.ts': 'export const timeout = 1000\n',
          'package-lock.json': '{}\n',
        },
        files: {
          'src/app.ts': 'export const timeout = 5000\n',
          'package-lock.json': oversizedLockfile,
        },
        selection: [{ path: 'src/app.ts' }, { path: 'package-lock.json' }],
      },
      transport: {
        kind: 'fixture',
        responses: [
          {
            type: 'commit-message',
            title: 'Increase timeout',
            description: '',
          },
        ],
      },
    })
    assert.strictEqual(result.status, 'error')
    assert.strictEqual(result.diff, undefined)
    assert.strictEqual(result.turns.length, 0)
  })
})
