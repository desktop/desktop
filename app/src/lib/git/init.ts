import { getDefaultBranch } from '../helpers/default-branch'
import { git } from './core'
import { GitObjectFormat } from './rev-parse'

/** Init a new git repository in the given path. */
export async function initGitRepository(
  path: string,
  objectFormat?: GitObjectFormat
): Promise<void> {
  await git(
    [
      '-c',
      `init.defaultBranch=${await getDefaultBranch()}`,
      'init',
      ...(objectFormat === undefined
        ? []
        : [`--object-format=${objectFormat}`]),
    ],
    path,
    'initGitRepository'
  )
}
