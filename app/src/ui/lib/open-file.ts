import { shell } from '../../lib/app-shell'
import { Dispatcher } from '../dispatcher'
import { getDefaultFileAction } from './default-file-action'

/**
 * Opens a repository file with its default program, or reveals it when default
 * opening is restricted.
 */
export async function openFile(
  fullPath: string,
  dispatcher: Dispatcher
): Promise<void> {
  if (getDefaultFileAction(fullPath) === 'reveal') {
    await shell.showItemInFolder(fullPath)
    return
  }

  const errorMessage = await shell.openPath(fullPath)

  if (errorMessage !== '') {
    const error = {
      name: 'no-external-program',
      message: `Unable to open file ${fullPath} in an external program. Please check you have a program associated with this file extension`,
    }
    await dispatcher.postError(error)
  }
}
