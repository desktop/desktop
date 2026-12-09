# Assisted commit runs

The Changes action connects the repository-owned assisted mode to an
awaited local transaction, optionally followed by a repository-authorized push.
Ordinary manual commits share the repository's optional push preference and
native push pipeline, but keep their separate local execution path.
Amend/squash forms, tutorials, and standalone commit-message generation also keep
their separate paths.

## Ownership and UI

`ChangesSidebar -> FilterChangesList -> CommitMessage -> Dispatcher ->
AppStore._createCopilotAssistedCommits -> AssistedCommitCoordinator` is the request path. Dispatching the
callback is not success. The returned `AssistedCommitRunOutcome` distinguishes
`local-ready`, cancellation, declined consent, busy
admission, and local transaction errors.
Only a verified executor result can reach local acceptance.

`IChangesState.assistedCommit` is a discriminated state: idle, consent,
preparation/capture, analysis/whole-selection summarization, validation,
committing (zero-based index, total, title), finishing, rollback, or error.
The feature coordinator owns the run ID, AbortController, original repository/account intent,
immutable request/options, snapshot, checked plan, result, and retained recovery
capability. Components own only presentation. Switching tabs/repositories or
unmounting the form does not cancel or orphan a run.

The implementation lives in `lib/assisted-commit/`, with distinct owners rather
than additional feature machinery inside AppStore:

| Module | Responsibility |
| --- | --- |
| `coordinator.ts` | First-click preparation, one awaited request, synchronous local acceptance boundary |
| `state.ts` | Exact run identities, UI/error publication, reader obligations and resource admission |
| `context.ts` | Issuing account/model/provider intent, freshness and authorization continuity |
| `execution.ts` | Consent-to-snapshot preparation, complete plan validation, native execution and accepted-plan statistics |
| `selection.ts` | Weak selection certificates, original diff lineage and current-content reconciliation |
| `selection-display.ts` | Verified display-diff installation without broadening selection |
| `readers.ts` | Associated status/diff readers, manual consumption, deferred refresh/history and settlement |
| `dialogs.ts` | Assisted consent and the shared owner-aware native hook-failure queue |
| `recovery.ts` | Composed recovery functions over those owners; no second run or capability registry |

```mermaid
flowchart TB
  App["AppStore<br/>Dispatcher entrypoints, repository cache and UI integration"]
  C["coordinator.ts<br/>Prepare request, await run, accept local result"]

  App -->|"Delegates assisted operations"| C
  C -->|"Execute validated plan"| E["execution.ts<br/>Capture, plan, validate and create commits"]
  C -->|"Reconcile, recover and settle"| R["recovery.ts<br/>Rollback, cleanup and retry"]

  subgraph Services["Feature-owned services"]
    direction TB
    S["state.ts<br/>Run identity, UI state and resource ownership"]
    X["context.ts<br/>Account/model intent, freshness and authorization"]
    D["dialogs.ts<br/>Consent and native hook-failure queue"]
    Readers["readers.ts<br/>Status/diff lifetimes and deferred refresh/history"]
    Selection["selection.ts<br/>Selection certificates and reconciliation"]
    Display["selection-display.ts<br/>Verified selection display"]

    Readers -->|"Certify and reconcile selections"| Selection
    Readers -->|"Install verified display diffs"| Display
  end

  C -.->|"Composes shared owners"| Services
  E -.->|"Uses shared owners"| Services
  R -.->|"Uses same owners and capabilities"| Services

  E --> Planner["Constrained Copilot planner"]
  E --> Git["Native Git transaction engine"]
  R -->|"Rollback or retry cleanup"| Git
```

This diagram shows module responsibilities and collaboration, not an exhaustive
import graph. Dashed links represent shared lifecycle services.

AppStore retains existing repository cache publication, conflict/menu updates,
ordinary operations and Dispatcher entrypoints. Its repository port supplies
current-snapshot resolution from the working-directory-keyed GitStore cache,
existing refresh, full refresh, History loading and local commit-stat recording.
A current configuration reader, the shared model resolver and
synchronous change/error notifications complete the integration. No owner
receives AppStore or accesses its private members. Native engine capabilities
remain the same objects throughout execution, cleanup and retry; extracting
ownership does not serialize, copy or reconstruct them.

