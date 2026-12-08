import assert from 'node:assert'
import { afterEach, describe, it } from 'node:test'
import { enablePullRequestActions } from '../../src/lib/feature-flag'

describe('pull-request actions feature flag', () => {
  const development = __DEV__
  const channel = __RELEASE_CHANNEL__
  const preview = process.env.GITHUB_DESKTOP_PREVIEW_FEATURES

  afterEach(() => {
    Object.assign(globalThis, {
      __DEV__: development,
      __RELEASE_CHANNEL__: channel,
    })
    if (preview === undefined) {
      delete process.env.GITHUB_DESKTOP_PREVIEW_FEATURES
    } else {
      process.env.GITHUB_DESKTOP_PREVIEW_FEATURES = preview
    }
  })

  for (const build of ['development', 'beta', 'production', 'test']) {
    for (const previewFeatures of [undefined, '0', '1']) {
      it(`gates ${build} builds with preview features ${previewFeatures}`, () => {
        Object.assign(globalThis, {
          __DEV__: build === 'development',
          __RELEASE_CHANNEL__: build,
        })
        if (previewFeatures === undefined) {
          delete process.env.GITHUB_DESKTOP_PREVIEW_FEATURES
        } else {
          process.env.GITHUB_DESKTOP_PREVIEW_FEATURES = previewFeatures
        }

        assert.strictEqual(
          enablePullRequestActions(),
          build === 'development' || previewFeatures === '1'
        )
      })
    }
  }
})
