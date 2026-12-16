import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'
import * as React from 'react'
import { ipcRenderer } from 'electron'
import { MockIPC } from '../../helpers/mock-ipc'
import { fireEvent, render, screen, waitFor } from '../../helpers/ui/render'

mock.module('desktop-notifications', {
  namedExports: {
    getNotificationSettingsUrl: () => 'ms-settings:notifications',
    supportsNotifications: () => true,
    supportsNotificationsPermissionRequest: () => false,
  },
})

describe('notification settings action', async () => {
  const { Notifications } = await import(
    '../../../src/ui/preferences/notifications'
  )

  for (const permission of ['granted', 'denied'] as const) {
    it(`opens native settings instead of a browser when permission is ${permission}`, async t => {
      const ipc = new MockIPC()
      ipc.onInvoke('get-notifications-permission', async () => permission)
      ipc.onInvoke('open-notification-settings', async () => true)
      t.mock.method(ipcRenderer, 'invoke', ipc.invoke.bind(ipc))

      render(
        <Notifications
          notificationsEnabled={true}
          onNotificationsEnabledChanged={() => {}}
        />
      )

      await waitFor(() => {
        if (permission === 'denied') {
          assert.ok(screen.getByText(/no permission to display notifications/))
        } else {
          assert.ok(screen.getByText(/properly configured/))
        }
      })
      const settings = screen.getByRole('button', {
        name: 'Notifications Settings',
      })
      fireEvent.click(settings)

      assert.deepEqual(
        ipc.invokes.map(call => ({ channel: call.channel, args: call.args })),
        [
          { channel: 'get-notifications-permission', args: [] },
          { channel: 'open-notification-settings', args: [] },
        ]
      )
    })
  }
})