Local acceptance finalizes the verified native result under the existing
HEAD/ref/index fences after the last cancellation/authorization check. It never
accepts merely because the executor returned. Accepted bookkeeping clears
rollback and cleanup-only authority together. Refresh, associated readers and presentation still settle
through their feature owners even when an observer throws.
Only after complete settlement and release does AppStore hand opted-in local
commits to ordinary Desktop Push. No commit-transaction owner spans the network.

RepositoryStateCache reconciles assisted state by database ID, independently of
the repository's metadata hash. An alias or refreshed GitHub metadata must not
hide progress, permit a duplicate run, or disconnect Cancel. Distinct repository
IDs retain independent preferences, progress, and errors. The existing
per-repository commit-mode and shared commit-push storage supply restart persistence;
active runs and
recovery capabilities are not reconstructed after process death.
Native GitStore publication has one authoritative store per repository ID/path;
obsolete metadata-hash emissions cannot replace a newer tip or local-commit list.
Historical getters route native work to that authoritative store while preserving
newest draft/co-author input revisions.
Path-changing transfers do not forward old-hash writes into the new path.
Old background stores stay isolated and cannot overwrite the moved history.

The animated panel announces concise phases and actual commit indices/titles.
Its existing options control occupies the reserved top-right header area, inside
the same transition/inert wrapper as progress and recovery. The run's busy guard
still disables options without hiding Cancel or replacing error/retry controls.
Manual mode keeps its separate action-bar control and draft focus behavior.
Cancel remains reachable until acceptance and is disabled during recovery.
After local acceptance, Cancel cannot roll history back, even before Push starts.
Ordinary Push owns network progress, authentication, hook prompts and errors;
there is no second pushing/retry state machine in the Copilot panel.
Settled errors are inline, with details using existing error presentation;
unresolved recovery offers Retry rollback, not a dismiss-to-ready escape.
That existing retry also retains a temporary-cleanup capability when capture
failed before publishing a snapshot. Full transaction recovery always takes
priority: removing temporary files alone never acknowledges history, index or
lock recovery. Without a full recovery token, retry removes only the engine-owned
temporary directory through `retryAssistedCommitCleanup`, then reconciles current
selection with read-only Git. A failed cleanup retains the identical capability
and admission locks; success clears only that obligation. Current external HEAD,
index and working-file edits are not rolled back by a cleanup-only retry.
Error state records whether original settlement is still underway. Retry and
Dismiss are disabled in UI and backend until that exact owner has settled; error
publication does not itself release Git ownership.
Required recovery remains reachable independently of preferred Manual/Copilot
mode or current execution eligibility.
Manual fields remain inert/AT-hidden, and their draft is never replaced or
cleared by assisted success, failure, cancellation, or an empty commit.

## Admission, consent, and frozen inputs

Execution preconditions checked by both UI and backend include an authenticated
Desktop-enabled eligible account and the packaged runtime.
Shared `getAccountForCopilot` selection serves ordinary generation and conflict
resolution, preferring the repository-assigned account, then the first
Desktop-enabled account. `getAccountForCopilotAssistedCommits` uses that same
selection policy among accounts whose assisted-commit rollout is enabled:
beta, development, or preview features are enabled **or** the account's
`features` contains `desktop_copilot_assisted_commits`. A different account's
flag cannot authorize the selected account. The model picker uses its owning
account's rollout. Test release-channel builds require the account flag unless
development or preview features are enabled.
Desktop entitlement remains required; retired commit-message, SDK and conflict
rollout flags are not eligibility gates. Ordinary generation always uses the SDK.
The account-scoped `assisted-commit` model preference resolves to
`CopilotModelRequest`, including BYOK credentials. The Assisted commits picker
reuses the existing model picker and persistence, independently of ordinary
commit-message generation and conflict resolution. An absent selection uses
the normal default model resolution, not the ordinary-generation preference.
Built-in models retain the SDK's default reasoning effort; BYOK models retain
their configured effort and provider timeout. Model changes apply to future
first-click intents, never to an already prepared or active run. Assisted SDK
sessions use the distinct `github/desktop:assisted-commit` client attribution;
ordinary generation and conflict resolution retain their own client identifiers.

