# Preferences and About

App dialogs let a user inspect the installed GitHub Desktop version and update status (`About`) and view or edit application settings across tabs (`Preferences`).

## Sub-features

- `about-open` opens the `#about` dialog from the application menu and displays the app version and architecture.
- `about-close` dismisses `#about` cleanly via its submit/close button.
- `preferences-open` opens the `#preferences` dialog with all 9 tabbed panels (`Accounts`, `Integrations`, `Copilot`, `Git`, `Appearance`, `Notifications`, `Prompts`, `Advanced`, `Accessibility`).
- `preferences-close` closes `#preferences` without corrupting saved state.

## How to get to it (user POV)

- Choose `About GitHub Desktop` from the application menu (`show-about`).
- Choose `Settings…` (macOS) or `File > Options…` (Windows/Linux) from the application menu (`show-preferences`), or press `Cmd+,` (macOS) / `Ctrl+,` (Windows/Linux).

## Driving it with control-desktop.mjs

Preconditions:

- Baseline instance launched and healthy (`control-desktop.mjs doctor` returns `"healthy": true`).
- `control-desktop.mjs complete-welcome` completed so the main window is active.

- **Open About dialog.** Trigger the `show-about` menu event. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs menu show-about` and `.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector '#about'`. The `#about` dialog becomes visible with `.selectable-text` showing `Version X.Y.Z (<arch>)` (or `Build <sha> (<arch>)` in dev builds).
- **Capture About proof.** Save snapshot and screenshot. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs snapshot --path <evidenceDir>/about.aria.txt` and `.github/skills/verify-desktop/scripts/control-desktop.mjs screenshot --path <evidenceDir>/about.png`.
- **Close About dialog.** Click the Close button. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector '#about button[type="submit"]'` and `.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector '#about' --state hidden`. The dialog disappears.
- **Open Preferences dialog.** Trigger the `show-preferences` menu event. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs menu show-preferences` and `.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector '#preferences'`. The `#preferences` dialog opens with all 9 tabs (`#preferences-tab-accounts`, `#preferences-tab-integrations`, `#preferences-tab-copilot`, `#preferences-tab-git`, `#preferences-tab-appearance`, `#preferences-tab-notifications`, `#preferences-tab-prompts`, `#preferences-tab-advanced`, `#preferences-tab-accessibility`).
- **Switch tabs and capture proof.** Click the Git tab (`#preferences-tab-git`) and inspect other tabs (such as `#preferences-tab-copilot` or `#preferences-tab-integrations`). Run `.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector '#preferences-tab-git'`, then `.github/skills/verify-desktop/scripts/control-desktop.mjs snapshot --path <evidenceDir>/preferences-git.aria.txt` and `.github/skills/verify-desktop/scripts/control-desktop.mjs screenshot --path <evidenceDir>/preferences-git.png`. Both show the Git identity configured during onboarding.
- **Close Preferences dialog.** Dismiss the dialog. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector '#preferences button:has-text("Cancel")'` and `.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector '#preferences' --state hidden`. The dialog closes cleanly.

## Gotchas

- Native Electron application menu items cannot be clicked via DOM selectors; use `control-desktop.mjs menu <event>` (`show-about`, `show-preferences`), which emits the same `menu-event` IPC channel used by `app/test/e2e/app-launch.e2e.ts`.
- **Test UI menu events (`test-*`):** Built-in test dialogs/banners (`test-update-banner`, `test-arm64-banner`, `test-push-rejected`, `test-no-external-editor`, etc.) work out of the box via `control-desktop.mjs menu <test-event>` under `DESKTOP_E2E=1` (even without `--preview-features`), and `test-update-banner` seeds a synchronous `ReleaseSummary` so clicking `what's new` opens `#release-notes` offline.
- **Custom external editor validation (`#preferences-tab-integrations`):** Validation errors (`#custom-editor-custom-integration-path-error`, `#custom-editor-custom-integration-args-error`) render **live** while editing, and clicking `Save` silently discards invalid custom editor settings instead of blocking submission—inspect errors (e.g. via `control-desktop.mjs messages`) **before** clicking `Save`. (By contrast, an invalid Copilot App path blocks Save with `#copilot-app-path-error`.)
- **Update checks:** `UpdateStore` reads runtime `DESKTOP_E2E_UPDATES_URL` (pointing to the daemon's `MockUpdateServer`), and `AppWindow.checkForUpdates()` probes it directly across macOS/Windows with a 2500ms `Downloading Update` delay before `Quit and Install Update`. Toggle feed responses live via `control-desktop.mjs mock-server --service update --behavior <no-update|update-available|error|slow>`.
- **Native menus & accelerators:** Use `control-desktop.mjs menu-path "GitHub Desktop" "About GitHub Desktop"` (macOS) or `control-desktop.mjs menu-path "Help" "About GitHub Desktop"` / `"File" "Options"` (Windows/Linux), `control-desktop.mjs press --key "CmdOrCtrl+,"`, or `control-desktop.mjs menu <event>`.
- Saving Preferences writes to the run's isolated `user-data` and `home/.gitconfig`; never point a verification run at your real home directory.
