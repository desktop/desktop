import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  IProjectEditorOptions,
  selectProjectEditor,
} from '../../src/lib/editors/project-editor'
import { ProjectType } from '../../src/lib/editors/project-types'
import { ExternalEditorError } from '../../src/lib/editors/shared'

const defaults: IProjectEditorOptions = {
  projectTypes: new Set<ProjectType>(),
  availableEditors: ['Visual Studio Code', 'Xcode', 'Android Studio'],
  preferredEditor: 'Visual Studio Code',
}

describe('selectProjectEditor', () => {
  it('uses an explicit repository editor before automatic detection', async () => {
    assert.equal(
      selectProjectEditor({
        ...defaults,
        projectTypes: new Set<ProjectType>(['ios']),
        repositoryEditor: 'Android Studio',
      }),
      'Android Studio'
    )
  })

  it('keeps the preferred editor for React Native with native projects', async () => {
    assert.equal(
      selectProjectEditor({
        ...defaults,
        availableEditors: [...defaults.availableEditors, 'WebStorm'],
        preferredEditor: 'WebStorm',
        projectTypes: new Set<ProjectType>(['react-native', 'ios', 'android']),
      }),
      'WebStorm'
    )
  })

  it('selects Xcode for an iOS-only project', async () => {
    assert.equal(
      selectProjectEditor({
        ...defaults,
        projectTypes: new Set<ProjectType>(['ios']),
      }),
      'Xcode'
    )
  })

  it('selects Android Studio for an Android-only project', async () => {
    assert.equal(
      selectProjectEditor({
        ...defaults,
        projectTypes: new Set<ProjectType>(['android']),
      }),
      'Android Studio'
    )
  })

  it('keeps the preference for mixed or unknown projects', async () => {
    assert.equal(
      selectProjectEditor({
        ...defaults,
        projectTypes: new Set<ProjectType>(['ios', 'android']),
      }),
      'Visual Studio Code'
    )

    assert.equal(selectProjectEditor(defaults), 'Visual Studio Code')
  })

  it('falls back when the recommended editor is not installed', async () => {
    for (const type of ['ios', 'android'] as const) {
      assert.equal(
        selectProjectEditor({
          ...defaults,
          projectTypes: new Set<ProjectType>([type]),
          availableEditors: ['Visual Studio Code'],
        }),
        'Visual Studio Code'
      )
    }
  })

  it('reports an unavailable explicit repository editor', async () => {
    assert.throws(
      () =>
        selectProjectEditor({
          ...defaults,
          repositoryEditor: 'Missing IDE',
        }),
      ExternalEditorError
    )
  })

  it('preserves a null preference for existing default resolution', async () => {
    assert.equal(
      selectProjectEditor({
        ...defaults,
        preferredEditor: null,
      }),
      null
    )
  })

    it('prefers VS Code for .NET over the global editor', () => {
    assert.equal(
      selectProjectEditor({
        ...defaults,
        projectTypes: new Set<ProjectType>(['dotnet']),
        preferredEditor: 'Xcode',
      }),
      'Visual Studio Code'
    )
  })
  
  it('uses the selected editor when VS Code is unavailable', () => {
    assert.equal(
      selectProjectEditor({
        ...defaults,
        projectTypes: new Set<ProjectType>(['dotnet']),
        availableEditors: ['WebStorm'],
        preferredEditor: 'WebStorm',
      }),
      'WebStorm'
    )
  })
  
  it('honors a saved repository editor for .NET', () => {
    assert.equal(
      selectProjectEditor({
        ...defaults,
        projectTypes: new Set<ProjectType>(['dotnet']),
        repositoryEditor: 'Android Studio',
      }),
      'Android Studio'
    )
  })
  
  it('uses the selected editor for a general project, not the first installed editor', () => {
    assert.equal(
      selectProjectEditor({
        ...defaults,
        projectTypes: new Set<ProjectType>(),
        availableEditors: ['Xcode', 'WebStorm'],
        preferredEditor: 'WebStorm',
      }),
      'WebStorm'
    )
  })
})
