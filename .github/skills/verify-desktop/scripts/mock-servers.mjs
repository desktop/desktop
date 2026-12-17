import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

function readBody(req) {
  return new Promise(resolve => {
    const chunks = []
    req.on('data', chunk =>
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    )
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', () => resolve(''))
  })
}

function createValidSingleFileZip(fileName = 'stub.txt') {
  const nameBuf = Buffer.from(fileName, 'utf8')
  const localHeader = Buffer.alloc(30 + nameBuf.length)
  localHeader.writeUInt32LE(0x04034b50, 0)
  localHeader.writeUInt16LE(20, 4)
  localHeader.writeUInt16LE(nameBuf.length, 26)
  nameBuf.copy(localHeader, 30)

  const centralDir = Buffer.alloc(46 + nameBuf.length)
  centralDir.writeUInt32LE(0x02014b50, 0)
  centralDir.writeUInt16LE(20, 4)
  centralDir.writeUInt16LE(20, 6)
  centralDir.writeUInt16LE(nameBuf.length, 28)
  nameBuf.copy(centralDir, 46)

  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(1, 8)
  eocd.writeUInt16LE(1, 10)
  eocd.writeUInt32LE(centralDir.length, 12)
  eocd.writeUInt32LE(localHeader.length, 16)

  return Buffer.concat([localHeader, centralDir, eocd])
}

export class MockUpdateServer {
  constructor() {
    this.server = null
    this.behavior = 'no-update'
    this.requests = []
    this.url = ''
  }

  async start() {
    if (this.server) {
      return this.url
    }
    this.server = http.createServer((req, res) => this.handleRequest(req, res))
    await new Promise((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(0, '127.0.0.1', () => resolve())
    })
    const addr = this.server.address()
    this.url = `http://127.0.0.1:${addr.port}/update`
    return this.url
  }

  setBehavior(behavior) {
    this.behavior = behavior
  }

  getBehavior() {
    return this.behavior
  }

  getRequests() {
    return this.requests
  }

  handleRequest(req, res) {
    const reqUrl = req.url ?? '/'
    this.requests.push({
      method: req.method ?? 'GET',
      url: reqUrl,
      timestamp: new Date().toISOString(),
    })

    if (reqUrl.includes('/download/')) {
      const validZip = createValidSingleFileZip('stub.txt')
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Length': String(validZip.length),
      })
      res.end(validZip)
      return
    }

    if (this.behavior === 'error') {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ message: 'Simulated update server error' }))
      return
    }

    if (this.behavior === 'update-available') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          name: '99.0.0',
          notes: 'Simulated verification update release',
          pub_date: new Date().toISOString(),
          url: `${this.url}/download/GitHubDesktop-99.0.0.zip`,
        })
      )
      return
    }

    if (this.behavior === 'slow') {
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(204)
          res.end()
        }
      }, 1500)
      return
    }

    res.writeHead(204)
    res.end()
  }

  async close() {
    if (!this.server) return
    await new Promise(resolve => this.server.close(() => resolve()))
    this.server = null
    this.url = ''
  }
}

function resolveOpenSslBinary() {
  if (process.platform !== 'win32') {
    return 'openssl'
  }
  const probe = spawnSync('openssl', ['version'], {
    stdio: 'ignore',
    windowsHide: true,
  })
  if (probe.status === 0) {
    return 'openssl'
  }
  const programFiles = [
    process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'],
    process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'Programs')
      : null,
  ].filter(Boolean)
  for (const base of programFiles) {
    for (const rel of [
      path.join('Git', 'mingw64', 'bin', 'openssl.exe'),
      path.join('Git', 'usr', 'bin', 'openssl.exe'),
    ]) {
      const candidate = path.join(base, rel)
      if (fs.existsSync(candidate)) {
        return candidate
      }
    }
  }
  return 'openssl'
}

