---
name: verify-desktop
description: >-
  Launch, doctor, drive, and capture real proof from the GitHub Desktop
  Electron application using an isolated unpackaged build over CDP/Playwright.
  Use when verifying user-facing desktop UI behavior, Git workflows, dialogs, or
  regressions against the real running app instead of unit/JSDOM proxies.
---

# Verify GitHub Desktop

Drive the real GitHub Desktop Electron application (`out/main.js`) in an isolated per-run sandbox using `.github/skills/verify-desktop/scripts/control-desktop.mjs`.

- **Primary surface:** Electron desktop UI (React renderer in `#desktop-app-container`, main process IPC, native menus).
- **Secondary surfaces:** Bundled `github` CLI (`app/src/cli/main.ts`) and local Git repository side effects via `dugite`.
- **Isolation:** Every run gets a unique `--user-data-dir`, isolated `GIT_CONFIG_GLOBAL`/`GIT_CONFIG_SYSTEM`/`XDG_CONFIG_HOME`, disabled SSH (`SSH_AUTH_SOCK=""`, `GIT_SSH_COMMAND=false`), a free local CDP port on `127.0.0.1`, and a disposable seeded Git repository. Multiple verification runs can execute concurrently without colliding with each other or the user's real GitHub Desktop session.

Read [the feature map](./features/README.md) before driving a feature.

## Launch

Ensure dependencies are installed (`npm ci`) and build the unpackaged app once (or after source edits):

```bash
npm run test:e2e:build:unpackaged
```

This produces `out/main.js` and `out/renderer.js` with `NODE_ENV=production` and `DESKTOP_SKIP_PACKAGE=1` (no webpack dev server port 3000 conflict).

Then launch an isolated instance from an empty data directory with a seeded local Git repository (`README.md` committed + untracked `verify-change.txt`):

```bash
.github/skills/verify-desktop/scripts/control-desktop.mjs launch
```

Optional flags:

- `--run-id <id>` sets a deterministic run identifier (otherwise a random hex ID is generated and stored in `/tmp/desktop-verify-current`).
- `--evidence-dir <dir>` overrides where proof artifacts are written (default: `/tmp/desktop-verify-evidence-<run-id>`).
- `--no-seed` skips creating/opening the disposable Git repository.
- `--preview-features` sets `GITHUB_DESKTOP_PREVIEW_FEATURES=1` so beta/preview features (such as Copilot assisted commits) are enabled in the `RELEASE_CHANNEL=production` unpackaged build.

**Ready condition:** `launch` does not return until the Electron CDP endpoint responds on `127.0.0.1:<cdpPort>` AND `#desktop-app-container` has mounted (`innerHTML.length > 100`). It prints JSON containing `runId`, `pid`, `cdpPort`, `repoDir`, `evidenceDir`, and `buildMtimeMs`.

For journeys that start after onboarding, complete the first-run welcome screen and confirm the seeded repo is open:

```bash
.github/skills/verify-desktop/scripts/control-desktop.mjs complete-welcome
```

## Doctor

Run this read-only health check before driving or whenever anything looks off:

```bash
.github/skills/verify-desktop/scripts/control-desktop.mjs doctor
```

It verifies:

1. The exact `pid` started by this run is alive.
2. `http://127.0.0.1:<cdpPort>/json/version` is reachable and owned by this run.
3. `out/main.js` mtime matches the build launched (catches stale instances after a rebuild).
4. `#desktop-app-container` is mounted and `dialog#app-error` is not visible.
5. The seeded `repoDir` exists.

Exits `0` with `"healthy": true` when safe to drive; exits `1` otherwise. Never drive an instance that `doctor` flags unhealthy or that was not launched by this skill.

## Drive

Drive the running app with `control-desktop.mjs` subcommands (prefer ARIA roles/names and stable IDs over coordinates or tab order):

```bash
# Click by ARIA role/name or CSS selector
.github/skills/verify-desktop/scripts/control-desktop.mjs click --role button --name "Finish"
.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector '[aria-label="Create commit"] .commit-button'

# Fill standard or React-controlled inputs (--react uses the native setter + input/change events)
.github/skills/verify-desktop/scripts/control-desktop.mjs fill --selector 'input[placeholder="Your Name"]' --value "GitHub Desktop Verify"
.github/skills/verify-desktop/scripts/control-desktop.mjs fill --selector '#create-branch input' --first --value "verify-branch" --react

# Trigger Electron menu events (same mechanism as app/test/e2e/app-launch.e2e.ts)
.github/skills/verify-desktop/scripts/control-desktop.mjs menu show-about
.github/skills/verify-desktop/scripts/control-desktop.mjs menu show-preferences

# Wait for visible/hidden state or text content
.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector '.diff-container' --contains "This file should appear in the changes list."

# Run git in the isolated seeded repository to verify real on-disk side effects
.github/skills/verify-desktop/scripts/control-desktop.mjs git -- log -1 --pretty=%s
.github/skills/verify-desktop/scripts/control-desktop.mjs git -- status --short
.github/skills/verify-desktop/scripts/control-desktop.mjs git -- branch --show-current
```

