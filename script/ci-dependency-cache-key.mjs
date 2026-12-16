import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

function hash(contents) {
  return createHash('sha256').update(contents).digest('hex')
}

function hashManifest(path) {
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  // Release bumps should not invalidate caches unless install inputs change.
  delete manifest.version
  if (path.endsWith('package-lock.json') && manifest.packages?.['']) {
    delete manifest.packages[''].version
  }
  return hash(JSON.stringify(manifest))
}

const lockfilesHash = hash(
  hashManifest('package-lock.json') + hashManifest('app/package-lock.json')
)
const dependenciesHash = hash(
  lockfilesHash +
    hashManifest('package.json') +
    hashManifest('app/package.json') +
    hash(readFileSync('app/.prebuild-installrc'))
)

console.log(`lockfiles-hash=${lockfilesHash}`)
console.log(`dependencies-hash=${dependenciesHash}`)
