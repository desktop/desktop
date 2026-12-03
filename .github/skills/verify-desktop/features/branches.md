# Branches

Branch management lets a user inspect the current branch, create a new branch from the toolbar or menu, and switch between existing local branches.

## Sub-features

- `branch-dropdown` opens the Branches foldout from the top toolbar.
- `branch-create` creates and checks out a new local branch from `#create-branch`.
- `branch-switch` checks out an existing local branch from `.branches-list-item`.

## How to get to it (user POV)

- Click the `Current Branch` toolbar button (`.branch-button button`), then click `New Branch` (`.new-branch-button`) or select an existing branch from the list.
- Trigger the `Create Branch` menu action (`create-branch`) or keyboard shortcut (`Cmd+Shift+N` on macOS, `Ctrl+Shift+N` on Windows/Linux).

## Driving it with control-desktop.mjs

Preconditions:

- Baseline instance launched and healthy (`control-desktop.mjs doctor` returns `"healthy": true`).
- `control-desktop.mjs complete-welcome` completed and working tree is clean (or committed via the Changes recipe).
- Record the initial branch name with `.github/skills/verify-desktop/scripts/control-desktop.mjs git -- branch --show-current` (typically `main` or `master`).

- **Open branch dropdown.** Click the Current Branch toolbar button. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector '.branch-button button'`. The branch foldout opens and `.new-branch-button` is visible.
- **Open Create Branch dialog.** Click `New Branch`. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector '.new-branch-button'` and `.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector '#create-branch'`. The `#create-branch` dialog appears.
- **Create branch.** Fill the branch name using `--react` and submit. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs fill --selector '#create-branch input' --first --value "verify-branch" --react` and `.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector '#create-branch button:has-text("Create Branch"), #create-branch button:has-text("Create branch")'`. The dialog closes and toolbar updates to `verify-branch`.
- **Verify checkout side effect.** Check Git on disk. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs git -- branch --show-current`. Stdout is `verify-branch`.
- **Switch back to initial branch.** Reopen the dropdown and choose the original branch (e.g. `main`). Run `.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector '.branch-button button'` and `.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector '//div[contains(@class, "branches-list-item")]//div[contains(@class, "name") and normalize-space()="<initial-branch>"]'`. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs git -- branch --show-current` and confirm stdout returns `<initial-branch>`.
- **Proof.** Capture the branch list and switched state. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs snapshot --path <evidenceDir>/branches-switched.aria.txt` and `.github/skills/verify-desktop/scripts/control-desktop.mjs screenshot --path <evidenceDir>/branches-switched.png`. Both show the toolbar displaying `<initial-branch>`.

## Gotchas

- The `#create-branch` name input is a React controlled input that ignores standard Playwright `.fill()`. Always pass `--react` to `control-desktop.mjs fill`.
- Button casing differs by OS (`Create Branch` on macOS, `Create branch` on Windows/Linux). Match both variants.
- Switching branches with uncommitted changes may prompt a Leave/Bring changes dialog; commit or clean the working tree first unless testing that dialog specifically.
