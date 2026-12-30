# Welcome and repository setup

First-run onboarding lets a new user skip GitHub sign-in, configure their Git author name and email, and land in a local repository ready to inspect changes.

## Sub-features

- `welcome-skip-signin` bypasses OAuth sign-in when verifying local Git workflows.
- `welcome-configure-git` sets Git `user.name` and `user.email` in the isolated home config.
- `welcome-finish` closes the welcome wizard and enters the main workspace.
- `repo-open-local` opens the seeded local repository via `--cli-open` or the Add Existing Repository dialog.

## How to get to it (user POV)

- Launch GitHub Desktop with an empty user data directory (triggers the `#welcome` flow automatically).
- Choose `Skip this step`, enter Name and Email, and choose `Finish`.
- Open a local repository via CLI (`--cli-open=<path>`) or via `Add an Existing Repository from your Local Drive…` (macOS) / `Add an Existing Repository from your local drive…` (Windows/Linux).

## Driving it with control-desktop.mjs

Preconditions:

- `control-desktop.mjs launch` succeeded with a fresh `--user-data-dir` and seeded repository (`--cli-open=<repoDir>`).
- `control-desktop.mjs doctor` reports `"healthy": true`.

- **Skip sign-in.** Choose the skip link on the welcome screen. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector 'a.skip-button'`. The Configure Git step appears with Name and Email inputs.
- **Configure Git identity.** Enter name and email. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs fill --selector 'input[placeholder="Your Name"]' --value "GitHub Desktop Verify"` and `.github/skills/verify-desktop/scripts/control-desktop.mjs fill --selector 'input[placeholder="your-email@example.com"]' --value "desktop-verify@example.com"`. Both fields hold the entered values.
- **Finish onboarding.** Choose `Finish`. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector 'button:has-text("Finish")'` and `.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector '#welcome' --state hidden`. The `#welcome` overlay disappears and queued launch popups mount.
- **Confirm queued `--cli-open` dialog.** On a fresh profile, `--cli-open` queues `dialog#add-existing-repository` prefilled with the seeded path rather than opening silently. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector 'dialog#add-existing-repository'` and `.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector 'dialog#add-existing-repository button:has-text("Add Repository"), dialog#add-existing-repository button:has-text("Add repository")'` (which also dismisses macOS `Move to Applications` if stacked on top).
- **Confirm repository open.** Wait for the seeded file in Changes. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector '//*[contains(normalize-space(), "verify-change.txt")]' --first`. `verify-change.txt` is visible in the changes list.
- **Proof.** Capture the post-onboarding state. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs snapshot --path <evidenceDir>/welcome-ready.aria.txt` and `.github/skills/verify-desktop/scripts/control-desktop.mjs screenshot --path <evidenceDir>/welcome-ready.png`. Both show the repository workspace with `verify-change.txt` listed.

## Gotchas

- On macOS under `DESKTOP_E2E=1`, `dialog#move-to-applications-folder` is suppressed automatically (set `DESKTOP_E2E_SHOW_MOVE_TO_APPLICATIONS=1` only when explicitly verifying that prompt).
- `control-desktop.mjs complete-welcome` runs this entire sequence as a single helper for downstream features (or pass `--auto-onboard` / `--seed-account` / `--add-repos` on `launch` to skip `#welcome` via `--test-add-repositories`).
- To test offline OAuth sign-in from `#welcome`, launch with `--no-seed --mock-api`, click `button:has-text("Sign in to GitHub.com")`, and run `control-desktop.mjs oauth-callback` to advance to `#configure-git`.
- `ConfigureGitUser.save()` skips writing blank or unchanged values to global Git config without raising an error.
- `dialog#add-existing-repository` validates paths on submit, not on keystroke. In `dialog#create-repository`, `DESKTOP_E2E_DOCUMENTS_DIR` isolates the default `Local Path` into `<runDir>/home/Documents/GitHub`; the input stays disabled until `getDefaultDir()` resolves, and `#existing-repository-path-error` triggers only when the target is already a top-level Git repository (a plain non-git folder is valid).
- Never let a verification run inherit your real `~/.gitconfig`; `launch` isolates `GIT_CONFIG_GLOBAL` inside the run directory.
