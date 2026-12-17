import assert from 'node:assert'
import { execFile } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { promisify } from 'node:util'
import { extractShardArg, parseShard, selectShardFiles } from './test-shard.mjs'

const execFileAsync = promisify(execFile)

describe('test-shard', () => {
  it('parses valid shards and rejects invalid ones', () => {
    assert.deepStrictEqual(parseShard('1/6'), { index: 1, total: 6 })
    assert.deepStrictEqual(parseShard('6/6'), { index: 6, total: 6 })
    assert.throws(() => parseShard('0/6'))
    assert.throws(() => parseShard('7/6'))
    assert.throws(() => parseShard('1/0'))
    assert.throws(() => parseShard('abc'))
  })

  it('extracts both --test-shard=K/N and --test-shard K/N forms', () => {
    assert.deepStrictEqual(
      extractShardArg(['--test-shard=2/4', '--test-concurrency=4', 'a.ts']),
      {
        shard: { index: 2, total: 4 },
        remaining: ['--test-concurrency=4', 'a.ts'],
      }
    )
    assert.deepStrictEqual(extractShardArg(['--test-shard', '3/4', 'b.ts']), {
      shard: { index: 3, total: 4 },
      remaining: ['b.ts'],
    })
    assert.deepStrictEqual(extractShardArg(['a.ts']), {
      shard: null,
      remaining: ['a.ts'],
    })
  })

  it('partitions every file into exactly one balanced shard largest-first', () => {
    const entries = [
      { path: 'a.ts', size: 100 },
      { path: 'b.ts', size: 500 },
      { path: 'c.ts', size: 400 },
      { path: 'd.ts', size: 300 },
      { path: 'e.ts', size: 200 },
      { path: 'f.ts', size: 100 },
    ]

    const shard1 = selectShardFiles(entries, { index: 1, total: 2 })
    const shard2 = selectShardFiles(entries, { index: 2, total: 2 })

    assert.deepStrictEqual(shard1, ['b.ts', 'e.ts', 'a.ts'])
    assert.deepStrictEqual(shard2, ['c.ts', 'd.ts', 'f.ts'])

    const combined = [...shard1, ...shard2].sort()
    assert.deepStrictEqual(combined, entries.map(e => e.path).sort())
  })

  it('does not discover other tests when the selected shard is empty', async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'desktop-test-shard-'))
    t.after(() => rm(cwd, { recursive: true, force: true }))
    await mkdir(join(cwd, 'app', 'test', 'unit'), { recursive: true })
    await mkdir(join(cwd, 'node_modules', 'tsx'), { recursive: true })
    await mkdir(join(cwd, 'script'))
    await Promise.all([
      copyFile(
        new URL('./test.mjs', import.meta.url),
        join(cwd, 'script', 'test.mjs')
      ),
      copyFile(
        new URL('./test-shard.mjs', import.meta.url),
        join(cwd, 'script', 'test-shard.mjs')
      ),
      writeFile(join(cwd, 'selected.mjs'), ''),
      writeFile(join(cwd, 'app', 'test', 'globals.mts'), ''),
      writeFile(join(cwd, 'node_modules', 'tsx', 'index.js'), ''),
      writeFile(
        join(cwd, 'unrelated.test.mjs'),
        'throw Error("auto-discovered")'
      ),
      writeFile(join(cwd, '.test.env'), ''),
    ])
    const env = { ...process.env }
    delete env.GITHUB_ACTIONS
    delete env.NODE_TEST_CONTEXT
    await execFileAsync(
      process.execPath,
      ['script/test.mjs', 'selected.mjs', '--test-shard=2/2'],
      { cwd, env }
    )
  })
})
