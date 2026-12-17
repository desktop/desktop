import assert from 'node:assert'
import { it } from 'node:test'
import { shell } from '../../../src/lib/app-shell'
import { defaultTerminalOptions } from '../../../src/ui/terminal'

it('opens a terminal hyperlink in the default browser once confirmed', t => {
  const openExternal = t.mock.method(shell, 'openExternal', async () => true)
  const confirm = t.mock.method(window, 'confirm', () => false)
  const range = { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } }
  const activate = defaultTerminalOptions.linkHandler?.activate
  activate?.(new MouseEvent('click'), 'https://a.b', range)
  assert.equal(openExternal.mock.callCount(), 0)
  confirm.mock.mockImplementation(() => true)
  activate?.(new MouseEvent('click'), 'https://a.b', range)
  const opened = openExternal.mock.calls.map(c => c.arguments)
  assert.deepEqual(opened, [['https://a.b']])
  const prompt = `Do you want to navigate to https://a.b?\n\nWARNING: This link could potentially be dangerous`
  const prompts = confirm.mock.calls.map(c => c.arguments[0])
  assert.deepEqual(prompts, [prompt, prompt])
})
