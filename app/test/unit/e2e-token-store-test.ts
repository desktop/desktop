import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert'
import { TokenStore } from '../../src/lib/stores/token-store'

describe('TokenStore (E2E mode)', () => {
  const globalAny = globalThis as Record<string, unknown>
  const prevE2E = globalAny.__E2E__
  const prevEnv = process.env.DESKTOP_E2E

  beforeEach(() => {
    globalAny.__E2E__ = true
    process.env.DESKTOP_E2E = '1'
    localStorage.clear()
  })

  afterEach(() => {
    globalAny.__E2E__ = prevE2E
    if (prevEnv === undefined) {
      delete process.env.DESKTOP_E2E
    } else {
      process.env.DESKTOP_E2E = prevEnv
    }
    localStorage.clear()
  })

  it('stores, reads, persists to localStorage, and deletes tokens without keytar', async () => {
    const key = 'GitHub - https://api.github.com'
    const login = 'e2e-user'

    assert.equal(await TokenStore.getItem(key, login), null)

    await TokenStore.setItem(key, login, 'e2e-secret-token')
    assert.equal(await TokenStore.getItem(key, login), 'e2e-secret-token')

    const persisted = JSON.parse(
      localStorage.getItem('desktop-e2e-token-store') ?? '{}'
    ) as Record<string, string>
    assert.equal(persisted[`${key}\0${login}`], 'e2e-secret-token')

    const deleted = await TokenStore.deleteItem(key, login)
    assert.equal(deleted, true)
    assert.equal(await TokenStore.getItem(key, login), null)
    assert.equal(await TokenStore.deleteItem(key, login), false)

    const afterDelete = JSON.parse(
      localStorage.getItem('desktop-e2e-token-store') ?? '{}'
    ) as Record<string, string>
    assert.equal(afterDelete[`${key}\0${login}`], undefined)
  })
})
