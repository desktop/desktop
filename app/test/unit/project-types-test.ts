import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  detectProjectTypes,
  IProjectIndicators,
  ProjectType,
} from '../../src/lib/editors/project-types'

const emptyIndicators: IProjectIndicators = {
  paths: [],
  packageManifests: [],
  gradleFiles: [],
}

function assertProjectTypes(
  indicators: IProjectIndicators,
  expected: ReadonlyArray<ProjectType>
): void {
  assert.deepEqual(
    [...detectProjectTypes(indicators)].sort(),
    [...expected].sort()
  )
}

describe('detectProjectTypes', () => {
  it('detects React Native dependencies in all supported manifest sections', () => {
    for (const section of [
      'dependencies',
      'devDependencies',
      'peerDependencies',
    ]) {
      assertProjectTypes(
        {
          ...emptyIndicators,
          packageManifests: [{ [section]: { 'react-native': '*' } }],
        },
        ['react-native']
      )
    }
  })

  it('detects Expo projects as React Native', () => {
    assertProjectTypes(
      {
        ...emptyIndicators,
        packageManifests: [{ dependencies: { expo: '*' } }],
      },
      ['react-native']
    )
  })

  it('detects Xcode projects and workspaces', () => {
    assertProjectTypes(
      {
        ...emptyIndicators,
        paths: ['ios/MyApp.xcodeproj/project.pbxproj'],
      },
      ['ios']
    )

    assertProjectTypes(
      {
        ...emptyIndicators,
        paths: ['ios/MyApp.xcworkspace/contents.xcworkspacedata'],
      },
      ['ios']
    )
  })

  it('detects Android from a Gradle Android plugin', () => {
    assertProjectTypes(
      {
        ...emptyIndicators,
        gradleFiles: [
          {
            path: 'android/app/build.gradle',
            contents: "plugins { id 'com.android.application' }",
          },
        ],
      },
      ['android']
    )
  })

  it('detects Android from a manifest paired with its module Gradle file', () => {
    assertProjectTypes(
      {
        ...emptyIndicators,
        paths: ['android/app/src/main/AndroidManifest.xml'],
        gradleFiles: [{ path: 'android/app/build.gradle.kts', contents: '' }],
      },
      ['android']
    )
  })

  it('detects Android when paths use Windows separators', () => {
    assertProjectTypes(
      {
        ...emptyIndicators,
        paths: ['android\\app\\src\\main\\AndroidManifest.xml'],
        gradleFiles: [{ path: 'android\\app\\build.gradle', contents: '' }],
      },
      ['android']
    )
  })

  it('can report React Native and native project types together', () => {
    assertProjectTypes(
      {
        paths: [
          'ios/MyApp.xcodeproj/project.pbxproj',
          'android/app/src/main/AndroidManifest.xml',
        ],
        packageManifests: [{ dependencies: { 'react-native': '*' } }],
        gradleFiles: [{ path: 'android/app/build.gradle', contents: '' }],
      },
      ['react-native', 'ios', 'android']
    )
  })

  it('returns no types when there are no project indicators', () => {
    assertProjectTypes(emptyIndicators, [])
  })

  it('detects C#, F#, and Visual Basic projects', () => {
    for (const path of [
      'src/App/App.csproj',
      'src/Library/Library.fsproj',
      'src\\Legacy\\Legacy.vbproj',
    ]) {
      assertProjectTypes({ ...emptyIndicators, paths: [path] }, ['dotnet'])
    }
  })

  it('does not treat ordinary source files as .NET projects', () => {
    assertProjectTypes(
      {
        ...emptyIndicators,
        paths: ['App.cs', 'main.ts', 'App.csproj.bak'],
      },
      []
    )
  })

  it('detects .NET from a solution file', () => {
    assertProjectTypes({ ...emptyIndicators, paths: ['App.sln'] }, ['dotnet'])
  })
})