let cachedCert
function getSelfSignedLocalhostCert() {
  if (cachedCert !== undefined) {
    return cachedCert
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dv-tls-'))
  const keyPath = path.join(tmpDir, 'key.pem')
  const certPath = path.join(tmpDir, 'cert.pem')
  try {
    const res = spawnSync(
      resolveOpenSslBinary(),
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        keyPath,
        '-out',
        certPath,
        '-days',
        '1',
        '-subj',
        '/CN=127.0.0.1',
        '-addext',
        'subjectAltName=IP:127.0.0.1,DNS:localhost',
      ],
      { encoding: 'utf8', windowsHide: true }
    )
    if (res.status === 0 && fs.existsSync(keyPath) && fs.existsSync(certPath)) {
      cachedCert = {
        key: fs.readFileSync(keyPath, 'utf8'),
        cert: fs.readFileSync(certPath, 'utf8'),
      }
      return cachedCert
    }
  } catch {
    // openssl unavailable
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
  cachedCert = null
  return null
}

export class MockGitHubApiServer {
  constructor() {
    this.server = null
    this.httpsServer = null
    this.routes = new Map()
    this.requests = []
    this.copilotMode = 'single-commit'
    this.preset = 'default'
    this.createdRepos = []
    this.bareRemotesDir = null
    this.bareRemotesEnv = null
    this.bareRepoHttpMap = new Map()
    this.sandboxHomeDir = null
    this.baseUrl = ''
    this.httpsBaseUrl = ''
  }

  setBareRemotesDir(dir, env) {
    this.bareRemotesDir = dir
    this.bareRemotesEnv = env
    fs.mkdirSync(dir, { recursive: true })
  }

  setSandboxHomeDir(dir) {
    this.sandboxHomeDir = dir
  }

  setCopilotMode(mode) {
    this.copilotMode = mode
  }

  getCopilotMode() {
    return this.copilotMode
  }

  setPreset(preset) {
    this.preset = preset
  }

  getPreset() {
    return this.preset
  }

  setRoute(method, routePath, response) {
    this.routes.set(`${method.toUpperCase()} ${routePath}`, response)
  }

  clearRoutes() {
    this.routes.clear()
  }

  getRequests() {
    return this.requests
  }

  async start() {
    if (this.server) {
      return this.baseUrl
    }
    this.server = http.createServer((req, res) => {
      void this.handleApiRequest(req, res)
    })
    await new Promise((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(0, '127.0.0.1', () => resolve())
    })
    this.baseUrl = `http://127.0.0.1:${this.server.address().port}`

    const tls = getSelfSignedLocalhostCert()
    if (tls && !this.httpsServer) {
      this.httpsServer = https.createServer(tls, (req, res) => {
        void this.handleApiRequest(req, res)
      })
      await new Promise((resolve, reject) => {
        this.httpsServer.once('error', reject)
        this.httpsServer.listen(0, '127.0.0.1', () => resolve())
      })
      this.httpsBaseUrl = `https://127.0.0.1:${this.httpsServer.address().port}`
    }
    return this.baseUrl
  }

  ensureLocalBareRemote(owner, name, { empty = false } = {}) {
    if (!this.bareRemotesDir || !this.bareRemotesEnv) {
      return `${this.baseUrl}/${owner}/${name}.git`
    }
    const safeSlug = `${owner}-${name}`.replace(/[^a-zA-Z0-9._-]/g, '_')
    const barePath = path.join(this.bareRemotesDir, `${safeSlug}.git`)
    if (!fs.existsSync(barePath)) {
      fs.mkdirSync(barePath, { recursive: true })
      const runBareGit = (args, cwd) =>
        spawnSync('git', args, {
          cwd,
          env: this.bareRemotesEnv,
          stdio: 'ignore',
          windowsHide: true,
        })
      runBareGit(['init', '--bare', '-b', 'main'], barePath)
      if (!empty) {
        const seedDir = path.join(this.bareRemotesDir, `${safeSlug}-seed`)
        fs.rmSync(seedDir, { recursive: true, force: true })
        fs.mkdirSync(seedDir, { recursive: true })
        runBareGit(['init', '-b', 'main'], seedDir)
        runBareGit(['config', 'user.name', 'GitHub Desktop Verify'], seedDir)
        runBareGit(
          ['config', 'user.email', 'desktop-verify@example.com'],
          seedDir
        )
        fs.writeFileSync(path.join(seedDir, 'README.md'), `# ${name}\n`)
        runBareGit(['add', '.'], seedDir)
        runBareGit(['commit', '-m', 'Initial commit'], seedDir)
        runBareGit(['remote', 'add', 'origin', barePath], seedDir)
        runBareGit(['push', '-u', 'origin', 'main'], seedDir)
        fs.rmSync(seedDir, { recursive: true, force: true })
      }
      runBareGit(['update-server-info'], barePath)
    }
    const prefix = `/${owner}/${name}.git`
    this.bareRepoHttpMap.set(prefix, barePath)
    return `${this.baseUrl}${prefix}`
  }

  async handleApiRequest(req, res) {
    const method = (req.method ?? 'GET').toUpperCase()
    const rawUrl = req.url ?? '/'
    const rawPathname = rawUrl.split('?')[0]
    const pathname = rawPathname.replace(/^\/api\/v3(?=\/|$)/, '') || '/'
    this.requests.push({
      method,
      url: rawUrl,
      timestamp: new Date().toISOString(),
    })

    const rawBody =
      method === 'POST' || method === 'PUT' || method === 'PATCH'
        ? await readBody(req)
        : ''

    // 1. Explicit per-route overrides
    const matched =
      this.routes.get(`${method} ${rawPathname}`) ??
      this.routes.get(`${method} ${pathname}`) ??
      this.routes.get(`* ${rawPathname}`) ??
      this.routes.get(`* ${pathname}`)
    if (matched) {
      const send = () => {
        if (res.writableEnded) return
        res.writeHead(matched.status ?? 200, {
          'Content-Type': 'application/json',
          ...(matched.headers ?? {}),
        })
        res.end(
          typeof matched.body === 'string'
            ? matched.body
            : JSON.stringify(matched.body ?? {})
        )
      }
      if (matched.delayMs && matched.delayMs > 0) {
        setTimeout(send, matched.delayMs)
      } else {
        send()
      }
      return
    }

    // 1.5. Dumb HTTP Git static serving
    const gitHttpMatch = pathname.match(/^(\/[^/]+\/[^/]+\.git)\/(.+)$/)
    if ((method === 'GET' || method === 'HEAD') && gitHttpMatch) {
      const [, repoPrefix, relPath] = gitHttpMatch
      const barePath = this.bareRepoHttpMap.get(repoPrefix)
      if (barePath) {
        const resolved = path.resolve(barePath, relPath)
        const baseResolved = path.resolve(barePath)
        if (
          resolved.startsWith(baseResolved + path.sep) &&
          fs.existsSync(resolved) &&
          fs.statSync(resolved).isFile()
        ) {
          const buf = fs.readFileSync(resolved)
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Length': String(buf.length),
          })
          res.end(method === 'HEAD' ? undefined : buf)
          return
        }
        res.writeHead(404)
        res.end('Not Found')
        return
      }
    }

    // 2. Deterministic E2E Copilot endpoints
    if (method === 'POST' && pathname === '/e2e/copilot/commit-message') {
      if (this.copilotMode === 'error') {
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ message: 'Simulated Copilot error' }))
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          title: 'Update repository changes',
          description: 'Generated deterministically by verify-desktop mock.',
        })
      )
      return
    }
    if (method === 'POST' && pathname === '/e2e/copilot/assisted-commit') {
      await this.handleCopilotAssistedCommit(rawBody, req, res)
      return
    }

    // 3. Built-in GitHub REST & GraphQL defaults
    if (
      this.preset === 'slow-create-repo' &&
      method === 'POST' &&
      pathname === '/user/repos'
    ) {
      await new Promise(r => setTimeout(r, 2500))
    }
    const resp = this.buildDefaultGitHubResponse(method, pathname, rawBody)
    res.writeHead(resp.status, {
      'Content-Type': 'application/json',
      ...(resp.headers ?? {}),
    })
    res.end(
      typeof resp.body === 'string' ? resp.body : JSON.stringify(resp.body)
    )
  }

  async handleCopilotAssistedCommit(rawBody, req, res) {
    if (this.copilotMode === 'slow-cancel') {
      let aborted = false
      req.once('close', () => {
        aborted = true
      })
      await new Promise(r => setTimeout(r, 4000))
      if (aborted || res.writableEnded) return
    }
    if (this.copilotMode === 'error') {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ message: 'Simulated Copilot assisted error' }))
      return
    }

    let parsed = {}
    try {
      parsed = JSON.parse(rawBody || '{}')
    } catch {
      parsed = {}
    }

    const snapshotId = parsed.analysis?.snapshotId ?? 'e2e-snapshot'
    const changes = parsed.analysis?.changes ?? []
    const allIds = changes
      .map(c => c.id)
      .filter(id => typeof id === 'string' && id.length > 0)

    if (
      this.copilotMode === 'uncertain-boundaries' &&
      parsed.mode !== 'single-commit'
    ) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          kind: 'uncertain-boundaries',
          snapshotId,
          title: 'Update selected changes',
          description:
            'Combined changes because safe split boundaries could not be determined.',
        })
      )
      return
    }

    if (
      this.copilotMode === 'split-commits' &&
      parsed.mode !== 'single-commit' &&
      allIds.length >= 2
    ) {
      const mid = Math.ceil(allIds.length / 2)
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          kind: 'plan',
          snapshotId,
          commits: [
            {
              title: 'First logical change',
              description: 'Split commit 1 by verify-desktop mock.',
              changeIds: allIds.slice(0, mid),
            },
            {
              title: 'Second logical change',
              description: 'Split commit 2 by verify-desktop mock.',
              changeIds: allIds.slice(mid),
            },
          ],
        })
      )
      return
    }

    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({
        kind: 'plan',
        snapshotId,
        commits: [
          {
            title: 'Update repository changes',
            description: 'Generated deterministically by verify-desktop mock.',
            changeIds: allIds,
          },
        ],
      })
    )
  }

  buildDefaultGitHubResponse(method, pathname, rawBody) {
    if (method === 'POST' && pathname === '/login/oauth/access_token') {
      return {
        status: 200,
        body: {
          access_token: 'e2e-mock-oauth-token',
          token_type: 'bearer',
          scope: 'repo,user,workflow',
        },
      }
    }
    if (method === 'GET' && pathname === '/user') {
      return {
        status: 200,
        body: {
          id: 1,
          login: 'desktop-qa-user',
          name: 'Desktop QA User',
          email: 'desktop-qa@example.com',
          avatar_url: '',
          plan: { name: 'pro' },
        },
      }
    }
    if (method === 'GET' && pathname === '/user/emails') {
      return {
        status: 200,
        body: [
          {
            email: 'desktop-qa@example.com',
            primary: true,
            verified: true,
            visibility: 'public',
          },
        ],
      }
    }
    if (method === 'GET' && pathname === '/user/orgs') {
      return { status: 200, body: [] }
    }
    if (method === 'GET' && /^\/users\/[^/]+$/.test(pathname)) {
      const login = pathname.split('/')[2]
      return {
        status: 200,
        body: {
          id: 1,
          login,
          name: login === 'desktop-qa-user' ? 'Desktop QA User' : login,
          avatar_url: '',
        },
      }
    }
    if (method === 'GET' && pathname === '/desktop_internal/features') {
      return {
        status: 200,
        body: { features: ['desktop_copilot_assisted_commits'] },
      }
    }
    if (method === 'POST' && pathname === '/graphql') {
      return {
        status: 200,
        body: {
          data: {
            viewer: {
              isCopilotDesktopEnabled: true,
              copilotLicenseType: 'pro',
              copilotEndpoints: { api: 'https://api.githubcopilot.com' },
            },
          },
        },
      }
    }
    if (method === 'GET' && pathname === '/user/repos') {
      if (this.preset === 'fork-repo') {
        const cloneUrl = this.ensureLocalBareRemote(
          'desktop-qa-user',
          'sample-fork'
        )
        return {
          status: 200,
          body: [
            this.buildRepoObject('desktop-qa-user', 'sample-fork', {
              fork: true,
              cloneUrl,
            }),
          ],
        }
      }
      return { status: 200, body: this.createdRepos }
    }
    if (method === 'POST' && pathname === '/user/repos') {
      let body = {}
      try {
        body = JSON.parse(rawBody || '{}')
      } catch {
        body = {}
      }
      const name = String(body.name || 'new-repo')
      if (
        (this.preset === 'tutorial-remote-exists' &&
          name === 'desktop-tutorial') ||
        this.createdRepos.some(r => r.name === name)
      ) {
        return {
          status: 422,
          body: {
            message: 'Repository creation failed.',
            errors: [
              {
                resource: 'Repository',
                code: 'custom',
                field: 'name',
                message: 'name already exists on this account',
              },
            ],
          },
        }
      }
      const cloneUrl = this.ensureLocalBareRemote('desktop-qa-user', name, {
        empty: true,
      })
      const barePath = this.bareRepoHttpMap.get(`/desktop-qa-user/${name}.git`)
      if (this.sandboxHomeDir && barePath && this.bareRemotesEnv) {
        const gitconfigPath = path.join(this.sandboxHomeDir, '.gitconfig')
        const targetUrl = pathToFileURL(barePath).href
        spawnSync(
          'git',
          [
            'config',
            '--file',
            gitconfigPath,
            `url.${targetUrl}.insteadOf`,
            cloneUrl,
          ],
          {
            env: this.bareRemotesEnv,
            stdio: 'ignore',
            windowsHide: true,
          }
        )
      }
      const created = this.buildRepoObject('desktop-qa-user', name, {
        privateRepo: Boolean(body.private),
        cloneUrl,
      })
      this.createdRepos.push(created)
      return { status: 201, body: created }
    }

    const repoMatch = pathname.match(/^\/repos\/([^/]+)\/([^/]+)$/)
    if (method === 'GET' && repoMatch) {
      const [, owner, name] = repoMatch
      return {
        status: 200,
        body: this.buildRepoObject(owner, name, {
          fork: this.preset === 'fork-repo',
        }),
      }
    }

    const pullsMatch = pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/pulls$/)
    if (method === 'GET' && pullsMatch) {
      const [, owner, name] = pullsMatch
      if (this.preset.startsWith('pr-')) {
        const repoObj = this.buildRepoObject(owner, name)
        return {
          status: 200,
          body: [
            {
              number: 42,
              title: 'Verify PR #42',
              created_at: new Date().toISOString(),
              user: { id: 1, login: owner, avatar_url: '', type: 'User' },
              draft: false,
              body: 'Pull request seeded by verify-desktop mock server.',
              head: { ref: 'feature-pr', sha: 'a'.repeat(40), repo: repoObj },
              base: { ref: 'main', sha: 'b'.repeat(40), repo: repoObj },
            },
          ],
        }
      }
      return { status: 200, body: [] }
    }

    const reviewMatch = pathname.match(
      /^\/repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)\/reviews\/(\d+)$/
    )
    if (method === 'GET' && reviewMatch) {
      const [, owner, name, prNum, revId] = reviewMatch
      const state =
        this.preset === 'pr-review-changes-requested'
          ? 'CHANGES_REQUESTED'
          : this.preset === 'pr-review-commented'
          ? 'COMMENTED'
          : 'APPROVED'
      return {
        status: 200,
        body: {
          id: Number(revId),
          body: `Mock review (${state}) from verify-desktop.`,
          state,
          submitted_at: new Date().toISOString(),
          html_url: `https://github.com/${owner}/${name}/pull/${prNum}#pullrequestreview-${revId}`,
          user: { id: 2, login: 'reviewer', avatar_url: '', type: 'User' },
        },
      }
    }

    if (
      method === 'GET' &&
      /^\/repos\/[^/]+\/[^/]+\/branches\/[^/]+\/push_control$/.test(pathname)
    ) {
      return {
        status: 200,
        body: {
          allow_actor: true,
          required_approving_review_count: 0,
        },
      }
    }

    if (
      method === 'GET' &&
      /^\/repos\/[^/]+\/[^/]+\/rules\/branches\/.+/.test(pathname)
    ) {
      if (
        this.preset === 'ruleset-required' ||
        this.preset === 'ruleset-bypassable'
      ) {
        const rulesetId = this.preset === 'ruleset-required' ? 3001 : 3002
        return {
          status: 200,
          body: [
            {
              type: 'branch_name_pattern',
              parameters: {
                operator: 'starts_with',
                pattern: 'feature/',
                negate: false,
              },
              ruleset_source_type: 'Repository',
              ruleset_source: 'desktop-qa-user/repo',
              ruleset_id: rulesetId,
            },
          ],
        }
      }
      return { status: 200, body: [] }
    }

    const rulesetMatch = pathname.match(
      /^\/repos\/[^/]+\/[^/]+\/rulesets\/(\d+)$/
    )
    if (method === 'GET' && rulesetMatch) {
      const id = Number(rulesetMatch[1])
      return {
        status: 200,
        body: {
          id,
          name: id === 3001 ? 'Required Ruleset' : 'Bypassable Ruleset',
          enforcement: 'active',
          current_user_can_bypass: id === 3002 ? 'always' : 'never',
        },
      }
    }

    if (
      method === 'GET' &&
      /^\/repos\/[^/]+\/[^/]+\/mentionables\/users$/.test(pathname)
    ) {
      return {
        status: 200,
        body: [
          {
            id: 2,
            login: 'octocat',
            name: 'The Octocat',
            email: 'octocat@github.com',
            avatar_url: '',
          },
        ],
      }
    }

    if (
      method === 'GET' &&
      /^\/repos\/[^/]+\/[^/]+\/commits\/[^/]+\/check-runs$/.test(pathname)
    ) {
      const runs =
        this.preset === 'pr-checks-failed'
          ? [
              {
                id: 901,
                name: 'CI Build',
                status: 'completed',
                conclusion: 'failure',
                html_url: 'https://github.com/checks/901',
                check_suite: { id: 9001 },
                app: { name: 'GitHub Actions' },
              },
            ]
          : this.preset === 'pr-checks-success'
          ? [
              {
                id: 902,
                name: 'CI Build',
                status: 'completed',
                conclusion: 'success',
                html_url: 'https://github.com/checks/902',
                check_suite: { id: 9001 },
                app: { name: 'GitHub Actions' },
              },
            ]
          : []
      return {
        status: 200,
        body: { total_count: runs.length, check_runs: runs },
      }
    }

    if (
      method === 'GET' &&
      /^\/repos\/[^/]+\/[^/]+\/commits\/[^/]+\/status$/.test(pathname)
    ) {
      return { status: 200, body: { state: 'success', statuses: [] } }
    }

    return { status: 200, body: [] }
  }

  buildRepoObject(owner, name, opts = {}) {
    const cloneUrl = opts.cloneUrl ?? `https://github.com/${owner}/${name}.git`
    const repo = {
      id: 5000 + name.length,
      name,
      full_name: `${owner}/${name}`,
      private: Boolean(opts.privateRepo),
      default_branch: 'main',
      clone_url: cloneUrl,
      html_url: `https://github.com/${owner}/${name}`,
      owner: { id: 1, login: owner, avatar_url: '', type: 'User' },
      permissions: { admin: true, push: true, pull: true },
      has_issues: true,
      archived: false,
      fork: Boolean(opts.fork),
    }
    if (opts.fork) {
      repo.parent = {
        id: 4000,
        name,
        full_name: `upstream-org/${name}`,
        private: false,
        default_branch: 'main',
        clone_url: `https://github.com/upstream-org/${name}.git`,
        html_url: `https://github.com/upstream-org/${name}`,
        owner: {
          id: 99,
          login: 'upstream-org',
          avatar_url: '',
          type: 'Organization',
        },
        permissions: { admin: false, push: false, pull: true },
        has_issues: true,
        archived: false,
        fork: false,
      }
    }
    return repo
  }

  async close() {
    if (this.server) {
      await new Promise(resolve => this.server.close(() => resolve()))
      this.server = null
    }
    if (this.httpsServer) {
      await new Promise(resolve => this.httpsServer.close(() => resolve()))
      this.httpsServer = null
    }
    this.baseUrl = ''
    this.httpsBaseUrl = ''
  }
}
