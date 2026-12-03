# Preferences and About

App dialogs let a user inspect the installed GitHub Desktop version and update status (`About`) and view or edit application settings across tabs (`Preferences`).

## Sub-features

- `about-open` opens the `#about` dialog from the application menu and displays the app version.
- `about-close` dismisses `#about` cleanly via its submit/close button.
- `preferences-open` opens the `#preferences` dialog with tabbed panels (`Accounts`, `Integrations`, `Git`, `Appearance`, `Prompts`, `Advanced`).
- `preferences-close` closes `#preferences` without corrupting saved state.

## How to get to it (user POV)

- Choose `About GitHub Desktop` from the application menu (`show-about`).
- Choose `Settings...` / `Preferences...` from the application menu (`show-preferences`) or press `Cmd+,` (macOS) / `Ctrl+,` (Windows/Linux).

## Driving it with control-desktop.mjs

Preconditions:

- Baseline instance launched and healthy (`control-desktop.mjs doctor` returns `"healthy": true`).
- `control-desktop.mjs complete-welcome` completed so the main window is active.

- **Open About dialog.** Trigger the `show-about` menu event. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs menu show-about` and `.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector '#about'`. The `#about` dialog becomes visible with `.selectable-text` showing `Version X.Y.Z`.
- **Capture About proof.** Save snapshot and screenshot. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs snapshot --path <evidenceDir>/about.aria.txt` and `.github/skills/verify-desktop/scripts/control-desktop.mjs screenshot --path <evidenceDir>/about.png`.
- **Close About dialog.** Click the Close button. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector '#about button[type="submit"]'` and `.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector '#about' --state hidden`. The dialog disappears.
- **Open Preferences dialog.** Trigger the `show-preferences` menu event. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs menu show-preferences` and `.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector '#preferences'`. The `#preferences` dialog opens with its tab bar.
- **Switch to Git tab and capture proof.** Click the Git tab. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector '#preferences-tab-git'` then `.github/skills/verify-desktop/scripts/control-desktop.mjs snapshot --path <evidenceDir>/preferences-git.aria.txt` and `.github/skills/verify-desktop/scripts/control-desktop.mjs screenshot --path <evidenceDir>/preferences-git.png`. Both show the Git identity configured during onboarding.
- **Close Preferences dialog.** Dismiss the dialog. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector '#preferences button:has-text("Cancel")'` and `.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector '#preferences' --state hidden`. The dialog closes cleanly.

## Gotchas

- Native Electron application menu items cannot be clicked via DOM selectors; use `control-desktop.mjs menu <event>` (`show-about`, `show-preferences`), which emits the same `menu-event` IPC channel used by `app/test/e2e/app-launch.e2e.ts`.
- Saving Preferences writes to the run's isolated `user-data` and `home/.gitconfig`; never point a verification run at your real home directory.
