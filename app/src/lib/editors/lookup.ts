import { ExternalEditorError } from './shared'
import { IFoundEditor } from './found-editor'
import { getAvailableEditors as getAvailableEditorsDarwin } from './darwin'
import { getAvailableEditors as getAvailableEditorsWindows } from './win32'
import { getAvailableEditors as getAvailableEditorsLinux } from './linux'

let editorCache: ReadonlyArray<IFoundEditor<string>> | null = null

/**
 * Resolve a list of installed editors on the user's machine, using the known
 * install identifiers that each OS supports.
 */
export async function getAvailableEditors(): Promise<
  ReadonlyArray<IFoundEditor<string>>
> {
  if (__E2E__ && process.env.DESKTOP_E2E === '1') {
    const e2eOverride = (globalThis as { __desktopE2ENoEditors?: boolean })
      .__desktopE2ENoEditors
    const noEditors =
      e2eOverride !== undefined
        ? e2eOverride
        : process.env.DESKTOP_E2E_NO_EDITORS === '1'
    if (noEditors) {
      return []
    }
  }

  if (editorCache && editorCache.length > 0) {
    return editorCache
  }

  let found: ReadonlyArray<IFoundEditor<string>> = []
  if (__DARWIN__) {
    found = await getAvailableEditorsDarwin()
  } else if (__WIN32__) {
    found = await getAvailableEditorsWindows()
  } else if (__LINUX__) {
    found = await getAvailableEditorsLinux()
  } else {
    log.warn(
      `Platform not currently supported for resolving editors: ${process.platform}`
    )
    return []
  }

  if (found.length === 0 && __E2E__ && process.env.DESKTOP_E2E === '1') {
    found = [
      {
        editor: 'Visual Studio Code',
        path: __WIN32__
          ? process.env.ComSpec || 'C:\\Windows\\System32\\cmd.exe'
          : '/usr/bin/true',
      },
    ]
  }

  editorCache = found
  return editorCache
}

/**
 * Find an editor installed on the machine using the friendly name, or the
 * first valid editor if `null` is provided.
 *
 * Will throw an error if no editors are found, or if the editor name cannot
 * be found (i.e. it has been removed).
 */
export async function findEditorOrDefault(
  name: string | null
): Promise<IFoundEditor<string> | null> {
  const editors = await getAvailableEditors()
  if (editors.length === 0) {
    return null
  }

  if (name) {
    const match = editors.find(p => p.editor === name) || null
    if (!match) {
      const menuItemName = __DARWIN__ ? 'Settings' : 'Options'
      const message = `The editor '${name}' could not be found. Please open ${menuItemName} and choose an available editor.`

      throw new ExternalEditorError(message, { openPreferences: true })
    }

    return match
  }

  return editors[0]
}
