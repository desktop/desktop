#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const MODEL_DIR = resolve(__dirname, '../model')
const DEFAULT_SPEC = join(MODEL_DIR, 'CredentialSessions.tla')
const DEFAULT_CFG = join(MODEL_DIR, 'CredentialSessions.cfg')

const TLA_VERSION = 'v1.7.4'
const TLA_URL = `https://github.com/tlaplus/tlaplus/releases/download/${TLA_VERSION}/tla2tools.jar`
const TLA_SHA256 =
  '936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88'

function sha256File(path) {
  const hash = createHash('sha256')
  hash.update(readFileSync(path))
  return hash.digest('hex')
}

function ensureTlaJar() {
  if (process.env.TLA2TOOLS && existsSync(process.env.TLA2TOOLS)) {
    return process.env.TLA2TOOLS
  }
  const cacheDir = join(homedir(), '.cache', 'tlaplus', TLA_VERSION)
  const jarPath = join(cacheDir, 'tla2tools.jar')
  if (!existsSync(jarPath)) {
    mkdirSync(cacheDir, { recursive: true })
    const tmpPath = `${jarPath}.tmp.${process.pid}`
    execFileSync('curl', ['-fsSL', '-o', tmpPath, TLA_URL], {
      stdio: 'inherit',
    })
    renameSync(tmpPath, jarPath)
  }
  const actual = sha256File(jarPath)
  if (actual !== TLA_SHA256) {
    unlinkSync(jarPath)
    throw new Error(
      `tla2tools.jar SHA-256 mismatch: expected ${TLA_SHA256}, got ${actual}`
    )
  }
  return jarPath
}

function main() {
  const args = process.argv.slice(2)
  let spec = DEFAULT_SPEC
  let cfg = DEFAULT_CFG

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--spec' && args[i + 1]) {
      spec = resolve(args[++i])
    } else if (args[i] === '--config' && args[i + 1]) {
      cfg = resolve(args[++i])
    } else if (args[i] === '--help' || args[i] === '-h') {
      console.log(
        'Usage: node run-tlc.mjs [--spec PATH.tla] [--config PATH.cfg]'
      )
      process.exit(0)
    }
  }

  const jar = ensureTlaJar()
  const java = process.env.JAVA || 'java'
  const metaDir = mkdtempSync(join(tmpdir(), 'tlc-credential-sessions-'))

  try {
    execFileSync(
      java,
      [
        '-XX:+UseParallelGC',
        '-cp',
        jar,
        'tlc2.TLC',
        '-workers',
        'auto',
        '-metadir',
        metaDir,
        '-config',
        cfg,
        spec,
      ],
      { stdio: 'inherit' }
    )
  } catch (err) {
    process.exitCode = typeof err.status === 'number' ? err.status : 1
  } finally {
    rmSync(metaDir, { recursive: true, force: true })
  }
}

main()
