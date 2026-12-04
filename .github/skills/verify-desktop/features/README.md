# GitHub Desktop verification map

This directory is the maintained source for verifying the user-facing behavior of GitHub Desktop. Read this index before driving the app, then follow the matching feature file.

## Baseline preconditions

- Build the unpackaged app with `npm run test:e2e:build:unpackaged` (`out/main.js` exists and matches current source).
- Launch an isolated instance with `.github/skills/verify-desktop/scripts/control-desktop.mjs launch`.
- Run `.github/skills/verify-desktop/scripts/control-desktop.mjs doctor` and require `"healthy": true` before driving.
- For post-onboarding features, run `control-desktop.mjs complete-welcome` so the seeded repository (`README.md` committed, `verify-change.txt` untracked) is open in the Changes view.
- Never drive an instance that was not started by this verification run.

## Driving conventions

- Start every recipe from the baseline state unless its preconditions say otherwise.
- Prefer ARIA roles, accessible names, and stable element IDs over coordinates or tab order.
- Use `--react` with `control-desktop.mjs fill` when filling React controlled inputs that ignore standard `.fill()` (such as the Create Branch dialog input).
- Use `control-desktop.mjs git -- <args>` to verify real on-disk Git side effects alongside UI assertions.
- Always run `control-desktop.mjs cleanup` at the end of a run (and after failed attempts). Cleanup removes scratch state and the Electron process but never deletes proof artifacts in `evidenceDir`.

## Proof and skip reporting

- Capture both the action / pre-state and the resulting state, not only a final screen.
- UI proof includes an ARIA snapshot (`snapshot`) and a PNG screenshot (`screenshot`) saved in `evidenceDir`.
- Mutation proof includes a second read-only check of the real side effect (`git status`, `git log`, `git branch`, or reopening a dialog/tab).
- Record the feature ID and entry point used with each artifact.
- Report an unreachable path with the attempted command and unmet precondition. Do not claim a skipped entry point was verified through another path.

## Feature entry contract

Each feature file starts with an H1 title and one summary paragraph, followed by exactly four H2 sections in this order:

1. `Sub-features` — short IDs with one line per behavior.
2. `How to get to it (user POV)` — every user entry point.
3. `Driving it with control-desktop.mjs` — `Preconditions:` plus labeled bullets pairing each user action with exact commands and observable results.
4. `Gotchas` — traps that can waste or invalidate a verification run.

## Features

- [Welcome and repository setup](./welcome-and-repo-setup.md) covers first-run onboarding, skipping GitHub sign-in, configuring Git identity, and opening a local repository.
- [Changes, diff, and commit](./changes-diff-and-commit.md) covers viewing changed files, inspecting diffs, creating a commit, and verifying Git history and working-tree state.
- [Copilot assisted commit](./copilot-assisted-commit.md) covers Copilot commit-mode availability, the commit button split dropdown, preview-flag launch, and zero-keychain authenticated/startup-race verification.
- [Branches](./branches.md) covers opening the branch dropdown, creating a new branch, and switching between branches.
- [History](./history.md) covers switching to the History tab, inspecting commit entries, and viewing a commit's changed files and diff.
- [Preferences and About](./preferences-and-about.md) covers opening the About and Preferences dialogs via app menus, verifying version/tabs, and dismissing dialogs cleanly.
