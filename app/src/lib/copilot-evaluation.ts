import { CopilotClient, RuntimeConnection } from '@github/copilot-sdk'
import { createHash } from 'crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import {
  ICopilotEvaluationRequest,
  ICopilotEvaluationResult,
  ICopilotEvaluationTurn,
} from './copilot-evaluation-protocol'
import { IAssistedCommitAnalysis } from '../models/assisted-commit'
import { Repository } from '../models/repository'
import { AppFileStatusKind, WorkingDirectoryFileChange } from '../models/status'
import { DiffSelection, DiffSelectionType, DiffType } from '../models/diff'
import { planAssistedCommits } from './assisted-commit-planning'
import {
  AssistedCommitPlanningMode,
  getAssistedCommitClientEnvironment,
} from './copilot-assisted-commit'
import {
  disposeCopilotPlanningClient,
  runAssistedCommitPlanningRequest,
} from './copilot-assisted-commit-request'
import {
  buildCommitMessageSystemPrompt,
  buildCommitMessageUserPrompt,
  CopilotCommitMessageResponseSchema,
  parseCopilotCommitMessage,
  selectFilesForCommitMessageDiff,
} from './copilot-commit-message'
import {
  generateCommitMessagePromptTags,
  getCleanedEnforcedRuleDescriptions,
} from './copilot-prompt'
import {
  createCopilotInMemorySessionFsProvider,
  getCopilotInMemorySessionFsConfig,
  ICopilotInMemorySessionFsProvider,
} from './copilot-in-memory-session-fs-provider'
import {
  awaitCancellableCopilotOperation,
  CopilotResponseEvent,
  getCopilotPlanningClient,
  ICopilotPlanningClient,
  ICopilotPlanningSession,
  ReasoningEffort,
  resolveLowestReasoningEffortForModel,
  sendCopilotPlanningRequest,
} from './copilot-operation'
import { git } from './git/core'
import { withLocalGitEnvironment } from './git/execution-environment'
import { getFilesDiffText, getWorkingDirectoryDiff } from './git/diff'
import { withAssistedCommitSnapshot } from './git/assisted-commit/snapshot'

/** Invalid adapter input, rejected before the affected operation. */
class EvaluationRequestError extends Error {
  public readonly code = 'invalid-request'
}

/** Coded evaluation error surfaced to callers (e.g., cancellation or timeout). */
class EvaluationError extends Error {
  public readonly code: 'cancelled' | 'timed-out'

  public constructor(code: 'cancelled' | 'timed-out', message: string) {
    super(message)
    this.name = 'EvaluationError'
    this.code = code
  }
}

function assertEvaluationPath(path: string): void {
  if (
    path.length === 0 ||
    /[\\:\0]/.test(path) ||
    path.split('/').some(part => {
      const lower = part.toLowerCase()
      return (
        part.length === 0 ||
        part === '.' ||
        part === '..' ||
        lower.replace(/[. ]+$/, '') === '.git' ||
        /^git~[0-9]+$/i.test(part)
      )
    })
  ) {
    throw new EvaluationRequestError(
      `Unsafe fixture path: ${JSON.stringify(path)}`
    )
  }
}

/**
 * Resolve the Copilot integration ID for live evaluation sessions.
 *
 * Defaults to `copilot-desktop-dev`, but allows evaluation harnesses (such as
 * GitHub Actions workflows authenticating with `github.token`) to opt into a
 * different integration ID via `DESKTOP_EVAL_COPILOT_INTEGRATION_ID` without
 * inheriting an ambient `GITHUB_COPILOT_INTEGRATION_ID`.
 */
export function getCopilotEvaluationIntegrationId(
  env: NodeJS.ProcessEnv = process.env
): string {
  return (
    env.DESKTOP_EVAL_COPILOT_INTEGRATION_ID?.trim() || 'copilot-desktop-dev'
  )
}

function resolveExplicitToken(): string | undefined {
  return [
    process.env.COPILOT_GITHUB_TOKEN,
    process.env.GH_TOKEN,
    process.env.GITHUB_TOKEN,
  ]
    .map(value => value?.trim())
    .find((value): value is string => Boolean(value))
}

