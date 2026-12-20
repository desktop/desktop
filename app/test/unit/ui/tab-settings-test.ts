import assert from 'node:assert'
import { it } from 'node:test'
import { parseTabSettings } from '../../../src/ui/repository-tabs/settings'

it('keeps valid tab choices and ignores unrelated workspace overrides', () => {
  const settings = parseTabSettings(
    JSON.stringify({
      values: {
        height: '44px',
        width: '200px',
        diffSize: '16px',
        font: 'unknown',
        close: 'On hover or focus',
      },
      theme: { name: 'Sample' },
    })
  )
  assert.deepStrictEqual(settings, {
    height: '44px',
    width: '200px',
    close: 'On hover or focus',
  })
  assert.deepStrictEqual(parseTabSettings('invalid'), {})
})
