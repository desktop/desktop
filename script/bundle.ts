import { build, context, BuildOptions, Plugin } from 'esbuild'
import { compileAsync } from 'sass'
import { readFile, writeFile } from 'fs/promises'
import { dirname, join, resolve } from 'path'
import { fileURLToPath } from 'url'
import { getReplacements } from '../app/app-info'
import { getDistArchitecture } from './dist-info'

const root = resolve(__dirname, '..')
export const outRoot = join(root, 'out')

/** Preserve Node native loading and the SDK's renderer-safe async context. */
export function desktopRuntimePlugin(
  nodeModulesRoot = join(root, 'app/node_modules'),
  platform: NodeJS.Platform = process.platform,
  arch: string = getDistArchitecture()
): Plugin {
  const targetPackage = `@koromix/koffi-${platform}-${arch}`
  const targetEntry = require.resolve(targetPackage, {
    paths: [nodeModulesRoot],
  })

  return {
    name: 'desktop-runtime',
    setup(builder) {
      // The ESM entry creates its own require, hiding native imports from bundlers.
      builder.onResolve({ filter: /^koffi(?:\/indirect)?$/ }, args =>
        args.kind === 'require-call'
          ? undefined
          : builder.resolve(args.path, {
              kind: 'require-call',
              resolveDir: args.resolveDir,
            })
      )
      builder.onResolve({ filter: /^@koromix\/koffi-/ }, args =>
        args.path === targetPackage
          ? { path: targetEntry }
          : { path: args.path, namespace: 'unused-koffi' }
      )
      builder.onLoad({ filter: /.*/, namespace: 'unused-koffi' }, () => ({
        contents:
          'throw new Error("Koffi package is not for this build target")',
      }))
      builder.onResolve({ filter: /^node:async_hooks$/ }, args =>
        /[/\\]node_modules[/\\]@github[/\\]copilot-sdk[/\\]/.test(args.importer)
          ? {
              path: join(root, 'app/src/lib/copilot/renderer-async-hooks.ts'),
            }
          : undefined
      )
      builder.onLoad({ filter: /\.node$/, namespace: 'file' }, args => ({
        contents: `import binary from ${JSON.stringify(`${args.path}?native`)}
module.exports = require(require('node:path').join(__dirname, binary))`,
        resolveDir: dirname(args.path),
      }))
      builder.onResolve({ filter: /\.node\?native$/ }, args => ({
        path: args.path.slice(0, -'?native'.length),
        namespace: 'native-file',
      }))
      builder.onLoad(
        { filter: /.*/, namespace: 'native-file' },
        async args => ({
          contents: await readFile(args.path),
          loader: 'file',
        })
      )
    },
  }
}

const sassPlugin: Plugin = {
  name: 'desktop-sass',
  setup(builder) {
    builder.onLoad({ filter: /\.scss$/ }, async args => {
      const result = await compileAsync(args.path, {
        loadPaths: [join(root, 'app/node_modules'), join(root, 'node_modules')],
        style:
          process.env.NODE_ENV === 'production' ? 'compressed' : 'expanded',
        sourceMap: true,
        sourceMapIncludeSources: true,
        silenceDeprecations: [
          'legacy-js-api',
          'import',
          'global-builtin',
          'color-functions',
          'if-function',
        ],
      })
      return {
        contents: `${
          result.css
        }\n/*# sourceMappingURL=data:application/json;base64,${Buffer.from(
          JSON.stringify(result.sourceMap)
        ).toString('base64')} */`,
        loader: 'css',
        resolveDir: dirname(args.path),
        watchFiles: result.loadedUrls
          .filter(url => url.protocol === 'file:')
          .map(url => fileURLToPath(url)),
      }
    })
  },
}

