import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'
import { shell } from 'electron'

let settingsURL: string | null = null
mock.module('desktop-notifications', {
  namedExports: {
    getNotificationSettingsUrl: () => settingsURL,
  },
})

describe('opening notification settings', async () => {
  const { openNotificationSettings } = await import(
    '../../../src/main-process/notification-settings'
  )

  for (const url of [
    'x-apple.systempreferences:com.apple.preference.notifications',
    'ms-settings:notifications',
  ]) {
    it(`opens the platform-selected destination ${url}`, async t => {
      settingsURL = url
      const open = t.mock.method(shell, 'openExternal', async () => {})

      assert.equal(await openNotificationSettings(), true)
      assert.deepEqual(open.mock.calls[0].arguments, [url])
      assert.equal(open.mock.callCount(), 1)
    })
  }

  it('does not dispatch on unsupported platforms', async t => {
    settingsURL = null
    const open = t.mock.method(shell, 'openExternal', async () => {})
    const warning = t.mock.method(log, 'warn', () => {})

    assert.equal(await openNotificationSettings(), false)
    assert.equal(open.mock.callCount(), 0)
    assert.equal(warning.mock.callCount(), 1)
  })

  it('logs native dispatch failures', async t => {
    settingsURL = 'ms-settings:notifications'
    t.mock.method(shell, 'openExternal', async () => {
      throw new Error('Settings unavailable')
    })
    const logged = t.mock.method(log, 'error', () => {})

    assert.equal(await openNotificationSettings(), false)
    assert.equal(logged.mock.callCount(), 1)
  })
})
