import { join } from 'path'
import { getShell } from './get-shell'
import { spawn } from 'child_process'
import { SupportedHooksEnvShell } from './config'

export type ShellEnvResult =
  | {
      kind: 'success'
      env: Record<string, string | undefined>
    }
  | {
      kind: 'failure'
      shellKind?: SupportedHooksEnvShell
    }

const defaultWindowsPathExt =
  '.COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC'

const windowsUserProfileEnvVars = [
  'HOME',
  'HOMEDRIVE',
  'HOMEPATH',
  'USERPROFILE',
  'LOCALAPPDATA',
  'APPDATA',
  'TEMP',
  'TMP',
]

const findEnvValue = (env: NodeJS.ProcessEnv, name: string) =>
  Object.entries(env).find(([key]) => key.toUpperCase() === name)?.[1]

export const getWindowsShellSpawnEnv = (
  env: NodeJS.ProcessEnv
): NodeJS.ProcessEnv => {
  // Node/libuv omits PATHEXT when spawning with an empty env object on Windows,
  // which causes PowerShell to initialize PATHEXT to just ".CPL" and break
  // extensionless lookup for tools like git, git-lfs, or .cmd shims in hooks.
  const spawnEnv: NodeJS.ProcessEnv = {
    PATHEXT: findEnvValue(env, 'PATHEXT') || defaultWindowsPathExt,
  }

  // Git Bash uses these variables to reconstruct the user's profile folders.
  // Forward only these standard Windows variables rather than Desktop's whole
  // environment so the login shell remains the source of truth.
  for (const name of windowsUserProfileEnvVars) {
    const value = findEnvValue(env, name)

    if (value !== undefined) {
      spawnEnv[name] = value
    }
  }

  return spawnEnv
}

function getShellSpawnEnv(): NodeJS.ProcessEnv {
  return __WIN32__ ? getWindowsShellSpawnEnv(process.env) : {}
}

export const getShellEnv = async (
  cwd?: string,
  shellKind?: SupportedHooksEnvShell,
  printenvzPath?: string
): Promise<ShellEnvResult> => {
  const ext = __WIN32__ ? '.exe' : ''
  printenvzPath ??= join(__dirname, `printenvz${ext}`)

  const shellInfo = await getShell(shellKind)

  if (!shellInfo) {
    return { kind: 'failure', shellKind }
  }

  const { shell, args, quoteCommand, windowsVerbatimArguments, argv0 } =
    shellInfo

  return await new Promise((resolve, reject) => {
    const child = spawn(shell, [...args, quoteCommand(printenvzPath)], {
      env: getShellSpawnEnv(),
      windowsVerbatimArguments,
      argv0,
      stdio: 'pipe',
      cwd,
    })

    const chunks: Buffer[] = []

    child.stdout
      .on('data', chunk => chunks.push(chunk))
      .on('end', () => {
        const stdout = Buffer.concat(chunks).toString('utf8')
        // It's possible that the user writes to stdout in their shell init
        // script which would get picked up here so we've added a marker to the
        // output of printenvz so we can be sure we're only parsing its output
        const startRe = /--printenvz--begin\r?\n/
        const endRe = /\r?\n--printenvz--end\r?\n/g

        const startMatch = stdout.match(startRe)

        if (!startMatch || startMatch.index === undefined) {
          return reject(
            new Error('could not find start marker in shell output')
          )
        }

        const lastEndMatch = [...stdout.matchAll(endRe)].at(-1)

        if (!lastEndMatch) {
          return reject(new Error('could not find end marker in shell output'))
        }

        const matches = stdout
          .substring(
            startMatch.index + startMatch[0].length,
            lastEndMatch.index
          )
          .matchAll(/([^=]+)=([^\0]*)\0/g)

        resolve({
          kind: 'success',
          env: Object.fromEntries(Array.from(matches, m => [m[1], m[2]])),
        })
      })

    child.on('error', err => reject(err))

    child.on('close', (code, signal) => {
      if (code !== 0) {
        return reject(
          new Error(`child exited with code ${code} and signal ${signal}`)
        )
      }
    })
  })
}