Unknown co-author and filtered-hidden-selection confirmations remain ahead of
execution. Desktop first prepares an opaque, weakly owned first-click intent
with immutable request, repository/HEAD, account/model and file versions.
Warning continuations keep immutable file/line selections,
trailers, and options; a stale continuation cannot silently use a broader set.
The feature context also checks selection, branch intent, mode, amend/conflict state,
options, and account intent after awaited preflight steps.
Account intent is bound to its issuing credential session, not an access-token
string. Renewal within that session remains valid; replacement sign-in retires
the request even if it reuses the same token. Synchronous binding checks acquire
no tokens, and empty commits bypass credential binding entirely.
Repository account reassignment also revokes prepared and active runs, including
background runs while another repository is selected. Deferred refresh and
History work resolve the current assigned repository snapshot when delivered;
an older snapshot cannot select another account on the same endpoint.

Assisted consent has its own `AssistedCommitDisclaimer` and 30-day timestamp,
not the manual-generation disclaimer's continuation or acceptance. It accurately
describes one or more generated local commits and cancellation. Declining starts
no snapshot, model analysis, or history mutation. Local preflight versions read
only selected filesystem metadata (not file contents/diffs or a Git snapshot),
so consent/keychain waits can reject newly edited selected files. These versions
are conservative freshness checks, never executor authority.
Every requested partial mask is also certified against its retained Desktop
diff basis before those versions become first-click freshness. This local
selection verification is not AI analysis or transaction snapshot capture;
read-only diff commands cannot stage or refresh the real index. Verification
repeats before capture and before authorizing the captured capability. Changed
or unverifiable initial masks require reselection, not a fresh numeric remap.
Retained bases include their original selection shape. Display refresh in
eligible assisted mode validates initial line selections before changing
selectable bounds. Incompatible views are excluded for reselection. Lineage
also survives derived `All`/`None` shapes across mode/fallback transitions, so
implicit whole-file promotion cannot bypass backend certification later.
Only explicit user selection updates establish a new basis; refresh never
manufactures a basis for an unverifiable partial mask.
An authorized snapshot temporarily owns retired UI masks while reconciliation
installs current selection authority; that handoff is not an unverifiable new
selection. Settled presentation-only errors and ownerless refresh/diff selection
readers do not lock the repository or mark settled error presentation as
settling; manual-commit pre-verification explicitly locks the repository while
verifying retained restored selections before commit admission.

After admission and consent, the transaction engine freezes and verifies exact
selected bytes, identities, line selections, HEAD, and semantic original index
state (ignoring stat-cache-only rewrites from external `git status` refreshes
while still rejecting staged entry, flag, permission, resolve-undo, or corrupt
index changes). Index lock acquisition retries transient `EEXIST` contention
with bounded backoff and cancellation support. Only
snapshots matching the original preflight versions and complete intended HEAD
can proceed to planning; an internally consistent newer capture is not authorization.
Only
`snapshot.analysis` crosses the planner boundary. The
[assisted commit planner](assisted-commit-planning.md)
validates the entire plan and every cumulative tree before execution. Its
uncertainty/valid-unsafe-split fallback requests a fresh whole-selection message;
invalid output, quota/auth failures, stale content, or observer errors never
trigger fallback.

Generated messages are checked against applicable repository rules before any
commit, including configured trailers/sign-off, author/committer email and branch
constraints.
Validation reads the snapshot's frozen identities/configuration, not newer live
Git settings. Complete raw native commit messages/identities are checked again
before each created object is published, including hook-modified messages.
Display-oriented truncated summaries/bodies and synthetic separators are never
used as validation input. Prepared custom-model intent also freezes non-secret
provider/model definitions; deletion or modification fails rather than silently
switching an assisted request to the default model.
Provider and credential revisions are frozen before awaited preflight, checked
through planning/publication/acceptance, and changes abort affected active runs.
Empty commits bypass this model/credential continuity check entirely.
Native message prevalidation uses hook-free, signing-free private commit
metadata under the already-validated plan. It changes no real refs or index and
does not count as a user commit. This gives exact `git commit --signoff` and
cleanup semantics rather than approximating sign-off with configurable
`interpret-trailers`. Temporary message metadata is snapshot-owned and disposed.
Messages are not wrapped, truncated, or otherwise rewritten beyond the existing
Git message/trailer conventions. Every generated commit receives the same
captured co-authors, sign-off, and skip-hooks options.

