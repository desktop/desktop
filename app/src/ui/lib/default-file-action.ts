import { extname } from 'path'

const RestrictedWindowsFileExtensions = ['.cmd', '.exe', '.bat', '.sh', '.lnk']

/**
 * Chooses the default action for a repository file.
 *
 * Reveal known executable file types on Windows and Terminal profiles on
 * macOS instead of asking the shell to open them. Other file associations are
 * still controlled by the OS.
 */
export function getDefaultFileAction(path: string): 'open' | 'reveal' {
  return (__WIN32__ &&
    RestrictedWindowsFileExtensions.includes(extname(path).toLowerCase())) ||
    (__DARWIN__ && path.toLowerCase().endsWith('.terminal'))
    ? 'reveal'
    : 'open'
}
