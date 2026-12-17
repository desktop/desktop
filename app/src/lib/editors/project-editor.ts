import { ProjectType } from './project-types'

/**
 * Editors to try for each project type, best match first. Names must match
 * the `name` fields in darwin.ts / win32.ts (Rider is named differently on
 * each platform).
 */
const rankedEditors: Readonly<
  Record<SuggestedProjectType, ReadonlyArray<string>>
> = {
  ios: ['Xcode'],
  android: ['Android Studio'],
  dotnet: ['JetBrains Rider', 'Rider', 'Visual Studio Code'],
}

type SuggestedProjectType = Exclude<ProjectType, 'react-native'>

/**
 * Pick the single project type an editor suggestion should be based on, or
 * null when the project is ambiguous (React Native, or iOS and Android together).
 */
export function getSuggestionProjectType(
  projectTypes: ReadonlySet<ProjectType>
): SuggestedProjectType | null {
  if (projectTypes.has('react-native')) {
    return null
  }

  const hasIOS = projectTypes.has('ios')
  const hasAndroid = projectTypes.has('android')

  if (hasIOS && hasAndroid) {
    return null
  }
  if (hasIOS) {
    return 'ios'
  }
  if (hasAndroid) {
    return 'android'
  }
  if (projectTypes.has('dotnet')) {
    return 'dotnet'
  }
  return null
}

/**
 * Suggest an installed editor for the detected project types, or null if
 * there is no confident suggestion. Never changes any preference.
 */
export function suggestEditor(
  projectTypes: ReadonlySet<ProjectType>,
  installedEditors: ReadonlyArray<string>
): string | null {
  const type = getSuggestionProjectType(projectTypes)
  if (type === null) {
    return null
  }
  return rankedEditors[type].find(e => installedEditors.includes(e)) ?? null
}
