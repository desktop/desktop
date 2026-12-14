import { createHash } from 'crypto'
import { Stats, lstatSync } from 'fs'
import { exec } from 'dugite'
import { tmpdir } from 'os'
import { getManagedCommitEnvironment } from '../../managed-commit-identity'
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  unlink,
  writeFile,
} from 'fs/promises'
import { dirname, isAbsolute, join, resolve, win32 } from 'path'
import { Repository } from '../../../models/repository'
import { IAssistedCommitHead } from '../../../models/assisted-commit'
import { AppFileStatusKind } from '../../../models/status'
import { isErrnoException } from '../../errno-exception'
import {
  git,
  IGitBufferExecutionOptions,
  IGitBufferResult,
  IGitStringExecutionOptions,
  IGitStringResult,
} from '../core'
import { IRefLock } from '../update-ref'
import { getLocalGitEnvironment } from '../execution-environment'
import {
  acquireOwnedFileLock,
  IOwnedFileLease,
  IOwnedFileLock,
  releaseOwnedFileLock,
} from '../owned-file-lock'
import { AssistedCommitError } from './error'
import {
  CapturedFileState,
  IAssistedCommitData,
  IIndexState,
  ITreeEntry,
} from './state'

export function removeGitLineEnding(output: string): string {
  return output.replace(/\r?\n$/, '')
}

