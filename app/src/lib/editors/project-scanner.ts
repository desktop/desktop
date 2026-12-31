import { lstat, readdir, readFile } from 'fs/promises'
import { join } from 'path'
import { isRecord } from '../is-record'
import { isErrnoException } from '../errno-exception'
import {
  detectProjectTypes,
  IProjectIndicators,
  ProjectType,
} from './project-types'

const ignoredDirectories = new Set([
  '.git',
  '.gradle',
  '.expo',
  'node_modules',
  'Pods',
  'build',
  'dist',
  'out',
  'DerivedData',
])

/**
 * Collect project indicators from the root and two nested directory levels.
 *
 * Skips symbolic links, dependency folders, and generated output.
 * Invalid package manifests are skipped; other read errors reject the
 * returned promise (detectRepositoryProjectTypes turns them into no types).
 * Android modules also probe src/main/AndroidManifest.xml without recursion.
 */
export async function scanRepositoryProjects(
  repositoryPath: string
): Promise<IProjectIndicators> {
  const paths: string[] = []
  const packageManifests: unknown[] = []
  const gradleFiles: Array<{
    readonly path: string
    readonly contents: string
  }> = []

  async function scan(
    directory: string,
    relativeDirectory: string,
    depth: number
  ): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true })

    for (const entry of entries) {
      const absolutePath = join(directory, entry.name)
      const relativePath =
        relativeDirectory === ''
          ? entry.name
          : `${relativeDirectory}/${entry.name}`

      if (entry.isDirectory()) {
        if (ignoredDirectories.has(entry.name)) {
          continue
        }

        if (/\.(xcodeproj|xcworkspace)$/i.test(entry.name)) {
          paths.push(relativePath)
          continue
        }

        if (depth < 2) {
          await scan(absolutePath, relativePath, depth + 1)
        }

        continue
      }

      if (!entry.isFile()) {
        continue
      }

      paths.push(relativePath)

      if (entry.name === 'package.json') {
        const manifest = await readPackageManifest(absolutePath)
        if (manifest !== null) {
          packageManifests.push(manifest)
        }
      }

      if (entry.name === 'build.gradle' || entry.name === 'build.gradle.kts') {
        gradleFiles.push({
          path: relativePath,
          contents: await readFile(absolutePath, 'utf8'),
        })

        // Probe this conventional marker without traversing the source tree.
        if (await hasAndroidManifest(directory)) {
          paths.push(
            relativeDirectory === ''
              ? 'src/main/AndroidManifest.xml'
              : `${relativeDirectory}/src/main/AndroidManifest.xml`
          )
        }
      }
    }
  }

  await scan(repositoryPath, '', 0)

  return {
    paths,
    packageManifests,
    gradleFiles,
  }
}

/** Read a package.json, returning null if it can't be read or isn't a JSON object. */
async function readPackageManifest(
  path: string
): Promise<Record<string, unknown> | null> {
  try {
    const manifest: unknown = JSON.parse(await readFile(path, 'utf8'))
    if (isRecord(manifest)) {
      return manifest
    }
    log.debug(`Skipping package manifest that is not an object: ${path}`)
  } catch (error) {
    log.debug(`Skipping unreadable package manifest: ${path}`, error)
  }
  return null
}

async function hasAndroidManifest(directory: string): Promise<boolean> {
  let path = directory
  for (const name of ['src', 'main', 'AndroidManifest.xml']) {
    path = join(path, name)
    try {
      const stat = await lstat(path)
      if (
        name === 'AndroidManifest.xml' ? !stat.isFile() : !stat.isDirectory()
      ) {
        return false
      }
    } catch (error) {
      if (isErrnoException(error) && error.code === 'ENOENT') {
        return false
      }
      throw error
    }
  }
  return true
}

/**
 * Detect project types using the bounded repository scan.
 *
 * Never rejects: any scan failure is logged and treated as "nothing detected".
 */
export async function detectRepositoryProjectTypes(
  repositoryPath: string
): Promise<ReadonlySet<ProjectType>> {
  try {
    return detectProjectTypes(await scanRepositoryProjects(repositoryPath))
  } catch (error) {
    log.warn(`Unable to detect project types for ${repositoryPath}`, error)
    return new Set()
  }
}
