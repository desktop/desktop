# Copilot assisted commit

The Changes sidebar exposes Copilot assisted commit mode via a split dropdown on the commit button (`.commit-button-dropdown`) once an eligible signed-in account and the Copilot runtime are available.

## Sub-features

- `assisted-commit-dropdown` replaces `.commit-button` with `.commit-button-dropdown` (wrapping `.invoke-button` and `.dropdown-button` with `aria-label="Choose how to commit"`) when `changesState.assistedCommitAvailable` is `true` (via the `desktop_copilot_assisted_commits` account feature flag or the optional preview-features override).
- `assisted-commit-mode-switch` opens the split-button menu (`button[aria-label="Choose how to commit"]`) to switch between `Commit` (`manual`) and `Commit with Copilot` (`copilot`), persisting `commit-mode-${repository.id}` in `localStorage`.
- `assisted-commit-availability-gate` requires a signed-in account with `isCopilotDesktopEnabled === true`, non-`no_access` license, non-empty token, `enableCopilotAssistedCommit(account)` (satisfied by the `desktop_copilot_assisted_commits` account feature flag in production builds, or optionally overridden via `GITHUB_DESKTOP_PREVIEW_FEATURES=1`), and the bundled Copilot runtime.

## How to get to it (user POV)

- Open a repository with at least one changed file on the `Changes` tab while signed into a Copilot-eligible account (with the `desktop_copilot_assisted_commits` account feature flag, or preview features enabled as an optional override in production builds).
- Look at the primary commit control at the bottom of the Changes sidebar: `.commit-button-dropdown` replaces the standalone `.commit-button`, exposing `.invoke-button` and the chevron `.dropdown-button` (`aria-label="Choose how to commit"`). The commit description toolbar independently shows the Copilot button (`.copilot-button` using `octicons.copilot`) when `account.isCopilotDesktopEnabled === true`.
- Click `button[aria-label="Choose how to commit"]` and choose `"Commit with Copilot"` or `"Commit"`.

## Driving it with control-desktop.mjs

Preconditions:

- Unpackaged E2E app built with `npm run test:e2e:build:unpackaged` (`DESKTOP_E2E=1`).
- Launch authenticated and offline against the built-in mock GitHub API & Copilot endpoints: `.github/skills/verify-desktop/scripts/control-desktop.mjs launch --seed-account --mock-api --mock-copilot` (the mock API returns `{ features: ['desktop_copilot_assisted_commits'] }` by default; pass `--preview-features` only as an optional override, and omit it when verifying rollout eligibility), then verify health with `control-desktop.mjs doctor`.

- **Switch to Copilot assisted commit mode.** Open the split-button menu and pick `"Commit with Copilot"`: `.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector 'button[aria-label="Choose how to commit"]'`, `.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector 'button[aria-label="Choose how to commit"]'`, and `.github/skills/verify-desktop/scripts/control-desktop.mjs click --text 'Commit with Copilot'`.
- **Execute an assisted commit end-to-end.** Click the submit button (accepting the first-run Copilot disclaimer if shown): `.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector '[aria-label="Create commit"] button[type="submit"]'` and `.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector 'button:has-text("I understand")'` (if shown). Wait for `.changes-interstitial` (`No local changes`) and verify `control-desktop.mjs git -- log -1 --pretty=%s` equals `Update repository changes`.
- **Exercise split commits, cancellation, or mid-run delays.** Switch mock behavior dynamically with `control-desktop.mjs mock-server --service github-api --copilot-mode split-commits` (or `slow-cancel`, `uncertain-boundaries`, `error`) and pair with `control-desktop.mjs git-delay --operation commit --delay-ms 1500 --skip-calls 1` to test post-commit cancellation.
- **Capture proof.** Launch with `--record-video` (native WebM flushed on `cleanup`), or capture MP4 (`record`), screenshots (`screenshot`), and ARIA snapshots (`snapshot`).

## Gotchas

- **Zero OS Keychain prompts in E2E builds:** `DESKTOP_E2E=1` routes `TokenStore` through in-memory/localStorage and forwards `COPILOT_DISABLE_KEYTAR=1` to `CopilotStore.createClient()`, while `DESKTOP_E2E_COPILOT_MOCK_URL` skips live model/quota fetches and routes `proposeAssistedCommitPlan` + `generateCommitMessage` to the local mock server with typed cancellation on abort.
- **`--preview-features` is an optional override, not mandatory:** `test:e2e:build:unpackaged` sets `RELEASE_CHANNEL=production`, where `enableCopilotAssistedCommit(account)` still accepts the `desktop_copilot_assisted_commits` account feature flag (and the built-in mock API returns `{ features: ['desktop_copilot_assisted_commits'] }` by default). Passing `--preview-features` (`GITHUB_DESKTOP_PREVIEW_FEATURES=1`) bypasses the account feature-flag check, so omit it when verifying rollout eligibility.
- **Two different UI gates:** The commit-message button (`.copilot-button`) reads `account.isCopilotDesktopEnabled` directly, whereas `.commit-button-dropdown` reads `changesState.assistedCommitAvailable`. Seeing `.copilot-button` alone does not prove `.commit-button-dropdown` is available.
- **Temp worktree & hunk splitting:** Assisted commits execute in a temporary worktree and update `HEAD` only at the end—do not poll `git rev-list --count HEAD` mid-run to detect intermediate commits. To create 2 separate hunks within a single file, keep at least 8 unchanged lines between edits.