function explicitToken(): string {
  const token = resolveExplicitToken()
  if (!token) {
    throw new EvaluationRequestError(
      'Live evaluation requires COPILOT_GITHUB_TOKEN, GH_TOKEN, or GITHUB_TOKEN'
    )
  }
  return token
}

function createLiveClient(repositoryPath: string, home: string): CopilotClient {
  return new CopilotClient({
    connection: RuntimeConnection.forStdio(),
    workingDirectory: repositoryPath,
    baseDirectory: join(home, '.copilot'),
    env: {
      ...getAssistedCommitClientEnvironment({
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        HOMEDRIVE: undefined,
        HOMEPATH: undefined,
        COPILOT_HOME: join(home, '.copilot'),
        XDG_CONFIG_HOME: join(home, '.config'),
      }),
      GITHUB_COPILOT_INTEGRATION_ID: getCopilotEvaluationIntegrationId(),
    },
    gitHubToken: explicitToken(),
    useLoggedInUser: false,
    logLevel: 'none',
    sessionFs: getCopilotInMemorySessionFsConfig(
      repositoryPath,
      __WIN32__ ? 'windows' : 'posix'
    ),
  })
}

/**
 * Adapt a live SDK client for evaluation planning.
 *
 * In the app the SDK host gives each session an in-memory filesystem; the
 * evaluation harness runs the SDK directly, so it does the same here and
 * disposes them when the client stops.
 */
function getLivePlanningClient(
  sdk: CopilotClient,
  clientName: string
): ICopilotPlanningClient {
  const fileSystems: ICopilotInMemorySessionFsProvider[] = []
  let stopped = false
  const disposeFileSystems = () => {
    stopped = true
    fileSystems.splice(0).forEach(fs => fs.dispose())
  }
  return getCopilotPlanningClient(
    {
      createSession: config => sdk.createSession(config),
      stop: async () => {
        try {
          return await sdk.stop()
        } finally {
          disposeFileSystems()
        }
      },
      forceStop: async () => {
        try {
          await sdk.forceStop()
        } finally {
          disposeFileSystems()
        }
      },
    },
    config =>
      sdk.createSession({
        ...config,
        clientName,
        enableFileHooks: false,
        enableConfigDiscovery: false,
        enableSkills: false,
        createSessionFsProvider: () => {
          const fs = createCopilotInMemorySessionFsProvider()
          if (stopped) {
            fs.dispose()
          } else {
            fileSystems.push(fs)
          }
          return fs
        },
      })
  )
}

