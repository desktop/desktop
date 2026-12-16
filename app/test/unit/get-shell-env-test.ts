import { describe, it } from 'node:test'
import assert from 'node:assert'
import { getShellEnv } from '../../src/lib/hooks/get-shell-env'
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
