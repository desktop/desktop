# History

The History view lets a user browse the current branch's commit log, select any commit, and inspect its changed files and diff.

## Sub-features

- `history-tab` switches the repository sidebar from Changes to History.
- `history-list` renders commits in `#commit-list` ordered newest-first.
- `history-inspect` displays the selected commit's changed files and diff in `#history`.

## How to get to it (user POV)

- Click the `History` tab (`#history-tab`) in the left repository sidebar.
- Press `Cmd+2` (macOS) or `Ctrl+2` (Windows/Linux) while a repository is open.

## Driving it with control-desktop.mjs

Preconditions:

- Baseline instance launched and healthy (`control-desktop.mjs doctor` returns `"healthy": true`).
- `control-desktop.mjs complete-welcome` completed with at least one commit in the seeded repository (`Initial commit`).

- **Open History tab.** Click the History tab. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector '#history-tab'` and `.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector '#commit-list'`. The `#compare-view` panel and `#commit-list` become visible.
- **Select commit.** Click `Initial commit` in the commit list. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector '#commit-list' --first` or `.github/skills/verify-desktop/scripts/control-desktop.mjs click --text "Initial commit" --first`. The commit details pane `#history` shows `README.md`.
- **Inspect commit diff.** Verify the committed content appears. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector '#history' --contains "Initial commit"` and `.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector '.diff-container' --contains "GitHub Desktop Verify Repo"`. Both commit summary and file diff are visible.
- **Cross-check with Git.** Run `.github/skills/verify-desktop/scripts/control-desktop.mjs git -- log --oneline -n 5`. The top commits match `#commit-list`.
- **Proof.** Capture the History view. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs snapshot --path <evidenceDir>/history.aria.txt` and `.github/skills/verify-desktop/scripts/control-desktop.mjs screenshot --path <evidenceDir>/history.png`. Both show `#commit-list` and the selected commit diff.

## Gotchas

- Clicking `#history-tab` while the focus is inside a modal dialog does nothing; dismiss any open dialog first.
- If a commit touches multiple files, click a specific file in the History changed-files list before asserting `.diff-container` content.