/** List models with explicit credentials and an isolated, owned SDK runtime. */
export async function listCopilotEvaluationModels(
  signal?: AbortSignal
): Promise<ReadonlyArray<string>> {
  signal?.throwIfAborted()
  explicitToken()
  const deadline = AbortSignal.timeout(60000)
  const cancellation =
    signal === undefined ? deadline : AbortSignal.any([signal, deadline])
  const root = await mkdtemp(join(tmpdir(), 'desktop-eval-models-'))
  const client = createLiveClient(root, root)
  try {
    return await awaitCancellableCopilotOperation(
      async () => {
        await client.start()
        cancellation.throwIfAborted()
        return (await client.listModels()).map(model => model.id)
      },
      {
        signal: cancellation,
        cancellationError: () =>
          new Error(
            signal?.aborted
              ? 'Model preflight cancelled'
              : 'Model preflight timed out'
          ),
      }
    )
  } finally {
    try {
      await client.forceStop()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
}

function fixtureContent(
  request: ICopilotEvaluationRequest,
  analysis: IAssistedCommitAnalysis,
  index: number
): string {
  if (request.transport.kind !== 'fixture') {
    throw new EvaluationRequestError('Expected an offline fixture transport')
  }
  const response = request.transport.responses[index]
  if (response === undefined) {
    throw new EvaluationRequestError(
      `No scripted response for planning turn ${index + 1}`
    )
  }
  if (response.type === 'raw') {
    return response.content
  }
  if (response.type === 'plan') {
    return JSON.stringify({
      result: {
        commits: response.groups.map(group => {
          const partialChanges = (group.partialPaths ?? []).flatMap(partial => {
            const matching = analysis.changes.filter(
              change => change.path === partial.path
            )
            const targets =
              partial.hunkIndex === undefined
                ? matching
                : matching[partial.hunkIndex] !== undefined
                ? [matching[partial.hunkIndex]]
                : []
            if (targets.length === 0) {
              throw new EvaluationRequestError(
                partial.hunkIndex === undefined
                  ? `Partial fixture path matched no changes: ${partial.path}`
                  : `Partial fixture hunkIndex ${partial.hunkIndex} out of range for ${partial.path}`
              )
            }
            return targets.map(change => ({
              changeId: change.id,
              lineRanges: partial.lineRanges.map(range => ({
                from: range.start,
                to: range.end,
              })),
            }))
          })
          const partialIds = new Set(partialChanges.map(p => p.changeId))
          const changeIds =
            group.paths === undefined && partialChanges.length > 0
              ? []
              : analysis.changes
                  .filter(
                    change =>
                      !partialIds.has(change.id) &&
                      (group.paths === undefined ||
                        group.paths.includes(change.path))
                  )
                  .map(change => change.id)
          return {
            changeIds,
            description: group.description ?? '',
            partialChanges,
            title: group.title,
          }
        }),
        description: '',
        kind: 'plan',
        snapshotId: analysis.snapshotId,
        title: '',
      },
    })
  }
  if (response.type === 'commit-message') {
    throw new EvaluationRequestError(
      'commit-message fixture response is only valid for commit-message evaluations'
    )
  }
  return JSON.stringify({
    result: {
      kind: response.type,
      snapshotId: analysis.snapshotId,
      commits: [],
      title: response.title,
      description: response.description ?? '',
    },
  })
}

function commitMessageFixtureContent(
  request: ICopilotEvaluationRequest,
  turn: number
): string {
  if (request.transport.kind !== 'fixture') {
    throw new EvaluationRequestError('Expected fixture transport')
  }
  const response = request.transport.responses[turn]
  if (response === undefined) {
    throw new EvaluationRequestError(
      `Fixture transport ran out of responses on turn ${turn + 1}`
    )
  }
  if (response.type === 'raw') {
    return response.content
  }
  if (response.type === 'commit-message') {
    return JSON.stringify({
      title: response.title,
      description: response.description ?? '',
    })
  }
  throw new EvaluationRequestError(
    `Unsupported fixture response type for commit-message: ${response.type}`
  )
}

function fixtureClient(content: () => string): ICopilotPlanningClient {
  const events = new Set<(event: CopilotResponseEvent) => void>()
  return {
    createSession: async () => ({
      onSessionError: () => () => {},
      onResponseEvent: handler => {
        events.add(handler)
        return () => events.delete(handler)
      },
      send: async () => {
        const event: CopilotResponseEvent = {
          type: 'assistant.message',
          id: 'fixture-message',
          parentId: null,
          timestamp: new Date().toISOString(),
          data: {
            messageId: 'fixture-message',
            originatingMessageId: 'fixture-request',
            content: content(),
          },
        }
        events.forEach(handler => handler(event))
        events.forEach(handler =>
          handler({
            type: 'session.idle',
            id: 'fixture-idle',
            parentId: null,
            timestamp: new Date().toISOString(),
            ephemeral: true,
            data: {},
          })
        )
        return 'fixture-request'
      },
      sendAndWait: async () => {
        throw new Error('The production planner must use owned send/events')
      },
      disconnect: async () => {
        events.clear()
      },
    }),
    stop: async () => [],
    forceStop: async () => {
      events.clear()
    },
  }
}

function observeClient(
  client: ICopilotPlanningClient,
  mode: ICopilotEvaluationTurn['mode'],
  model: string,
  turns: ICopilotEvaluationTurn[]
): ICopilotPlanningClient {
  const pending = new Set<() => void>()
  return {
    ...client,
    forceStop: async () => {
      try {
        await client.forceStop()
      } finally {
        pending.forEach(update => update())
      }
    },
    createSession: async config => {
      const session = await client.createSession(config)
      let started = performance.now()
      let index: number | undefined
      let recorded = false
      const update = () => {
        if (recorded) {
          return
        }
        recorded = true
        if (index !== undefined) {
          turns[index] = {
            ...turns[index],
            durationMs: performance.now() - started,
          }
        }
        pending.delete(update)
      }
      pending.add(update)
      const observed: ICopilotPlanningSession = {
        ...session,
        send: options => {
          started = performance.now()
          index = turns.length
          turns.push({
            mode,
            model,
            systemPrompt:
              config.systemMessage?.mode === 'append'
                ? config.systemMessage.content ?? ''
                : '',
            userPrompt: options.prompt,
            responseSchema:
              options.responseSchema === undefined
                ? undefined
                : typeof options.responseSchema.toJSONSchema === 'function'
                ? options.responseSchema.toJSONSchema()
                : options.responseSchema,
            content: null,
            durationMs: 0,
          })
          return session.send(options)
        },
        disconnect: async () => {
          try {
            await session.disconnect()
          } finally {
            update()
          }
        },
      }
      return observed
    },
  }
}

async function writeFiles(
  root: string,
  files: Readonly<Record<string, string | null>>
): Promise<void> {
  const entries = Object.entries(files)
  entries.forEach(([path]) => assertEvaluationPath(path))
  for (const [path, content] of entries) {
    if (content === null) {
      await rm(join(root, path))
    }
  }
  for (const [path, content] of entries) {
    if (content !== null) {
      const target = join(root, path)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, content, 'utf8')
    }
  }
}

async function worktreeDigest(root: string): Promise<string> {
  const hash = createHash('sha256')
  const visit = async (directory: string): Promise<void> => {
    const entries = await readdir(join(root, directory), {
      withFileTypes: true,
    })
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (directory === '' && entry.name === '.git') {
        continue
      }
      const path = join(directory, entry.name)
      if (entry.isDirectory()) {
        hash.update(JSON.stringify(['directory', path]))
        await visit(path)
      } else if (entry.isFile()) {
        const content = await readFile(join(root, path))
        hash.update(JSON.stringify(['file', path, content.length]))
        hash.update(content)
      } else {
        throw new EvaluationRequestError(
          'Fixture worktrees may contain only files and directories'
        )
      }
    }
  }
  await visit('')
  return hash.digest('hex')
}

