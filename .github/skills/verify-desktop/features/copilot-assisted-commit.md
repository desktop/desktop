# Copilot assisted commit

The Changes sidebar exposes Copilot assisted commit mode via a split dropdown on the commit button (`.commit-button-dropdown`) once an eligible signed-in account and the Copilot runtime are available.

## Sub-features

- `assisted-commit-dropdown` renders `.commit-button-dropdown` beside `.commit-button` when `changesState.assistedCommitAvailable` is `true` and preview features are enabled.
- `assisted-commit-mode-switch` switches between manual commit mode and Copilot assisted commit mode (persisting `commitMode`).
- `assisted-commit-startup-refresh` updates `assistedCommitAvailable` immediately when `accountsStore.refresh()` resolves after initial `_loadStatus()`, without requiring user interaction.

## How to get to it (user POV)

- Open a repository with at least one changed file on the `Changes` tab while signed into a Copilot-eligible account (with preview features enabled in production builds).
- Look at the primary commit button at the bottom of the Changes sidebar: a chevron dropdown button (`.commit-button-dropdown`) appears on the right side of `.commit-button`, alongside the Copilot sparkle icon (`.copilot-button`) in the commit description toolbar.
- Click `.commit-button-dropdown` to switch between manual commit mode and Copilot assisted commit mode.

## Driving it with control-desktop.mjs

Preconditions:

- Unpackaged app built with `npm run test:e2e:build:unpackaged`.
- Instance launched with preview features enabled: `.github/skills/verify-desktop/scripts/control-desktop.mjs launch --preview-features`, healthy via `doctor`, and onboarding completed via `complete-welcome`.
- Authenticated state mocked without touching macOS Keychain: stub `keytar.node` in-memory via Playwright `context.addInitScript` intercepting `process.dlopen`, seed `localStorage.users` with a `*.ghe.com` endpoint, and intercept `/user`, `/user/emails`, `/graphql` (returning `isCopilotDesktopEnabled: true` and a valid license type), and `/desktop_internal/features` via `context.route(...)`.

- **Simulate cold-start account refresh race.** Reload the page (`page.reload()`) with a deliberate delay (e.g. 1500ms) on `/graphql` so `_loadStatus()` finishes before `accountsStore.refresh()`.
- **Verify immediate dropdown appearance with zero interaction.** Wait for `/graphql` to resolve and assert `.commit-button-dropdown` becomes visible (`control-desktop.mjs wait --selector '.commit-button-dropdown'`) without clicking or typing anywhere in the app.
- **Capture transition proof.** Record an MP4 covering pre-refresh and post-refresh states (`control-desktop.mjs record --path <evidenceDir>/assisted-commit-dropdown.mp4 --duration-ms 5000 --fps 4`) or before/after screenshots (`screenshot`) and ARIA snapshots (`snapshot`).

## Gotchas

- **Never use `security` CLI or real `keytar.node`:** macOS Keychain prompts interactively for a password and stalls unattended verification runs. Always use an in-memory `process.dlopen` stub for `keytar.node` with isolated `HOME`.
- **`--preview-features` is mandatory in unpackaged builds:** `test:e2e:build:unpackaged` sets `RELEASE_CHANNEL=production`, which hides `enableCopilotAssistedCommit()` unless `GITHUB_DESKTOP_PREVIEW_FEATURES=1` is set.
- **Use a `*.ghe.com` fake endpoint:** `fetchUserCopilotInfo()` skips GHES endpoints (`isGHES(endpoint)`). Non-`github.com` / non-`*.ghe.com` fake URLs will silently skip the Copilot GraphQL query and keep `isCopilotDesktopEnabled` `undefined`.
- **Two different UI gates:** The commit-message sparkle button (`.copilot-button`) reads `account.isCopilotDesktopEnabled` directly, whereas `.commit-button-dropdown` reads `changesState.assistedCommitAvailable`. Seeing `.copilot-button` alone does not prove `.commit-button-dropdown` is available.
