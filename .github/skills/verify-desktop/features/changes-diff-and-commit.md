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
- Enter an optional custom summary (or use the placeholder default) and click the commit button (`[aria-label="Create commit"] button[type="submit"]`).

## Driving it with control-desktop.mjs

Preconditions:

- Baseline instance launched and healthy (`control-desktop.mjs doctor` returns `"healthy": true`).
- `control-desktop.mjs complete-welcome` completed so the seeded repo (`verify-change.txt` untracked) is open in Changes.

- **Select changed file.** Click `verify-change.txt` in the changes list. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs click --role option --name "verify-change.txt"`. The diff pane loads the file.
- **Inspect diff.** Verify diff contents appear. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector '.diff-container' --contains "This file should appear in the changes list."`. The diff shows the exact line from `verify-change.txt`.
- **Capture pre-commit proof.** Save before-state artifacts. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs snapshot --path <evidenceDir>/changes-before-commit.aria.txt` and `.github/skills/verify-desktop/scripts/control-desktop.mjs screenshot --path <evidenceDir>/changes-before-commit.png`. Both show `verify-change.txt` and its diff.
- **Create commit.** Click the submit button (works in both standard `.commit-button` and Copilot split `.commit-button-dropdown .invoke-button` modes). Run `.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector '[aria-label="Create commit"] button[type="submit"]'`. The commit runs, `.changes-interstitial` (`No local changes`) appears, and `#undo-commit` animates in.
- **Verify Git side effects.** Check the real repository on disk. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs git -- log -1 --pretty=%s` (stdout is `Create verify-change.txt`) and `.github/skills/verify-desktop/scripts/control-desktop.mjs git -- status --short` (stdout is empty).
- **Capture post-commit proof.** Save after-state artifacts. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector '#undo-commit'` and `.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector '.changes-interstitial' --contains "No local changes"`, then `.github/skills/verify-desktop/scripts/control-desktop.mjs snapshot --path <evidenceDir>/changes-after-commit.aria.txt` and `.github/skills/verify-desktop/scripts/control-desktop.mjs screenshot --path <evidenceDir>/changes-after-commit.png`.
- **Undo commit.** Click Undo to restore the working tree. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector '#undo-commit button'`, `.github/skills/verify-desktop/scripts/control-desktop.mjs wait --role option --name "verify-change.txt"`, and `.github/skills/verify-desktop/scripts/control-desktop.mjs git -- status --short` (shows `verify-change.txt` restored).

## Gotchas

- Clean working trees render `.changes-interstitial` (`<h1>No local changes</h1>`), **not** `#no-changes` (`#no-changes` is only rendered by `<MultipleSelection>` when multiple files are selected).
- Use `[aria-label="Create commit"] button[type="submit"]` rather than `.commit-button`, because `.commit-button` is replaced by `.commit-button-dropdown .invoke-button` whenever Copilot assisted commits are available.
- Clicking a file row (`[role="option"]`) only changes the diff preview; toggle commit inclusion via the file's checkbox (`tabIndex={-1}`) or pressing `Space` while the row is focused.
- `SideBySideDiffRow` hunk/line selection checkboxes are `.sr-only` `<input>`s covered by visible `<label for="...">` gutters; `control-desktop.mjs click` automatically routes clicks on `.sr-only` inputs to their paired `<label>`.
- External file edits or `control-desktop.mjs git` writes do not fire an OS window focus event automatically—run `control-desktop.mjs refresh` (or `git --refresh`) to emit IPC `'focus'` and refresh Changes status immediately.
- For diff edge cases (CRLF warning via `core.autocrlf=input`, hidden bidi Unicode `U+202E`, expandable 120-line context, mode-only `No content changes found`, binary PNG image diff), launch with `--fixture diff-edge-cases`. Large-diff deferral triggers above ~4.375 MB (`70e6 / 16` bytes) or lines > 5000 chars. For submodules, local `git submodule add` requires `-c protocol.file.allow=always`, and the inclusion checkbox is disabled only when the submodule is already committed in the parent (no SHA delta) with uncommitted edits inside it.
- An empty summary box uses the placeholder (`Create verify-change.txt`) as the commit message when committing a single file. Always pair UI screenshots with `control-desktop.mjs git -- log -1` and `git -- status --short`.
