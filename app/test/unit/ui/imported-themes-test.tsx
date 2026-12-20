import assert from 'node:assert'
import { describe, it } from 'node:test'
import { mkdtemp, writeFile, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import * as React from 'react'
import { render, screen, fireEvent } from '../../helpers/ui/render'
import { AppTheme } from '../../../src/ui/app-theme'
import { ApplicationTheme } from '../../../src/ui/lib/application-theme'
import { ThemePicker } from '../../../src/ui/custom/themes/components/theme-picker'
import { importTheme } from '../../../src/ui/custom/themes/parsers/import-theme'
import { parseJSONTheme } from '../../../src/ui/custom/themes/parsers/json-parser'
import { parseYAMLTheme } from '../../../src/ui/custom/themes/parsers/yaml-parser'
import { adaptColors } from '../../../src/ui/custom/themes/adapters/vscode-adapter'
import {
  ThemeManager,
  themeManager,
} from '../../../src/ui/custom/themes/theme-manager'

const sample = {
  id: 'e0351c9b-58de-4586-a14e-e83be07b3715',
  name: 'Test dark',
  base: 'dark' as const,
  colors: { 'background-color': '#123456' },
}
function memoryStorage() {
  let value: string | null = null
  return {
    getItem: () => value,
    setItem: (_: string, data: string) => {
      value = data
    },
  }
}

describe('VS Code theme input', () => {
  it('parses plain JSON, comments, BOMs and trailing commas', () => {
    for (const text of ['{"name":"a"}', '\uFEFF{/*ok*/"name":"a",//ok\n}']) {
      assert.equal(JSON.stringify(parseJSONTheme(text)), '{"name":"a"}')
    }
    assert.throws(() => parseJSONTheme('{oops}'))
  })
  it('reads YAML data and rejects tags, aliases, duplicate keys and broken documents', () => {
    assert.deepEqual(parseYAMLTheme('colors:\n  editor.background: "#abc"'), {
      colors: { 'editor.background': '#abc' },
    })
    for (const text of [
      'a: !custom x',
      'a: !!js/function x',
      'a: &ref [1]\nb: *ref',
      'a: 1\na: 2',
      'a: [',
    ]) {
      assert.throws(() => parseYAMLTheme(text))
    }
  })
  it('maps supported tokens and leaves unsafe or unsupported properties unset', () => {
    const c = adaptColors({
      'editor.foreground': '#abcd',
      'titleBar.activeBackground': '#112233',
      'tab.activeBorder': '#f00',
      'sideBar.background': '#123',
      'diffEditor.removedTextBackground': '#ff000044',
      'button.background': 'url(evil)',
      'input.foreground': '#000; color: red',
      bad: '#abc',
    })
    assert.equal(c['toolbar-background-color'], '#112233')
    assert.equal(c['tab-bar-active-color'], '#f00')
    assert.equal(c['custom-sidebar-bg'], '#123')
    assert.equal(c['diff-text-color'], '#abcd')
    assert.equal(c['diff-delete-inner-background-color'], '#ff000044')
    assert.equal(c['button-background'], undefined)
    assert.equal(c['custom-input-fg'], undefined)
    assert.equal(c.bad, undefined)
  })
  it('resolves inherited JSONC, YAML, YML and JSON with child precedence', async t => {
    const dir = await mkdtemp(join(tmpdir(), 'desktop-theme-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    await writeFile(
      join(dir, 'base.jsonc'),
      '{// base\n"colors":{"editor.background":"#101010","button.background":"#fff",},"tokenColors":[{"scope":"comment.line, keyword","settings":{"foreground":"#abcd"}}]}'
    )
    await writeFile(
      join(dir, 'parent.yaml'),
      'include: ./base.jsonc\ncolors:\n  button.background: "#123"'
    )
    await writeFile(join(dir, 'next.yml'), 'include: parent.yaml\nname: next')
    await writeFile(
      join(dir, 'child.json'),
      JSON.stringify({
        name: 'Child',
        include: 'next.yml',
        tokenColors: [
          { scope: ['keyword.control'], settings: { foreground: '#fed' } },
        ],
      })
    )
    const theme = await importTheme(join(dir, 'child.json'))
    assert.equal(theme.base, 'dark')
    assert.equal(theme.name, 'Child')
    assert.equal(theme.colors['syntax-comment-color'], '#abcd')
    assert.equal(theme.colors['syntax-keyword-color'], '#fed')
    assert.equal(theme.colors['button-background'], '#123')
    for (const include of [
      './child.json',
      '../outside.json',
      'https://host/file.json',
      'file:///c:/file.json',
      'a.txt',
      '\\\\host\\share.json',
    ]) {
      await writeFile(join(dir, 'child.json'), JSON.stringify({ include }))
      await assert.rejects(
        importTheme(join(dir, 'child.json')),
        /Includes|Circular/
      )
    }
    await writeFile(
      join(dir, 'child.json'),
      '{"colors":{"editor.background":"var(--example)"}}'
    )
    await assert.rejects(
      importTheme(join(dir, 'child.json')),
      /No supported colors/
    )
  })
})

describe('Theme library', () => {
  it('persists imports and renames, rolls back previews, and restores the original after deletion', () => {
    const storage = memoryStorage()
    const manager = new ThemeManager(storage)
    manager.add(sample)
    manager.rename('Ocean')
    manager.commit()
    const restarted = new ThemeManager(storage)
    assert.equal(restarted.current?.name, 'Ocean')
    restarted.select(null)
    assert.equal(restarted.current, undefined)
    restarted.cancel()
    assert.equal(restarted.library.selected, sample.id)
    restarted.remove()
    restarted.commit()
    assert.deepEqual(new ThemeManager(storage).library, {
      themes: [],
      selected: null,
    })
  })
  it('filters untrusted saved properties and tolerates malformed storage', () => {
    const storage = memoryStorage()
    storage.setItem('', 'bad')
    assert.equal(new ThemeManager(storage).current, undefined)
    storage.setItem(
      '',
      JSON.stringify({
        themes: [
          {
            ...sample,
            colors: {
              ...sample.colors,
              other: '#abc',
              'text-color': 'url(test)',
            },
          },
        ],
        selected: sample.id,
      })
    )
    assert.deepEqual(new ThemeManager(storage).current?.colors, sample.colors)
  })
  it('previews the imported palette, filters the picker and restores native variables', async t => {
    const electron = await import('electron')
    const send = electron.ipcRenderer.send
    electron.ipcRenderer.send = () => {}
    t.after(() => {
      electron.ipcRenderer.send = send
    })
    themeManager.add(sample)
    const view = render(
      <>
        <AppTheme theme={ApplicationTheme.Light} />
        <ThemePicker
          nativeTheme={ApplicationTheme.Light}
          builtIns={[ApplicationTheme.Light, ApplicationTheme.Dark]}
          onNativeChange={() => {}}
        >
          <span>Original</span>
        </ThemePicker>
      </>
    )
    try {
      assert.ok(document.body.classList.contains('theme-dark'))
      assert.equal(
        document.body.style.getPropertyValue('--background-color'),
        '#123456'
      )
      fireEvent.change(screen.getByLabelText('Search themes'), {
        target: { value: 'ocean' },
      })
      assert.ok(screen.getByText('No matches'))
      fireEvent.click(screen.getByText('Reset to default'))
      assert.ok(document.body.classList.contains('theme-light'))
      assert.equal(
        document.body.style.getPropertyValue('--background-color'),
        ''
      )
      fireEvent.change(screen.getByLabelText('Color theme'), {
        target: { value: sample.id },
      })
      assert.ok(document.body.classList.contains('theme-dark'))
      fireEvent.click(screen.getByText('Rename'))
      fireEvent.change(screen.getByLabelText('Theme name'), {
        target: { value: 'Evening' },
      })
      fireEvent.click(screen.getByText('Update name'))
      assert.equal(themeManager.current?.name, 'Evening')
      fireEvent.click(screen.getByText('Delete'))
      fireEvent.click(screen.getByText('Confirm delete'))
      assert.equal(themeManager.library.themes.length, 0)
      assert.ok(document.body.classList.contains('theme-light'))
    } finally {
      view.unmount()
      themeManager.cancel()
    }
  })
})
