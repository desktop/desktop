import { mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { getDefaultBranch } from '../helpers/default-branch'
import { git } from './core'
import {
  getLocalGitEnvironment,
  withLocalGitEnvironment,
} from './execution-environment'
import type { GitObjectFormat } from './rev-parse'
import { getRepositoryObjectFormat } from './rev-parse'

/** Get the object format Git would use when initializing a new repository. */
export async function getDefaultObjectFormat(): Promise<GitObjectFormat> {
  const path = await mkdtemp(join(tmpdir(), 'desktop-default-object-format-'))
  const inheritedGitEnvironment = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => key.startsWith('GIT_'))
  )
  const localGitEnvironment = getLocalGitEnvironment()

  return withLocalGitEnvironment(
    { ...inheritedGitEnvironment, ...localGitEnvironment },
    async () => {
      try {
        await git(['init', '--quiet'], path, 'getDefaultObjectFormat')
        return await getRepositoryObjectFormat(path)
      } finally {
        await rm(path, { recursive: true, force: true })
      }
    }
  )
}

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
