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

- **Open History tab.** Click the History tab. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector '#history-tab'` and `.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector '#commit-list [role="option"]' --first`. The `#compare-view` panel and `#commit-list` commit rows become visible.
- **Select commit.** Click the first commit row (`#commit-list [role="option"]`). Run `.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector '#commit-list [role="option"]' --first` or `.github/skills/verify-desktop/scripts/control-desktop.mjs click --text "Initial commit" --first`. The commit details pane `#history` shows `README.md`.
- **Inspect commit diff.** Verify the committed content appears. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector '#history' --contains "Initial commit"` and `.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector '.diff-container' --contains "GitHub Desktop Verify Repo"`. Both commit summary and file diff are visible.
- **Cross-check with Git.** Run `.github/skills/verify-desktop/scripts/control-desktop.mjs git -- log --oneline -n 5`. The top commits match `#commit-list`.
- **Proof.** Capture the History view. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs snapshot --path <evidenceDir>/history.aria.txt` and `.github/skills/verify-desktop/scripts/control-desktop.mjs screenshot --path <evidenceDir>/history.png`. Both show `#commit-list` and the selected commit diff.

## Gotchas

- Target commit rows via `#commit-list [role="option"]` (or `#commit-list .commit`), **not** `#commit-list` itself (`#commit-list` is the outer wrapper div).
- `#commit-list` is not rendered when a branch has 0 commits (`.panel.blankslate` renders instead); selecting non-contiguous commits replaces `#history` with `#multiple-commits-selected`.
- Clicking `#history-tab` while focus is inside a modal dialog does nothing; dismiss any open dialog first.
- If a commit touches multiple files, click a specific file in `#history .file-list` before asserting `.diff-container` content (changing commits also has a 200ms throttle before loading files).
- For history-modifying workflows (Squash, Reorder, Cherry-pick), launch with `--fixture history-multi` (4+ disjoint commits): avoid touching the root commit when testing non-root rebase/squash (root triggers `--root` and force-push warnings, and merge commits between target and `HEAD` block reorder/squash), and edit disjoint files across commits to avoid accidental conflicts.
- `dragAndDropManager` requires a 100ms mouse-down hold plus stepped pointer movement—use `control-desktop.mjs drag` (`--position center` to squash, `--position top|bottom` to reorder, or `--hover-selector '.branch-toolbar-button > button' --to-text <branch>` to cherry-pick onto a branch).
- **Native commit context menus:** Right-click a commit row (`control-desktop.mjs click --selector '#commit-list [role="option"]' --first --button right`), inspect `# Active Context Menu` via `snapshot`, and invoke items with `control-desktop.mjs context-menu-click "Copy SHA"` (or `"Amend Commit"`, `"Reorder Commit"`, `"Squash 2 Commits"`). Verify copied values with `control-desktop.mjs clipboard`.
- `Force push origin` only promotes to the primary toolbar button when **Desktop UI** rewrites pushed history (`forcePushBranches`); external `git` rewrites leave it under the Pull dropdown. Desktop pushes with `--force-with-lease`, so `origin/<branch>` must match the remote tip.
