# Copilot assisted commit

The Changes sidebar exposes Copilot assisted commit mode via a split dropdown on the commit button (`.commit-button-dropdown`) once an eligible signed-in account and the Copilot runtime are available.

## Sub-features

- `assisted-commit-dropdown` replaces `.commit-button` with `.commit-button-dropdown` (wrapping `.invoke-button` and `.dropdown-button` with `aria-label="Choose how to commit"`) when `changesState.assistedCommitAvailable` is `true` and preview features are enabled.
- `assisted-commit-mode-switch` opens the split-button menu (`button[aria-label="Choose how to commit"]`) to switch between `Commit` (`manual`) and `Commit with Copilot` (`copilot`), persisting `commit-mode-${repository.id}` in `localStorage`.
- `assisted-commit-availability-gate` requires a signed-in account with `isCopilotDesktopEnabled === true`, non-`no_access` license, non-empty token, `enableCopilotAssistedCommit()` (`GITHUB_DESKTOP_PREVIEW_FEATURES=1` in production builds), and the bundled Copilot runtime.

## How to get to it (user POV)

- Open a repository with at least one changed file on the `Changes` tab while signed into a Copilot-eligible account (with preview features enabled in production builds).
- Look at the primary commit control at the bottom of the Changes sidebar: `.commit-button-dropdown` replaces the standalone `.commit-button`, exposing `.invoke-button` and the chevron `.dropdown-button` (`aria-label="Choose how to commit"`). The commit description toolbar independently shows the Copilot button (`.copilot-button` using `octicons.copilot`) when `account.isCopilotDesktopEnabled === true`.
- Click `button[aria-label="Choose how to commit"]` and choose `"Commit with Copilot"` or `"Commit"`.

## Driving it with control-desktop.mjs

Preconditions:

- Unpackaged app built with `npm run test:e2e:build:unpackaged`.
- Instance launched with preview features enabled: `.github/skills/verify-desktop/scripts/control-desktop.mjs launch --preview-features`, healthy via `doctor`, and onboarding completed via `complete-welcome`.
- **Authenticated prerequisite:** Bare `control-desktop.mjs` runs signed-out (so `.commit-button` renders without `.commit-button-dropdown`). Reaching Copilot assisted commit mode requires a Playwright driver script over the run's CDP endpoint that stubs `keytar.node` in-memory via `context.addInitScript` intercepting `process.dlopen`, seeds `localStorage.users` with a `*.ghe.com` endpoint, and intercepts `/user`, `/user/emails`, `/graphql` (returning `isCopilotDesktopEnabled: true` and a valid license), and `/desktop_internal/features` via `context.route(...)`.

- **Verify unauthenticated baseline.** Confirm `.commit-button` is shown and `.commit-button-dropdown` is absent when signed out: `.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector '[aria-label="Create commit"] .commit-button'`.
- **Refresh status after mocked account hydration.** After authenticating via Playwright (`addInitScript` + `context.route` + `page.reload()`), trigger a status reload with `.github/skills/verify-desktop/scripts/control-desktop.mjs refresh` (note: on branches without `AssistedCommitContext.refreshAvailability()`, `assistedCommitAvailable` is recomputed inside `_loadStatus()`).
- **Switch commit mode.** Wait for the split dropdown and choose `"Commit with Copilot"`: `.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector '.commit-button-dropdown'`, `.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector 'button[aria-label="Choose how to commit"]'`, and `.github/skills/verify-desktop/scripts/control-desktop.mjs click --text 'Commit with Copilot'`.
- **Capture proof.** Record an MP4 (`control-desktop.mjs record --path <evidenceDir>/assisted-commit-dropdown.mp4 --duration-ms 5000 --fps 4`) or before/after screenshots (`screenshot`) and ARIA snapshots (`snapshot`).

## Gotchas

- **Never use `security` CLI or real `keytar.node`:** macOS Keychain prompts interactively for a password and stalls unattended verification runs. Always use an in-memory `process.dlopen` stub for `keytar.node` with isolated `HOME`. Note also that `getAssistedCommitClientEnvironment()` filters env vars and does not forward `COPILOT_DISABLE_KEYTAR` to the Copilot SDK runtime on this branch.
- **`--preview-features` is mandatory in unpackaged builds:** `test:e2e:build:unpackaged` sets `RELEASE_CHANNEL=production`, which disables `enableCopilotAssistedCommit()` unless `GITHUB_DESKTOP_PREVIEW_FEATURES=1` is set.
- **Use a `*.ghe.com` fake endpoint:** `fetchUserCopilotInfo()` skips GHES endpoints (`isGHES(endpoint)`). Non-`github.com` / non-`*.ghe.com` fake URLs silently skip the Copilot GraphQL query and leave `isCopilotDesktopEnabled` `undefined`.
- **Two different UI gates:** The commit-message button (`.copilot-button`) reads `account.isCopilotDesktopEnabled` directly, whereas `.commit-button-dropdown` reads `changesState.assistedCommitAvailable`. Seeing `.copilot-button` alone does not prove `.commit-button-dropdown` is available.
- **Temp worktree & hunk splitting:** Assisted commits execute in a temporary worktree and update `HEAD` only at the end—do not poll `git rev-list --count HEAD` mid-run to detect intermediate commits. To create 2 separate hunks within a single file, keep at least 8 unchanged lines between edits.
