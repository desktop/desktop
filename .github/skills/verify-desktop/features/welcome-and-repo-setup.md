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
- Open a local repository via CLI (`--cli-open=<path>`) or via `Add an Existing Repository from your Local Drive`.

## Driving it with control-desktop.mjs

Preconditions:

- `control-desktop.mjs launch` succeeded with a fresh `--user-data-dir` and seeded repository.
- `control-desktop.mjs doctor` reports `"healthy": true`.

- **Skip sign-in.** Choose the skip link on the welcome screen. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector 'a.skip-button'`. The Configure Git step appears with Name and Email inputs.
- **Configure Git identity.** Enter name and email. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs fill --selector 'input[placeholder="Your Name"]' --value "GitHub Desktop Verify"` and `.github/skills/verify-desktop/scripts/control-desktop.mjs fill --selector 'input[placeholder="your-email@example.com"]' --value "desktop-verify@example.com"`. Both fields hold the entered values.
- **Finish onboarding.** Choose `Finish`. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs click --selector 'button:has-text("Finish")'` and `.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector '#welcome' --state hidden`. The `#welcome` overlay disappears and the main workspace appears.
- **Confirm repository open.** Wait for the seeded file in Changes. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs wait --selector '//*[contains(normalize-space(), "verify-change.txt")]' --first`. `verify-change.txt` is visible in the changes list.
- **Proof.** Capture the post-onboarding state. Run `.github/skills/verify-desktop/scripts/control-desktop.mjs snapshot --path <evidenceDir>/welcome-ready.aria.txt` and `.github/skills/verify-desktop/scripts/control-desktop.mjs screenshot --path <evidenceDir>/welcome-ready.png`. Both show the repository workspace with `verify-change.txt` listed.

## Gotchas

- On macOS, a `Move to Applications` prompt can appear right after `#welcome` closes. `control-desktop.mjs click` and `complete-welcome` automatically dismiss `Not Now` if visible.
- `control-desktop.mjs complete-welcome` runs this entire sequence as a single helper for downstream features; use the manual steps above when specifically proving onboarding itself.
- Never let a verification run inherit your real `~/.gitconfig`; `launch` isolates `GIT_CONFIG_GLOBAL` inside the run directory.
