import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert'
import { git } from '../../../src/lib/git/core'
import { setupEmptyRepository } from '../../helpers/repositories'

describe('git() E2E delay hook', () => {
  const globalAny = globalThis as Record<string, unknown>
  const prevE2E = globalAny.__E2E__
  const prevEnv = process.env.DESKTOP_E2E

  beforeEach(() => {
    globalAny.__E2E__ = true
    process.env.DESKTOP_E2E = '1'
    delete globalAny.__desktopE2EGitDelays
  })

  afterEach(() => {
    globalAny.__E2E__ = prevE2E
    if (prevEnv === undefined) {
      delete process.env.DESKTOP_E2E
    } else {
      process.env.DESKTOP_E2E = prevEnv
    }
    delete globalAny.__desktopE2EGitDelays
  })

  it('skips -c option values when matching subcommand and honors skipCalls', async t => {
    const repo = await setupEmptyRepository(t)
    await git(['--version'], repo.path, 'warmup')

    globalAny.__desktopE2EGitDelays = {
      status: { delayMs: 350, skipCalls: 1 },
    }

    const t0 = performance.now()
    await git(
      ['-c', 'core.autocrlf=false', 'status', '--short'],
      repo.path,
      'op'
    )
    const firstMs = performance.now() - t0
    assert.ok(
      firstMs < 250,
      `Expected skipped call to be fast, took ${firstMs}ms`
    )

    const t1 = performance.now()
    await git(
      ['-c', 'core.autocrlf=false', 'status', '--short'],
      repo.path,
      'op'
    )
    const secondMs = performance.now() - t1
    assert.ok(
      secondMs >= 320,
      `Expected delayed call >= 320ms, took ${secondMs}ms`
    )
  })
})
