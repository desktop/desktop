import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { extractSecretScanningResults } from '../../src/ui/secret-scanning/extract-secret-scanning-results'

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
