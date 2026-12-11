import assert from 'node:assert/strict'
import { it } from 'node:test'
import { build, context } from 'esbuild'
import { readFile, writeFile } from 'fs/promises'
import { join } from 'path'
import { fileURLToPath, pathToFileURL } from 'url'
import { runInNewContext } from 'vm'
import { getBundleOptions, writeHTML } from './bundle'
import { IHighlightRequest } from '../app/src/lib/highlighter/types'
import { createTempDirectory } from '../app/test/helpers/temp'

it(
  'rebuilds styles when an imported Sass file changes',
  { timeout: 30000 },
  async t => {
    const root = await createTempDirectory(t)
    await Promise.all([
      writeFile(join(root, 'index.ts'), "import './style.scss'"),
      writeFile(
        join(root, 'style.scss'),
        "@use './variables'; body { color: variables.$color; }"
      ),
      writeFile(join(root, '_variables.scss'), '$color: red;'),
    ])
    let buildComplete: (() => void) | undefined
    const options = getBundleOptions()[1]
    const compiler = await context({
      ...options,
      entryPoints: { renderer: join(root, 'index.ts') },
      outdir: join(root, 'output'),
      minify: false,
      plugins: [
        ...(options.plugins ?? []),
        {
          name: 'observe-rebuilds',
          setup(builder) {
            builder.onEnd(() => buildComplete?.())
          },
        },
      ],
    })
    t.after(() => compiler.dispose())
    const firstBuild = new Promise<void>(resolve => {
      buildComplete = resolve
    })
    await compiler.watch()
    await firstBuild
    assert.match(
      await readFile(join(root, 'output/renderer.css'), 'utf8'),
      /red/
    )
    const rebuild = new Promise<void>(resolve => {
      buildComplete = resolve
    })
    await writeFile(join(root, '_variables.scss'), '$color: blue;')
    await rebuild
    assert.match(
      await readFile(join(root, 'output/renderer.css'), 'utf8'),
      /blue/
    )
  }
)

it('reloads stylesheets in watched development HTML only', async t => {
  const root = await createTempDirectory(t)
  const parser = new DOMParser()
  const inlineScriptSelector = 'script:not([src])'
  await writeHTML(root)
  const packagedHTML = await readFile(join(root, 'index.html'), 'utf8')
  assert.equal(
    parser
      .parseFromString(packagedHTML, 'text/html')
      .querySelector(inlineScriptSelector),
    null
  )

  await writeHTML(root, true)
  const html = await readFile(join(root, 'index.html'), 'utf8')
  const document = parser.parseFromString(html, 'text/html')
  const script = document.querySelector(inlineScriptSelector)?.textContent
  assert.ok(script)

  let onChange: (() => void) | undefined
  let watchedFile: string | undefined
  let version = 0
  runInNewContext(script, {
    URL,
    location: { href: pathToFileURL(join(root, 'index.html')).href },
    document,
    clearTimeout,
    setTimeout: (callback: () => void) => callback(),
    Date: { now: () => ++version },
    require: (name: string) =>
      name === 'url'
        ? { fileURLToPath }
        : {
            watch: (file: string, callback: () => void) => {
              watchedFile = file
              onChange = callback
            },
          },
  })

  assert.equal(watchedFile, join(root, 'renderer.css'))
  assert.ok(onChange)
  const stylesheets = () =>
    [...document.querySelectorAll('link[data-desktop-stylesheet]')].map(link =>
      link.getAttribute('href')
    )
  const getReplacement = (version: number) => {
    const link = document.querySelector(`link[href="renderer.css?${version}"]`)
    assert.ok(link)
    return link
  }

  onChange()
  const first = getReplacement(1)
  onChange()
  const second = getReplacement(2)
  first.dispatchEvent(new window.Event('load'))
  assert.deepEqual(stylesheets(), ['renderer.css', 'renderer.css?2'])
  second.dispatchEvent(new window.Event('load'))
  assert.deepEqual(stylesheets(), ['renderer.css?2'])

  onChange()
  getReplacement(3).dispatchEvent(new window.Event('error'))
  assert.deepEqual(stylesheets(), ['renderer.css?2'])
  onChange()
  getReplacement(4).dispatchEvent(new window.Event('load'))
  assert.deepEqual(stylesheets(), ['renderer.css?4'])
})

it('scopes unminified renderer variables away from read-only window properties', async () => {
  for (const options of getBundleOptions().slice(1, 3)) {
    const result = await build({
      ...options,
      entryPoints: undefined,
      stdin: {
        contents: 'var history = 42; globalThis.bundleValue = history',
      },
      minify: false,
      write: false,
      sourcemap: false,
    })
    const script = result.outputFiles.find(file => file.path.endsWith('.js'))
    assert.ok(script)
    const window = Object.defineProperty(
      { bundleValue: undefined },
      'history',
      { get: () => 'browser history' }
    )
    runInNewContext(script.text, window)
    assert.equal(window.bundleValue, 42)
  }
})

it('highlights composite and external modes without Node or DOM globals', async () => {
  const options = getBundleOptions().find(
    option => option.platform === 'browser'
  )
  assert.ok(options)
  const result = await build({ ...options, write: false, sourcemap: false })
  const script = result.outputFiles.find(file =>
    file.path.endsWith('highlighter.js')
  )
  assert.ok(script)
  let response: unknown
  const worker: {
    onmessage?: (event: { data: IHighlightRequest }) => Promise<void>
    postMessage: (tokens: unknown) => void
  } = {
    onmessage: undefined,
    postMessage: tokens => {
      response = tokens
    },
  }
  runInNewContext(script.text, worker)
  assert.ok(worker.onmessage)
  for (const [extension, text] of [
    ['.js', 'const answer = 42'],
    ['.jsx', 'const view = <div>Hello</div>'],
    ['.vue', '<template><div>Hello</div></template>'],
    ['.zig', 'const answer: u32 = 42;'],
  ]) {
    response = undefined
    await worker.onmessage({
      data: {
        basename: `example${extension}`,
        extension,
        contentLines: [text],
        tabSize: 4,
        lines: [0],
        addModeClass: true,
      },
    })
    assert.ok(response)
    assert.notDeepEqual(response, {}, `Expected syntax tokens for ${extension}`)
  }
})