With no selected changes and Allow empty commit enabled, Desktop validates one
explicit plan titled exactly `Empty commit`. It performs no model request,
credential resolution, AI consent surrogate, or title prompt. Hooks may run;
a hook changing the required title causes rollback. Allow-empty resets only at
accepted success, and the manual summary/description remain unchanged.

## Coordinating Desktop Git activity

Git mutations sharing overlapping working files or Git metadata are conservatively
serialized, including parent checkout and cross-worktree branch rename. Unrelated
repositories retain independent state and execution. Existing input restoration
(Undo/amend/co-authors) advances the shared input revision just like manual edits.
Mutation admission resolves each caller's working, Git, common and object
directories, including transitive native/environment-provided alternate object
stores and peer linked worktrees outside the main checkout. Git resolves the
alternate dependency graph; Desktop does not change its environment or config.
When no assisted commit run or protection is active, ordinary mutations, status
loads, and local clones skip this Git metadata discovery and only record their
working path; if an assisted commit run starts while those operations are in
flight, assisted admission lazily resolves their shared metadata before
admitting the run or acquiring a lease.
Cleanup
snapshots become selection authority only after original first-click binding
succeeds; rejected captures cannot authorize replacement-content selections.
Complete resource-set ownership allows nested operations from the same caller,
such as ordinary create-and-checkout in a linked worktree. Observer callbacks
inherit neither Git nor destructive-resource ownership. Locate guards a missing
old path without querying vanished Git metadata, then guards the chosen path.

`git/repository-operation.ts` supplies per-canonical-path leases and tracks full
operations plus their Git subprocesses. Acquisition blocks new writers, then
drains already-admitted work before capture. It never kills a status reader or
reads around an in-flight index mutation.
The coordinator rejects already-admitted mutations before registering an assisted run.
This keeps ordinary compound operations intact, rather than letting a new
preparing/consent owner interrupt their later checkout. Low-level acquisition
still drains complete admitted readers; new mutations never queue behind a run.
Ordinary mutation reservations are not exclusive destruction locks: background
fetch does not newly prohibit an otherwise-enabled manual commit or checkout.
Both kinds register complete lifetimes for reciprocal assisted admission.
Worktree add/read/switch and paired local name/email writes run through
Dispatcher/AppStore as whole operations. Worktree add/move guard canonical
destinations as well as source resources.
Worktree removal retains the upstream missing/force/deferred-checkout options.
Its reservation covers the follow-up checkout through actual settlement.
Shared ancestry checks handle filesystem roots without doubling separators,
including Windows drive roots, while retaining canonical case normalization.
Clone operations reserve their destination before preparatory Git/auth/progress
work and retain canonical protection through recursive checkout. Clone dialogs
disable affected destinations and revalidate after remote-info waits.
Local-path and `file://` clone sources also retain read operations through the
complete clone, including their physical aliases, shared metadata and peer
worktrees. They wait for an assisted source run to settle rather than copying
transient commits that may be rolled back. Network and scp transports retain
Git's existing transport selection.
File URL mapping follows native Git rather than browser URL normalization:
Windows preserves authorities (including `localhost`) as UNC servers and accepts
local drive forms such as `file://C:/repo`; POSIX Git ignores authorities.
Percent decoding precedes path parsing, while literal `#`, `?` and `+` remain
path characters. Source coordination protects that native path without rewriting
the URL passed to Git.
Native clone subprocess ownership derives from its explicit destination, not
the application's execution cwd. Relative destinations follow native cwd
resolution, and unrelated clones remain independent of an assisted checkout
containing the unpackaged application. Other commands retain cwd ownership.
Read-only global configuration queries used during clone preparation have no
worktree admission resource: they cannot refresh its index and must not wait
behind the application checkout's lease. Global mutations remain guarded.
Configuration classification parses genuine flags and their operands once per
decision. Literal values after `--`, including `--get` or `--list`, never grant
read-only admission.
Repository creation likewise runs through Dispatcher/AppStore with a complete
destination reservation. Initialization, registration, template writes and the
initial native commit keep ownership even after dialog dismissal/unmount.
Creation options are frozen before those awaits; protected destinations are
disabled and rejected before filesystem writes.
UI selection/dismissal runs after native creation ownership ends. Error handlers
leave both Git and destructive authority; delayed continuations retain no
destructive privilege once their exact operation token has finished.

