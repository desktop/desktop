# Changes, diff, and commit

The Changes view lets a user inspect modified or untracked files, read their diff, and commit selected changes with a summary message.

## Sub-features

- `changes-list` displays untracked and modified working-tree files.
- `changes-diff` renders the selected file's diff in `.diff-container`.
- `commit-create` creates a Git commit from the Changes sidebar and clears the working tree.
- `commit-undo` offers Undo on the newly created commit via `#undo-commit`.

## How to get to it (user POV)

- Select the `Changes` tab (`#changes-tab`) in the left repository sidebar (default tab when opening a repository).
- Click a file in `#changes-list` to inspect its diff.
- Enter an optional custom summary (or use the placeholder default) and click the commit button (`[aria-label="Create commit"] .commit-button`).

## Driving it with control-desktop.mjs

Preconditions:

- Baseline instance launched and healthy (`control-desktop.mjs doctor` returns `"healthy": true`).
- `control-desktop.mjs complete-welcome` completed so the seeded repo (`verify-change.txt` untracked) is open in Changes.

- **Select changed file.** Click `verify-change.txt` in the changes list. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs click --role option --name "verify-change.txt"`. The diff pane loads the file.
- **Inspect diff.** Verify diff contents appear. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector '.diff-container' --contains "This file should appear in the changes list."`. The diff shows the exact line from `verify-change.txt`.
- **Capture pre-commit proof.** Save before-state artifacts. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs snapshot --path <evidenceDir>/changes-before-commit.aria.txt` and `.github/skills/verify-desktop/scripts/control-desktop.mjs screenshot --path <evidenceDir>/changes-before-commit.png`. Both show `verify-change.txt` and its diff.
- **Create commit.** Click the Commit button. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector '[aria-label="Create commit"] .commit-button'`. The commit runs and `#no-changes` or `#undo-commit` appears.
- **Verify Git side effects.** Check the real repository on disk. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs git -- log -1 --pretty=%s` (stdout is `Create verify-change.txt`) and `.github/skills/verify-desktop/scripts/control-desktop.mjs git -- status --short` (stdout is empty).
- **Capture post-commit proof.** Save after-state artifacts. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector '#undo-commit'` then `.github/skills/verify-desktop/scripts/control-desktop.mjs snapshot --path <evidenceDir>/changes-after-commit.aria.txt` and `.github/skills/verify-desktop/scripts/control-desktop.mjs screenshot --path <evidenceDir>/changes-after-commit.png`. Both show the clean working tree and Undo commit card.

## Gotchas

- An empty summary box uses the placeholder (`Create verify-change.txt`) as the commit message when committing a single file.
- Wait for `git status --short` to become empty rather than assuming the commit finished immediately after clicking the button.
- Always pair the UI screenshot with `control-desktop.mjs git -- log -1` and `git -- status --short`; UI state alone does not prove the commit reached Git.
