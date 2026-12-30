---
name: verify-desktop
description: >-
  Launch, doctor, drive, and capture real proof from the GitHub Desktop
  Electron application using an isolated unpackaged build over CDP/Playwright.
  Use when verifying user-facing desktop UI behavior, Git workflows, dialogs, or
  regressions against the real running app instead of unit/JSDOM proxies.
---

# Verify GitHub Desktop

Drive the real GitHub Desktop Electron application (`out/main.js`) in an isolated per-run sandbox using `.github/skills/verify-desktop/scripts/control-desktop.mjs` (backed by a persistent Playwright `_electron` main-process daemon `desktop-daemon.mjs` and built-in local mock servers `mock-servers.mjs`).

- **Primary surface:** Electron desktop UI (React renderer in `#desktop-app-container`, main process IPC, native application menus, native right-click context menus).
- **Secondary surfaces:** Bundled `github` CLI (`app/src/cli/main.ts`) and local Git repository side effects via `dugite`.
- **Isolation:** Every run gets a short isolated run directory (`<tmpdir>/dv-<runId>` to avoid Windows `MAX_PATH` issues), unique `--user-data-dir`, isolated `HOME`/`USERPROFILE`/`APPDATA`/`LOCALAPPDATA`/`XDG_CONFIG_HOME`/`DESKTOP_E2E_DOCUMENTS_DIR`, isolated `GIT_CONFIG_GLOBAL` (`init.defaultBranch=main`, `core.autocrlf=false`, `core.longpaths=true`)/`GIT_CONFIG_SYSTEM`, **headless/hidden window by default** (`DESKTOP_E2E_HEADLESS=1` — hides macOS Dock icon, keeps `BrowserWindow` at `show: false` with `paintWhenInitiallyHidden: true` and `backgroundThrottling: false`, suppresses dialog beeps/bounces, and isolates `write-clipboard-text` in memory so parallel runs never pop up, steal focus, or touch the host clipboard), E2E in-memory/localStorage `TokenStore` (`DESKTOP_E2E=1`) + `COPILOT_DISABLE_KEYTAR=1` + `GCM_INTERACTIVE=never` (zero OS Keychain prompts), disabled SSH (`SSH_AUTH_SOCK=""`, `GIT_SSH_COMMAND=false`), ephemeral local mock GitHub API (HTTP + HTTPS) & update servers, and a disposable seeded Git repository. Multiple verification runs can execute concurrently while you keep using your machine normally, provided each worker binds all subsequent commands to its run via `--run-id <returned-id>` or a per-worker `DESKTOP_VERIFY_RUN_ID` environment variable (since `launch` overwrites the shared `<tmpdir>/desktop-verify-current` file).

Read [the feature map](./features/README.md) before driving a feature.

## Launch

Ensure dependencies are installed (`npm ci`) and build the unpackaged app once (or after source edits):

```bash
npm run test:e2e:build:unpackaged
```

This produces `out/main.js` and `out/renderer.js` with `NODE_ENV=production`, `DESKTOP_E2E=1` (`__E2E__ = true`), and `DESKTOP_SKIP_PACKAGE=1` (no webpack dev server port 3000 conflict).

Then launch an isolated instance from an empty data directory with a seeded local Git repository (`README.md` committed + untracked `verify-change.txt`):

```bash
.github/skills/verify-desktop/scripts/control-desktop.mjs launch
# On Windows (PowerShell/cmd):
node .github\skills\verify-desktop\scripts\control-desktop.mjs launch
```

Optional flags:

- `--run-id <id>` sets a deterministic run identifier (otherwise a random hex ID is generated). `launch` always overwrites the shared `<tmpdir>/desktop-verify-current` file (where `<tmpdir>` is `os.tmpdir()` — `/tmp` on macOS/Linux, `%TEMP%` on Windows) with the launched run ID. For concurrent runs, callers **must** bind every subsequent command (`doctor`, `click`, `git`, `cleanup`, etc.) by passing `--run-id <returned-id>` on each command or setting a per-worker `DESKTOP_VERIFY_RUN_ID` environment variable; passing `--run-id` only to `launch` does not isolate subsequent unscoped commands.
- `--evidence-dir <dir>` overrides where proof artifacts are written (default: `<tmpdir>/desktop-verify-evidence-<run-id>`).
- `--no-seed` skips creating/opening the disposable Git repository.
- `--fixture <name>` chooses the seeded repository fixture (`basic` default, `conflict`, `branch-conflict`, `stashed`, `diff-edge-cases`, `history-multi`, `diverged`, `hook-failing`, `push-failing`, `github-repo`).
- `--auto-onboard` / `--add-repos <p1,p2>` skips `#welcome` and registers repository path(s) via `--test-add-repositories`.
- `--seed-account [json]` pre-authenticates an account via `--test-seed-account` (defaults to `desktop-qa-user` against the built-in `MockGitHubApiServer` using E2E in-memory/localStorage `TokenStore`).
- `--mock-api`, `--mock-copilot`, `--mock-preset <preset>`, `--copilot-mode <mode>`, `--update-behavior <behavior>` configure the built-in local `MockGitHubApiServer` (HTTP + ephemeral HTTPS) and `MockUpdateServer` (dynamic runtime `DESKTOP_E2E_UPDATES_URL`).
- `--no-editors`, `--skip-account-refresh`, `--notifications-permission <granted|denied|default>` enable E2E environment overrides.
- `--preview-features` sets `GITHUB_DESKTOP_PREVIEW_FEATURES=1` so beta/preview features (such as Copilot assisted commits) are enabled in the `RELEASE_CHANNEL=production` unpackaged build (`test-*` menu items are enabled automatically under `DESKTOP_E2E=1`).
- `--width <px>` / `--height <px>` configure the initial window & recording viewport dimensions (default: `1280` × `800`). Pre-seeded in `<userDataDir>/window-state.json` and enforced on frame 0 by `headless-entry.cjs` (`useContentSize: true`) so recordings never suffer `960x660`→`1280x800` grey border padding.
- `--record-video` enables native Playwright `_electron` video recording. On `cleanup`, the raw `.webm` is flushed into `evidenceDir` and automatically transcoded via `ffmpeg` (when installed) to a GitHub-ready H.264 `.mp4` (`yuv420p`, `+faststart`, returning both `videoPath` and `rawVideoPath`; pass `--no-mp4` on `cleanup` to skip transcoding).
- `--trim-welcome` (on `launch` or `cleanup`) trims the MP4 past the `complete-welcome` timestamp so onboarding frames are excluded from the proof video.
- `--headed` disables headless mode (`headless-entry.cjs` + `DESKTOP_E2E_HEADLESS=1`) to show the visible Electron window when you want to watch a run manually (headless/hidden is the default and works on any branch, with or without product-side E2E hooks).
- Set `DESKTOP_REPO_ROOT` when invoking an out-of-tree copy of the skill scripts against a specific checkout.

**Ready condition:** `launch` does not return until the Playwright `_electron` daemon starts, mounts `#desktop-app-container` (`innerHTML.length > 100`), resizes `BrowserWindow` to `1280x800`, and opens its authenticated loopback RPC port. It prints JSON containing `runId`, `pid`, `daemonPid`, `controlPort`, `repoDir`, `documentsDir`, `evidenceDir`, `updatesUrl`, `mockApiUrl`, `mockEnterpriseUrl`, and `buildMtimeMs`.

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

1. The exact Electron `pid` and `daemonPid` started by this run are alive.
2. The authenticated loopback daemon RPC responds cleanly.
3. `out/main.js` mtime matches the build launched (catches stale instances after a rebuild).
4. `#desktop-app-container` is mounted and `dialog#app-error` is not visible.
5. The seeded `repoDir` exists.

Exits `0` with `"healthy": true` when safe to drive; exits `1` otherwise. Never drive an instance that `doctor` flags unhealthy or that was not launched by this skill.

## Drive

Drive the running app with `control-desktop.mjs` subcommands (prefer ARIA roles/names and stable IDs over coordinates or tab order):

