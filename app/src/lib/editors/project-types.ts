import { posix } from 'path'
import { isRecord } from '../is-record'

export type ProjectType = 'react-native' | 'ios' | 'android' | 'dotnet'

export interface IProjectIndicators {
  /** Paths relative to the repository root, using either slash style. */
  readonly paths: ReadonlyArray<string>
  /** Parsed contents of package.json files found during the scan. */
  readonly packageManifests: ReadonlyArray<unknown>
  /** Contents of Gradle build files found during the scan. */
  readonly gradleFiles: ReadonlyArray<{
    readonly path: string
    readonly contents: string
  }>
}

function hasDependency(manifest: unknown, name: string): boolean {
  if (!isRecord(manifest)) {
    return false
  }

  return ['dependencies', 'devDependencies', 'peerDependencies'].some(
    section => {
      const dependencies = manifest[section]
      return isRecord(dependencies) && typeof dependencies[name] === 'string'
    }
  )
}

/** Classify project indicators without selecting an editor. */
export function detectProjectTypes(
  indicators: IProjectIndicators
): ReadonlySet<ProjectType> {
  const types = new Set<ProjectType>()
  const paths = indicators.paths.map(path => path.replace(/\\/g, '/'))

  if (
    indicators.packageManifests.some(
      manifest =>
        hasDependency(manifest, 'react-native') ||
        hasDependency(manifest, 'expo')
    )
  ) {
    types.add('react-native')
  }

  if (
    paths.some(path => /\.xcodeproj(?:\/|$)/i.test(path)) ||
    paths.some(path => /\.xcworkspace(?:\/|$)/i.test(path))
  ) {
    types.add('ios')
  }

  const gradleModuleDirectories = new Set(
    indicators.gradleFiles
      .filter(file =>
        /(^|\/)build\.gradle(\.kts)?$/i.test(file.path.replace(/\\/g, '/'))
      )
      .map(file => posix.dirname(file.path.replace(/\\/g, '/')))
  )

  const hasAndroidPlugin = indicators.gradleFiles.some(file =>
    /com\.android\.(application|library|dynamic-feature|test)|com\.android\.tools\.build:gradle/.test(
      file.contents
    )
  )

  const androidManifestDirectories = paths
    .filter(path => /(^|\/)src\/main\/AndroidManifest\.xml$/i.test(path))
    .map(path => posix.dirname(posix.dirname(posix.dirname(path))))

  if (
    hasAndroidPlugin ||
    androidManifestDirectories.some(directory =>
      gradleModuleDirectories.has(directory)
    )
  ) {
    types.add('android')
  }
  if (paths.some(path => /\.(sln|csproj|fsproj|vbproj)$/i.test(path))) {
    types.add('dotnet')
  }
  return types
}
