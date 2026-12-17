import { describe, it } from 'node:test'
import assert from 'node:assert'
import {
  getShellEnv,
  getWindowsShellSpawnEnv,
} from '../../src/lib/hooks/get-shell-env'
import { SupportedHooksEnvShell } from '../../src/lib/hooks/config'
import { getPrintenvzPath } from 'printenvz'

describe('getShellEnv', () => {
  const shellKinds: ReadonlyArray<SupportedHooksEnvShell | undefined> =
    __WIN32__ ? ['git-bash', 'pwsh', 'powershell', 'cmd'] : [undefined]

  for (const shellKind of shellKinds) {
    const label = shellKind ?? 'default shell'
    it(`returns an env containing PATH (${label})`, async () => {
      const result = await getShellEnv(undefined, shellKind, getPrintenvzPath())

      assert.equal(result.kind, 'success')

      if (result.kind !== 'success') {
        return
      }

      const pathKey = Object.keys(result.env).find(
        k => k.toLowerCase() === 'path'
      )

      assert.notEqual(
        pathKey,
        undefined,
        `Expected env to contain a PATH key but got keys: ${Object.keys(
          result.env
        ).join(', ')}`
      )

      if (__WIN32__) {
        const pathExtEntry = Object.entries(result.env).find(
          ([k]) => k.toUpperCase() === 'PATHEXT'
        )

        assert.notEqual(
          pathExtEntry,
          undefined,
          `Expected Windows env (${label}) to contain PATHEXT`
        )

        const extensions = (pathExtEntry?.[1] ?? '')
          .toUpperCase()
          .split(';')
          .filter(Boolean)

        assert.ok(
          extensions.includes('.EXE') && extensions.includes('.CMD'),
          `Expected PATHEXT (${label}) to include .EXE and .CMD, got: ${pathExtEntry?.[1]}`
        )

        const userProfileVars = [
          'HOMEDRIVE',
          'HOMEPATH',
          'USERPROFILE',
          'LOCALAPPDATA',
          'APPDATA',
          'TEMP',
          'TMP',
        ]

        for (const name of userProfileVars) {
          const entry = Object.entries(result.env).find(
            ([key]) => key.toUpperCase() === name
          )

          assert.notEqual(
            entry,
            undefined,
            `Expected Windows env (${label}) to contain ${name}`
          )
        }

        if (shellKind === 'git-bash') {
          const homeEntry = Object.entries(result.env).find(
            ([key]) => key.toUpperCase() === 'HOME'
          )

          assert.notEqual(
            homeEntry,
            undefined,
            'Expected Git Bash env to contain HOME'
          )
        }
      }
    })
  }

  if (__WIN32__) {
    it('falls back to default Windows PATHEXT when parent PATHEXT is missing (powershell)', async () => {
      const originalPathExtKey = Object.keys(process.env).find(
        k => k.toUpperCase() === 'PATHEXT'
      )
      const originalPathExt = originalPathExtKey
        ? process.env[originalPathExtKey]
        : undefined

      if (originalPathExtKey) {
        delete process.env[originalPathExtKey]
      }

      try {
        const result = await getShellEnv(
          undefined,
          'powershell',
          getPrintenvzPath()
        )

        assert.equal(result.kind, 'success')
        if (result.kind !== 'success') {
          return
        }

        const pathExtEntry = Object.entries(result.env).find(
          ([k]) => k.toUpperCase() === 'PATHEXT'
        )
        const extensions = (pathExtEntry?.[1] ?? '')
          .toUpperCase()
          .split(';')
          .filter(Boolean)

        assert.ok(
          extensions.includes('.EXE') && extensions.includes('.CMD'),
          `Expected fallback PATHEXT to include .EXE and .CMD, got: ${pathExtEntry?.[1]}`
        )
      } finally {
        if (originalPathExtKey && originalPathExt !== undefined) {
          process.env[originalPathExtKey] = originalPathExt
        }
      }
    })
  }
})

describe('getWindowsShellSpawnEnv', () => {
  it('seeds standard Windows user profile variables without copying unrelated variables', () => {
    const env = {
      HOME: 'C:\\Users\\desktop-user',
      HOMEDRIVE: 'C:',
      HOMEPATH: '\\Users\\desktop-user',
      USERPROFILE: 'C:\\Users\\desktop-user',
      LOCALAPPDATA: 'C:\\Users\\desktop-user\\AppData\\Local',
      APPDATA: 'C:\\Users\\desktop-user\\AppData\\Roaming',
      TEMP: 'C:\\Users\\desktop-user\\AppData\\Local\\Temp',
      TMP: 'C:\\Users\\desktop-user\\AppData\\Local\\Temp',
      PATHEXT: '.COM;.EXE;.CMD',
      GITHUB_DESKTOP_UNRELATED: 'do-not-copy',
    }

    const spawnEnv = getWindowsShellSpawnEnv(env)

    for (const key of [
      'HOME',
      'HOMEDRIVE',
      'HOMEPATH',
      'USERPROFILE',
      'LOCALAPPDATA',
      'APPDATA',
      'TEMP',
      'TMP',
      'PATHEXT',
    ]) {
      assert.strictEqual(spawnEnv[key], env[key as keyof typeof env])
    }

    assert.strictEqual(spawnEnv.GITHUB_DESKTOP_UNRELATED, undefined)
  })

  it('finds parent environment variables case-insensitively', () => {
    const spawnEnv = getWindowsShellSpawnEnv({
      userprofile: 'C:\\Users\\desktop-user',
      localappdata: 'C:\\Users\\desktop-user\\AppData\\Local',
      pathext: '.EXE;.CMD',
    })

    assert.strictEqual(spawnEnv.USERPROFILE, 'C:\\Users\\desktop-user')
    assert.strictEqual(
      spawnEnv.LOCALAPPDATA,
      'C:\\Users\\desktop-user\\AppData\\Local'
    )
    assert.strictEqual(spawnEnv.PATHEXT, '.EXE;.CMD')
  })

  it('uses the default PATHEXT when the parent does not provide one', () => {
    const spawnEnv = getWindowsShellSpawnEnv({})

    assert.ok(
      spawnEnv.PATHEXT?.includes('.EXE') && spawnEnv.PATHEXT.includes('.CMD'),
      `Expected fallback PATHEXT to include .EXE and .CMD, got: ${spawnEnv.PATHEXT}`
    )
  })
})
