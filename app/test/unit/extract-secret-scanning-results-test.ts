import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { extractSecretScanningResults } from '../../src/ui/secret-scanning/extract-secret-scanning-results'
import { GitError as DugiteError } from 'dugite'
import { ErrorWithMetadata } from '../../src/lib/error-with-metadata'
import { GitError } from '../../src/lib/git/core'
import { Dispatcher } from '../../src/ui/dispatcher'
import { secretScanningPushProtectionErrorHandler } from '../../src/ui/dispatcher/error-handlers'
import { PopupType } from '../../src/models/popup'

const commitSha = 'a'.repeat(40)

function remoteMessage(bypassURL: string, requiresApproval = true) {
  return `—— Example secret ———————————————————
 locations:
   - commit: ${commitSha}
     path: config.txt:12

 To ${requiresApproval ? 'request an exemption' : 'allow the secret'}, visit:
 ${bypassURL} 
`
}

describe('extracting Push Protection results', () => {
  it('preserves HTTPS bypass destinations, locations, and approval requirements', () => {
    for (const requiresApproval of [true, false]) {
      const bypassURL =
        'https://github.example.test/owner/repo/security/secret-scanning/unblock/1'
      assert.deepEqual(
        extractSecretScanningResults(
          remoteMessage(bypassURL, requiresApproval)
        ),
        [
          {
            id: '1',
            description: 'Example secret',
            bypassURL,
            locations: [{ commitSha, path: 'config.txt', lineNumber: 12 }],
            requiresApproval,
          },
        ]
      )
    }
  })

  it('does not accept custom schemes, credentials, or malformed bypass URLs', () => {
    for (const bypassURL of [
      'https-test://example.test/unblock/1',
      'https://',
      'https://user:password@example.test/unblock/1',
      'https://example.test/\tunblock/1',
    ]) {
      assert.deepEqual(
        extractSecretScanningResults(remoteMessage(bypassURL)),
        [],
        bypassURL
      )
    }
  })

  it('does not consume another secret to find a valid bypass URL', () => {
    const invalid = remoteMessage('file:///tmp/document.txt')
    const valid = remoteMessage('https://example.test/unblock/2')
    assert.deepEqual(extractSecretScanningResults(invalid + valid), [])
  })

  it('ignores a standalone help URL before locations', () => {
    const bypassURL = 'https://example.test/unblock/1'
    const message = remoteMessage(bypassURL).replace(
      ' locations:',
      ' https://example.test/docs\n locations:'
    )
    const results = extractSecretScanningResults(message)
    assert.equal(results.length, 1)
    assert.equal(results[0].bypassURL, bypassURL)
    assert.equal(results[0].id, '1')
  })

  it('does not treat heading-like text inside paths as a secret boundary', () => {
    for (const newline of ['\n', '\r\n']) {
      const message = (
        remoteMessage('https://example.test/unblock/1') +
        remoteMessage('https://example.test/unblock/2')
      )
        .replaceAll('config.txt', 'docs/—— draft.txt')
        .replaceAll('\n', newline)
      const results = extractSecretScanningResults(message)
      assert.equal(results.length, 2)
      assert.deepEqual(
        results.map(secret => secret.locations[0].path),
        ['docs/—— draft.txt', 'docs/—— draft.txt']
      )
    }
  })

  it('rejects all results when a secret block has no locations section', () => {
    const valid = remoteMessage('https://example.test/unblock/1')
    const incomplete = remoteMessage('https://example.test/unblock/2').replace(
      ' locations:',
      ''
    )

    for (const message of [valid + incomplete, incomplete + valid]) {
      assert.deepEqual(extractSecretScanningResults(message), [])
    }
  })

  describe('Push Protection error handling', () => {
    for (const valid of [true, false]) {
      it(`counts a blocked push when parsing ${
        valid ? 'succeeds' : 'fails'
      }`, async t => {
        const stderr = remoteMessage(
          valid ? 'https://example.test/unblock/1' : 'https://'
        )
          .split('\n')
          .map(line => `remote: ${line}`)
          .join('\n')
        const error = new ErrorWithMetadata(
          new GitError(
            {
              stdout: '',
              stderr,
              path: '/synthetic',
              exitCode: 1,
              gitError: DugiteError.PushWithSecretDetected,
              gitErrorDescription: null,
            },
            ['push'],
            stderr
          ),
          {}
        )
        const incrementMetric = t.mock.fn<Dispatcher['incrementMetric']>()
        const showPopup = t.mock.fn<Dispatcher['showPopup']>(async () => {})
        const result = await secretScanningPushProtectionErrorHandler(error, {
          incrementMetric,
          showPopup,
        })
        assert.deepEqual(
          incrementMetric.mock.calls.map(call => call.arguments),
          valid
            ? [
                ['pushBlockedBySecretScanningCount'],
                ['secretsDetectedOnPushCount', 1],
              ]
            : [['pushBlockedBySecretScanningCount']]
        )
        assert.equal(result, valid ? null : error)
        assert.equal(showPopup.mock.callCount(), valid ? 1 : 0)
        if (valid) {
          assert.equal(
            showPopup.mock.calls[0].arguments[0].type,
            PopupType.PushProtectionError
          )
        }
      })
    }
  })

  it('keeps multiple secrets and their locations separate', () => {
    const secrets = extractSecretScanningResults(
      remoteMessage('https://example.test/unblock/1') +
        remoteMessage('https://example.test/unblock/2', false)
    )
    assert.deepEqual(
      secrets.map(secret => ({
        id: secret.id,
        requiresApproval: secret.requiresApproval,
        locations: secret.locations,
      })),
      [
        {
          id: '1',
          requiresApproval: true,
          locations: [{ commitSha, path: 'config.txt', lineNumber: 12 }],
        },
        {
          id: '2',
          requiresApproval: false,
          locations: [{ commitSha, path: 'config.txt', lineNumber: 12 }],
        },
      ]
    )
  })

  it('accepts case-insensitive HTTPS but not HTTP bypass destinations', () => {
    assert.equal(
      extractSecretScanningResults(
        remoteMessage('HTTPS://example.test/unblock/1')
      ).length,
      1
    )
    assert.deepEqual(
      extractSecretScanningResults(
        remoteMessage('http://example.test/unblock/1')
      ),
      []
    )
  })
})
