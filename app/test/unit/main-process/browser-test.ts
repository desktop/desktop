import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { shell } from 'electron'
import { openInBrowser } from '../../../src/main-process/shell'

describe('opening URLs in the browser', () => {
  it('opens HTTP and HTTPS destinations, including Enterprise hosts', async t => {
    const openExternal = t.mock.method(shell, 'openExternal', async () => {})
    for (const url of [
      'https://github.com/desktop/desktop',
      'http://github.example.test:8080/repo?tab=checks#details',
      'HTTPS://GITHUB.EXAMPLE.TEST/pull/1',
    ]) {
      assert.equal(await openInBrowser(url), true)
      assert.equal(
        openExternal.mock.calls.at(-1)?.arguments[0],
        new URL(url).href
      )
    }
    assert.equal(openExternal.mock.callCount(), 3)
  })

  it('does not dispatch non-web protocols or invalid URLs', async t => {
    const openExternal = t.mock.method(shell, 'openExternal', async () => {})
    const warning = t.mock.method(log, 'warn', () => {})
    const invalidURLs = [
      'https-test://example.test',
      'file:///tmp/document.txt',
      'mailto:help@example.test',
      'javascript:void(0)',
      'data:text/plain,example',
      'https%3A//example.test',
      '//example.test/path',
      '/tmp/document.txt',
      'https://',
      'https://user:password@example.test',
      'https://example.test/\npath',
      'https://example.test/\u0000path',
      'https://example.test/\u00a0path',
    ]
    for (const url of invalidURLs) {
      assert.equal(await openInBrowser(url), false, url)
    }
    assert.equal(openExternal.mock.callCount(), 0)
    assert.equal(warning.mock.callCount(), invalidURLs.length)
  })

  it('reports operating system dispatch failures', async t => {
    const error = new Error('No browser available')
    t.mock.method(shell, 'openExternal', async () => {
      throw error
    })
    const logged = t.mock.method(log, 'error', () => {})

    assert.equal(await openInBrowser('https://example.test'), false)
    assert.equal(logged.mock.callCount(), 1)
  })
})