AppStore mutation entrypoints and GitStore operations participate in this
coordination. Competing commit/amend/checkout/rewrite/discard/network/worktree
operations fail rather than queue a delayed mutation. Selection/options/mode
changes are likewise guarded, in addition to disabled UI, history actions,
menus, and toolbar controls.

Status/diff/indicator refresh requests coalesce during the owned scope. Other
readers defer until release. Full reader lifetimes are tracked so an existing
refresh cannot schedule an untracked index-refreshing subprocess after capture.
Transaction observers and UI emissions explicitly leave async operation
ownership; an observer cannot inherit permission to mutate the repository.
That includes streamed terminal chunks, GitStore updates, and AppStore errors.
Worktree move/delete operations guard both their command repository and target
worktree; another worktree cannot remove a running transaction's files.
Destructive parent/main-repository removal also guards every protected worktree,
Git directory and shared common directory, including a linked worktree outside
the main repository's filesystem tree.
Move/delete/discard guards cover affected directories and active descendants,
not just command cwd. They also protect files inside active roots, using
bidirectional overlap, and refuse admission against in-flight affected paths.
Deferred readers capture run association before waiting;
they cannot lose exclusion policy when the live run map is cleared.
Associated selection readers retain mutation admission and UI protection for
their complete verification/publication lifetime, even after the Git lease
releases. Settlement drains those readers before reusable admission. These reads
use command-local optional-lock-free strict error propagation; failures remain
inline and retryable rather than becoming quiet cancellation.
Ownerless refresh and diff selection readers (running without an active run
while restored selections remain) do not acquire the repository lock or set
`isCommitting`, keeping file checkboxes and edits interactive. Retiring a
restored selection revokes the shared certificate across all derived display
selections, and a recovery- or display-diff verification failure for a file
already superseded by a newer user selection is ignored rather than invalidating
unaffected files. If a newer assisted commit run takes ownership while an
ownerless reader is in flight, a stale or failed ownerless read skips
invalidation and error emission rather than disturbing the active run.
Status requests waiting behind sealed settlement carry only their exclusion
policy into the resumed read, not the old run's ownership or recovery fences.
Newly observed rows remain unchecked; ordinary later refreshes keep existing
behavior. A replacement run uses its own association, and the stale request
cannot clear its partial selections.
Physical working/Git/common/object protection is separate from the Git lease:
finalization does not remove it while readers or locked refresh recovery remain.
Related repositories' backend and UI admission use that same protection.
The context uses public async-hooks resource callbacks rather than Node's
AsyncContextFrame-backed AsyncLocalStorage, which can fatally crash in an
Electron renderer realm. This is exercised against the production Electron app,
not just Node unit tests.

Reconciliation inside the retained result/recovery scope uses command-local
`GIT_OPTIONAL_LOCKS=0`. Neither process.env nor Git configuration is changed.
Required assisted readers propagate errors rather than using GitStore's
ordinary success-shaped failable-operation defaults.
This prevents benign Desktop status refreshes from invalidating the original or
installed index. The engine continues its selected-file checks; unselected
working-file edits remain allowed and uncommitted, and are observed afterward.
Remaining/newly observed changes are excluded after success rather than being
automatically selected for the next assisted action.

## Cancellation, hooks, and recovery

Cancellation is cooperative: the run owner aborts its controller and settles only
its owned consent/hook popup. Native hook interception can stop a running hook;
Desktop still awaits the actual Git outcome before rollback. Ignore continues
the current ignorable hook failure, not a run-wide hook bypass. Later planned
commits still run hooks unless the user selected bypass up front.

All native hook failures, including ordinary commits and pulls, share one
owner-aware popup queue. Assisted failures retain their run-owned popup ID, so cancellation/dismissal cannot
close an unrelated dialog or leave a callback promise unresolved. Declining a
hook recovers the whole local run. Account/sign-in/token/policy revocation aborts
active work and remains an authorization error rather than a quiet cancellation.
Each resolver belongs to one immutable failure identity; stale repeated
settlement cannot remove or strand a later prompt.
Error cause traversal retains domain, SDK, billing, aggregate, cleanup, and
recovery identities, including wrapped cancellation and 402 display metadata.

The executor's `committed` progress is not completion. Even after successful
execution, the run owner retains the result's original-index backup through awaited
reconciliation and calls `verifyAssistedCommitTransaction` to recheck selected
content, full HEAD identity, and installed index. Cancel or selected-content
mutation here rolls back the successful result before acceptance.

