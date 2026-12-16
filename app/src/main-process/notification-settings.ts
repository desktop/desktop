import { getNotificationSettingsUrl } from 'desktop-notifications'
import { shell } from 'electron'

/** Opens the operating system's notification settings without accepting a URL. */
export async function openNotificationSettings(): Promise<boolean> {
  const url = getNotificationSettingsUrl()
  if (url === null) {
    log.warn('Notification settings are not supported on this system')
    return false
  }

  try {
    // eslint-disable-next-line no-restricted-properties
    await shell.openExternal(url)
    return true
  } catch (error) {
    log.error('Failed to open notification settings', error)
    return false
  }
}
