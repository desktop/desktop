# Branches

Branch management lets a user inspect the current branch, create a new branch from the toolbar or menu, and switch between existing local branches.

## Sub-features

- `branch-dropdown` opens the Branches foldout from the top toolbar.
- `branch-create` creates and checks out a new local branch from `#create-branch`.
- `branch-switch` checks out an existing local branch from `.branches-list-item`.

## How to get to it (user POV)

- Click the `Current Branch` (macOS) / `Current branch` (Windows/Linux) toolbar button (`.branch-toolbar-button > button`), then click `New Branch` / `New branch` (`.new-branch-button`) or select an existing branch from the list.
- Trigger the `New Branch…` (macOS) / `New branch…` (Windows/Linux) menu action (`create-branch`) or keyboard shortcut (`Cmd+Shift+N` on macOS, `Ctrl+Shift+N` on Windows/Linux).
- Related branch operations live under the `Branch` menu: `Rename…` (`#rename-branch`), `Delete…` (`#delete-branch`), `Compare to Branch` (`#compare-view`), `Merge into Current Branch…` / `Squash and Merge…` / `Rebase Current Branch…` (`#choose-branch`), and `Preview Pull Request` (`.open-pull-request`, GitHub-hosted repos only).

## Driving it with control-desktop.mjs

Preconditions:

- Baseline instance launched and healthy (`control-desktop.mjs doctor` returns `"healthy": true`).
- `control-desktop.mjs complete-welcome` completed and working tree is clean (or committed via the Changes recipe).
- Record the initial branch name with `.github/skills/verify-desktop/scripts/control-desktop.mjs git -- branch --show-current` (typically `main`).

- **Open branch dropdown.** Click the Current Branch toolbar button. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector '.branch-toolbar-button > button'`. The branch foldout opens and `.new-branch-button` is visible.
- **Open Create Branch dialog.** Click `New Branch`. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector '.new-branch-button'` and `.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector '#create-branch'`. The `#create-branch` dialog appears.
- **Create branch.** Fill the branch name using `--react` and submit. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs fill --selector '#create-branch .ref-name-text-box input' --value "verify-branch" --react`, `.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector '#create-branch button:has-text("Create Branch"), #create-branch button:has-text("Create branch")'`, and `.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector '.branch-toolbar-button > button' --contains "verify-branch"`. The dialog closes and toolbar updates to `verify-branch`.
- **Verify checkout side effect.** Check Git on disk. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs git -- branch --show-current`. Stdout is `verify-branch`.
- **Switch back to initial branch.** Reopen the dropdown, choose the original branch (e.g. `main`), and wait for the toolbar to update before checking Git. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector '.branch-toolbar-button > button'`, `.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector '//div[contains(@class, "branches-list-item")]//div[contains(@class, "name") and normalize-space()="<initial-branch>"]'`, and `.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector '.branch-toolbar-button > button' --contains "<initial-branch>"`. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs git -- branch --show-current` and confirm stdout returns `<initial-branch>`.
- **Proof.** Capture the branch list and switched state. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs snapshot --path <evidenceDir>/branches-switched.aria.txt` and `.github/skills/verify-desktop/scripts/control-desktop.mjs screenshot --path <evidenceDir>/branches-switched.png`. Both show the toolbar displaying `<initial-branch>`.

## Gotchas

- Use `.branch-toolbar-button > button` instead of `.branch-button button`: `.branch-button` also wraps `#foldout-container` and `<Button id="pr-badge">` when a PR exists, causing ambiguous matches.
- The `#create-branch` name input (`RefNameTextBox`) is a React controlled input that sanitizes ref names and debounces ruleset checks (500ms); pass `--react` to `control-desktop.mjs fill`.
- Button casing differs by OS (`Current Branch` / `New Branch` / `Create Branch` on macOS vs sentence case on Windows/Linux). Match both variants.
- The branch list is virtualized—for repos with many branches, type into the filter box before clicking an off-screen `.branches-list-item`.
- Switching branches with uncommitted changes opens `#stash-changes` (`Leave my changes` / `Bring my changes`, plus `ConfirmOverwriteStash` if a Desktop stash already exists). Commit or clean the working tree first unless testing that dialog specifically.
- In `#choose-branch` and `#compare-view`, selecting `Rebase` runs two sequential 500ms `updateRebasePreview` delays (>= 1000ms total) during which the Rebase submit button stays disabled; wait for the button to enable before clicking. Compare's `.merge-cta` Rebase button also stays disabled when `commitsAhead === 0`.