Verified rollback restores only run-created history and the original index;
it never writes old bytes to the working tree. Original selections are restored
when independently verified unchanged, not inferred from an error code.
Mutated text selections are reconciled by original HEAD/content
anchors against the current diff, not stale unified-line offsets. Ambiguous,
atomic, renamed, removed, or changed-identity content remains excluded with a
review/reselection message. Newly observed unselected content stays excluded.
Partial restoration always compares canonical and displayed diffs, even when
selected-file metadata is unchanged: unselected attributes or textconv settings
can change display offsets without changing selected bytes.
Restored selection objects retain weakly owned canonical diff, full HEAD and
backing-version authority. Every later display installation verifies that
authority before updating selectable bounds; changed display/content is excluded,
never promoted implicitly to whole-file selection.
Whole-file and atomic restoration also retain HEAD/backing-version authority.
Newly authorised snapshots and successful Manual commits consume old UI
authority; failed commits retain it. Rollback creates fresh current-content
authority instead. Per-file partial masks retain their displayed diff basis when
created, independently of whichever row is currently visible. Pre-capture
cancellation and decline verify those individual bases without dropping
unchanged nondisplayed masks. Display certification uses actual whitespace
options, excluding unsupported views into a settled review state.
Reader failure invalidates uncertified restored selections even after the
original run is gone, unless a newer assisted commit run has since taken
ownership of the repository. Certified rows merge into the latest status rather
than overwriting unrelated newly discovered rows.
Manual commits consuming restored selections lock the repository (`isCommitting`
and protected resources) during restored-selection pre-verification and defer
their selection readers through the actual native commit and hooks. Success
retires the consumed authority before releasing those readers; failure retains
it for verification.
An in-flight post-commit hook therefore cannot make the commit's own HEAD change
look like unauthorized selection drift.
After resource discovery, the admitted reader-gated Manual scope rechecks the
captured masks against current selection/status and certifies their original
HEAD/diff/file versions before any native staging. Captured selections whose
restored authority was retired before admission are rejected even if the
underlying certificate map was already cleared; a refresh that invalidated
those masks during admission cannot authorize them again merely by finishing.
Certified restored partial diffs also follow the native Manual staging path.
After message/unstaging awaits, patch formatting uses that verified diff rather
than applying old numeric masks to a freshly fetched diff. Later unselected
edits remain in the working tree and cannot become committed selected lines.
Ordinary selections without restored authority retain their existing staging
behavior.
Ownerless refresh and commit admission certify every retained restored selection,
including nondisplayed files. Refresh-only restoration likewise merges checked
selections into current rows/status rather than reinstalling a captured list.

