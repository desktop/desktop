import { spawn } from 'child_process'
import { join, resolve } from 'path'
import { readdir, readFile, stat } from 'fs/promises'
import { parseEnv } from 'util'
import { extractShardArg, selectShardFiles } from './test-shard.mjs'

function reporter(r) {
  return ['--test-reporter', r, '--test-reporter-destination', 'stdout']
}

async function findTestFilesIn(paths) {
  const entries = []
  for (const path of paths) {
    const entry = await stat(path)
    if (entry.isFile()) {
      entries.push({ path, size: entry.size })
      continue
    }

    const found = await readdir(path, { recursive: true }).then(x =>
      x
        .filter(f => /-test\.(ts|tsx|js|jsx|mts|mjs)$/.test(f))
        .map(f => join(path, f))
        .sort()
    )
    for (const file of found) {
      const fileStat = await stat(file)
      entries.push({ path: file, size: fileStat.size })
    }
  }
  return entries
}

const rawArgs = process.argv.slice(2)
const { shard, remaining } = extractShardArg(rawArgs)
const fileArgs = remaining.filter(a => !a.startsWith('--'))
const switchArgs = remaining.filter(a => a.startsWith('--'))

const projectRoot = join(import.meta.dirname, '..')
const entries =
  fileArgs.length > 0
    ? await findTestFilesIn(fileArgs)
    : await findTestFilesIn([join(projectRoot, 'app', 'test', 'unit')])
const files = selectShardFiles(entries, shard)

if (shard !== null && files.length === 0) {
  console.log(`No test files in shard ${shard.index}/${shard.total}.`)
  process.exit(0)
}

// I would _looooove_ to use the `--env-file` option, but it doesn't override
// existing environment variables and we need to override some of them.
const testEnv = parseEnv(await readFile(join(projectRoot, '.test.env'), 'utf8'))
Object.entries(testEnv).forEach(([k, v]) => (process.env[k] = v))

const args = [
  '--disable-warning=ExperimentalWarning',
  '--experimental-test-module-mocks',
  // Allow CJS resolution to find ESM-only packages (e.g. @github/copilot-sdk)
  // whose "exports" only declare an "import" condition with no "require" fallback.
  '--conditions=import',
  ...['--import', 'tsx'],
  ...['--import', './app/test/globals.mts'],
  ...switchArgs,
  '--test',
  ...reporter('spec'),
  ...(process.env.GITHUB_ACTIONS ? reporter('node-test-github-reporter') : []),
  ...files,
]

spawn('node', args, {
  stdio: 'inherit',
  cwd: resolve(import.meta.dirname, '..'),
}).on('exit', process.exit)