For full-suite Playwright E2E smoke specs (`app/test/e2e/app-launch.e2e.ts`), use `npm run test:e2e:run:unpackaged`. Do not leave temporary `*.e2e.ts` files in `app/test/e2e/`.

## Evidence

Store all proof artifacts under the run's `evidenceDir` (`/tmp/desktop-verify-evidence-<run-id>/` or `--evidence-dir`):

```bash
.github/skills/verify-desktop/scripts/control-desktop.mjs snapshot --path /tmp/desktop-verify-evidence-<run-id>/changes-before.aria.txt
.github/skills/verify-desktop/scripts/control-desktop.mjs screenshot --path /tmp/desktop-verify-evidence-<run-id>/changes-after.png
.github/skills/verify-desktop/scripts/control-desktop.mjs record --path /tmp/desktop-verify-evidence-<run-id>/demo.mp4 --duration-ms 4000 --fps 4
```

Proof standards:

- Exercise the real user path (UI controls, dialogs, menu events), not internal store setters or test-only endpoints.
- Capture both the user action / pre-state and the resulting state, not only a final screenshot.
- Pair visible UI proof (ARIA snapshot + PNG screenshot, or MP4 recording for timing/transition proofs) with real side-effect proof via `control-desktop.mjs git -- ...` (commit message, working tree status, current branch) or persisted state after reopening a dialog/view.
- Never mock internal app logic; only external OS/network boundaries (such as `DESKTOP_E2E_UPDATES_URL`, fake API routes, or an in-memory `keytar.node` stub) are isolated.

## Authenticated & Startup-Race Scenarios

When verifying features that require a signed-in GitHub account, Copilot entitlements, or cold-start ordering (such as `accountsStore.refresh()` vs `_loadStatus()`):

- **Never touch macOS Keychain:** Never invoke `security add-generic-password` or let the app call real `keytar.node` against the user's Keychain—doing so triggers interactive macOS password prompts and breaks unattended verification. Instead, stub `keytar.node` completely in-memory via Playwright `context.addInitScript(...)` intercepting `process.dlopen` while keeping `HOME` isolated in `/tmp`.
- **Enable preview features:** `npm run test:e2e:build:unpackaged` builds with `RELEASE_CHANNEL=production`. Launch with `--preview-features` (`GITHUB_DESKTOP_PREVIEW_FEATURES=1`) when verifying beta/preview features like Copilot assisted commits.
- **Mock API & Copilot GraphQL routes:** `fetchUserCopilotInfo()` skips GHES (`isGHES(endpoint)`), so fake account endpoints must use a `*.ghe.com` hostname (for example `https://api.verify-<runId>.ghe.com`) and intercept `/user`, `/user/emails`, `/graphql`, and `/desktop_internal/features` via Playwright `context.route(...)`.
- **Test cold-start races via reload:** Complete onboarding and seed persisted `localStorage` (`users`) + IndexedDB state, then install `context.addInitScript` + delayed `context.route(...)` handlers and call `page.reload()` to reproduce real startup ordering deterministically.

## Cleanup

Always tear down the instance you launched, even after a failed step:

```bash
.github/skills/verify-desktop/scripts/control-desktop.mjs cleanup
```

- Kills **only** the exact `pid` recorded in `/tmp/desktop-verify-<run-id>/state.json` (`SIGTERM`, then `SIGKILL` after 5s). Never kills by process name (`pkill`/`killall`).
- Removes `/tmp/desktop-verify-<run-id>/` (user-data, fake home, seeded repo, Electron log, state file).
- **Preserves `evidenceDir`** (`/tmp/desktop-verify-evidence-<run-id>/` or custom `--evidence-dir`) so proof artifacts survive teardown.

## Helpers

| Helper | Path | Invocation |
|---|---|---|
| `control-desktop.mjs` | `.github/skills/verify-desktop/scripts/control-desktop.mjs` | Executable Node ESM script. Run `--help` for all commands (`launch`, `doctor`, `complete-welcome`, `click`, `fill`, `press`, `wait`, `menu`, `snapshot`, `screenshot`, `record`, `git`, `cleanup`). |