Interfered or failed recovery retains its real engine capability in the feature owner,
the original cause and recovery metadata in state, and an explicit retry action.
Retry performs recovery/reconciliation only: no new planner, commits, or push.
External ref changes and meaningful external index changes (staged entries,
semantic flags, permissions, resolve-undo records, or corrupt bytes) are never
overwritten to manufacture ready state, while stat-cache-only index refreshes
remain recoverable. Repeated failed retries preserve the original failure
alongside the latest retry error instead of nesting recovery wrappers.
If rollback succeeded but status/selection reconciliation failed, the error
instead offers Retry refresh and retains the original cause; cancellation cannot
suppress that independent failure.
After verified rollback and cleanup, Retry refresh reconciles against the current
HEAD, not a requirement to return to the original branch. If the branch or commit
has changed, original selections remain unchecked and require review. HEAD must
remain stable throughout reconciliation. Unresolved native recovery still retains
its original history fence and capability.
Unreconciled refresh errors still lock new commits and cannot be dismissed to
reuse stale selections. Metadata-hash transfers redirect old and current cache
representations to reconciled content while preserving draft inputs.
Pull request preview is disabled while an assisted run or recovery locks the
repository. Stale preview requests and file-selection reads are ignored before
querying Git, including when a physical lease protects an otherwise idle view.
Restored selections carry a full-HEAD/file-version fence through deferred reads.
Every pre-capture exit, including Cancel and declined consent, independently
checks first-click freshness. Settled failures resume ordinary diff readers;
retained snapshot existence does not itself keep the UI frozen.
Uncaptured exits recheck versions after awaited HEAD/diff verification and carry
the same fence through teardown. Verified cancellation explicitly resumes the
current Changes diff as well as deferred History visualization.
Uncaptured exit reads use already-acquired ownership rather than waiting behind
their own lease. Required coalesced reconciliation finishes before acceptance;
an optional post-accept refresh failure retains accepted outcome/statistics and
offers refresh of current accepted state, never pre-run selection restoration.
Retry and dismissal deregister the exact old owner before publishing idle, so a
synchronous subscriber may safely start another run. Automatic history file/diff
loading deferred during retained result ownership resumes as a strict read after
release, even under retained refresh protection and when the already-selected
SHA remains unchanged. Failed visualization requests remain deferred until
success or explicit supersession. This optional visualization keeps ordinary
error handling separate from accepted transaction results. Accepted statistics
settle before optional History/error notification delivery; throwing observers
cannot reject an already accepted outcome or skip its bookkeeping.
Initial and retry publication run inside cleanup-protected ownership scopes.
Cancel records its idempotency flag before abort effects and notifies observers
afterward; notification failure cannot prevent signal/popup/hook cancellation.
Reader settlement drains and verifies until quiescent, then seals admission
before its final await returns. New reads coalesce until settlement completes.
Repeated invalidation retains existing causes, including SDK/billing metadata.
Deferred nonselection refresh failures use the same cause-preserving transition.
Mandatory teardown/completion bookkeeping is cleanup-protected independently
from error-notification delivery.
Final optional delivery is protected for cancellation, declined consent and
failed runs too. Verified settled outcomes stay controlled; existing errors
retain notification causes without restoring a removed owner or affecting a
replacement run. Deferred History waits for every unfinished/recovery owner,
not just owners with a successful executor result.
Verified cancellation and declined consent publish idle only after mandatory
reader/resource settlement, through guarded final delivery.
Successful retry publishes idle only through this settled delivery path, after
exact-owner deregistration and mandatory cleanup.

## Local acceptance boundary

`acceptVerifiedAssistedCommitTransaction` is the explicit local acceptance fence.
It holds parent-owned HEAD, full branch-ref and real index locks while completing
verification and the synchronous final authorization/cancellation check.
Recovery ownership is finalized while those fences remain held; a fence-cleanup
failure reactivates retained recovery. The closing UI phase disables cancellation
because this accepted boundary cannot be interrupted. `acceptLocalAssistedCommitRun`
then resets allow-empty/appropriate filters and returns to idle after owned
cleanup. Per-commit statistics count accepted commits, not rolled-back progress.
Final selected-content reads are followed by a complete backing-version vector
before the synchronous boundary; an earlier selected file cannot expire while a
later file is being read.
A final non-yielding metadata-only check closes the asynchronous sampling window.
Synchronous filesystem access is limited to this short acceptance fence; content
capture and all other transaction I/O remain asynchronous.
Post-accept presentation failures preserve truthful local-ready outcome and
accepted statistics. They never invoke pre-run selection restoration or rollback
after finalisation.
Ordinary Manual completion also treats a failed statistics write as nonfatal,
logging it without skipping draft/options/status/history success bookkeeping.

## Optional push and retry

### Opt in once per repository

**Push after committing** lives in both Manual and Copilot commit options menus,
beside sign-off, bypass commit hooks and allow-empty (and co-authors in Copilot
mode). It defaults off. AppStore/Dispatcher save only a boolean under
`automatic-commit-push-<repository ID>`; missing or invalid values mean off.
This is the single authoritative setting, named `pushAfterCommit` in application
state. The unreleased assisted-only key is not read or migrated.
Changing modes does not change or copy the preference.
Aliases, metadata refreshes, path moves and rebuilt caches retain that ID's
choice. Other repository IDs keep their own choice; no unreleased global setting
is migrated, and unpersisted placeholders never read or write a shared saved key.

For assisted runs, the first confirmed action freezes this choice separately from
snapshot options. Changing options during a warning cannot silently add a push.
Both modes retain the originating repository and branch for the handoff; switching
the visible repository cannot redirect automatic publication.

### Accept locally, then use ordinary Push

