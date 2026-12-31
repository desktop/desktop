import { join, posix, resolve } from 'path'
import { Repository, getRepositoryStateKey } from '../../models/repository'
import { ICustomIntegration } from '../custom-integration'
import { isRecord } from '../is-record'
import { IFoundEditor } from './found-editor'
import { selectProjectEditor } from './project-editor'
import { scanRepositoryProjects } from './project-scanner'
import { detectProjectTypes } from './project-types'
import { ExternalEditorError } from './shared'

/** A saved editor override for one working directory. */
export type RepositoryEditor =
  | { readonly kind: 'editor'; readonly editor: string }
  | { readonly kind: 'custom'; readonly customEditor: ICustomIntegration }

/** The editor and repository-opening target resolved for a checkout. */
export interface IResolvedRepositoryEditor {
  readonly editor: IFoundEditor<string> | null
  readonly customEditor: ICustomIntegration | null
  readonly repositoryTarget: string
  readonly repositoryTargetError?: string
}

function storageKey(repository: Repository): string {
  return `repositoryEditor:${getRepositoryStateKey(repository)}`
}

/** Read an override without changing the global editor preference. */
export function getRepositoryEditor(
  repository: Repository
): RepositoryEditor | null {
  const value = localStorage.getItem(storageKey(repository))
  if (value === null) {
    return null
  }

  const parsed: unknown = JSON.parse(value)
  if (isRecord(parsed)) {
    if (
      parsed.kind === 'editor' &&
      typeof parsed.editor === 'string' &&
      parsed.editor.length > 0
    ) {
      return { kind: 'editor', editor: parsed.editor }
    }
    if (parsed.kind === 'custom' && isRecord(parsed.customEditor)) {
      const { path, arguments: args, bundleID } = parsed.customEditor
      if (
        typeof path === 'string' &&
        path.length > 0 &&
        typeof args === 'string' &&
        (bundleID === undefined || typeof bundleID === 'string')
      ) {
        return {
          kind: 'custom',
          customEditor: { path, arguments: args, bundleID },
        }
      }
    }
  }

  throw new ExternalEditorError(
    'The saved repository editor is invalid. Use Open With to choose another editor.'
  )
}

/** Save an override, or remove it to restore automatic project detection. */
export function setRepositoryEditor(
  repository: Repository,
  editor: RepositoryEditor | null
): void {
  if (editor === null) {
    localStorage.removeItem(storageKey(repository))
  } else {
    localStorage.setItem(storageKey(repository), JSON.stringify(editor))
  }
}

/**
 * Resolve an installed editor and native project target for a repository.
 *
 * Explicit overrides precede global custom editors and automatic detection.
 */
export async function resolveRepositoryEditor(
  repository: Repository,
  availableEditors: ReadonlyArray<IFoundEditor<string>>,
  preferredEditor: string | null,
  globalCustomEditor: ICustomIntegration | null,
  override: RepositoryEditor | null = getRepositoryEditor(repository)
): Promise<IResolvedRepositoryEditor> {
  const customEditor =
    override?.kind === 'custom'
      ? override.customEditor
      : override === null
      ? globalCustomEditor
      : null

  if (customEditor !== null) {
    return { editor: null, customEditor, repositoryTarget: repository.path }
  }

  const indicators =
    override?.kind === 'editor' &&
    override.editor !== 'Xcode' &&
    override.editor !== 'Android Studio'
      ? { paths: [], packageManifests: [], gradleFiles: [] }
      : await scanRepositoryProjects(repository.path)

  const name = selectProjectEditor({
    projectTypes: detectProjectTypes(indicators),
    availableEditors: availableEditors.map(editor => editor.editor),
    preferredEditor,
    repositoryEditor: override?.kind === 'editor' ? override.editor : null,
  })
  const editor =
    name === null
      ? availableEditors[0] ?? null
      : availableEditors.find(editor => editor.editor === name) ?? null

  if (name !== null && editor === null) {
    throw new ExternalEditorError(
      `The editor '${name}' is not installed. Use Open With or Settings to choose an available editor.`,
      { openPreferences: true }
    )
  }

  const paths = indicators.paths
  const workspaces = paths.filter(path => /\.xcworkspace$/i.test(path))
  const nativeTargets =
    editor?.editor === 'Xcode'
      ? workspaces.length > 0
        ? workspaces
        : paths.filter(path => /\.xcodeproj$/i.test(path))
      : editor?.editor === 'Android Studio'
      ? paths
          .filter(path => /(^|\/)settings\.gradle(\.kts)?$/.test(path))
          .map(path => posix.dirname(path))
      : []

  const sortedTargets = [...new Set(nativeTargets)].sort(
    (a, b) => targetDepth(a) - targetDepth(b) || a.localeCompare(b)
  )
  const target = sortedTargets[0]
  const ambiguous =
    target !== undefined &&
    sortedTargets[1] !== undefined &&
    targetDepth(target) === targetDepth(sortedTargets[1])

  return {
    editor,
    customEditor: null,
    repositoryTarget:
      target === undefined ? repository.path : join(repository.path, target),
    repositoryTargetError: ambiguous
      ? `Multiple projects were found for ${editor?.editor}. Open the desired project directly in your IDE.`
      : undefined,
  }
}

function targetDepth(path: string): number {
  return path === '.' ? 0 : path.split('/').length
}

/** Preserve file targets; substitute a native project only for root opening. */
export function getRepositoryEditorTarget(
  fullPath: string,
  repository: Repository,
  editor: IResolvedRepositoryEditor
): string {
  if (resolve(fullPath) !== resolve(repository.path)) {
    return fullPath
  }
  if (editor.repositoryTargetError !== undefined) {
    throw new ExternalEditorError(editor.repositoryTargetError)
  }
  return editor.repositoryTarget
}