async function fixtureSelection(
  repository: Repository,
  request: ICopilotEvaluationRequest
): Promise<ReadonlyArray<WorkingDirectoryFileChange>> {
  if (request.input.kind !== 'repository') {
    throw new EvaluationRequestError('Expected a repository fixture')
  }
  const input = request.input
  return Promise.all(
    input.selection.map(async selected => {
      if (!Object.hasOwn(input.files, selected.path)) {
        throw new EvaluationRequestError(
          `Selected path has no fixture change: ${selected.path}`
        )
      }
      const status =
        input.files[selected.path] === null
          ? AppFileStatusKind.Deleted
          : Object.hasOwn(input.baseFiles, selected.path)
          ? AppFileStatusKind.Modified
          : AppFileStatusKind.Untracked
      const file = new WorkingDirectoryFileChange(
        selected.path,
        { kind: status },
        DiffSelection.fromInitialSelection(DiffSelectionType.All)
      )
      if (selected.hunks === undefined) {
        return file
      }
      if (new Set(selected.hunks).size !== selected.hunks.length) {
        throw new EvaluationRequestError('Duplicate selected hunk index')
      }
      const diff = await getWorkingDirectoryDiff(repository, file)
      if (diff.kind !== DiffType.Text) {
        throw new EvaluationRequestError(
          'Partial selections require a text diff'
        )
      }
      let selection = DiffSelection.fromInitialSelection(DiffSelectionType.None)
      for (const index of selected.hunks) {
        const hunk = diff.hunks[index]
        if (hunk === undefined) {
          throw new EvaluationRequestError('Selected hunk does not exist')
        }
        selection = selection.withRangeSelection(
          hunk.unifiedDiffStart,
          hunk.lines.length,
          true
        )
      }
      return file.withSelection(selection)
    })
  )
}