```bash
# Click by ARIA role/name or CSS selector (automatically routes .sr-only inputs like diff line checkboxes to their visible <label>)
.github/skills/verify-desktop/scripts/control-desktop.mjs click --role button --name "Finish"
.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector '[aria-label="Create commit"] button[type="submit"]'

# Fill standard or React-controlled inputs (auto-falls back to React native setter; --react forces it directly)
.github/skills/verify-desktop/scripts/control-desktop.mjs fill --selector 'input[placeholder="Your Name"]' --value "GitHub Desktop Verify"
.github/skills/verify-desktop/scripts/control-desktop.mjs fill --selector '#create-branch input' --first --value "verify-branch" --react

# Press keyboard keys (dispatches matching application menu accelerators process-locally; brings window to front for DOM keys)
.github/skills/verify-desktop/scripts/control-desktop.mjs press --key "CmdOrCtrl+,"
.github/skills/verify-desktop/scripts/control-desktop.mjs press --key Escape

# Hover (supports --force for disabled controls), select native <select>, or drag with pointer steps
.github/skills/verify-desktop/scripts/control-desktop.mjs hover --selector '.branch-toolbar-button > button'
.github/skills/verify-desktop/scripts/control-desktop.mjs select --selector '#preferences select' --first --option "Configure Custom Editor..."
.github/skills/verify-desktop/scripts/control-desktop.mjs drag --from-selector '#commit-list [role="option"]' --to-selector '#commit-list [role="option"]:nth-child(2)' --position bottom

# Invoke native menus (menu-path or __desktopE2E menu events) and non-blocking native right-click context menus
.github/skills/verify-desktop/scripts/control-desktop.mjs menu show-about
.github/skills/verify-desktop/scripts/control-desktop.mjs menu-path "GitHub Desktop" "About GitHub Desktop" # macOS
.github/skills/verify-desktop/scripts/control-desktop.mjs menu-path "Help" "About GitHub Desktop" # Windows/Linux
.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector '#commit-list [role="option"]' --first --button right
.github/skills/verify-desktop/scripts/control-desktop.mjs context-menu-click "Copy SHA"
.github/skills/verify-desktop/scripts/control-desktop.mjs clipboard

# Control mock servers, OAuth callbacks, notifications, git delays, editor availability, and renderer logs
.github/skills/verify-desktop/scripts/control-desktop.mjs mock-server --service update --behavior update-available
.github/skills/verify-desktop/scripts/control-desktop.mjs mock-server --service github-api --preset pr-review-approved --copilot-mode split-commits
.github/skills/verify-desktop/scripts/control-desktop.mjs oauth-callback
.github/skills/verify-desktop/scripts/control-desktop.mjs trigger-notification --permission granted --json '{"type":"pr-review-submit","owner":"desktop-qa-user","repo":"repo","pull_request_number":42,"state":"APPROVED","review_id":"101"}'
.github/skills/verify-desktop/scripts/control-desktop.mjs git-delay --operation commit --delay-ms 1500 --skip-calls 1
.github/skills/verify-desktop/scripts/control-desktop.mjs no-editors --enabled true
.github/skills/verify-desktop/scripts/control-desktop.mjs logs

# Wait for visible/hidden state or text content, or read visible errors/status/DiffHeader/SandboxedMarkdown iframe text
.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector '.diff-container' --contains "This file should appear in the changes list."
.github/skills/verify-desktop/scripts/control-desktop.mjs messages

# Run git in the isolated seeded repository (--refresh triggers IPC 'focus' so Desktop reloads status immediately)
.github/skills/verify-desktop/scripts/control-desktop.mjs git -- log -1 --pretty=%s
.github/skills/verify-desktop/scripts/control-desktop.mjs git -- status --short
.github/skills/verify-desktop/scripts/control-desktop.mjs git -- branch --show-current
.github/skills/verify-desktop/scripts/control-desktop.mjs refresh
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

When verifying features that require a signed-in GitHub account, Copilot entitlements, OAuth flows, PR checks/notifications, or cold-start ordering:

- **Zero OS Keychain prompts:** Under `__E2E__ && DESKTOP_E2E=1`, Desktop routes `TokenStore` through an in-memory/localStorage store (`desktop-e2e-token-store`) and forwards `COPILOT_DISABLE_KEYTAR=1` into `CopilotStore.createClient()`, so neither Desktop nor the Copilot SDK touches macOS Keychain or Windows Credential Manager. Never invoke `security add-generic-password`.
- **Pre-seed accounts & offline mocks:** Launch with `--seed-account --mock-api --mock-copilot --preview-features` (and optional `--fixture github-repo --mock-preset <preset> --copilot-mode <mode>`) to authenticate offline against the built-in `MockGitHubApiServer` (`DESKTOP_GITHUB_DOTCOM_API_ENDPOINT` + `DESKTOP_E2E_COPILOT_MOCK_URL`). For synthetic `github.com` fixtures, `remote.origin.pushurl` points at a local bare repo and Desktop redirects `fetch`/`pull` offline automatically.
- **Offline OAuth sign-in:** Launch with `--no-seed --mock-api`, click `Sign in to GitHub.com` (captured by the daemon's `shell.openExternal` stub), and run `control-desktop.mjs oauth-callback` to replay the captured CSRF `state` through `__desktopE2E.handleAppURL`. For GHES sign-in, use `mockEnterpriseUrl` (ephemeral self-signed HTTPS localhost server).
- **Enable preview features:** `npm run test:e2e:build:unpackaged` builds with `RELEASE_CHANNEL=production` and `DESKTOP_E2E=1`. Launch with `--preview-features` (`GITHUB_DESKTOP_PREVIEW_FEATURES=1`) when verifying beta/preview features like Copilot assisted commits.

## Cleanup

Always tear down the instance you launched, even after a failed step:

```bash
.github/skills/verify-desktop/scripts/control-desktop.mjs cleanup
```

- Gracefully shuts down the daemon (flushing any `--record-video` `.webm` recording into `evidenceDir`, auto-transcoding to H.264 `.mp4` when `ffmpeg` is available, and honoring `--trim-welcome` / `--no-mp4`), then kills **only** the exact Electron `pid` tree and `daemonPid` recorded in `<tmpdir>/dv-<run-id>/state.json` (`pgrep -P` + `SIGTERM`/`SIGKILL` on POSIX; `taskkill /F /T /PID` on Windows). Never kills by process name (`pkill`/`killall`).
- Removes `<tmpdir>/dv-<run-id>/` (user-data, fake home, isolated Documents, seeded repo, mock remotes, daemon log, state file).
- **Preserves `evidenceDir`** (`<tmpdir>/desktop-verify-evidence-<run-id>/` or custom `--evidence-dir`) so proof artifacts (snapshots, PNGs, MP4s, WebM recordings) survive teardown.

## Windows Notes

- Invoke the CLI with `node .github\skills\verify-desktop\scripts\control-desktop.mjs ...` (Windows does not execute `.mjs` shebangs directly).
- In Windows PowerShell 5.1, escape inner double quotes (`\"`) inside single-quoted CSS selectors or JSON arguments passed to `node` (for example, `'#commit-list [role=\"option\"]'`).
- Use `CmdOrCtrl+<key>` (or `Control+<key>`) for cross-platform menu accelerators, and use Windows/Linux top-level menu labels (`File > Options`, `Help > About GitHub Desktop`) instead of the macOS `GitHub Desktop` application menu.
- `ffmpeg` is optional: if not installed, `--record-video` preserves the raw `.webm` recording in `evidenceDir` on `cleanup`.

