import { describe, it } from 'node:test'
import assert from 'node:assert'
import {
  endpointSatisfies,
  supportsShortLivedTokens,
  updateEndpointVersion,
  VersionConstraint,
} from '../../src/lib/endpoint-capabilities'
import { SemVer, parse } from 'semver'
import { getDotComAPIEndpoint } from '../../src/lib/api'
import { forceUnwrap } from '../../src/lib/fatal-error'

describe('endpoint-capabilities', () => {
  describe('endpointSatisfies', () => {
    it('recognizes github.com', () => {
      assert.equal(testDotCom(true), true)
      assert.equal(testDotCom(false), false)
    })

    it('recognizes GHES', () => {
      assert.equal(testGHES(false), false)
      assert.equal(testGHES(true), true)
    })

    it('recognizes GHAE', () => {
      assert.equal(testGHEDotCom(false), false)
      assert.equal(testGHEDotCom(true), true)
    })

    // If we can't determine the actual version of a GitHub Enterprise Server
    // instance we'll assume it's running the oldest still supported version
    // of GHES. This is defined in the `assumedGHESVersion` constant in
    // endpoint-capabilities.ts and needs to be updated periodically.
    it('assumes GHES versions', () => {
      assert.equal(testGHES('>= 3.1.1'), false)
      assert.equal(testGHES('>= 3.1.0'), true)
    })

    it('parses semver ranges', () => {
      assert.equal(testGHES('>= 1', '1.0.0'), true)
      assert.equal(testGHES('> 1.0.0', '1.0.0'), false)
      assert.equal(testGHES('> 0.9.9', '1.0.0'), true)
    })

    it('deals with common cases (smoketest)', () => {
      assert.equal(
        testEndpoint('https://api.github.com', {
          dotcom: true,
          ghe: false,
          es: '>= 3.0.0',
        }),
        true
      )

      assert.equal(
        testEndpoint(
          'https://ghe.io',
          {
            dotcom: false,
            ghe: false,
            es: '>= 3.1.0',
          },
          '3.1.0'
        ),
        true
      )
    })
  })

  describe('supportsShortLivedTokens', () => {
    it('supports github.com and ghe.com', () => {
      assert.equal(supportsShortLivedTokens(getDotComAPIEndpoint()), true)
      assert.equal(
        supportsShortLivedTokens('https://api.customer.ghe.com'),
        true
      )
    })

    it('supports GHES 3.23.0 and newer, and rejects older or unknown versions', () => {
      assert.equal(
        supportsShortLivedTokens('https://unknown-ghes.example.com/api/v3'),
        false
      )

      const older = 'https://ghes-322.example.com/api/v3'
      updateEndpointVersion(older, '3.22.9')
      assert.equal(supportsShortLivedTokens(older), false)

      const minimum = 'https://ghes-323.example.com/api/v3'
      updateEndpointVersion(minimum, '3.23.0')
      assert.equal(supportsShortLivedTokens(minimum), true)

      const newer = 'https://ghes-324.example.com/api/v3'
      updateEndpointVersion(newer, '3.24.1')
      assert.equal(supportsShortLivedTokens(newer), true)
    })
  })
})

function testDotCom(
  constraint: boolean,
  endpointVersion: string | SemVer | null = null
) {
  return testEndpoint(
    getDotComAPIEndpoint(),
    { dotcom: constraint, ghe: false, es: false },
    endpointVersion
  )
}

function testGHES(
  constraint: boolean | string,
  endpointVersion: string | SemVer | null = null
) {
  return testEndpoint(
    'https://ghe.io',
    { dotcom: false, ghe: false, es: constraint },
    endpointVersion
  )
}

function testGHEDotCom(constraint: boolean) {
  return testEndpoint('https://corp.ghe.com', {
    dotcom: false,
    ghe: constraint,
    es: false,
  })
}

function testEndpoint(
  endpoint: string,
  constraint: VersionConstraint,
  endpointVersion: string | SemVer | null = null
) {
  const version = endpointVersion
    ? forceUnwrap(`Couldn't parse endpoint version`, parse(endpointVersion))
    : null
  return endpointSatisfies(constraint, () => version)(endpoint)
}
