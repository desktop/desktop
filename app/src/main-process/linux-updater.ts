import { app } from 'electron'
import { EventEmitter } from 'events'
import * as http from 'http'
import * as https from 'https'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { execFile } from 'child_process'
import { gt as semverGt } from 'semver'
import { log } from './log'

export interface IUpdateManifest {
  readonly version: string
  readonly url: string
  readonly sha256?: string
  readonly notes?: string
  readonly date?: string
}

/**
 * Custom auto-updater for Linux that mimics the Electron autoUpdater
 * event interface. Downloads .deb packages and installs via pkexec dpkg.
 */
export class LinuxUpdater extends EventEmitter {
  private downloadedPath: string | null = null
  private latestManifest: IUpdateManifest | null = null

  public async checkForUpdates(feedUrl: string): Promise<void> {
    this.emit('checking-for-update')

    try {
      const manifestUrl = feedUrl.endsWith('/')
        ? `${feedUrl}latest.json`
        : `${feedUrl}/latest.json`

      const manifest = await this.fetchManifest(manifestUrl)
      this.latestManifest = manifest
      const currentVersion = app.getVersion()

      if (semverGt(manifest.version, currentVersion)) {
        this.emit('update-available')
        await this.downloadUpdate(manifest)
        this.emit('update-downloaded')
      } else {
        this.emit('update-not-available')
      }
    } catch (error) {
      this.emit('error', error instanceof Error ? error : new Error(`${error}`))
    }
  }

  public quitAndInstall(): void {
    if (!this.downloadedPath) {
      log('error', 'LinuxUpdater: No downloaded update to install')
      return
    }

    const debPath = this.downloadedPath

    // Try pkexec first (graphical polkit prompt), fall back to xterm + sudo
    execFile('which', ['pkexec'], error => {
      const command = error ? 'xterm' : 'pkexec'
      const args = error
        ? ['-e', `sudo dpkg -i "${debPath}" && echo "Update installed successfully"`]
        : ['dpkg', '-i', debPath]

      execFile(command, args, installError => {
        if (installError) {
          log(
            'error',
            `LinuxUpdater: Failed to install update: ${installError.message}`
          )
          this.emit(
            'error',
            new Error(`Failed to install update: ${installError.message}`)
          )
          return
        }

        app.relaunch()
        app.quit()
      })
    })
  }

  public getLatestManifest(): IUpdateManifest | null {
    return this.latestManifest
  }

  private fetchManifest(url: string): Promise<IUpdateManifest> {
    return new Promise((resolve, reject) => {
      const client = url.startsWith('https') ? https : http

      client
        .get(url, res => {
          if (res.statusCode !== 200) {
            reject(
              new Error(
                `Failed to fetch update manifest: HTTP ${res.statusCode}`
              )
            )
            return
          }

          let data = ''
          res.on('data', chunk => (data += chunk))
          res.on('end', () => {
            try {
              const manifest = JSON.parse(data) as IUpdateManifest
              if (!manifest.version || !manifest.url) {
                reject(
                  new Error(
                    'Invalid update manifest: missing version or url field'
                  )
                )
                return
              }
              resolve(manifest)
            } catch (e) {
              reject(new Error(`Failed to parse update manifest: ${e}`))
            }
          })
        })
        .on('error', reject)
    })
  }

  private downloadUpdate(manifest: IUpdateManifest): Promise<void> {
    return new Promise((resolve, reject) => {
      const tmpDir = os.tmpdir()
      const dest = path.join(
        tmpDir,
        `github-desktop-update-${manifest.version}.deb`
      )

      // Remove previous download if it exists
      if (fs.existsSync(dest)) {
        fs.unlinkSync(dest)
      }

      const file = fs.createWriteStream(dest)
      const client = manifest.url.startsWith('https') ? https : http

      client
        .get(manifest.url, res => {
          if (res.statusCode === 301 || res.statusCode === 302) {
            // Handle redirects
            const redirectUrl = res.headers.location
            if (!redirectUrl) {
              reject(new Error('Redirect without location header'))
              return
            }
            file.close()
            fs.unlinkSync(dest)
            this.downloadUpdate({ ...manifest, url: redirectUrl })
              .then(resolve)
              .catch(reject)
            return
          }

          if (res.statusCode !== 200) {
            reject(
              new Error(`Failed to download update: HTTP ${res.statusCode}`)
            )
            return
          }

          res.pipe(file)
          file.on('finish', () => {
            file.close()
            this.downloadedPath = dest
            log('info', `LinuxUpdater: Downloaded update to ${dest}`)
            resolve()
          })
        })
        .on('error', err => {
          file.close()
          if (fs.existsSync(dest)) {
            fs.unlinkSync(dest)
          }
          reject(err)
        })
    })
  }
}
