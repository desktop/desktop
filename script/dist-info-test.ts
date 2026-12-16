import assert from 'node:assert/strict'
import { it } from 'node:test'
import { getDistArchitecture } from './dist-info'

it('uses one architecture for the bundler, helpers, packager, and maker', t => {
  const previousTarget = process.env.TARGET_ARCH
  const previousNpm = process.env.npm_config_arch
  t.after(() => {
    if (previousTarget === undefined) {
      delete process.env.TARGET_ARCH
    } else {
      process.env.TARGET_ARCH = previousTarget
    }
    if (previousNpm === undefined) {
      delete process.env.npm_config_arch
    } else {
      process.env.npm_config_arch = previousNpm
    }
  })
  process.env.TARGET_ARCH = 'arm64'
  process.env.npm_config_arch = 'x64'
  assert.equal(getDistArchitecture(), 'arm64')
  delete process.env.TARGET_ARCH
  assert.equal(getDistArchitecture(), 'x64')
  process.env.TARGET_ARCH = 'ia32'
  assert.throws(getDistArchitecture, /architecture 'ia32' is not supported/)
})
