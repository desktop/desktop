# Imported color themes

In **File → Options → Appearance** on Windows or **Settings → Appearance** on macOS, choose **Import theme…** and select a VS Code color theme file. Selecting an imported theme previews it. Search filters the list. Rename and delete operate on the local copy. **Reset to default** returns to the underlying Desktop theme and keeps the library. **Save** commits the preview and library edits. **Cancel** discards them.

No extra presets or extensions are installed. Reimport a file to pick up changes. Desktop stores normalized color values, names, IDs and the selected ID locally under `desktop-imported-themes-v1`. It does not retain source paths. Importing a duplicate name adds a numbered copy.

## File guide

| New file in this directory | Responsibility |
| --- | --- |
| `README.md` | Usage, maintenance and verification |
| `components/theme-picker.tsx` | Built-in and imported options, filtering, native file dialog, previews, rename and delete |
| `parsers/import-theme.ts` | Bounded local reads, include resolution, inheritance and normalization |
| `parsers/json-parser.ts` | JSON and JSONC with comments and trailing commas |
| `parsers/yaml-parser.ts` | Data-only YAML and YML |
| `adapters/vscode-adapter.ts` | VS Code workbench keys, Desktop variables and base palette inference |
| `adapters/syntax-adapter.ts` | TextMate scope prefixes mapped to Desktop syntax colors |
| `theme-types.ts`, `theme-validation.ts` | Shared contracts, name checks and color validation |
| `theme-manager.ts`, `theme-storage.ts` | Preview lifecycle, persistence, rollback and validation on reload |
| `index.ts` | Apply approved properties and restore existing inline styles |

Additional files below are relative to `app/`.

| Status | File | Responsibility |
| --- | --- | --- |
| Added | `styles/themes/_imported.scss` | Picker layout, sidebar, input, dropdown and repository tab styles |
| Added | `src/ui/repository-tabs/tab-icons.ts` | Stable randomized Octicons by local repository ID |
| Added | `test/unit/ui/imported-themes-test.tsx`, `test/unit/ui/tab-actions-test.tsx` | Parser, persistence, preview, menu and icon tests |
| Changed | `src/ui/app-theme.tsx` | Apply the selected base and imported overrides at startup and on changes |
| Changed | `src/ui/preferences/appearance.tsx`, `src/ui/preferences/preferences.tsx` | Render the picker and connect Save and Cancel |
| Changed | `styles/desktop.scss` | Load the feature stylesheet after repository tab styles |
| Changed | `src/ui/repository-tabs.tsx`, `src/ui/repository-tabs/tab-actions.tsx`, `styles/ui/_repository-tabs.scss` | Tab icons and aligned fetch and pull menu rows |
| Changed | `test/unit/ui/tab-sync-test.ts` | Stable icon assignment coverage |
| Changed | `package.json`, `package-lock.json` | Pin jsonc-parser and yaml |

## Limits and upstream updates

- Imports are local JSON, JSONC, YAML or YML definitions, up to eight files and 2 MiB combined. A relative `include` can name another theme in the same directory or a subdirectory. Use forward slashes. Parent traversal, symlinks, URLs, YAML tags and aliases are rejected. Quote YAML hex colors.
- Colors must be hex RGB, RGBA, RRGGBB or RRGGBBAA with a leading hash. Unsupported properties are skipped. The original light or dark stylesheet supplies missing colors. An explicit light or dark type wins, then background brightness, then Desktop's current theme.
- TextMate scopes are approximated with the categories supported by the diff renderer. Semantic tokens, custom fonts, extension code, CSS, external token files and native OS menus are outside this adapter.
- Check the AppTheme lifecycle, Appearance markup, Options save and dismissal paths, and stylesheet import order after upstream merges. Compare mappings with `styles/_variables.scss`, `styles/themes/_dark.scss` and `styles/ui/_diff.scss` when upstream changes token names. No diff renderer patch is needed.
- Check TypeScript with `npm run check:app`, lint with `npm run lint`, and run the relevant files with `npm run test:unit -- app/test/unit/ui/imported-themes-test.tsx app/test/unit/ui/appearance-test.tsx app/test/unit/ui/tab-actions-test.tsx app/test/unit/ui/tab-sync-test.ts`. On Node 26 add `--no-experimental-webstorage` after the npm argument separator so jsdom provides storage.
