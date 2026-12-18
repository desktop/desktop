import { ProjectType } from './project-types'
import { ExternalEditorError } from './shared'

export interface IProjectEditorOptions {
  readonly projectTypes: ReadonlySet<ProjectType>
  readonly availableEditors: ReadonlyArray<string>
  readonly preferredEditor: string | null
  readonly repositoryEditor?: string | null
}

/**
 * Choose an installed project-specific editor without changing preferences.
 *
 * Explicit repository choices take priority. React Native, mixed projects,
 * and unsupported project types retain the existing editor preference.
 */
export function selectProjectEditor(
  options: IProjectEditorOptions
): string | null {
  const { projectTypes, availableEditors, preferredEditor, repositoryEditor } =
    options

  if (repositoryEditor !== undefined && repositoryEditor !== null) {
    if (!availableEditors.includes(repositoryEditor)) {
      throw new ExternalEditorError(
        `The repository editor '${repositoryEditor}' is not installed. Choose an available editor for this repository.`,
        { openPreferences: true }
      )
    }

    return repositoryEditor
  }

  if (projectTypes.has('react-native')) {
    return preferredEditor
  }

  const hasIOS = projectTypes.has('ios')
  const hasAndroid = projectTypes.has('android')

  if (hasIOS && !hasAndroid && availableEditors.includes('Xcode')) {
    return 'Xcode'
  }

  if (hasAndroid && !hasIOS && availableEditors.includes('Android Studio')) {
    return 'Android Studio'
  }
  
  if (projectTypes.has('dotnet')) {
    return availableEditors.includes('Visual Studio Code')
      ? 'Visual Studio Code'
      : preferredEditor
  }
  return preferredEditor
}