/**
 * Run validated evaluator input through production code without accessing user state.
 *
 * The private evaluator owns JSON parsing and process management. This adapter
 * retains fixture path safety, model execution, and canonical Git validation.
 */
export async function runCopilotEvaluation(
  request: ICopilotEvaluationRequest,
  signal?: AbortSignal
): Promise<ICopilotEvaluationResult> {
  const started = performance.now()
  const turns: ICopilotEvaluationTurn[] = []
  let analysis: IAssistedCommitAnalysis | undefined
  let diff: string | undefined
  let response: ICopilotEvaluationResult['response']
  let validation: ICopilotEvaluationResult['validation']
  let failed = false
  let failure: unknown
  let root: string | undefined
  try {
    root = await mkdtemp(join(tmpdir(), 'desktop-copilot-eval-'))
    const repositoryPath = join(root, 'repository')
    const home = join(root, 'home')
    await mkdir(repositoryPath)
    await mkdir(home)
    await mkdir(join(home, '.copilot'))
    await writeFile(join(home, 'gitconfig'), '')
    if (request.instructions?.global !== undefined) {
      await writeFile(
        join(home, '.copilot', 'copilot-instructions.md'),
        request.instructions.global
      )
    }
    const propose = async (
      input: IAssistedCommitAnalysis,
      mode: AssistedCommitPlanningMode,
      planningSignal?: AbortSignal
    ) => {
      analysis = input
      const turn = turns.length
      return runAssistedCommitPlanningRequest(
        input,
        repositoryPath,
        {
          mode,
          signal:
            signal === undefined
              ? planningSignal
              : planningSignal === undefined
              ? signal
              : AbortSignal.any([signal, planningSignal]),
          request: { kind: 'copilot', modelId: request.model },
          commitMessageRules: request.commitMessageRules,
        },
        {
          timeoutMs: request.timeoutMs,
          resolveModel: () => ({ model: request.model }),
          onResponse: content => {
            if (turns[turn] !== undefined) {
              turns[turn] = { ...turns[turn], content: content ?? null }
            }
          },
          createClient: async () => {
            const client =
              request.transport.kind === 'fixture'
                ? fixtureClient(() => fixtureContent(request, input, turn))
                : getLivePlanningClient(
                    createLiveClient(repositoryPath, home),
                    'github/desktop-evals/assisted-commit'
                  )
            return observeClient(client, mode, request.model, turns)
          },
        }
      )
    }
    await withLocalGitEnvironment(
      {
        HOME: home,
        USERPROFILE: home,
        XDG_CONFIG_HOME: join(home, '.config'),
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: join(home, 'gitconfig'),
        GIT_TERMINAL_PROMPT: '0',
        GIT_AUTHOR_NAME: 'Copilot Evaluation',
        GIT_COMMITTER_NAME: 'Copilot Evaluation',
        GIT_AUTHOR_EMAIL: 'eval@example.invalid',
        GIT_COMMITTER_EMAIL: 'eval@example.invalid',
        GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
        GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
      },
      async () => {
        if (request.input.kind === 'repository') {
          await writeFiles(repositoryPath, request.input.baseFiles)
        }
        if (request.instructions?.repository !== undefined) {
          await writeFiles(repositoryPath, {
            '.github/copilot-instructions.md': request.instructions.repository,
          })
        }
        if (request.input.kind === 'analysis') {
          if (request.feature !== 'assisted-commit') {
            throw new EvaluationRequestError(
              `Analysis input is not supported for feature ${request.feature}`
            )
          }
          response = await propose(
            request.input.analysis,
            request.mode ?? 'plan'
          )
          validation = { kind: 'analysis' }
          return
        }
        if (
          request.feature === 'assisted-commit' &&
          request.mode !== undefined &&
          request.mode !== 'plan'
        ) {
          throw new EvaluationRequestError(
            'Repository orchestration owns fallback planning modes'
          )
        }
        const native = async (args: string[]) =>
          (await git(args, repositoryPath, 'copilotEvaluationFixture')).stdout
        await native(['init', '--initial-branch=fixture'])
        await native(['add', '--all', '--force', '--', '.'])
        await native([
          '-c',
          'commit.gpgSign=false',
          'commit',
          '--allow-empty',
          '-m',
          'Seed evaluation fixture',
        ])
        await writeFiles(repositoryPath, request.input.files)
        const repository = new Repository(repositoryPath, 1, null, false)
        const files = await fixtureSelection(repository, request)
        const head = await native(['rev-parse', '--verify', 'HEAD'])
        const headBytes = await readFile(join(repositoryPath, '.git', 'HEAD'))
        const indexPath = join(repositoryPath, '.git', 'index')
        const index = await readFile(indexPath)
        const indexTree = await native(['write-tree'])
        const worktree = await worktreeDigest(repositoryPath)
        try {
          if (request.feature === 'commit-message') {
            const timeoutMs = request.timeoutMs ?? 60_000
            if (
              !Number.isFinite(timeoutMs) ||
              timeoutMs <= 0 ||
              timeoutMs > 2_147_483_647
            ) {
              throw new EvaluationRequestError(
                'Commit message evaluation timeoutMs must be a positive finite number within timer bounds'
              )
            }
            const promptFiles = selectFilesForCommitMessageDiff(files)
            const promptDiff = await getFilesDiffText(repository, promptFiles)
            if (promptDiff.trim().length === 0) {
              throw new EvaluationRequestError(
                'Selected fixture files produced an empty diff'
              )
            }
            diff =
              promptFiles.length === files.length
                ? promptDiff
                : await getFilesDiffText(repository, files)
            const cleanedRuleDescriptions = getCleanedEnforcedRuleDescriptions(
              request.commitMessageRules
            )
            const hasRules = cleanedRuleDescriptions.length > 0
            const tags = generateCommitMessagePromptTags()
            const systemPrompt = buildCommitMessageSystemPrompt(hasRules, tags)
            const userPrompt = buildCommitMessageUserPrompt(
              promptDiff,
              tags,
              cleanedRuleDescriptions
            )
            const turn = turns.length
            const liveSdk =
              request.transport.kind === 'copilot'
                ? createLiveClient(repositoryPath, home)
                : undefined
            const rawClient =
              liveSdk === undefined
                ? fixtureClient(() =>
                    commitMessageFixtureContent(request, turn)
                  )
                : getLivePlanningClient(
                    liveSdk,
                    'github/desktop-evals/commit-message'
                  )
            const client = observeClient(
              rawClient,
              'commit-message',
              request.model,
              turns
            )
            let session: ICopilotPlanningSession | undefined
            const deadline = new AbortController()
            const combinedSignal =
              signal === undefined
                ? deadline.signal
                : AbortSignal.any([signal, deadline.signal])
            const timer = setTimeout(() => deadline.abort(), timeoutMs)
            const cancellationError = () =>
              signal?.aborted
                ? new EvaluationError(
                    'cancelled',
                    'Commit message evaluation cancelled'
                  )
                : new EvaluationError(
                    'timed-out',
                    'Commit message evaluation timed out'
                  )
            let commitFailed = false
            try {
              let reasoningEffort: ReasoningEffort | undefined
              if (liveSdk !== undefined) {
                let models: ReadonlyArray<{
                  readonly id: string
                  readonly supportedReasoningEfforts?: ReadonlyArray<string>
                }> = []
                try {
                  models = await awaitCancellableCopilotOperation(
                    async () => {
                      await liveSdk.start()
                      combinedSignal.throwIfAborted()
                      return liveSdk.listModels()
                    },
                    {
                      signal: combinedSignal,
                      cancellationError,
                    }
                  )
                } catch {
                  if (combinedSignal.aborted) {
                    throw cancellationError()
                  }
                  models = []
                }
                reasoningEffort = resolveLowestReasoningEffortForModel(
                  request.model,
                  models
                )
              }
              session = await awaitCancellableCopilotOperation(
                () =>
                  client.createSession({
                    model: request.model,
                    reasoningEffort,
                    availableTools: [],
                    coauthorEnabled: false,
                    enableSessionStore: false,
                    workingDirectory: repositoryPath,
                    onPermissionRequest: async () => ({
                      kind: 'reject',
                    }),
                    systemMessage: {
                      mode: 'append',
                      content: systemPrompt,
                    },
                  }),
                {
                  signal: combinedSignal,
                  cancellationError,
                  disposeLateValue: lateSession => {
                    void lateSession.disconnect().catch(() => undefined)
                  },
                }
              )
              const assistantMessage = await sendCopilotPlanningRequest(
                session,
                {
                  prompt: userPrompt,
                  responseSchema: CopilotCommitMessageResponseSchema,
                },
                combinedSignal,
                cancellationError
              )
              const rawContent = assistantMessage?.data.content ?? null
              if (turns[turn] !== undefined) {
                turns[turn] = { ...turns[turn], content: rawContent }
              }
              if (rawContent === null || rawContent.trim().length === 0) {
                throw new Error(
                  'Commit message evaluation returned empty output'
                )
              }
              const parsed = parseCopilotCommitMessage(rawContent)
              response = {
                kind: 'commit-message',
                title: parsed.title,
                description: parsed.description,
              }
              validation = { kind: 'repository' }
            } catch (error) {
              commitFailed = true
              throw combinedSignal.aborted ? cancellationError() : error
            } finally {
              clearTimeout(timer)
              await disposeCopilotPlanningClient(
                client,
                session ?? null,
                combinedSignal.aborted
              )
              if (!commitFailed && combinedSignal.aborted) {
                throw cancellationError()
              }
            }
          } else {
            await withAssistedCommitSnapshot(
              repository,
              {
                files,
                trailers: [],
                skipCommitHooks: false,
                signOffCommits: false,
                allowEmptyCommit: false,
              },
              async snapshot => {
                analysis = snapshot.analysis
                const checked = await planAssistedCommits(snapshot, propose, {
                  signal,
                })
                response = { kind: 'plan', ...checked.plan }
                validation = {
                  kind: 'repository',
                  selectedTree: snapshot.selectedTree,
                  trees: checked.trees,
                }
              }
            )
          }
        } finally {
          validation = {
            ...validation,
            kind: 'repository',
            preservedHead:
              head === (await native(['rev-parse', '--verify', 'HEAD'])) &&
              headBytes.equals(
                await readFile(join(repositoryPath, '.git', 'HEAD'))
              ),
            preservedIndex:
              request.feature === 'commit-message'
                ? indexTree === (await native(['write-tree']))
                : index.equals(await readFile(indexPath)),
            preservedWorktree:
              worktree === (await worktreeDigest(repositoryPath)),
          }
          if (
            !validation.preservedHead ||
            !validation.preservedIndex ||
            !validation.preservedWorktree
          ) {
            throw new Error('Evaluation planning changed fixture state')
          }
        }
      }
    )
  } catch (error) {
    failed = true
    failure = error
  } finally {
    if (root !== undefined) {
      try {
        await rm(root, { recursive: true, force: true })
      } catch (cleanupError) {
        const causes = failed ? [failure, cleanupError] : [cleanupError]
        failed = true
        failure = new AggregateError(
          causes,
          'Evaluation fixture cleanup failed'
        )
      }
    }
  }
  const message = failure instanceof Error ? failure.message : String(failure)
  const token = resolveExplicitToken()
  return {
    protocolVersion: 1,
    feature: request.feature,
    transport: request.transport.kind,
    status: failed ? 'error' : 'ok',
    analysis,
    diff,
    response,
    validation,
    turns,
    durationMs: performance.now() - started,
    error: !failed
      ? undefined
      : {
          name: failure instanceof Error ? failure.name : 'Error',
          code:
            failure instanceof Error &&
            'code' in failure &&
            typeof failure.code === 'string'
              ? failure.code
              : 'evaluation-error',
          message: token ? message.split(token).join('[REDACTED]') : message,
        },
  }
}
