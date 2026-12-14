import { describe, it } from 'node:test'
import assert from 'node:assert'
import { GitError } from 'dugite'
import {
  git,
  parseConfigLockFilePathFromError,
  IGitResult,
} from '../../../src/lib/git'
import { setupFixtureRepository } from '../../helpers/repositories'
import { createTempDirectory } from '../../helpers/temp'
import { join, resolve } from 'path'
import { cp, mkdir, readdir, writeFile } from 'fs/promises'

describe('git/core', () => {
  describe('error handling', () => {
    it('does not throw for errors that were expected', async t => {
      const testRepoPath = await setupFixtureRepository(t, 'test-repo')

      const args = ['rev-list', '--left-right', '--count', 'some-ref', '--']
      const result = await git(args, testRepoPath, 'test', {
        expectedErrors: new Set([GitError.BadRevision]),
      })
      assert.equal(result.gitError, GitError.BadRevision)
    })

    it('throws for errors that were not expected', async t => {
      const testRepoPath = await setupFixtureRepository(t, 'test-repo')

      const args = ['rev-list', '--left-right', '--count', 'some-ref', '--']
      await assert.rejects(
        git(args, testRepoPath, 'test', {
          expectedErrors: new Set([GitError.SSHKeyAuditUnverified]),
        })
      )
    })
  })

  describe('exit code handling', () => {
    it('does not throw for exit codes that were expected', async t => {
      const repoPath = await setupFixtureRepository(t, 'test-repo')
      const args = ['rev-list', '--left-right', '--count', 'some-ref', '--']
      const result = await git(args, repoPath, 'test', {
        successExitCodes: new Set([128]),
      })
      assert.equal(result.exitCode, 128)
    })

    it('throws for exit codes that were not expected', async t => {
      const repoPath = await setupFixtureRepository(t, 'test-repo')
      const args = ['rev-list', '--left-right', '--count', 'some-ref', '--']
      await assert.rejects(
        git(args, repoPath, 'test', { successExitCodes: new Set([2]) })
      )
    })
  })

  describe('config lock file error handling', () => {
    it('can parse lock file path from stderr', async t => {
      const repoPath = await setupFixtureRepository(t, 'test-repo')

      const configFilePath = join(repoPath, '.git', 'config')
      const configLockFilePath = `${configFilePath}.lock`

      await cp(configFilePath, configLockFilePath)

      const args = ['config', '--local', 'user.name', 'niik']
      const result = await git(args, repoPath, 'test', {
        expectedErrors: new Set([GitError.ConfigLockFileAlreadyExists]),
      })

      assert.equal(result.exitCode, 255)
      assert.equal(result.gitError, GitError.ConfigLockFileAlreadyExists)
      const parsedPath = parseConfigLockFilePathFromError(result)
      assert(parsedPath !== null)
      const absolutePath = resolve(result.path, parsedPath)
      assert.equal(absolutePath, configLockFilePath)
    })

    it('normalizes paths', () => {
      function createGitResult(stderr: string): IGitResult {
        return {
          exitCode: 255,
          gitError: GitError.ConfigLockFileAlreadyExists,
          path: __WIN32__ ? 'c:\\' : '/',
          gitErrorDescription: null,
          stderr,
          stdout: '',
        }
      }

      if (__WIN32__) {
        assert.equal(
          parseConfigLockFilePathFromError(
            createGitResult(
              'error: could not lock config file C:/Users/markus/.gitconfig: File exists'
            )
          ),
          'C:\\Users\\markus\\.gitconfig.lock'
        )

        assert.equal(
          parseConfigLockFilePathFromError(
            createGitResult(
              'error: could not lock config file C:\\Users\\markus\\.gitconfig: File exists'
            )
          ),
          'C:\\Users\\markus\\.gitconfig.lock'
        )
      } else {
        assert.equal(
          parseConfigLockFilePathFromError(
            createGitResult(
              'error: could not lock config file /Users/markus/.gitconfig: File exists'
            )
          ),
          '/Users/markus/.gitconfig.lock'
        )
      }
    })
  })

  describe('auto-maintenance strategy', () => {
    it('sets maintenance.strategy to gc by default', async t => {
      const repoPath = await setupFixtureRepository(t, 'test-repo')

      const defaultStrategy = await git(
        ['config', 'maintenance.strategy'],
        repoPath,
        'test'
      )
      assert.equal(defaultStrategy.stdout.trim(), 'gc')

      await git(
        ['config', '--local', 'maintenance.strategy', 'geometric'],
        repoPath,
        'test'
      )

      const effectiveStrategy = await git(
        ['config', 'maintenance.strategy'],
        repoPath,
        'test'
      )
      assert.equal(effectiveStrategy.stdout.trim(), 'gc')

      const localStrategy = await git(
        ['config', '--local', 'maintenance.strategy'],
        repoPath,
        'test'
      )
      assert.equal(localStrategy.stdout.trim(), 'geometric')
    })

    it('allows GIT_CONFIG_PARAMETERS overrides while preserving desktop credential helper', async t => {
      const repoPath = await setupFixtureRepository(t, 'test-repo')

      const overridden = await git(
        ['config', 'maintenance.strategy'],
        repoPath,
        'test',
        {
          env: {
            GIT_CONFIG_PARAMETERS: "'maintenance.strategy=geometric'",
          },
        }
      )
      assert.equal(overridden.stdout.trim(), 'geometric')

      const credentialHelper = await git(
        ['config', 'credential.helper'],
        repoPath,
        'test',
        {
          env: {
            GIT_CONFIG_PARAMETERS:
              "'maintenance.strategy=geometric' 'credential.helper=custom'",
          },
        }
      )
      assert.equal(credentialHelper.stdout.trim(), 'desktop')
    })

    it('does not trigger geometric repack on fetch in a multi-pack repository', async t => {
      const workDir = await createTempDirectory(t)
      const remoteDir = join(workDir, 'remote.git')
      const pusherDir = join(workDir, 'pusher')
      const repoDir = join(workDir, 'repo')

      await mkdir(remoteDir)
      await git(['init', '--bare', '--initial-branch=main'], remoteDir, 'test')
      await git(['clone', remoteDir, pusherDir], workDir, 'test')
      await git(['config', 'user.name', 'Test User'], pusherDir, 'test')
      await git(['config', 'user.email', 'test@example.com'], pusherDir, 'test')

      await writeFile(join(pusherDir, 'file-1.txt'), 'a'.repeat(4096))
      await git(['add', '.'], pusherDir, 'test')
      await git(
        ['-c', 'maintenance.auto=false', 'commit', '-m', 'Pack 1'],
        pusherDir,
        'test'
      )
      await git(['push', '-u', 'origin', 'main'], pusherDir, 'test')

      await git(
        ['-c', 'maintenance.auto=false', 'clone', remoteDir, repoDir],
        workDir,
        'test'
      )

      for (let i = 2; i <= 4; i++) {
        await writeFile(
          join(pusherDir, `file-${i}.txt`),
          String(i).repeat(4096)
        )
        await git(['add', '.'], pusherDir, 'test')
        await git(
          ['-c', 'maintenance.auto=false', 'commit', '-m', `Pack ${i}`],
          pusherDir,
          'test'
        )
        await git(['push', 'origin', 'main'], pusherDir, 'test')
        await git(
          [
            '-c',
            'transfer.unpackLimit=1',
            '-c',
            'maintenance.auto=false',
            'fetch',
            'origin',
          ],
          repoDir,
          'test'
        )
      }

      const packDir = join(repoDir, '.git', 'objects', 'pack')
      const packsBefore = (await readdir(packDir)).filter(f =>
        f.endsWith('.pack')
      )
      assert.ok(
        packsBefore.length >= 3,
        `Expected at least 3 packs before fetch, found ${packsBefore.length}`
      )

      await writeFile(join(pusherDir, 'update.txt'), 'small change\n')
      await git(['add', 'update.txt'], pusherDir, 'test')
      await git(
        ['-c', 'maintenance.auto=false', 'commit', '-m', 'Small update'],
        pusherDir,
        'test'
      )
      await git(['push', 'origin', 'main'], pusherDir, 'test')

      // Force synchronous auto-maintenance so this test deterministically
      // catches geometric repacks on macOS and Linux (where daemonize() forks)
      // as well as Windows.
      await git(
        ['config', '--local', 'maintenance.autoDetach', 'false'],
        repoDir,
        'test'
      )

      // Run a normal Desktop git fetch (no -c maintenance overrides)
      await git(['fetch', 'origin'], repoDir, 'test')

      const entriesAfter = await readdir(packDir)
      const packsAfter = entriesAfter.filter(f => f.endsWith('.pack'))
      assert.equal(packsAfter.length, packsBefore.length)
      assert.equal(entriesAfter.includes('multi-pack-index'), false)
    })
  })
})
