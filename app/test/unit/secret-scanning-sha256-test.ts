import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { GitError as DugiteError } from 'dugite'

import { ErrorWithMetadata } from '../../src/lib/error-with-metadata'
import { GitError, IGitResult } from '../../src/lib/git/core'
import { PopupType } from '../../src/models/popup'
import type { Dispatcher } from '../../src/ui/dispatcher'
import { secretScanningPushProtectionErrorHandler } from '../../src/ui/dispatcher/error-handlers'

describe('secret scanning push protection', () => {
  for (const length of [40, 64]) {
    it(`preserves ${length}-character commit IDs in blocked push details`, async t => {
      const sha = 'a'.repeat(length)
      const stderr = [
        'remote: —— Test token ———',
        'remote: locations:',
        `remote:   - commit: ${sha}`,
        'remote:     path: example.txt:12',
        'remote: https://github.com/owner/repo/unblock/1 Visit',
      ].join('\n')
      const result: IGitResult = {
        exitCode: 1,
        gitError: DugiteError.PushWithSecretDetected,
        gitErrorDescription: null,
        path: '/repository',
        stdout: '',
        stderr,
      }
      const error = new ErrorWithMetadata(
        new GitError(result, ['push'], ''),
        {}
      )
      const showPopup = t.mock.fn<Dispatcher['showPopup']>(async () => {})
      const incrementMetric = t.mock.fn<Dispatcher['incrementMetric']>(
        async () => {}
      )
      const dispatcher: Pick<Dispatcher, 'showPopup' | 'incrementMetric'> = {
        showPopup,
        incrementMetric,
      }

      assert.strictEqual(
        await secretScanningPushProtectionErrorHandler(
          error,
          dispatcher as Dispatcher
        ),
        null
      )
      const popup = showPopup.mock.calls[0].arguments[0]
      assert.strictEqual(popup.type, PopupType.PushProtectionError)
      assert.ok(popup.type === PopupType.PushProtectionError)
      assert.deepStrictEqual(popup.secrets[0].locations, [
        { commitSha: sha, path: 'example.txt', lineNumber: 12 },
      ])
    })
  }
})