/** Create the same runtime entry points for installed and unpackaged apps. */
export function getBundleOptions(): ReadonlyArray<BuildOptions> {
  const define = Object.fromEntries(
    Object.entries(getReplacements()).map(([key, value]) => [
      key,
      typeof value === 'string' ? value : String(value),
    ])
  )
  const common: BuildOptions = {
    absWorkingDir: root,
    bundle: true,
    outdir: outRoot,
    sourcemap: 'linked',
    sourcesContent: false,
    minify: process.env.NODE_ENV === 'production',
    keepNames: true,
    target: 'es2022',
    // Chromium's dynamic import cannot resolve Node built-ins in renderers.
    supported: { 'dynamic-import': false },
    metafile: true,
    logLevel: 'info',
    assetNames: 'assets/[name]-[hash]',
    external: ['electron'],
    define,
    loader: {
      '.png': 'file',
      '.jpg': 'file',
      '.gif': 'file',
      '.ico': 'file',
      '.svg': 'file',
      '.cmd': 'file',
      '.woff': 'file',
      '.woff2': 'file',
      '.ttf': 'file',
    },
  }

  return [
    ...[
      ['main', 'app/src/main-process/main.ts', 'main'],
      ['renderer', 'app/src/ui/index.tsx', 'ui'],
      ['crash', 'app/src/crash/index.tsx', 'crash'],
      ['cli', 'app/src/cli/main.ts', 'cli'],
      [
        'copilot-sdk-host',
        'app/src/copilot-sdk-host/index.ts',
        'copilot-sdk-host',
      ],
    ].map(
      ([name, entry, kind]): BuildOptions => ({
        ...common,
        entryPoints: { [name]: entry },
        platform: 'node',
        format: name === 'renderer' || name === 'crash' ? 'iife' : 'cjs',
        mainFields: ['module', 'main'],
        define: { ...define, __PROCESS_KIND__: JSON.stringify(kind) },
        plugins: [desktopRuntimePlugin(), sassPlugin],
      })
    ),
    {
      ...common,
      entryPoints: { highlighter: 'app/src/highlighter/index.ts' },
      platform: 'browser',
      format: 'iife',
      define: { ...define, __PROCESS_KIND__: JSON.stringify('highlighter') },
      plugins: [
        {
          name: 'codemirror-worker',
          setup(builder) {
            builder.onLoad(
              {
                filter:
                  /[/\\]codemirror[/\\]addon[/\\]runmode[/\\]runmode\.node\.js$/,
              },
              async args => ({
                // The resolver supplies these aliases without Node's module cache.
                contents: (await readFile(args.path, 'utf8')).replace(
                  /^require\.cache\[.*$/gm,
                  ''
                ),
                resolveDir: dirname(args.path),
              })
            )
            builder.onResolve(
              {
                filter:
                  /^(?:codemirror|(?:\.\.\/){1,2}(?:lib\/codemirror|addon\/runmode\/runmode))$/,
              },
              () => ({
                path: require.resolve(
                  'codemirror/addon/runmode/runmode.node.js',
                  {
                    paths: [join(root, 'app')],
                  }
                ),
              })
            )
          },
        },
      ],
    },
  ]
}

/**
 * Swap in rebuilt stylesheets without reloading the page, replacing the
 * CSS hot reloading previously provided by webpack's development server.
 */
function getStylesheetReloadScript(entry: string) {
  return `<script>
(() => {
  const file = require('url').fileURLToPath(new URL('${entry}.css', location.href))
  let current = document.querySelector('link[data-desktop-stylesheet]')
  let pending
  let timer
  require('fs').watch(file, () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      pending?.remove()
      const next = current.cloneNode()
      pending = next
      next.href = '${entry}.css?' + Date.now()
      next.onload = () => {
        if (pending !== next) return
        current.remove()
        current = next
        pending = undefined
      }
      next.onerror = () => {
        if (pending !== next) return
        console.error('Could not reload stylesheet:', next.href)
        next.remove()
        pending = undefined
      }
      current.after(next)
    }, 50)
  })
})()
</script>`
}

export async function writeHTML(output: string, watch = false) {
  const template = await readFile(join(root, 'app/static/index.html'), 'utf8')
  await Promise.all(
    [
      ['index.html', 'renderer'],
      ['crash.html', 'crash'],
    ].map(([file, entry]) =>
      writeFile(
        join(output, file),
        template
          .replace(
            '</head>',
            `<link rel="stylesheet" href="${entry}.css" data-desktop-stylesheet /></head>`
          )
          .replace(
            '</body>',
            `${
              watch ? getStylesheetReloadScript(entry) : ''
            }<script src="${entry}.js"></script></body>`
          )
      )
    )
  )
}

/** Compile all processes in parallel, optionally retaining incremental contexts. */
export async function bundle(watch = false, output = outRoot) {
  const options = getBundleOptions().map(option => ({
    ...option,
    outdir: output,
  }))
  if (watch) {
    const contexts = await Promise.all(options.map(option => context(option)))
    try {
      await Promise.all(contexts.map(compiler => compiler.rebuild()))
      await writeHTML(output, true)
      await Promise.all(contexts.map(compiler => compiler.watch()))
      return async () => {
        await Promise.all(contexts.map(compiler => compiler.dispose()))
      }
    } catch (error) {
      await Promise.all(contexts.map(compiler => compiler.dispose()))
      throw error
    }
  }

  const results = await Promise.all(options.map(option => build(option)))
  await writeHTML(output)
  await writeFile(
    join(outRoot, 'bundle-meta.json'),
    JSON.stringify(results.map(result => result.metafile))
  )
  return undefined
}