```mermaid
flowchart TD
  Start["Create local commits safely"] --> Verify["Verify selected content, HEAD and index<br/>Final authorization and cancellation check"]
  Verify -->|Cancelled or invalid| Recovery["Guarded rollback / required cleanup"]
  Verify -->|Accepted| Accepted["Local success<br/>Cancellation and rollback end here"]
  Accepted --> Settle["Settle readers, cleanup, status and History<br/>Release commit-transaction ownership"]
  Settle --> Ready{"Auto-push enabled and settlement complete?"}
  Ready -->|No| Local["Keep commits locally"]
  Ready -->|Yes| Branch{"Still on originating branch?"}
  Branch -->|No| Guidance["Keep commits<br/>Explain how to review branch and use Push"]
  Branch -->|Yes| Push["Ordinary Desktop Push<br/>Original repository and branch"]
  Push -->|Failure or cancelled prompt| Error["Keep commits<br/>Normal error / hook / authentication UI"]
  Error -->|Retry push| Push
  Push -->|Success| Done["Normal fetch, status and History refresh"]
```

Assisted commits always use `acceptVerifiedAssistedCommitTransaction`, including
the final synchronous authorization/cancellation check under native HEAD, branch
and index locks. Failed local execution, declined consent or unresolved cleanup
and recovery never hands off to Push. Required local reader/refresh failures also
prevent automatic handoff until the user resolves them. A recovery retry does not
silently start a new automatic push.

Manual commits retain their existing staging, message, sign-off/co-author,
commit-hook and success bookkeeping. They clear their draft and allow-empty
option and count their local commit before optional publication. Assisted success
does not alter the separate manual draft. No manual model request is added.
Manual commit completion does not wait for automatic Push; its errors remain
visible through the ordinary error UI.
If another operation prevents Push from starting, Desktop shows a busy error
with **Retry push**. It does not silently drop or queue automatic publication.

After local success and complete settlement, `AppStore.pushAfterCommit` checks
the current native branch and invokes the same `_push` backend as the Push
button. A branch change before handoff produces visible standard guidance rather
than pushing a different branch. The handoff supplies its originating branch;
ordinary operation admission, repository account selection, session-aware
authentication, proxy resolution, pre-push hooks, pending tags, upstream setup,
fetch and refresh remain ordinary Push behavior.

**This is deliberately not a frozen-SHA/destination contract.** Once handed off,
Push uses ordinary current branch/configuration/account behavior, not a retained
URL, physical object-graph certificate or selected-content recheck. Pending tags
are included exactly as for normal Push. Normal configuration changes and retry
semantics apply. No automatic force option is added.

Push failure, declined hook/authentication prompt or an unknown remote outcome
never rolls back accepted local commits. Native push errors use the standard
error dialog and ordinary **Retry push** action, not an inline assisted recovery
capability. Retry never invokes a planner or creates another commit; it retries
normal Push using current repository state. After remote acknowledgement a
follow-up failure remains a normal Push/refresh error, not a local commit failure.
There is no special refresh-only publication retry. Local commit statistics
count once; ordinary push statistics count acknowledged pushes, not failures.

With no remote, the ordinary Publish dialog provides setup guidance; automatic
handoff does not invent a destination or create a remote repository. A new branch
on an existing remote uses normal `--set-upstream` behavior.
Manual amend, tutorial, history-rewrite, merge/conflict, squash, rebase and
cherry-pick/multi-operation continuations retain explicit publication paths.

Only the shared repository preference persists across restart. Accepted local
commits remain available to ordinary Push without reconstructing a run.

### Regression coverage and retired contracts

`commit-auto-push-test.ts` covers real local bare remotes, both modes' ordinary
handoff after ownership release, branch/repository changes, native failures and
ordinary retry without recommitting/replanning, tags and upstream publication,
empty/partial commits, scope exclusions, local statistics, cancellation on either
side of acceptance, and cleanup/reader failures that prevent handoff.
Its instrumented Git trace asserts zero `assistedPush*`/`assistedPublication*`
certification commands. Hook tests exercise native abort/ignore behavior.
Existing capture/executor, selected-only planning, account-session authorization,
clone/worktree and recovery suites continue to protect local transaction safety.

The former destination/config/include/alternates/ref-path certificate suites,
atomic custom upstream metadata publication and pinned-SHA retry/refresh tests
were removed with those contracts, not translated into new guarantees. Their
push-only UI phase/percentage matrices were also removed. Local fenced acceptance,
pre-accept cancellation/rollback, selected-content and cleanup recovery assertions
remain independent of automatic publication.
