import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { suggestEditor } from '../../src/lib/editors/project-editor'
import { ProjectType } from '../../src/lib/editors/project-types'

const all = [
  'Visual Studio Code',
  'Xcode',
  'Android Studio',
  'JetBrains Rider',
  'Rider',
]
const types = (...t: ProjectType[]) => new Set<ProjectType>(t)

describe('suggestEditor', () => {
  it('suggests Xcode for iOS', () => {
    assert.equal(suggestEditor(types('ios'), all), 'Xcode')
  })

  it('suggests Android Studio for Android', () => {
    assert.equal(suggestEditor(types('android'), all), 'Android Studio')
  })

  it('ranks Rider before VS Code for .NET on both platforms', () => {
    const vsc = 'Visual Studio Code'
    assert.equal(
      suggestEditor(types('dotnet'), [vsc, 'JetBrains Rider']),
      'JetBrains Rider'
    )
    assert.equal(suggestEditor(types('dotnet'), [vsc, 'Rider']), 'Rider')
    assert.equal(suggestEditor(types('dotnet'), [vsc]), vsc)
  })

  it('returns null when nothing suitable is installed', () => {
    assert.equal(suggestEditor(types('ios'), ['Visual Studio Code']), null)
    assert.equal(suggestEditor(types('dotnet'), []), null)
  })

  it('returns null for React Native, iOS+Android, and unknown projects', () => {
    assert.equal(suggestEditor(types('react-native', 'ios'), all), null)
    assert.equal(suggestEditor(types('ios', 'android'), all), null)
    assert.equal(suggestEditor(types(), all), null)
  })
})
