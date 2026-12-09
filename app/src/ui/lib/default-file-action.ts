import { extname } from 'path'

const RestrictedFileExtensions = ['.cmd', '.exe', '.bat', '.sh', '.lnk']

/**
 * Chooses the default action for a repository file.
 *
 * On Windows, reveal known executable file types instead of asking the shell
 * to open them. Other file associations are still controlled by the OS.
 */
export function getDefaultFileAction(path: string): 'open' | 'reveal' {
  return __WIN32__ &&
    RestrictedFileExtensions.includes(extname(path).toLowerCase())
    ? 'reveal'
    : 'open'
}