## Helpers

| Helper                | Path                                                        | Invocation                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `control-desktop.mjs` | `.github/skills/verify-desktop/scripts/control-desktop.mjs` | Executable Node ESM CLI driving `desktop-daemon.mjs` and `mock-servers.mjs`. Run `--help` for all commands (`launch`, `doctor`, `complete-welcome`, `click`, `fill`, `press`, `hover`, `select`, `drag`, `wait`, `menu`, `menu-path`, `context-menu-click`, `context-menu-close`, `oauth-callback`, `trigger-notification`, `git-delay`, `no-editors`, `mock-server`, `clipboard`, `logs`, `refresh`, `messages`, `snapshot`, `screenshot`, `record`, `git`, `cleanup`). |
| `desktop-daemon.mjs`  | `.github/skills/verify-desktop/scripts/desktop-daemon.mjs`  | Persistent Playwright `_electron` main-process controller spawned by `control-desktop.mjs launch`.                                                                                                                                                                                                                                                                                                                                                                       |
| `headless-entry.cjs`  | `.github/skills/verify-desktop/scripts/headless-entry.cjs`  | Executable Electron main-process bootstrap wrapper used in default headless mode to enforce `1280x800` `useContentSize` on frame 0, hide Dock/windows, suppress Move-to-Applications, and isolate main-process clipboard on any branch.                                                                                                                                                                                                                                  |
| `mock-servers.mjs`    | `.github/skills/verify-desktop/scripts/mock-servers.mjs`    | Local ephemeral `MockGitHubApiServer` (HTTP/HTTPS, dumb Git, presets, Copilot mocks) and `MockUpdateServer` (PKZip).                                                                                                                                                                                                                                                                                                                                                     |
