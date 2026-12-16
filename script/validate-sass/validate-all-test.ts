import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import fs from 'fs/promises'
import { join } from 'path'
import { createTempDirectory } from '../../app/test/helpers/temp'
import { verifyInjectedSassVariables } from './validate-all'

describe('SASS variable validation', () => {
  const previousNodeEnv = process.env.NODE_ENV
  beforeEach(() => {
    process.env.NODE_ENV = 'production'
  })
  afterEach(() => {
    if (previousNodeEnv === undefined) {
      delete process.env.NODE_ENV
    } else {
      process.env.NODE_ENV = previousNodeEnv
    }
  })

  it('checks every top-level stylesheet in a directory containing glob syntax', async t => {
    const root = await createTempDirectory(t)
    const outRoot = join(root, 'Desktop [build]', 'out')
    await fs.mkdir(join(outRoot, 'nested'), { recursive: true })
    await Promise.all([
      fs.writeFile(join(outRoot, 'renderer.css'), '.app { color: $red; }'),
      fs.writeFile(join(outRoot, 'crash.css'), '.crash { color: $blue; }'),
      fs.writeFile(join(outRoot, 'ignored.txt'), '$notAStylesheet'),
      fs.writeFile(join(outRoot, 'nested', 'ignored.css'), '$notTopLevel'),
    ])
    const log = t.mock.method(console, 'log', () => {})

    await assert.rejects(verifyInjectedSassVariables(outRoot))
    const output = log.mock.calls
      .map(call => call.arguments.join(' '))
      .join('\n')
    assert.ok(output.includes(`In file: ${join(outRoot, 'renderer.css')}`))
    assert.ok(output.includes(`In file: ${join(outRoot, 'crash.css')}`))
    assert.ok(!output.includes('ignored'))

    await Promise.all([
      fs.writeFile(join(outRoot, 'renderer.css'), '.app { color: red; }'),
      fs.writeFile(join(outRoot, 'crash.css'), '.crash { color: blue; }'),
    ])
    await verifyInjectedSassVariables(outRoot)
  })

  it('keeps Windows drive and backslash paths out of the glob pattern', async t => {
    const outRoot = 'C:\\work\\Desktop [build]\\out'
    t.mock.method(console, 'log', () => {})
    const glob = t.mock.method(
      fs,
      'glob',
      async function* (pattern: string, options: { readonly cwd: string }) {
        assert.equal(pattern, '*.css')
        assert.deepEqual(options, { cwd: outRoot })
      }
    )

    await verifyInjectedSassVariables(outRoot)
    assert.equal(glob.mock.callCount(), 1)
  })
})
