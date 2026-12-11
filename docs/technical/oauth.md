# Developer OAuth App

Because GitHub Desktop uses [OAuth web application flow](https://developer.github.com/v3/oauth/#web-application-flow)
to interact with the GitHub API and perform actions on behalf of a user, it
needs to be bundled with a Client ID and Secret.

For external contributors, we have bundled a developer OAuth application
with the Desktop application so that you can complete the sign in flow locally
without needing to configure your own application.

These are listed in [app/app-info.ts](https://github.com/desktop/desktop/blob/85cf9dbae5055cc4f0de9fb4f7046cd32607e877/app/app-info.ts#L9-L10).

**DO NOT TRUST THIS CLIENT ID AND SECRET! THIS IS ONLY FOR TESTING PURPOSES!!**

The limitation with this developer application is that **this will not work
with GitHub Enterprise**. You will see  sign-in will fail on the OAuth callback
due to the credentials not being present there.

## Provide your own Client ID and Secret

The OAuth client ID and Client Secret are bundled into the application with
webpack. If you want to provide your own Client ID and Client Secret, set these
environment variables:

 - `DESKTOP_OAUTH_CLIENT_ID`
 - `DESKTOP_OAUTH_CLIENT_SECRET`

## Repository account assignments

Desktop can retain multiple signed-in accounts for the same endpoint. Accounts
are identified by their endpoint and login (case-insensitive), and each account
has its own credential session (`CredentialSessions`): token renewal, rejected
token handling, and secure-storage writes for one account never affect another
account on the same endpoint. A local
repository stores a nullable `login`, paired with its GitHub repository's API
endpoint. This is an authentication choice, not a Git author name or email.
Repository Settings exposes the assignment on the Remote tab.

On the first startup after upgrading, repositories without a persisted login
field are assigned the existing account for their endpoint, if one exists.
The match uses every account in the saved account list, including accounts
whose credentials couldn't be read from the keychain, so a locked keychain at
startup doesn't unassign repositories.
The migration writes `null` when none exists and never revisits that choice.
New records default to `null`.

GitHub metadata is uniquely scoped by owner, repository name and account login.
Database version 11 removes an obsolete owner/name-only unique index that older
development builds can reintroduce when opening a newer database. It leaves
account-scoped rows, IDs, permissions, local assignments and dependent cache keys
unchanged; it does not merge accounts or reset the database.

Desktop asks the user to choose an account for an unassigned repository only
at the point one is needed: when Git asks for HTTPS credentials during a
user-initiated operation, or when the user explicitly requests GitHub data.
Fetch, pull, and push never prompt up front, so SSH remotes and public HTTPS
repositories work without an account. When no account is signed in for the
repository's endpoint, Desktop shows the regular sign-in prompt for that
endpoint instead of an empty account choice. A repository whose default remote
is on a GitHub host Desktop hasn't recognized yet (a GitHub Enterprise Server
without a signed-in account, or a remote added outside Desktop) is associated
with that endpoint when Git first asks for its credentials, then handled like
any other unassigned repository. Selecting a repository never probes unknown
hosts. If an assigned login is signed out, Desktop offers to sign back into
that account or choose another. Targeted reauthentication adds `login` and
`allow_signup=false` to the OAuth authorization URL and verifies the returned
identity before accepting it. Any other sign-in adds `prompt=select_account`
so the browser asks which GitHub session to use instead of silently using the
active one. Background operations never open these prompts
and do not fall back to another account.

Explicit sign-out offers to keep or clear matching repository assignments.
Automatic account removal, including token invalidation, preserves assignments.
When an account is signed out because its token is no longer valid, Desktop
says which login was signed out and offers to sign back in to that account.
Changing a repository's endpoint clears its account assignment.

HTTPS Git credentials are resolved in the credential trampoline using its
operation path and a locally cached copy of the repositories store. Both account
and repository updates invalidate that cached view. A requested host must match
the assigned endpoint; an account is never borrowed from another endpoint.
Operations on repositories that haven't been added to Desktop yet, such as
cloning or pushing a new tutorial repository, can pass a `fallbackAccount` in
their Git execution options. It's only used when no repository can be resolved
from the operation's path, the endpoint matches, and the account is still
signed in. It shouldn't be passed merely because an account is available.

### Included and deferred work

- **Cloning and adding local repositories (included):** probe repository access for each
  account on the endpoint. Select the sole accessible account; ask the user when
  more than one account has access. Only a 404 counts as no access. An account
  whose access can't be checked (for example a SAML 403 or a network error) is
  logged and left out, but not treated as lacking access, so it never blocks
  the other accounts. An account signed in from the chooser is checked before
  it's used, and a failure to check it is reported.
  If none has access, cloning proceeds
  anonymously and the repository remains unassigned. A private clone that
  requires authentication fails normally; sign in with an account that has
  access before retrying. Before cloning from the URL tab, Desktop looks the
  repository up with each account on the URL's host, preserving the URL's
  protocol. If none can see it an SSH URL is still cloned as entered, since the
  user's SSH configuration may grant access, while an HTTPS URL fails with an
  access error. The clone dialog has a single GitHub tab whose picker lists
  accounts from every host; it starts out on the account last picked during the
  session, or the first listed account. Cloning from that tab uses only the
  selected account. That account listed the
  repository, so Desktop assigns it without probing for access and fetches the
  repository's metadata on the next refresh. Desktop never falls back to
  another account on the same endpoint, so the clone fails, and nothing is
  assigned, if the selected account has lost access. Publishing likewise uses
  the account selected in its single picker, which lists accounts from every
  host. It starts out on the repository's assigned account when that account
  is signed in, or on the only signed-in account; otherwise the user must
  choose one before publishing. Signing in from the Publish dialog selects the
  new account, and a successful publish assigns the selected account.
- **Account-dependent caches (included):** isolate repository permissions, pull request
  metadata, and check subscriptions between assigned identities.
- **SSH identity selection (deferred):** SSH continues to use the user's SSH
  configuration and agent, not Desktop's HTTPS account token.
- **Copilot identity controls (deferred):** preserve the existing fallback to
  another Copilot-eligible account when the repository account lacks access.
- **Repository-list grouping (included):** preserve GitHub.com owner groups and
  enterprise hostname groups. When an endpoint has multiple retained account
  identities, split those groups by assigned login, with an `Unassociated`
  subgroup for repositories without an assignment. Retained identities include
  signed-in accounts and assignments kept on repositories after sign-out.
  Single-identity endpoints keep their existing headings. Local-only repositories
  with a stored login appear in `Other — @login` groups; unassigned local-only
  repositories remain under `Other`. The `Recent` section is unchanged.
- **Authenticated images and avatars (deferred):** avatar API lookups and private
  image loading still resolve credentials by endpoint rather than repository.
- **Orphaned account-scoped metadata (follow-up):** reassigning a repository
  switches it to the GitHub repository record scoped to the new account, but
  the previous account's record is retained. Records no longer referenced by
  any local repository (or as another record's parent) should be pruned along
  with their dependent protected branches and cached pull requests.
- **Credentials for unassociated remotes (follow-up):** the credential helper
  only uses or prompts for an account when the request matches the
  repository's GitHub endpoint. HTTPS requests for another remote (for example
  an `upstream` on a GitHub host when `origin` isn't) get no credentials. Fixing this
  requires deciding which remote's repository the association should use.

## Desktop-managed commit identities

Preferences/Options > Git > Author > Commit name and email defaults to **Use
Git configuration**, preserving Git's existing global and repository-local
identity behavior. Selecting **Use a separate identity for each account**
enables a separate name and email for each account. These identities are credential-free and remain stored after sign-out.
They use the profile name (or login) and Desktop's privacy-aware preferred email.
Each field follows profile refreshes until the user edits that field.

Both modes display compact identity summaries with an **Edit** button to expand
the name and email fields. **Done** collapses the editor; changes are only applied
when saving Preferences. In Git configuration mode, edits update the global Git
configuration, not repository-specific settings.

The repository's assigned account selects its managed identity, even when the
account is signed out. Unassigned repositories continue using Git's effective
identity. An account signed out before upgrading to managed identities must sign
in once to initialize its identity if no profile was retained.

Desktop passes `GIT_AUTHOR_NAME`, `GIT_AUTHOR_EMAIL`, `GIT_COMMITTER_NAME`, and
`GIT_COMMITTER_EMAIL` to its Git child processes and repository-scoped Copilot
clients, not to the app's global process environment. Native Git still preserves
original authors during amend, cherry-pick, and rebase. Assisted commits capture
the identity variables with their private execution environment so validation,
sign-off, and execution agree throughout a run.
Read-only Git commands that do not query identity remain available when a managed
identity is missing or invalid. Identity queries and mutations still report the
identity error instead of silently falling back to Git configuration. A complete
caller-supplied author/committer environment bypasses live identity resolution,
including explicit unset values captured by an assisted run.

### External applications

**Manage authorship for external applications** is an additional, off-by-default
checkbox shown when Desktop manages identities, not a third identity mode.
Preferences Save applies it and Cancel discards the draft. Selecting **Use Git
configuration** suspends external management while remembering the checkbox;
returning to Desktop management reactivates the saved choice.

When enabled, Desktop appends a plain include after the existing contents of
the global Git configuration. The relative include points to
`.github-desktop-identities/identities.gitconfig` beside that global config,
whether it is the usual home-directory file, an XDG config, or Git's configured
global path.
Desktop records this logical path for subsequent updates and cleanup, including
after restart. Changing global configuration locations while management is
enabled is not supported. To adopt a different location, disable management and
save, then enable it and save again so Git selects the location anew.
Symlinked global configuration stays symlinked; relative paths resolve beside the
logical config path, as they do in Git. Desktop obtains candidate paths from
`git var GIT_CONFIG_GLOBAL` and matches the file selected by Git's config editor,
which otherwise returns the resolved symlink target. All generated files, including the router,
its relative identity includes, and the `.owner` directory marker, stay inside
that one `.github-desktop-identities` directory. The dot prefix hides it on POSIX;
Desktop also attempts to set the Hidden attribute when creating it on Windows;
failures are logged without preventing external authorship from being configured.
Subsequent updates
do not re-hide a directory the user has chosen to unhide. Files are credential-free
and have an ownership header. Desktop refuses to overwrite unrecognized files or
directories at these locations.
An installation is recorded only after the managed directory's ownership has
been established, so a rejected user-owned path does not prevent disabling.

Each assigned repository emits conditions for its common Git directory and linked
worktree metadata directories. New worktrees inherit the defaults automatically,
without synchronization. If separately tracked checkouts share a common directory
but have different account assignments, the last matching entry in the generated
file supplies defaults for the entire worktree network. Unassigned checkouts emit
no conditions and do not block inheritance from another tracked checkout.
Worktree metadata matching does not extend to nested repositories or submodules.
Routing escapes literal glob characters and preserves tabs in repository paths;
Git subsection names use different escaping rules from configuration values.

The included `user.name` and `user.email` are **global defaults**. Repository-local
and worktree-specific configuration, explicit `author.*`/`committer.*` settings,
and environment or command-line overrides keep normal Git precedence. Desktop
does not move or restore an installed include during background synchronization.
Applying edited authorship settings explicitly restores the include if absent
and moves it after later global settings; saving unrelated preferences does not.
Consequently external
applications may intentionally use a different identity from Desktop, whose own
author/committer environment variables continue to work independently.

Desktop synchronizes routing when the ordered list of repository paths and
assigned accounts changes, including additions, removals, relocations and
reordering. Pending requests are coalesced and unrelated account or repository
updates do no configuration I/O. Refreshing or changing the worktree list does
not trigger synchronization.

Git resolves each repository's Git directory and common directory once per path
during a Desktop session. These paths are assumed stable until the repository
path changes; Desktop resolves them again after restart. Persisted common-directory
paths preserve routing for unavailable tracked repositories, even if Desktop has
not yet marked their checkout missing. If Git cannot find a checkout or its
repository metadata, Desktop logs a warning and uses its saved common directory.
Git discovery must identify the tracked checkout root; an enclosing checkout
found after nested repository or submodule metadata disappears is treated as
unavailable, never used as that repository's route.
Other Git errors still surface. A repository
without known metadata must be located before management can be enabled for it.
Retained identities continue working after sign-out.

Identity filenames are derived from the account endpoint and login, not its name
or email. Editing an identity or refreshing its effective profile fields replaces
only that account's file, without resolving Git directories or rebuilding routing.
Explicit authorship edits also check the global include's placement as described
above; automatic profile refreshes do not. Each identity file is replaced atomically, but
edits to multiple accounts take effect independently rather than as one transaction.
Failed writes can be retried; unchanged identities are left alone.
Synchronization requires Desktop to be running; it does not watch or rewrite
configuration while closed.

Disabling external management or switching to Git mode first removes the
global include, then deletes the entire managed directory, including old generated
identity files. This reveals the user's current configuration without restoring
stale backups or accessing repositories. Other global configuration is preserved.
Desktop identifies its include by the exact value
`.github-desktop-identities/identities.gitconfig`, not section layout or comments.
Git parses configuration and removes matching entries from a temporary copy,
preserving unrelated entries, including other paths in the same include section.
When applying settings, Desktop appends its stanza at the end of that copy
because `git config --add` may insert into an earlier include section.
Git validates that the complete ordered list of unrelated entries is unchanged
before Desktop atomically publishes the result under the global file's Git lock.
LF and CRLF files are supported; Git may leave empty section headers or adjust
formatting. Legacy marker comments are ignored and may remain after removal.
If the include cannot be safely removed, Desktop leaves the referenced files intact.
If unexpected files, symlinks, or directories are present in the managed directory,
Desktop removes its include but preserves the directory and reports the cleanup
failure instead of deleting unrecognized data.
Lock conflicts, unrecognized files, and synchronization errors are surfaced
rather than reported as success. An external synchronization failure does not
roll back saved account identities or assignments, skip author refreshes, or
abort saving unrelated preferences. Author refreshes after identity-setting or
account-assignment changes wait for external synchronization to settle, so they
read the updated Git configuration. Callers sharing a reconciliation report its
failure once. The desired preference and installation location are retained
across restart.
Background updates do not retry unchanged failed inputs during the same session.
Changing relevant inputs (including a repository becoming available again at the
same path), saving authorship preferences again, or restarting Desktop retries
synchronization. Failed explicit include repairs retain their
pending intent for retry or restart; successful repairs clear it.
Cleanup failures retain the installation record
for recovery; retries do not lock the global configuration after its managed
include is already absent. To deactivate
manually, remove the matching `include.path` entry or empty the managed routing file.
Do not delete referenced identity files while the routing file is active.

The commit-author popover checks the effective managed email against the assigned
account's verified and noreply addresses, just as it checks Git-configured emails.
Choosing a custom identity does not guarantee attribution on GitHub. In managed
mode, email corrections update the account identity and affect its other assigned
repositories, not Git configuration. After sign-out, the popover explains that
Desktop retains the identity but cannot verify account attribution until sign-in;
repository author-email rules still apply.

## Short-lived credentials (preview)

Beta, development, and preview builds (`GITHUB_DESKTOP_PREVIEW_FEATURES=1`)
opt into requesting `offline_access` in addition to Desktop's existing OAuth
scopes; production builds consult Central's rollout. GitHub.com, GitHub
Enterprise Cloud, and GitHub Enterprise Server 3.23.0 or newer are eligible.
Before opening browser authorization for a GitHub Enterprise Server endpoint,
Desktop probes its `/meta` endpoint with an unauthenticated `HEAD` request to
read `x-github-enterprise-version`. Older or unrecognized GHES hosts continue
using the existing scopes without consulting Central. The authorization response
determines whether the account uses rotating credentials. Existing non-expiring
tokens remain supported; this does not automatically migrate existing accounts.
Reauthenticate to opt an eligible account in.

The flag controls acquisition only. Disabling the preview must not stop renewal
of already-issued credentials. Do not force expiring tokens in the OAuth app's
registration while older Desktop versions remain in use.

### Storage and renewal

`AccountsStore` is the credential authority in Desktop's single main renderer.
It keeps the account list and delegates renewal, token resolution, rejected-token
handling, and ordered secure-storage writes to `CredentialSessions`.
Electron's single-instance lock prevents a second Desktop instance from owning
the same application profile. Main-process private image requests delegate token
resolution to that renderer; Git subprocesses use the existing trampoline.

`CredentialSessions` tracks the issuing session of account snapshots and
propagates that association through owner-produced token, lease, and profile
copies. The association lives outside `Account` fields and serialized account
data. A replacement sign-in produces a distinct snapshot instead of rebinding
old objects, even when the access-token string is reused. Session-bound getters
reject unknown or retired snapshots rather than inferring identity from token
text. Ordinary endpoint/user-ID fresh-account lookups still follow the current
same-user sign-in; operations that must retain their origin use bound getters.

Rotating credentials are persisted as a versioned record containing both tokens
and their expiry metadata in one OS secure-store item. Refresh tokens are never
part of `Account`, local storage, IPC, Git credentials, or Copilot SDK credentials.
Existing plain access-token entries are still readable. There is no plaintext
fallback when secure storage fails.

Before authenticated work, Desktop renews a token that expires within ten minutes
(inclusive), or whose expiry is unknown. Concurrent callers share one exchange.
Once rotation starts, even callers with a shorter validity requirement wait for
that exchange rather than receiving the old token that rotation invalidates.
Secure writes, account replacement, and sign-out are coordinated so a late
exchange cannot restore a signed-out account. Both replacement tokens must be
saved before publishing the new access token.

Sign-out captures the credential to revoke in the same synchronous step that
retires its session. A renewal published before retirement is revoked by sign-out;
a replacement received after retirement is handled by unused-credential cleanup.
Failure to delete secure storage is reported without discarding the credential
needed for remote revocation.

API clients resolve credentials for every request, including clients created
before rotation. Git and Git LFS receive a freshly resolved token as their
username/password; Desktop's trampoline disables other credential helpers for its
Git operations, so it does not populate external credential caches.
Git reuses that token for every request it makes, so each Git process holds a
lease on it until the process exits, shared with the Git LFS processes it
starts. Anyone who needs a leased token renewed waits until it is released,
or until it is within a minute of expiring. During a token's last ten minutes,
work that needs a renewal can therefore wait for a long Git operation.
Private images use bounded, sender-checked IPC.

Refreshable Copilot sessions use the SDK's token-provider callback. Desktop
requires more than 61 minutes and one second of validity and subtracts the
one-minute safety buffer from the reported lifetime. Lifetimes are rounded down
to whole seconds, as required by the SDK; the extra renewal second prevents
rounding from crossing its one-hour rejection boundary. Unknown, invalid, or
buffered lifetimes of an hour or less fail explicitly. Only access tokens and
remaining lifetimes cross that boundary.

Each client's static authentication and SDK provider bind to the same originating
session before asynchronous preparation. Commit-message generation captures
that context before model discovery. The static token is resolved after runtime
preparation, immediately before client construction, and quota token lookups
stay bound across SDK startup. Metadata calls keep the ordinary ten-minute
renewal margin, rather than the SDK session margin.

Providers follow rotation within their session and read the access token and
expiry from the same credential snapshot. Retirement permanently rejects both
existing providers and attempts to create a provider from an old account
snapshot, even if the same user signs in again or the later sign-in reuses the
access-token string. A new sign-in needs a new account snapshot and client.

Copilot does not hold a token lease for the duration of an invocation. Preflight
alignment does not protect an SDK request that is already running: a long-running
invocation can still fail if another consumer rotates and revokes its token.

Commit-message generation and conflict resolution cancel their own waits for
client preparation and SDK session creation without waiting for Git leases to
end. Generation also cancels its wait for shared model discovery. Shared discovery
and credential renewal continue, and cancellation does not release another
operation's token lease. Clients and sessions returned after cancellation are
stopped or disconnected once. Conflict cancellation remains an abort rather than
a transport failure or a retry.

### Testing token expiration manually

When the test menu is enabled, open **Help > Show popup > Token expiration**.
It is available in development and test builds, and when
`GITHUB_DESKTOP_PREVIEW_FEATURES=1` is set, using the same gate as the other
test dialogs.

Select a signed-in account with a refreshable token. Choose an expiration date
and time in your local timezone, or use a preset and adjust it further. Presets
only change the selected date; **Apply expiry** installs the override.
**Reset override** restores the original expiration.

The override only changes the current credential session's in-memory access-token
expiry. It never changes GitHub's actual token lifetime, the refresh token's expiry,
or secure storage. It clears on successful token renewal, sign-out, replacement
sign-in, or app restart. Non-refreshable tokens cannot be overridden, and changes
are rejected while renewal is in progress.

Applying an override does not start an authenticated operation. Existing operations
waiting on a token lease recheck the new expiry. Start an authenticated operation
to exercise the normal renewal logic: ordinary callers use the ten-minute margin,
while Copilot session creation uses 61 minutes and one second. For example,
**In 62 min** allows about a minute before Copilot preflight renews the token.
Already-running SDK sessions can retain their cached expiry until their next
token-provider callback; start a new generation to exercise the new metadata.

### Failure and recovery

Transient refresh diagnostics retain only a bounded failure kind, not the
original exception, response body, URL, or credentials:

| Kind | Classification |
| --- | --- |
| `timeout` | Desktop's 30-second request or response-body deadline |
| `network` | Fetch rejects before returning an HTTP response |
| `rateLimited` | HTTP 429; HTTP 403 with exhausted rate-limit or retry-after headers; OAuth `slow_down` or `rate_limit_exceeded` |
| `server` | HTTP 5xx, regardless of response body |
| `otherHttp` | Other unsuccessful HTTP responses without a recognized OAuth error |
| `otherOAuth` | Other OAuth errors in a parsed response |
| `unknown` | Unexpected request processing failures or unclassified errors from the renewal provider |

These categories do not change retry or sign-out behavior. The existing
`tokenRefreshTransientFailureCount` remains the total. Each classified event
increments that total and exactly one `tokenRefreshTransientFailure*Count`
subtype in the same stats transaction. Older stored totals predate the subtype
counters, so totals can exceed subtype sums across the instrumentation rollout.
Renewals initiated with a debug expiration override remain excluded. HTTP rate
limits and server failures are classified before reading the body. Failed
exchanges abort any remaining response transfer without changing the failure
kind to a timeout. Known refresh rejection and malformed successful responses
retain their existing non-transient handling.

- Temporary network/service failures retain credentials, fail the operation
  with connection guidance, and allow the next authenticated operation to retry
  immediately. They do not sign the user out. Simultaneous callers still share
  an in-flight renewal. Git operations keep using the current access token
  instead while it has not expired.
- Explicit refresh rejection or a malformed replacement pair signs the user out
  and immediately asks whether to sign in again, matching the existing
  invalid-token flow. Choosing **No** leaves the account signed out; the usual
  sign-in options remain available in Settings/Preferences > Accounts. Choosing
  **Yes** opens sign-in for the same account, including the original
  Enterprise endpoint. Local repositories, their account assignments, and
  changes remain unaffected.
- Failed persistence after rotation never returns the new access token or falls
  back to plaintext. Desktop signs out and removes the unusable stored
  credential before attempting to revoke the unused replacement. Revocation
  runs independently of waiting credential consumers, has a 30-second
  cancellation deadline, and logs failures without preventing sign-in recovery.
- During sign-in, credentials returned by the code exchange remain owned by the
  sign-in flow until it hands them to `AccountsStore`. Cancellation before that
  point, profile lookup failure, or failed persistence attempts the same bounded,
  nonblocking cleanup of unpublished credentials. Once handed over, credentials
  are owned by `AccountsStore` and are not revoked merely because the sign-in UI
  is dismissed, even while they are still being saved.
- Overlapping sign-ins for the same account are saved one at a time, and each is
  signed in as soon as its save succeeds. The last successful save wins, both
  in memory and after relaunch; a failed save leaves the current account
  signed in. Signing out does not cancel a sign-in that is still saving.
- If a Git operation needs credentials for a repository whose assigned account
  has been signed out, foreground operations ask the user to sign back in or
  choose another account, and background operations fail with the usual
  authentication error. If the account is signed out while the credential
  helper is getting its token, for example because renewal was rejected, the
  operation fails without a second prompt: signing out already offers to sign
  back in.
- OAuth exchanges have a 30-second deadline, including response parsing. They
  reject redirects and are never automatically replayed. Errors and lifecycle
  logs do not include token values or server-provided error descriptions.
- Stale 401 responses do not invalidate a replacement credential. API requests
  already in flight when a pair rotates can still fail: rotation invalidates
  the old access token as well as its refresh token. Desktop does not blindly
  replay mutations; retry the user operation after a failure. Git operations
  are only affected if they run past their token's expiry.
- If the server consumes a refresh token but its response is lost, a later
  attempt can be rejected. Sign-in is the recovery path; Desktop cannot make
  remote rotation and local persistence transactional.

### Compatibility and validation

Older Desktop versions cannot read the new secure-record format. Sign out before
downgrading and sign in again in the older version. Keep renewal support in
rollback builds even if new acquisition is disabled.

Run the OAuth protocol, account lifecycle, authentication integration, image IPC,
consumer, recovery-dialog, and account-settings tests with `yarn test`, followed
by the full suite.
The tests use mock OAuth responses and in-memory secure stores. Before broad
rollout, also verify real browser authorization and rotation on macOS and Windows,
Git/LFS, Copilot SDK cached-token rollover and long-running invocations,
sleep/resume, keychain failures, and supported Enterprise deployments.
Security review and rollout approval remain release requirements.

Device-bound credentials, token sharing with `gh`, forced migration, a token
export interface, SSH changes, and third-party credential-helper replacement are
outside this feature.
