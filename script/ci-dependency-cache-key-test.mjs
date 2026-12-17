import assert from 'node:assert'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

it('invalidates installed dependencies for policy and prebuild changes, not release bumps', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'desktop-ci-cache-key-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  await mkdir(join(cwd, 'app'))

  const prebuildConfig = join(cwd, 'app', '.prebuild-installrc')
  const rootManifest = { version: '1.0.0', scripts: { postinstall: 'one' } }
  const appManifest = { version: '1.0.0', allowScripts: { koffi: false } }
  const lock = version => ({ version, packages: { '': { version } } })
  const writeJSON = (path, data) =>
    writeFile(join(cwd, path), JSON.stringify(data))
  const writeVersions = async version => {
    await Promise.all([
      writeJSON('package.json', { ...rootManifest, version }),
      writeJSON('package-lock.json', lock(version)),
      writeJSON('app/package.json', { ...appManifest, version }),
      writeJSON('app/package-lock.json', lock(version)),
    ])
  }
  const script = fileURLToPath(
    new URL('./ci-dependency-cache-key.mjs', import.meta.url)
  )
  const keys = async () => {
    const { stdout } = await execFileAsync(process.execPath, [script], { cwd })
    return Object.fromEntries(
      stdout
        .trim()
        .split('\n')
        .map(line => line.split('='))
    )
  }

  await writeVersions('1.0.0')
  await writeFile(prebuildConfig, 'force=true')
  const initial = await keys()
  await writeVersions('1.0.1')
  assert.deepStrictEqual(await keys(), initial)

  const assertInstallCacheMiss = async () => {
    const changed = await keys()
    assert.notStrictEqual(
      changed['dependencies-hash'],
      initial['dependencies-hash']
    )
    assert.strictEqual(changed['lockfiles-hash'], initial['lockfiles-hash'])
  }
  await writeJSON('package.json', {
    ...rootManifest,
    scripts: { postinstall: 'two' },
  })
  await assertInstallCacheMiss()
  await writeVersions('1.0.1')
  await writeJSON('app/package.json', {
    ...appManifest,
    allowScripts: { koffi: true },
  })
  await assertInstallCacheMiss()
  await writeVersions('1.0.1')
  await writeFile(prebuildConfig, 'force=false')
  await assertInstallCacheMiss()
})