export async function readOptionalFile(path: string): Promise<Buffer | null> {
  try {
    return await readFile(path)
  } catch (error) {
    if (isErrnoException(error) && error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

async function optionalStat(path: string): Promise<Stats | null> {
  try {
    return await lstat(path)
  } catch (error) {
    if (isErrnoException(error) && error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

export async function readHead(
  repository: Repository
): Promise<IAssistedCommitHead> {
  const directory = await git(
    ['rev-parse', '--absolute-git-dir'],
    repository.path,
    'assistedCommitHeadDirectory'
  )
  const headState = await optionalStat(
    join(removeGitLineEnding(directory.stdout), 'HEAD')
  )
  if (headState !== null && !headState.isFile()) {
    throw new AssistedCommitError(
      'unsafe-selection',
      'Assisted commits require a regular HEAD file; symlink HEAD is not supported',
      { diagnostic: 'repo-or-config' }
    )
  }
  const symbolic = await git(
    ['symbolic-ref', '--quiet', '--no-recurse', 'HEAD'],
    repository.path,
    'assistedCommitReadHead',
    { successExitCodes: new Set([0, 1]) }
  )
  const ref =
    symbolic.exitCode === 0 ? removeGitLineEnding(symbolic.stdout) : null
  if (ref !== null) {
    if (!ref.startsWith('refs/heads/')) {
      throw new AssistedCommitError(
        'unsafe-selection',
        'Assisted commits require a branch or a detached commit',
        { diagnostic: 'repo-or-config' }
      )
    }
    const alias = await git(
      ['symbolic-ref', '--quiet', '--no-recurse', ref],
      repository.path,
      'assistedCommitReadBranch',
      { successExitCodes: new Set([0, 1]) }
    )
    if (alias.exitCode === 0) {
      throw new AssistedCommitError(
        'unsafe-selection',
        'Assisted commits do not support symbolic branch aliases',
        { diagnostic: 'repo-or-config' }
      )
    }
  }
  const tip = await git(
    ['rev-parse', '--verify', '--quiet', '--end-of-options', 'HEAD^{commit}'],
    repository.path,
    'assistedCommitReadTip',
    { successExitCodes: new Set([0, 1]) }
  )
  const sha = tip.exitCode === 0 ? removeGitLineEnding(tip.stdout) : null
  if (sha !== null && !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) {
    throw new AssistedCommitError(
      'unsafe-selection',
      'HEAD is not a full object ID',
      { diagnostic: 'repo-or-config' }
    )
  }
  if (ref === null && sha === null) {
    throw new AssistedCommitError(
      'unsafe-selection',
      'An unborn detached HEAD cannot be committed',
      { diagnostic: 'repo-or-config' }
    )
  }
  return Object.freeze({ ref, sha })
}

export async function readIndexState(path: string): Promise<IIndexState> {
  const stat = await optionalStat(path)
  if (stat === null) {
    return { bytes: null, mode: 0o666 }
  }
  if (!stat.isFile()) {
    throw new AssistedCommitError(
      'index-changed',
      'The real Git index is not a regular file'
    )
  }
  return {
    bytes: await readFile(path),
    mode: stat.mode & 0o777,
    timestamps: { atimeMs: stat.atimeMs, mtimeMs: stat.mtimeMs },
  }
}

/**
 * Semantic Git index flag bits that affect staged behavior rather than stat cache:
 * `CE_VALID` (0x8000), `CE_STAGEMASK` (0x3000), `CE_INTENT_TO_ADD` (0x20000000),
 * and `CE_SKIP_WORKTREE` (0x40000000).
 */
const semanticIndexFlagsMask = 0x6000b000

const indexLockRetryTimeoutMs = 1000

const semanticIndexSignatureCache = new WeakMap<Buffer, Map<string, string>>()

export function indexStatesEqual(a: IIndexState, b: IIndexState): boolean {
  return (
    (a.bytes === null
      ? b.bytes === null
      : b.bytes !== null && a.bytes.equals(b.bytes)) &&
    (a.bytes === null || a.mode === b.mode)
  )
}

function hashSemanticIndexEntries(
  stageDebugStdout: Buffer,
  resolveUndoStdout: Buffer
): string | null {
  const hash = createHash('sha256')
  let offset = 0
  while (offset < stageDebugStdout.length) {
    const nulIndex = stageDebugStdout.indexOf(0, offset)
    if (nulIndex === -1) {
      return null
    }
    const headerBytes = stageDebugStdout.subarray(offset, nulIndex)
    const flagsLineStart = stageDebugStdout.indexOf('\tflags: ', nulIndex + 1)
    if (flagsLineStart === -1) {
      return null
    }
    const flagsValueStart = flagsLineStart + '\tflags: '.length
    const flagsLineEnd = stageDebugStdout.indexOf(0x0a, flagsValueStart)
    if (flagsLineEnd === -1) {
      return null
    }
    const flagsText = stageDebugStdout
      .subarray(flagsValueStart, flagsLineEnd)
      .toString('utf8')
      .trim()
    if (!/^[0-9a-f]+$/i.test(flagsText)) {
      return null
    }
    const semanticFlags =
      (parseInt(flagsText, 16) & semanticIndexFlagsMask) >>> 0
    hash.update(headerBytes)
    hash.update(`\0${semanticFlags.toString(16)}\n`)
    offset = flagsLineEnd + 1
  }
  hash.update('\0resolve-undo\0')
  hash.update(resolveUndoStdout)
  return hash.digest('hex')
}

async function readSemanticIndexSignature(
  repositoryPath: string,
  indexPath: string
): Promise<string | null> {
  const env = {
    ...getLocalGitEnvironment(),
    GIT_INDEX_FILE: indexPath,
  }
  const [stageResult, resolveUndoResult] = await Promise.all([
    exec(
      [
        '--no-optional-locks',
        '-c',
        'core.fsmonitor=false',
        'ls-files',
        '--stage',
        '--debug',
        '-z',
      ],
      repositoryPath,
      { env, encoding: 'buffer' }
    ),
    exec(
      [
        '--no-optional-locks',
        '-c',
        'core.fsmonitor=false',
        'ls-files',
        '--resolve-undo',
        '-z',
      ],
      repositoryPath,
      { env, encoding: 'buffer' }
    ),
  ])
  if (stageResult.exitCode !== 0 || resolveUndoResult.exitCode !== 0) {
    return null
  }
  return hashSemanticIndexEntries(stageResult.stdout, resolveUndoResult.stdout)
}

function getCachedSemanticIndexSignature(
  bytes: Buffer,
  repositoryPath: string
): string | undefined {
  return semanticIndexSignatureCache.get(bytes)?.get(repositoryPath)
}

function setCachedSemanticIndexSignature(
  bytes: Buffer,
  repositoryPath: string,
  signature: string
): void {
  let byRepo = semanticIndexSignatureCache.get(bytes)
  if (byRepo === undefined) {
    byRepo = new Map<string, string>()
    semanticIndexSignatureCache.set(bytes, byRepo)
  }
  byRepo.set(repositoryPath, signature)
}

function isAllZero(buffer: Buffer): boolean {
  for (let i = 0; i < buffer.length; i++) {
    if (buffer[i] !== 0) {
      return false
    }
  }
  return true
}

function hasValidGitIndexChecksum(bytes: Buffer): boolean {
  if (bytes.length < 32 || bytes.subarray(0, 4).toString('ascii') !== 'DIRC') {
    return false
  }
  const sha1Trailer = bytes.subarray(bytes.length - 20)
  if (
    createHash('sha1')
      .update(bytes.subarray(0, bytes.length - 20))
      .digest()
      .equals(sha1Trailer) ||
    isAllZero(sha1Trailer)
  ) {
    return true
  }
  if (bytes.length >= 44) {
    const sha256Trailer = bytes.subarray(bytes.length - 32)
    if (
      createHash('sha256')
        .update(bytes.subarray(0, bytes.length - 32))
        .digest()
        .equals(sha256Trailer) ||
      isAllZero(sha256Trailer)
    ) {
      return true
    }
  }
  return false
}

/**
 * Compare two index snapshots, ignoring stat-cache-only rewrites (e.g. external
 * `git status` refreshing mtime/ctime/ino metadata without changing staged entries
 * or resolve-undo records). Fails closed (`false`) if either index cannot be
 * parsed cleanly by Git or has an invalid index checksum.
 */
export async function indexStatesEquivalent(
  data: IAssistedCommitData,
  a: IIndexState,
  b: IIndexState
): Promise<boolean> {
  if (indexStatesEqual(a, b)) {
    return true
  }
  if (
    a.bytes === null ||
    b.bytes === null ||
    a.mode !== b.mode ||
    !hasValidGitIndexChecksum(a.bytes) ||
    !hasValidGitIndexChecksum(b.bytes)
  ) {
    return false
  }
  const repoPath = data.snapshot.repositoryPath
  const cachedA = getCachedSemanticIndexSignature(a.bytes, repoPath)
  const cachedB = getCachedSemanticIndexSignature(b.bytes, repoPath)
  if (cachedA !== undefined && cachedB !== undefined) {
    return cachedA === cachedB
  }
  const dir = await mkdtemp(
    join(tmpdir(), 'github-desktop-assisted-commit-index-')
  )
  try {
    const compute = async (
      bytes: Buffer,
      filename: string,
      cached: string | undefined
    ): Promise<string | null> => {
      if (cached !== undefined) {
        return cached
      }
      const target = join(dir, filename)
      await writeFile(target, bytes)
      const signature = await readSemanticIndexSignature(repoPath, target)
      if (signature !== null) {
        setCachedSemanticIndexSignature(bytes, repoPath, signature)
      }
      return signature
    }
    const [sigA, sigB] = await Promise.all([
      compute(a.bytes, 'index-a', cachedA),
      compute(b.bytes, 'index-b', cachedB),
    ])
    return sigA !== null && sigB !== null && sigA === sigB
  } finally {
    await rm(dir, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 50,
    }).catch(error => {
      log.warn(
        'Failed to remove assisted commit index comparison directory',
        error
      )
    })
  }
}

/**
 * Materialize a copied index seed into a standalone (non-split) index in the
 * source repository context so isolated `privateGit` commands can read it
 * without requiring `sharedindex.<oid>` in the private Git directory.
 *
 * Returns `true` when the seed is ready for `read-tree --reset`, or `false` if
 * materialization failed (for example, if a referenced shared index file is no
 * longer present), allowing the caller to fall back to an unseeded `read-tree`.
 */
export async function materializeIndexSeed(
  data: IAssistedCommitData,
  targetIndexPath: string
): Promise<boolean> {
  const result = await exec(
    [
      '--no-optional-locks',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'core.splitIndex=false',
      'update-index',
      '--no-split-index',
    ],
    data.snapshot.repositoryPath,
    {
      env: {
        ...getLocalGitEnvironment(),
        GIT_INDEX_FILE: targetIndexPath,
      },
      encoding: 'buffer',
    }
  )
  return result.exitCode === 0
}

export async function verifyIndex(
  data: IAssistedCommitData,
  expected: IIndexState = data.originalIndex
): Promise<void> {
  if (
    !(await indexStatesEquivalent(
      data,
      expected,
      await readIndexState(data.indexPath)
    ))
  ) {
    throw new AssistedCommitError(
      'index-changed',
      'The real Git index changed during the assisted commit run'
    )
  }
}

export async function verifyHead(
  data: IAssistedCommitData,
  expectedTip: string | null
): Promise<void> {
  const head = await readHead(data.repository)
  const root = await realpath(data.repository.path)
  const directory = await git(
    ['rev-parse', '--absolute-git-dir'],
    data.repository.path,
    'assistedCommitVerifyRepository'
  )
  if (
    root !== data.snapshot.repositoryPath ||
    (await realpath(removeGitLineEnding(directory.stdout))) !==
      data.gitDirectory ||
    head.ref !== data.snapshot.originalHead.ref ||
    head.sha !== expectedTip
  ) {
    throw new AssistedCommitError(
      'repository-changed',
      'Repository, HEAD, or its full original ref changed during the run'
    )
  }
  const bytes = await readFile(join(data.gitDirectory, 'HEAD'))
  if (
    data.snapshot.originalHead.ref !== null &&
    !bytes.equals(data.originalHeadBytes)
  ) {
    throw new AssistedCommitError(
      'repository-changed',
      'The original symbolic HEAD changed during the run'
    )
  }
}

export function validateSelectedPath(path: string): void {
  const parts = path.split('/')
  if (
    path.length === 0 ||
    path.includes('\0') ||
    isAbsolute(path) ||
    win32.isAbsolute(path) ||
    (__WIN32__ && path.includes('\\')) ||
    parts.some(
      p =>
        p.length === 0 || p === '.' || p === '..' || p.toLowerCase() === '.git'
    )
  ) {
    throw new AssistedCommitError(
      'unsafe-selection',
      `Unsafe repository-relative selected path: ${JSON.stringify(path)}`,
      { diagnostic: 'selection-or-file' }
    )
  }
}

async function verifyPathParents(root: string, path: string): Promise<void> {
  const parts = path.split('/')
  let parent = root
  for (const part of parts.slice(0, -1)) {
    parent = join(parent, part)
    const stat = await optionalStat(parent)
    if (stat === null) {
      return
    }
    if (!stat.isDirectory()) {
      throw new AssistedCommitError(
        'selection-changed',
        `Selected path has a non-directory or symlink ancestor: ${JSON.stringify(
          path
        )}`
      )
    }
  }
}

function sameFileIdentity(before: Stats, after: Stats): boolean {
  return (
    before.dev === after.dev &&
    before.ino === after.ino &&
    before.mode === after.mode &&
    before.size === after.size &&
    before.mtimeMs === after.mtimeMs &&
    before.ctimeMs === after.ctimeMs
  )
}

export async function readSelectedFileState(
  root: string,
  path: string
): Promise<CapturedFileState> {
  await verifyPathParents(root, path)
  const absolutePath = join(root, path)
  const before = await optionalStat(absolutePath)
  if (before === null) {
    return { kind: 'missing', mode: 0 }
  }
  const mode = before.mode & 0o111
  if (before.isDirectory()) {
    return { kind: 'directory', mode }
  }
  if (!before.isFile() && !before.isSymbolicLink()) {
    throw new AssistedCommitError(
      'unsafe-selection',
      `Selected path is not a regular file or symlink: ${JSON.stringify(path)}`,
      { diagnostic: 'selection-or-file' }
    )
  }
  const bytes = before.isSymbolicLink()
    ? await readlink(absolutePath, { encoding: 'buffer' })
    : await readFile(absolutePath)
  const after = await optionalStat(absolutePath)
  if (after === null || !sameFileIdentity(before, after)) {
    throw new AssistedCommitError(
      'selection-changed',
      `Selected file changed while being captured: ${JSON.stringify(path)}`
    )
  }
  return {
    kind: before.isSymbolicLink() ? 'symlink' : 'file',
    mode,
    bytes,
    dev: after.dev,
    ino: after.ino,
    mtimeMs: after.mtimeMs,
    ctimeMs: after.ctimeMs,
  }
}

function fileStatesEqual(a: CapturedFileState, b: CapturedFileState): boolean {
  return (
    a.kind === b.kind &&
    a.mode === b.mode &&
    (!('bytes' in a) ||
      ('bytes' in b &&
        a.bytes.equals(b.bytes) &&
        a.dev === b.dev &&
        a.ino === b.ino &&
        a.mtimeMs === b.mtimeMs &&
        a.ctimeMs === b.ctimeMs))
  )
}

export async function verifySelectedFiles(
  data: IAssistedCommitData
): Promise<void> {
  for (const file of data.files) {
    const current = await readSelectedFileState(
      data.snapshot.repositoryPath,
      file.file.path
    )
    if (!fileStatesEqual(file.state, current)) {
      throw new AssistedCommitError(
        'selection-changed',
        `Selected file changed during the run: ${JSON.stringify(
          file.file.path
        )}`
      )
    }
  }
  await Promise.all(
    data.files.map(async file => {
      const current = await optionalStat(
        join(data.snapshot.repositoryPath, file.file.path)
      )
      const expected = file.state
      const matches =
        expected.kind === 'missing'
          ? current === null
          : current !== null &&
            (current.mode & 0o111) === expected.mode &&
            (expected.kind === 'directory'
              ? current.isDirectory()
              : (expected.kind === 'file' || expected.kind === 'symlink') &&
                (expected.kind === 'symlink'
                  ? current.isSymbolicLink()
                  : current.isFile()) &&
                current.dev === expected.dev &&
                current.ino === expected.ino &&
                current.mtimeMs === expected.mtimeMs &&
                current.ctimeMs === expected.ctimeMs)
      if (!matches) {
        throw new AssistedCommitError(
          'selection-changed',
          `Selected file changed across verification: ${JSON.stringify(
            file.file.path
          )}`
        )
      }
    })
  )
  verifySelectedFileVersionsSync(data)
}

/** Non-yielding final backing fence after all awaited selected content/metadata reads. */
export function verifySelectedFileVersionsSync(
  data: IAssistedCommitData
): void {
  for (const file of data.files) {
    let current: Stats | null
    try {
      // eslint-disable-next-line no-sync
      current = lstatSync(join(data.snapshot.repositoryPath, file.file.path))
    } catch (error) {
      if (isErrnoException(error) && error.code === 'ENOENT') {
        current = null
      } else {
        throw error
      }
    }
    const expected = file.state
    const matches =
      expected.kind === 'missing'
        ? current === null
        : current !== null &&
          (current.mode & 0o111) === expected.mode &&
          (expected.kind === 'directory'
            ? current.isDirectory()
            : (expected.kind === 'file' || expected.kind === 'symlink') &&
              (expected.kind === 'symlink'
                ? current.isSymbolicLink()
                : current.isFile()) &&
              current.dev === expected.dev &&
              current.ino === expected.ino &&
              current.mtimeMs === expected.mtimeMs &&
              current.ctimeMs === expected.ctimeMs)
    if (!matches) {
      throw new AssistedCommitError(
        'selection-changed',
        `Selected file changed at final acceptance fence: ${JSON.stringify(
          file.file.path
        )}`
      )
    }
  }
}

/** Escape a value inside a quoted Git configuration entry. */
export function quoteConfig(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t')
}

/**
 * Freeze the effective configuration, including conditional includes.
 *
 * A private HEAD preserves the original branch name for hooks. Flattening
 * includes prevents their gitdir conditions from being reevaluated against the
 * temporary metadata directory.
 */
export async function initializePrivateRepository(
  repository: Repository,
  root: string,
  directory: string,
  headBytes: Buffer,
  indexPath: string
): Promise<Record<string, string | undefined>> {
  const identityEnvironment = {
    GIT_AUTHOR_NAME: process.env.GIT_AUTHOR_NAME,
    GIT_AUTHOR_EMAIL: process.env.GIT_AUTHOR_EMAIL,
    GIT_COMMITTER_NAME: process.env.GIT_COMMITTER_NAME,
    GIT_COMMITTER_EMAIL: process.env.GIT_COMMITTER_EMAIL,
    ...getManagedCommitEnvironment(repository.path),
  }
  const config = await exec(
    ['config', '--null', '--list', '--includes'],
    repository.path,
    { env: { ...getLocalGitEnvironment(), GIT_CONFIG: undefined } }
  )
  if (config.exitCode !== 0) {
    throw new Error(
      `Could not capture underlying Git configuration: ${config.stderr}`
    )
  }
  let text = ''
  for (const item of config.stdout.split('\0')) {
    if (item.length === 0) {
      continue
    }
    const delimiter = item.indexOf('\n')
    const key = delimiter === -1 ? item : item.slice(0, delimiter)
    const value = delimiter === -1 ? null : item.slice(delimiter + 1)
    const firstDot = key.indexOf('.')
    const lastDot = key.lastIndexOf('.')
    const section = key.slice(0, firstDot)
    if (
      section.toLowerCase() === 'include' ||
      section.toLowerCase() === 'includeif'
    ) {
      continue
    }
    const subsection =
      firstDot === lastDot ? null : key.slice(firstDot + 1, lastDot)
    const name = key.slice(lastDot + 1)
    if (
      !/^[a-z][a-z0-9-]*$/i.test(section) ||
      !/^[a-z][a-z0-9-]*$/i.test(name)
    ) {
      throw new AssistedCommitError(
        'unsafe-selection',
        `Cannot snapshot Git configuration key: ${JSON.stringify(key)}`,
        { diagnostic: 'repo-or-config' }
      )
    }
    text += `[${section}${
      subsection === null ? '' : ` "${quoteConfig(subsection)}"`
    }]\n`
    text += `\t${name}${value === null ? '' : ` = "${quoteConfig(value)}"`}\n`
  }
  text +=
    '[core]\n\tbare = false\n\tsplitIndex = false\n\tfsmonitor = false\n\tuntrackedCache = false\n'
  text += '[extensions]\n\tworktreeConfig = false\n'
  // The private ref view must never prune the original repository's objects.
  text +=
    '[gc]\n\tauto = 0\n\tautoDetach = false\n[maintenance]\n\tauto = false\n'

  const refs = await git(
    ['for-each-ref', '--format=%(objectname)%00%(refname)%00%(symref)'],
    repository.path,
    'assistedCommitCaptureRefs'
  )
  const objects = await git(
    ['rev-parse', '--path-format=absolute', '--git-path', 'objects'],
    repository.path,
    'assistedCommitObjectDirectory'
  )
  const attributesPath = await git(
    ['rev-parse', '--path-format=absolute', '--git-path', 'info/attributes'],
    repository.path,
    'assistedCommitAttributes'
  )
  const hooksPath = await gitPath(repository, 'hooks')
  text += `[core]\n\thooksPath = "${quoteConfig(hooksPath)}"\n`
  const attributes = await readOptionalFile(
    removeGitLineEnding(attributesPath.stdout)
  )
  const shallow = await readOptionalFile(
    (getLocalGitEnvironment() ?? process.env).GIT_SHALLOW_FILE ??
      (await gitPath(repository, 'shallow'))
  )
  await mkdir(join(directory, 'refs'), { recursive: true })
  await mkdir(join(directory, 'info'), { recursive: true })
  await writeFile(join(directory, 'config'), text, { mode: 0o600 })
  await writeFile(join(directory, 'HEAD'), headBytes, { mode: 0o600 })
  let packedRefs = ''
  for (const row of refs.stdout
    .split(/\r?\n/)
    .filter(line => line.length > 0)) {
    const [sha, ref, target] = row.split('\0')
    if (target === undefined || !ref.startsWith('refs/')) {
      throw new AssistedCommitError(
        'unsafe-selection',
        'Cannot snapshot malformed Git references',
        { diagnostic: 'repo-or-config' }
      )
    }
    const perWorktree = [
      'refs/bisect/',
      'refs/worktree/',
      'refs/rewritten/',
    ].some(prefix => ref.startsWith(prefix))
    if (target.length === 0 && !perWorktree) {
      packedRefs += `${sha} ${ref}\n`
    } else {
      const refPath = join(directory, ref)
      await mkdir(dirname(refPath), { recursive: true })
      await writeFile(
        refPath,
        target.length === 0 ? `${sha}\n` : `ref: ${target}\n`,
        { mode: 0o600 }
      )
    }
  }
  await writeFile(join(directory, 'packed-refs'), packedRefs, { mode: 0o600 })
  await writeFile(join(directory, 'empty-config'), '', { mode: 0o600 })
  if (attributes !== null) {
    await writeFile(join(directory, 'info', 'attributes'), attributes, {
      mode: 0o600,
    })
  }
  if (shallow !== null) {
    await writeFile(join(directory, 'shallow'), shallow, { mode: 0o600 })
  }
  const environment: Record<string, string | undefined> = {
    ...identityEnvironment,
    GIT_DIR: directory,
    GIT_COMMON_DIR: directory,
    GIT_WORK_TREE: root,
    GIT_INDEX_FILE: indexPath,
    GIT_OBJECT_DIRECTORY: removeGitLineEnding(objects.stdout),
    GIT_CONFIG_GLOBAL: join(directory, 'empty-config'),
    GIT_CONFIG_SYSTEM: join(directory, 'empty-config'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG: undefined,
    GIT_CONFIG_COUNT: '0',
    GIT_CONFIG_PARAMETERS: '',
    GIT_LITERAL_PATHSPECS: '1',
    GIT_SHALLOW_FILE: join(directory, 'shallow'),
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_GRAFT_FILE: join(directory, 'info', 'grafts'),
  }
  const externalAttributes: Buffer[] = []
  for (const source of ['GIT_ATTR_SYSTEM', 'GIT_ATTR_GLOBAL']) {
    const result = await privateGit(
      { repository, environment },
      ['var', source],
      'assistedCommitAttributeSource',
      { successExitCodes: new Set([0, 1]) }
    )
    // Git reports a disabled or absent attribute source with empty exit 1.
    if (result.exitCode === 1) {
      if (result.stdout.length !== 0 || result.stderr.length !== 0) {
        throw new AssistedCommitError(
          'unsafe-selection',
          `Could not capture Git attribute source ${source}`,
          {
            cause: new Error(result.stderr || result.stdout),
            diagnostic: 'repo-or-config',
          }
        )
      }
      continue
    }
    const sourcePath = removeGitLineEnding(result.stdout)
    if (sourcePath.length > 0) {
      const bytes = await readOptionalFile(resolve(root, sourcePath))
      if (bytes !== null) {
        externalAttributes.push(bytes, Buffer.from('\n'))
      }
    }
  }
  // Global rules follow system rules, preserving their per-attribute precedence.
  const externalAttributesPath = join(directory, 'external-attributes')
  await writeFile(externalAttributesPath, Buffer.concat(externalAttributes), {
    mode: 0o600,
  })
  text += `[core]\n\tattributesFile = "${quoteConfig(
    externalAttributesPath
  )}"\n`
  await writeFile(join(directory, 'config'), text, { mode: 0o600 })
  environment.GIT_ATTR_NOSYSTEM = '1'
  return environment
}

export function privateGit(
  data: Pick<IAssistedCommitData, 'repository' | 'environment'>,
  args: string[],
  name: string,
  options?: IGitStringExecutionOptions
): Promise<IGitStringResult>
export function privateGit(
  data: Pick<IAssistedCommitData, 'repository' | 'environment'>,
  args: string[],
  name: string,
  options: IGitBufferExecutionOptions
): Promise<IGitBufferResult>
export function privateGit(
  data: Pick<IAssistedCommitData, 'repository' | 'environment'>,
  args: string[],
  name: string,
  options?: IGitStringExecutionOptions | IGitBufferExecutionOptions
): Promise<IGitStringResult | IGitBufferResult> {
  const env = { ...data.environment, ...options?.env }
  return options?.encoding === 'buffer'
    ? git(args, data.repository.path, name, {
        ...options,
        env,
        encoding: 'buffer',
      })
    : git(args, data.repository.path, name, { ...options, env })
}

export async function readTreeEntry(
  data: Pick<IAssistedCommitData, 'repository' | 'environment'>,
  tree: string,
  path: string
): Promise<ITreeEntry | null> {
  const result = await privateGit(
    data,
    ['ls-tree', '-z', '--full-tree', tree, '--', path],
    'assistedCommitReadTreeEntry'
  )
  if (result.stdout.length === 0) {
    return null
  }
  const records = result.stdout.split('\0').filter(x => x.length !== 0)
  const tab = records[0].indexOf('\t')
  const [mode, type, sha] = records[0].slice(0, tab).split(' ')
  if (
    records.length !== 1 ||
    tab === -1 ||
    records[0].slice(tab + 1) !== path ||
    type !== 'blob'
  ) {
    const isSubmodule =
      records.length === 1 &&
      tab !== -1 &&
      records[0].slice(tab + 1) === path &&
      type === 'commit'
    throw new AssistedCommitError(
      'unsafe-selection',
      `Selected trees or submodules are not supported: ${JSON.stringify(path)}`,
      {
        diagnostic: isSubmodule ? 'submodule-or-conflict' : 'selection-or-file',
      }
    )
  }
  return { path, mode, sha }
}

export async function readBlob(
  data: Pick<IAssistedCommitData, 'repository' | 'environment'>,
  entry: ITreeEntry | null
): Promise<Buffer> {
  return entry === null
    ? Buffer.alloc(0)
    : (
        await privateGit(
          data,
          ['cat-file', 'blob', entry.sha],
          'assistedCommitReadBlob',
          {
            encoding: 'buffer',
          }
        )
      ).stdout
}

export async function hashBlob(
  data: Pick<IAssistedCommitData, 'repository' | 'environment'>,
  bytes: Buffer,
  path?: string
): Promise<string> {
  const result = await privateGit(
    data,
    [
      'hash-object',
      '-w',
      '--stdin',
      ...(path === undefined ? ['--no-filters'] : [`--path=${path}`]),
    ],
    'assistedCommitHashBlob',
    { stdin: bytes }
  )
  return removeGitLineEnding(result.stdout)
}

export async function writeTree(
  data: Pick<
    IAssistedCommitData,
    'repository' | 'environment' | 'temporaryDirectory'
  >,
  base: string,
  entries: ReadonlyArray<{
    readonly path: string
    readonly entry: ITreeEntry | null
  }>,
  indexPath: string
): Promise<string> {
  const env = { GIT_INDEX_FILE: indexPath }
  const configuration = [
    '-c',
    `core.hooksPath=${join(data.temporaryDirectory, 'no-hooks')}`,
  ]
  await privateGit(
    data,
    [...configuration, 'read-tree', base],
    'assistedCommitReadTree',
    { env }
  )
  const removals = entries
    .map(x => `0 ${'0'.repeat(base.length)}\t${x.path}\0`)
    .join('')
  const additions = entries
    .flatMap(x =>
      x.entry === null ? [] : [`${x.entry.mode} ${x.entry.sha}\t${x.path}\0`]
    )
    .join('')
  if (entries.length > 0) {
    await privateGit(
      data,
      [...configuration, 'update-index', '-z', '--index-info'],
      'assistedCommitWriteIndex',
      { env, stdin: removals + additions }
    )
  }
  return removeGitLineEnding(
    (
      await privateGit(
        data,
        [...configuration, 'write-tree'],
        'assistedCommitWriteTree',
        { env }
      )
    ).stdout
  )
}

export function fileTreeUpdates(file: {
  readonly file: {
    readonly path: string
    readonly status: {
      readonly kind: AppFileStatusKind
      readonly oldPath?: string
    }
  }
  readonly selected: ITreeEntry | null
}): ReadonlyArray<{
  readonly path: string
  readonly entry: ITreeEntry | null
}> {
  return [
    ...(file.file.status.kind === AppFileStatusKind.Renamed &&
    file.file.status.oldPath !== undefined
      ? [{ path: file.file.status.oldPath, entry: null }]
      : []),
    { path: file.file.path, entry: file.selected },
  ]
}

export function splitByteLines(bytes: Buffer): ReadonlyArray<Buffer> {
  const lines: Buffer[] = []
  let start = 0
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 10) {
      lines.push(bytes.subarray(start, i + 1))
      start = i + 1
    }
  }
  if (start < bytes.length) {
    lines.push(bytes.subarray(start))
  }
  return lines
}

export type IOwnedIndexLock = IOwnedFileLock

export async function lockIndex(
  data: IAssistedCommitData,
  onOwnershipAcquired?: (lease: IOwnedFileLease) => void,
  signal?: AbortSignal
): Promise<IOwnedIndexLock> {
  const path = `${data.indexPath}.lock`
  if (signal?.aborted) {
    throw new AssistedCommitError(
      'cancelled',
      'The assisted commit run was cancelled'
    )
  }
  try {
    return await acquireOwnedFileLock(
      path,
      data.originalIndex.mode,
      onOwnershipAcquired,
      { timeoutMs: indexLockRetryTimeoutMs, signal }
    )
  } catch (error) {
    if (signal?.aborted) {
      throw new AssistedCommitError(
        'cancelled',
        'The assisted commit run was cancelled'
      )
    }
    throw error
  }
}

async function verifyOwnedLock(lock: IOwnedIndexLock): Promise<void> {
  const stat = await optionalStat(lock.path)
  if (
    stat === null ||
    stat.dev !== lock.stat.dev ||
    stat.ino !== lock.stat.ino
  ) {
    throw new AssistedCommitError(
      'index-changed',
      'The assisted commit index lock was removed or replaced by another writer'
    )
  }
}

export async function releaseIndexLock(lock: IOwnedIndexLock): Promise<void> {
  return releaseOwnedFileLock(lock)
}

export async function installIndex(
  data: IAssistedCommitData,
  lock: IOwnedIndexLock,
  expected: IIndexState,
  next: IIndexState,
  guard: IRefLock
): Promise<void> {
  guard.assertHeld()
  await verifyOwnedLock(lock)
  await verifyIndex(data, expected)
  guard.assertHeld()
  if (next.bytes === null) {
    await unlink(data.indexPath)
    guard.assertHeld()
    return
  }
  await lock.handle.writeFile(next.bytes)
  guard.assertHeld()
  await lock.handle.chmod(next.mode)
  if (next.timestamps !== undefined) {
    await lock.handle.utimes(
      next.timestamps.atimeMs / 1000,
      next.timestamps.mtimeMs / 1000
    )
  }
  await lock.handle.sync()
  guard.assertHeld()
  await verifyOwnedLock(lock)
  await verifyIndex(data, expected)
  guard.assertHeld()
  await lock.handle.close()
  lock.closed = true
  guard.assertHeld()
  await rename(lock.path, data.indexPath)
  lock.consumed = true
  guard.assertHeld()
}

export async function gitPath(
  repository: Repository,
  path: string
): Promise<string> {
  const result = await git(
    ['rev-parse', '--path-format=absolute', '--git-path', path],
    repository.path,
    'assistedCommitGitPath'
  )
  return resolve(repository.path, removeGitLineEnding(result.stdout))
}

export async function ensureNoRepositoryOperation(
  repository: Repository
): Promise<void> {
  const replacements = await git(
    ['replace', '--list'],
    repository.path,
    'assistedCommitCheckReplacementHistory'
  )
  if (
    replacements.stdout.length > 0 ||
    (await optionalStat(
      (getLocalGitEnvironment() ?? process.env).GIT_GRAFT_FILE ??
        (await gitPath(repository, 'info/grafts'))
    )) !== null
  ) {
    throw new AssistedCommitError(
      'unsafe-selection',
      'Assisted commits do not support replacement refs or grafted history',
      { diagnostic: 'repo-or-config' }
    )
  }
  for (const name of [
    'MERGE_HEAD',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'rebase-merge',
    'rebase-apply',
    'sequencer',
    'BISECT_LOG',
  ]) {
    if ((await optionalStat(await gitPath(repository, name))) !== null) {
      throw new AssistedCommitError(
        'unsafe-selection',
        `Cannot create assisted commits during a Git operation (${name})`,
        { diagnostic: 'submodule-or-conflict' }
      )
    }
  }
  const conflicts = await git(
    ['ls-files', '--unmerged', '-z'],
    repository.path,
    'assistedCommitCheckConflicts'
  )
  if (conflicts.stdout.length > 0) {
    throw new AssistedCommitError(
      'unsafe-selection',
      'The real index contains unresolved conflicts',
      { diagnostic: 'submodule-or-conflict' }
    )
  }
}
