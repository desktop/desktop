import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert'
import {
  parseReleaseEntries,
  getReleaseSummary,
  getChangelogURL,
  getChangeLog,
  generateReleaseSummary,
} from '../../src/lib/release-notes'
import { getUserContributions } from '../../src/lib/thank-you'

describe('release-notes', () => {
  describe('parseReleaseEntries', () => {
    it('formats lowercased fixed message', () => {
      const values = ['[fixed] something else']

      const result = parseReleaseEntries(values)

      assert.equal(result.length, 1)
      assert.equal(result[0].kind, 'fixed')
      assert.equal(result[0].message, 'something else')
    })
    it('formats uppercased fixed message', () => {
      const values = ['[Fixed] and another thing']

      const result = parseReleaseEntries(values)

      assert.equal(result.length, 1)
      assert.equal(result[0].kind, 'fixed')
      assert.equal(result[0].message, 'and another thing')
    })
    it('uses [Other] for unrecognized category', () => {
      const values = ['[Foo] we did a thing!']

      const result = parseReleaseEntries(values)

      assert.equal(result.length, 1)
      assert.equal(result[0].kind, 'other')
      assert.equal(result[0].message, 'we did a thing!')
    })
  })

  describe('getReleaseSummary', () => {
    it('can render 1.0.11 layout', () => {
      const oneOhEleveRelease = {
        name: '',
        notes: [
          '[New] Highlight substring matches in the "Branches" and "Repositories" list when filtering - #910. Thanks @JordanMussi!',
          '[New] Add preview for ico files - #3531. Thanks @serhiivinichuk!',
          '[New] Fallback to Gravatar for loading avatars - #821',
          '[New] Provide syntax highlighting for Visual Studio project files - #3552. Thanks @saul!',
          '[New] Provide syntax highlighting for F# fsx and fsi files - #3544. Thanks @saul!',
          '[New] Provide syntax highlighting for Kotlin files - #3555. Thanks @ziggy42!',
          '[New] Provide syntax highlighting for Clojure - #3523. Thanks @mtkp!',
          '[Improved] Toggle the "Repository List" from the menu - #2638. Thanks @JordanMussi!',
          '[Improved] Prevent saving of disallowed character strings for your name and email  - #3204',
          '[Improved] Error messages now appear at the top of the "Create a New Repository" dialog - #3571. Thanks @http-request!',
          '[Improved] "Repository List" header is now "Github.com" for consistency - #3567. Thanks @iFun!',
          '[Improved] Rename the "Install Update" button to "Quit and Install Update" - #3494. Thanks @say25!',
          '[Fixed] Fix ordering of commit history when your branch and tracking branch have both changed  - #2737',
          '[Fixed] Prevent creating a branch that starts with a period - #3013. Thanks @JordanMussi!',
          '[Fixed] Branch names are properly encoded when creating a pull request - #3509',
          '[Fixed] Re-enable all the menu items after closing a popup - #3533',
          "[Fixed] Removes option to delete remote branch after it's been deleted - #2964. Thanks @JordanMussi!",
          '[Fixed] Windows: Detects available editors and shells now works even when the group policy blocks write registry access - #3105 #3405',
          '[Fixed] Windows: Menu items are no longer truncated - #3547',
          '[Fixed] Windows: Prevent disabled menu items from being accessed - #3391 #1521',
        ],
        pub_date: '2017-12-14T01:20:26Z',
        version: '1.0.11',
      }

      const result = getReleaseSummary(oneOhEleveRelease)
      assert.equal(result.latestVersion, '1.0.11')
      assert(result.datePublished.includes('2017'))
      assert.equal(result.bugfixes.length, 8)
      assert.equal(result.enhancements.length, 12)
    })

    it('can render 1.0.10 layout', () => {
      const oneOhTenRelease = {
        name: '',
        notes: [
          '[New] ColdFusion Builder is now a supported external editor - #3336 #3321. Thanks @AtomicCons!',
          '[New] VSCode Insiders build is now a supported external editor - #3441. Thanks @say25!',
          '[New] BBEdit is now a supported external editor - #3467. Thanks @NiklasBr!',
          '[New] Hyper is now a supported shell on Windows too - #3455. Thanks @JordanMussi!',
          '[New] Swift is now syntax highlighted - #3305. Thanks @agisilaos!',
          '[New] Vue.js is now syntax highlighted - #3368. Thanks @wanecek!',
          '[New] CoffeeScript is now syntax highlighted - #3356. Thanks @agisilaos!',
          '[New] Cypher is now syntax highlighted - #3440. Thanks @say25!',
          '[New] .hpp is now syntax highlighted as C++ - #3420. Thanks @say25!',
          '[New] ML-like languages are now syntax highlighted - #3401. Thanks @say25!',
          '[New] Objective-C is now syntax highlighted - #3355. Thanks @koenpunt!',
          '[New] SQL is now syntax highlighted - #3389. Thanks @say25!',
          "[Improved] Better message on the 'Publish Branch' button when HEAD is unborn - #3344. Thanks @Venkat5694!",
          '[Improved] Better error message when trying to push to an archived repository - #3084. Thanks @agisilaos!',
          '[Improved] Avoid excessive background fetching when switching repositories - #3329',
          '[Improved] Ignore menu events sent when a modal is shown - #3308',
          '[Fixed] Parse changed files whose paths include a newline - #3271',
          '[Fixed] Parse file type changes - #3334',
          "[Fixed] Windows: 'Open without Git' would present the dialog again instead of actually opening a shell without git - #3290",
          '[Fixed] Avoid text selection when dragging resizable dividers - #3268',
          '[Fixed] Windows: Removed the title attribute on the Windows buttons so that they no longer leave their tooltips hanging around - #3348. Thanks @j-f1!',
          '[Fixed] Windows: Detect VS Code when installed to non-standard locations - #3304',
          '[Fixed] Hitting Return would select the first item in a filter list when the filter text was empty - #3447',
          '[Fixed] Add some missing keyboard shortcuts - #3327. Thanks @say25!',
          '[Fixed] Handle "304 Not Modified" responses - #3399',
          "[Fixed] Don't overwrite an existing .gitattributes when creating a new repository - #3419. Thanks @strafe!",
        ],
        pub_date: '2017-12-05T17:05:01Z',
        version: '1.0.10',
      }

      const result = getReleaseSummary(oneOhTenRelease)
      assert.equal(result.latestVersion, '1.0.10')
      assert(result.datePublished.includes('2017'))
      assert.equal(result.bugfixes.length, 10)
      assert.equal(result.enhancements.length, 16)
    })

    it('can render 1.0.9 layout', () => {
      const oneOhNineRelease = {
        name: '',
        notes: [
          '[New] ColdFusion Builder is now available as an option for External Editor - #3336 #3321. Thanks @AtomicCons!',
          '[New] Swift code is now syntax highlighted - #3305. Thanks @agisilaos!',
          "[Improved] Better message on the 'Publish Branch' button when HEAD is unborn - #3344. Thanks @Venkat5694!",
          '[Improved] Better error message when trying to push to an archived repository - #3084. Thanks @agisilaos!',
          '[Fixed] Parse changed files whose paths include a newline - #3271',
          '[Fixed] Parse file type changes - #3334',
          "[Fixed] Windows: 'Open without Git' would present the dialog again instead of actually opening a shell without git - #3290",
          '[Fixed] Avoid text selection when dragging resizable dividers - #3268',
        ],
        pub_date: '2017-11-16T21:53:23Z',
        version: '1.0.9',
      }

      const result = getReleaseSummary(oneOhNineRelease)
      assert.equal(result.latestVersion, '1.0.9')
      assert(result.datePublished.includes('2017'))
      assert.equal(result.bugfixes.length, 4)
      assert.equal(result.enhancements.length, 4)
    })
  })

  describe('getChangelogURL', () => {
    const globalAny = globalThis as Record<string, unknown>
    const prevE2E = globalAny.__E2E__
    const prevDesktopE2E = process.env.DESKTOP_E2E
    const prevChangelogURL = process.env.DESKTOP_E2E_CHANGELOG_URL
    const prevUpdatesURL = process.env.DESKTOP_E2E_UPDATES_URL

    afterEach(() => {
      globalAny.__E2E__ = prevE2E
      if (prevDesktopE2E === undefined) {
        delete process.env.DESKTOP_E2E
      } else {
        process.env.DESKTOP_E2E = prevDesktopE2E
      }
      if (prevChangelogURL === undefined) {
        delete process.env.DESKTOP_E2E_CHANGELOG_URL
      } else {
        process.env.DESKTOP_E2E_CHANGELOG_URL = prevChangelogURL
      }
      if (prevUpdatesURL === undefined) {
        delete process.env.DESKTOP_E2E_UPDATES_URL
      } else {
        process.env.DESKTOP_E2E_UPDATES_URL = prevUpdatesURL
      }
    })

    it('returns __CHANGELOG_URL__ when not in E2E mode', () => {
      globalAny.__E2E__ = false
      process.env.DESKTOP_E2E = '1'
      process.env.DESKTOP_E2E_CHANGELOG_URL = 'http://127.0.0.1:9999/notes.json'
      process.env.DESKTOP_E2E_UPDATES_URL = 'http://127.0.0.1:9999/updates'

      assert.equal(getChangelogURL(), __CHANGELOG_URL__)
    })

    it('returns __CHANGELOG_URL__ when DESKTOP_E2E is not 1', () => {
      globalAny.__E2E__ = true
      delete process.env.DESKTOP_E2E
      process.env.DESKTOP_E2E_UPDATES_URL = 'http://127.0.0.1:9999/updates'

      assert.equal(getChangelogURL(), __CHANGELOG_URL__)
    })

    it('prefers trimmed DESKTOP_E2E_CHANGELOG_URL in E2E mode', () => {
      globalAny.__E2E__ = true
      process.env.DESKTOP_E2E = '1'
      process.env.DESKTOP_E2E_CHANGELOG_URL =
        '  http://127.0.0.1:9999/custom.json  '
      process.env.DESKTOP_E2E_UPDATES_URL = 'http://127.0.0.1:9999/updates'

      assert.equal(getChangelogURL(), 'http://127.0.0.1:9999/custom.json')
    })

    it('derives /changelog.json from DESKTOP_E2E_UPDATES_URL when changelog override is blank', () => {
      globalAny.__E2E__ = true
      process.env.DESKTOP_E2E = '1'
      process.env.DESKTOP_E2E_CHANGELOG_URL = '   '
      process.env.DESKTOP_E2E_UPDATES_URL =
        ' http://127.0.0.1:9999/updates/latest '

      assert.equal(getChangelogURL(), 'http://127.0.0.1:9999/changelog.json')
    })

    it('falls back to __CHANGELOG_URL__ in E2E mode when overrides are unset', () => {
      globalAny.__E2E__ = true
      process.env.DESKTOP_E2E = '1'
      delete process.env.DESKTOP_E2E_CHANGELOG_URL
      delete process.env.DESKTOP_E2E_UPDATES_URL

      assert.equal(getChangelogURL(), __CHANGELOG_URL__)
    })
  })

  describe('getChangeLog', () => {
    it('returns null on non-OK HTTP response', async t => {
      t.mock.method(
        globalThis,
        'fetch',
        async () => new Response('Forbidden', { status: 403 })
      )

      const result = await getChangeLog()
      assert.equal(result, null)
    })

    it('returns null when fetch rejects', async t => {
      t.mock.method(globalThis, 'fetch', async () => {
        throw new Error('network error')
      })

      const result = await getChangeLog()
      assert.equal(result, null)
    })

    it('returns null when response JSON is not an array', async t => {
      t.mock.method(globalThis, 'fetch', async () =>
        Response.json({ message: 'unexpected' }, { status: 200 })
      )

      const result = await getChangeLog()
      assert.equal(result, null)
    })

    it('returns null when changelog URL is invalid', async () => {
      const originalURL = __CHANGELOG_URL__
      Object.defineProperty(globalThis, '__CHANGELOG_URL__', {
        value: '',
        configurable: true,
        writable: true,
      })

      try {
        const result = await getChangeLog()
        assert.equal(result, null)
      } finally {
        Object.defineProperty(globalThis, '__CHANGELOG_URL__', {
          value: originalURL,
          configurable: true,
          writable: true,
        })
      }
    })

    it('returns parsed releases on HTTP 200', async t => {
      const releases = [
        {
          name: '',
          notes: ['[Fixed] Something - #1'],
          pub_date: new Date().toISOString(),
          version: '3.5.0',
        },
      ]
      t.mock.method(globalThis, 'fetch', async () =>
        Response.json(releases, { status: 200 })
      )

      const result = await getChangeLog()
      assert.deepEqual(result, releases)
    })
  })

  describe('getUserContributions', () => {
    it('returns null when changelog fetch fails', async t => {
      t.mock.method(globalThis, 'fetch', async () => {
        throw new Error('network error')
      })

      const result = await getUserContributions(false, 'octocat')
      assert.equal(result, null)
    })

    it('returns an empty array when changelog succeeds with no matching user', async t => {
      const releases = [
        {
          name: '',
          notes: ['[Fixed] Something - #1. Thanks @someoneelse!'],
          pub_date: new Date().toISOString(),
          version: '3.5.0',
        },
      ]
      t.mock.method(globalThis, 'fetch', async () =>
        Response.json(releases, { status: 200 })
      )

      const result = await getUserContributions(false, 'octocat')
      assert.deepEqual(result, [])
    })

    it('returns matching contributions when changelog succeeds', async t => {
      const releases = [
        {
          name: '',
          notes: ['[Fixed] Something - #1. Thanks @octocat!'],
          pub_date: new Date().toISOString(),
          version: '3.5.0',
        },
      ]
      t.mock.method(globalThis, 'fetch', async () =>
        Response.json(releases, { status: 200 })
      )

      const result = await getUserContributions(false, 'octocat')
      assert.equal(result?.length, 1)
    })
  })

  describe('generateReleaseSummary', () => {
    it('returns an empty array instead of throwing on HTTP 403', async t => {
      t.mock.method(
        globalThis,
        'fetch',
        async () => new Response('Forbidden', { status: 403 })
      )

      const result = await generateReleaseSummary('3.5.0')
      assert.deepEqual(result, [])
    })

    it('returns an empty array instead of throwing on empty changelog', async t => {
      t.mock.method(globalThis, 'fetch', async () =>
        Response.json([], { status: 200 })
      )

      const result = await generateReleaseSummary('3.5.0')
      assert.deepEqual(result, [])
    })

    it('returns an empty array instead of throwing when fetch rejects', async t => {
      t.mock.method(globalThis, 'fetch', async () => {
        throw new Error('offline')
      })

      const result = await generateReleaseSummary('3.5.0')
      assert.deepEqual(result, [])
    })

    it('falls back to the latest release when no newer release exists', async t => {
      const releases = [
        {
          name: '',
          notes: ['[Fixed] Current release fix - #1'],
          pub_date: new Date().toISOString(),
          version: '3.5.0',
        },
      ]
      t.mock.method(globalThis, 'fetch', async () =>
        Response.json(releases, { status: 200 })
      )

      const result = await generateReleaseSummary('3.5.0')
      assert.equal(result.length, 1)
      assert.equal(result[0].latestVersion, '3.5.0')
      assert.equal(result[0].bugfixes.length, 1)
    })

    it('returns recent releases newer than the current version', async t => {
      const releases = [
        {
          name: '',
          notes: ['[New] Newer feature - #2'],
          pub_date: new Date().toISOString(),
          version: '3.6.0',
        },
        {
          name: '',
          notes: ['[Fixed] Older fix - #1'],
          pub_date: new Date().toISOString(),
          version: '3.5.0',
        },
      ]
      t.mock.method(globalThis, 'fetch', async () =>
        Response.json(releases, { status: 200 })
      )

      const result = await generateReleaseSummary('3.5.0')
      assert.equal(result.length, 1)
      assert.equal(result[0].latestVersion, '3.6.0')
      assert.equal(result[0].enhancements.length, 1)
    })
  })
})
