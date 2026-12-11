import { mkdir, mkdtemp, rm } from 'fs/promises'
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
  const templatePath = join(path, 'template')
  const hooksPath = join(path, 'disabled-hooks')
  const inheritedEnvironment = {
    ...process.env,
    ...getLocalGitEnvironment(),
  }
  const environment: Record<string, string | undefined> = {}

  for (const key of [
    'GIT_DEFAULT_HASH',
    'GIT_CONFIG_GLOBAL',
    'GIT_CONFIG_SYSTEM',
    'GIT_CONFIG_NOSYSTEM',
  ]) {
    environment[key] = inheritedEnvironment[key]
  }

  const configCount = Number(inheritedEnvironment.GIT_CONFIG_COUNT)
  const configOverrides: Array<{
    readonly key: string
    readonly value: string
  }> = []
  for (let index = 0; index < configCount; index++) {
    const key = inheritedEnvironment[`GIT_CONFIG_KEY_${index}`]
    const value = inheritedEnvironment[`GIT_CONFIG_VALUE_${index}`]
    if (
      key?.toLowerCase() === 'init.defaultobjectformat' &&
      value !== undefined
    ) {
      configOverrides.push({ key, value })
    }
  }

  if (configOverrides.length > 0) {
    environment.GIT_CONFIG_COUNT = configOverrides.length.toString()
    configOverrides.forEach(({ key, value }, index) => {
      environment[`GIT_CONFIG_KEY_${index}`] = key
      environment[`GIT_CONFIG_VALUE_${index}`] = value
    })
  }

  return withLocalGitEnvironment(environment, async () => {
    try {
      await mkdir(templatePath)
      await mkdir(hooksPath)
      await git(
        [
          '-c',
          `core.hooksPath=${hooksPath}`,
          'init',
          '--quiet',
          `--template=${templatePath}`,
        ],
        path,
        'getDefaultObjectFormat'
      )
      return await getRepositoryObjectFormat(path)
    } finally {
      try {
        await rm(path, {
          recursive: true,
          force: true,
          maxRetries: 3,
          retryDelay: 100,
        })
      } catch (error) {
        log.warn(
          'getDefaultObjectFormat: unable to remove temporary repository',
          error
        )
      }
    }
  })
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
