# Building and Packaging Desktop

Electron Forge owns Desktop's package, make, and development lifecycle.
`script/forge.ts` adapts the npm commands to Forge's programmatic API, and
`script/forge-config.ts` configures its hooks, packager, and makers.

## Commands

| Command | Result |
| --- | --- |
| `npm start` | Start the development app in `dist/` with incremental compilation, packaging it first only if it doesn't exist |
| `npm run compile:dev` | Compile development bundles into `out/` |
| `npm run compile:prod` | Compile optimized bundles into `out/` |
| `npm run check:app` | Type-check the application and syntax highlighter without emitting files |
| `npm run build:dev` | Type-check and create a development app in `dist/` |
| `npm run build:prod` | Type-check and create a production app in `dist/` |
| `npm run package` | Make distribution artifacts from the already packaged app |
| `npm run start:prod` | Run an already packaged production app without rebuilding |

`DESKTOP_SKIP_PACKAGE=1 npm run build:prod` stages a self-contained app in `out/`
without packaging or signing, for unpackaged E2E tests. Compilation commands
transpile only; packaging commands also run the TypeScript checks.

## Compilation

`script/bundle.ts` uses esbuild to compile these entry points in parallel:

- `main.js`: Electron's main process
- `renderer.js`: the main React UI
- `crash.js`: the crash-reporting UI
- `highlighter.js`: the DOM-free syntax-highlighting worker
- `cli.js`: the `github` command-line interface

Build-time constants still come from `app/app-info.ts`. The Sass compiler emits
the renderer and crash stylesheets, which their generated HTML files load
locally. Every bundle has a neighboring source map. `out/bundle-meta.json`
contains esbuild's input/output metadata for bundle-size investigations and is
excluded from packaged apps.

Node and Electron built-ins remain native imports. Native `.node` files are
emitted as hashed assets and loaded with Node's `require`, avoiding filename
collisions. Only the target `@koromix/koffi-<platform>-<architecture>` package is
included; missing target packages fail the build. The Copilot SDK retains its
renderer-safe async-context replacement.

The highlighter bundles CodeMirror's DOM-free runmode implementation and its
modes into one worker. Mode initialization remains lazy, but does not require
additional chunk requests.

## Development

Forge launches the packaged development executable rather than the generic
Electron binary, preserving macOS entitlements, app identity, keychain access,
and askpass behavior. Incremental esbuild contexts write into that app's resource
directory. Stylesheet changes are applied to open windows automatically without
reloading the page. Reload the window to see renderer code changes; type `rs`
and Enter in the terminal to restart the main process. There is no HTTP dev
server, HMR middleware, or dependency on a fixed localhost port.

## Runtime resources

Forge's `generateAssets` hook stages resources using `script/forge-assets.ts`:

- bundled Git and Desktop's credential and askpass helpers
- Copilot's CLI/runtime and architecture-specific native dependencies
- `process-proxy`, `printenvz`, and platform helpers
- static resources, emoji, repository license templates, and acknowledgements

License-policy and generated-Sass checks run before packaging. The app version
still comes from `app/package.json`; release notes remain in `changelog.json`.

The target architecture is selected consistently using `TARGET_ARCH`, then
`npm_config_arch`, then the host architecture. Only x64 and arm64 are supported.
Cross-compilation requires installing the target's native dependencies first.

## Packaging and signing

Forge's packager preserves the existing `dist/<executable>-<platform>-<arch>/`
layout, executable names, bundle identifiers, protocols, icons, entitlements,
and Windows version metadata. ASAR remains disabled because Git, native modules,
and helper executables need filesystem paths.

macOS development builds are ad-hoc signed. Published builds retain keychain
setup, hardened-runtime signing, and API-key notarization. Release builds on CI
fail if notarization credentials are missing.

## Distribution artifacts

Forge's ZIP maker creates the macOS update archive. Its Squirrel maker creates
the Windows EXE, MSI, full NuGet package, and (for production/beta) delta package.
Squirrel retains the existing product identity, bypass-staggered-release URL,
installer artwork, and Azure Trusted Signing configuration.

The `postMake` hook in `script/forge-makers.ts` copies these outputs to the
existing release-service filenames at the root of `dist/`, adds architecture
suffixes to NuGet packages, updates their `RELEASES` entries, and writes bundle
size and bundle hash metadata. Maker intermediates remain in `dist/make/`.

Linux app packaging remains available; distribution makers are maintained by
the [`shiftkey/desktop`](https://github.com/shiftkey/desktop) fork.
