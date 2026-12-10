# Assisted commit planning

The assisted commit planner consumes frozen selected-only analysis, proposes
commit groups and messages, and validates the complete plan before execution.
The [assisted commit feature owners](assisted-commit-runs.md) own the application
workflow, consent and optional push; the
[transaction engine](assisted-commit-transactions.md) owns Git execution and
recovery. Ordinary message generation uses a separate prompt and request path.
All three Copilot generation features use per-run
[SDK response schemas](copilot-structured-output.md).

## Public contracts

`CopilotStore.proposeAssistedCommitPlan(account, analysis, repositoryPath, options)`
accepts **only** `IAssistedCommitAnalysis` as change content. Its options carry
the existing `CopilotModelRequest`, repository message rules, an `AbortSignal`
and `mode: 'plan' | 'single-commit'`. It returns a parsed
`CopilotAssistedCommitResponse`, not an executor capability. Neither the snapshot's
private handles nor a live file list can be serialized through this API.

`parseCopilotAssistedCommitResponse(analysis, content, mode)` accepts bare JSON.
`validateCopilotAssistedCommitResponse(analysis, unknownResponse, mode)` provides
the same wire checks for other backends. Both reject unknown fields, executable
properties, malformed/truncated responses, wrong snapshots, invalid titles,
non-string descriptions, unknown IDs, duplicate/missing units and empty groups.
They return immutable data, never paths, patches, blobs or staging operations.
Paths and `oldPath` in analysis are descriptive only.

`planAssistedCommits(snapshot, propose, options)` is backend independent. It
borrows the caller's snapshot and passes only `snapshot.analysis` to `propose`.
It returns the canonical `IValidatedAssistedCommitPlan` capability from
`validateAssistedCommitPlan`. All cumulative trees, exact-once ownership,
selected-file identity, original HEAD and original index are checked before
integration can stage or create any real commit. This helper neither disposes
the snapshot nor executes the returned plan.

Analysis progress is an awaited `onPlanningProgress` observer with
`kind: 'planning' | 'summarizing-selection'` and the number of selected units.
The existing awaited `onProgress` observer receives canonical validation
progress. Model output and these callbacks never imply committed history.
Observer failures stop the operation, including errors whose code happens to
be `unsafe-plan`.

## Grouping guidance and unit limits

Normal planning enumerates reasons selected units belong together: one feature
or user-facing capability, one bug/root cause, a cohesive module/subsystem concern,
a shared prerequisite, meaningful ordered steps of a complex change, or a
coordinated contract/migration/rename/interface change. Related implementation,
UI, tests, docs, styles and config follow their purpose when the units permit.
Common folders or a shared app are evidence, not reasons to merge unrelated
features. Dependency ordering can yield separate coherent commits; it does not
require one large commit. There is no minimum count or per-file/folder/step quota.

Atomic change IDs remain indivisible (binaries, renames, copies, symlinks,
mode-only changes, full deletions, and large files). Text-hunk change IDs
(`kind: "text-hunk"`) may either be assigned whole in `changeIds` or partitioned
across commits using `partialChanges` with 1-based inclusive changed-line ranges
(`1..changedLineCount`), with zero gaps and zero overlaps. When formatting the
model prompt, Desktop prefixes each changed line in a `text-hunk` diff with its
1-based index (`[1]`, `[2]`, ...) while keeping raw unified diffs in the
snapshot for recovery. Desktop validates every cumulative intermediate tree
before execution and rejects unsafe boundaries (such as splitting an
unterminated EOF line before subsequent additions), falling back to a single
whole-selection commit when needed.
One commit remains correct for a single purpose or unavoidable indivisibility,
and is also an acceptable outcome whenever the planner cannot confidently split
the selection. It must still accurately describe and own every selected unit.
The planner organizes and describes changes; it does not certify code correctness
or backward compatibility. It must return a commit plan or one whole-selection
message; there is no model-selected refusal outcome. A behavior change or lack
of executed tests does not prevent describing the selection. Inability to split
uses one commit or `uncertain-boundaries`, followed by the same canonical
validation. Ambiguous changes are described from observable selected content
without inventing intent.
Both prompts lead with producing a usable message, including for small changes,
and distinguish describing source content from approving or executing it.
Misleading commands inside comments do not prevent planning. A synthetic worked
example demonstrates ignoring such commands without copying its identifiers
into the current response. A final checklist reinforces snapshot identity,
nonempty plans, exact ownership and nonblank titles; it does not change the
response schema, validation or retry policy.
Whole-selection fallback omits partitioning reasons and still requires one
fresh message covering all selected units. Both modes enforce the same schema,
ownership and validation rules. Synthetic tests verify this prompt contract and
complete input preservation, not measured model grouping quality.

## Outcomes and the only fallback

The backend-independent response contract has two exact shapes. SDK model
output wraps the response in `{"result": ...}` as one flat object containing
`kind`, `snapshotId`, `commits`, `title`, and `description` (with unused branch
fields set to `""` or `[]`), so strict providers can enforce the schema without
nested `anyOf` unions or optional properties. The SDK adapter validates and
strips the unused branch fields while unwrapping that envelope before applying
these existing validators.

```json
{
  "kind": "plan",
  "snapshotId": "opaque-snapshot",
  "commits": [
    {
      "title": "Describe only this group's selected changes",
      "description": "Optional body following applicable instructions",
      "changeIds": ["opaque-change"],
      "partialChanges": [
        {
          "changeId": "opaque-text-hunk",
          "lineRanges": [{ "start": 1, "end": 5 }]
        }
      ]
    }
  ]
}
```

```json
{
  "kind": "uncertain-boundaries",
  "snapshotId": "opaque-snapshot",
  "title": "Describe the entire selected changeset",
  "description": "Optional whole-selection body"
}
```

Explicit uncertainty becomes a `createSingleAssistedCommitPlan` request with
reason `uncertain-boundaries`, followed by normal full-plan validation.
`plan` may itself contain a single commit covering the entire selection.
Unsupported outcomes, including the former `unsafe` response, are rejected as
`invalid-response`; they are not repaired or converted into invented messages.
There are no agent-initiated questions.

Only `unsafe-plan` from **canonical cumulative-tree validation of an otherwise
valid multi-commit proposal** permits one additional model turn. That turn gets
all of the original analysis in a new session with `mode: 'single-commit'`.
It must supply a fresh accurate whole-selection message. No first split message,
untrusted previous output or Git error text is inserted into the new prompt.
The helper explicitly creates a single plan with reason `unsafe-split`, then
validates it again. Failure of that validation remains an error; there is no
third turn. Invalid output, auth/quota/timeout errors, cancellation, stale
selection/index/history, disposal and observer errors never trigger fallback.

## Instructions, model selection and authority

The distinct planner prompt does not inherit ordinary generation's 50-character
title preference, optional lockfile exclusion or generic body convention.
Applicable global and repository Copilot instructions control content, language,
message structure and requested trailers. The SDK owns instruction loading,
precedence and applicability; Desktop does not implement those policies. Beyond the wire
schema, the required message invariant is a nonblank single-line title without
NUL. Bodies are optional strings without NUL. Copilot attribution is omitted by
default unless applicable instructions explicitly request it.

The planner relies on normal SDK loading of global, repository and scoped
custom instructions. It retains `systemMessage.mode: 'append'`,
`skipCustomInstructions: false`, and the repository cwd, without overriding
`configDirectory`. Desktop does not discover instruction paths, read or copy
instruction files, create a private instruction directory, fetch instruction
source bodies through RPCs or reinsert them into the user prompt. SDK changes
to discovery, precedence or applicability therefore do not require a parallel
Desktop implementation.

Because an explicit SDK environment replaces the inherited environment,
the planner preserves home/Copilot/config directory variables and OS paths,
without forwarding ambient SDK runtime or tool overrides. Tests launch the
shipped SDK 1.0.18/runtime 1.0.94 with a separately configured Copilot home,
synthetic instructions and a completely local fake model. They prove global
and repository root bodies reach the model before the appended planner prompt.
The runtime advertises scoped instruction files in its native instruction table,
but does not inline their bodies in this no-tools session. Desktop leaves that
behavior to the SDK rather than reading/reinjecting those bodies or enabling
file tools. These tests establish prompt inclusion and tool policy, not semantic
adherence to message instructions.

Configured MCP processes can start under normal SDK behavior even with zero
exposed model tools, an empty `mcpServers` object and config discovery disabled.
The runtime fixture explicitly observes a configured MCP startup sentinel,
while file-hook sentinels remain absent and tool metadata/model requests expose
no tools. Tool filtering and permission rejection do not promise to prevent
configured processes from starting. The SDK's per-session `disabledMcpServers`
accepts exact known names, not a documented disable-all wildcard. The planner
supplies no servers of its own and does not inventory, parse, copy or mutate
user/repository MCP configuration to manufacture such a list.

Client creation uses the account's current session-bound token getter, not an
access token copied from an account snapshot. Planner sessions go through the
same credential-aware SDK session factory as ordinary generation: refreshable
GitHub credentials supply a rotating token provider, while legacy and explicit
BYOK sessions omit that provider. The bound provider rejects retired sign-ins
even if a replacement sign-in reuses the token. Cancellation abandons only the
planner's waiter, not shared renewal; late-created clients remain owned and
are stopped.

Repository message-rule descriptions reuse existing enforced/bypass filtering,
control-character sanitation and deduplication. Those rules and the complete
analysis are user-channel **data**, surrounded by fresh cryptographically random
per-request tags. Neither diff/rule text nor model/error text enters the trusted
system channel. Custom instructions and rule constraints cannot override the
schema, title invariant or Desktop's authority.

Every session has an empty tool allowlist plus exclusions for all built-in,
MCP and custom tools. Permission requests always reject. Supported SDK controls
disable config discovery, filesystem hooks, host Git context/status, skills,
explicit plugin/agent routes, extensions, canvases, interactive input, schedules,
memory, embeddings retrieval and cross-session storage.
SDK-added coauthors are disabled with `coauthorEnabled: false`. Instructions
use the established SDK mechanism, not model file tools. Configured MCP startup
is separate from model tool access. This is a constrained SDK configuration,
not an OS sandbox; Desktop's own Git engine remains the canonical safety authority.

Session configuration follows supported SDK options and normal local-session
defaults. The planner omits the obsolete `remoteSession` option: SDK 1.0.18
documents local-only `"off"` as its default, while 1.0.27-preview.1 no longer
exposes that option. No replacement remote/export policy is emulated.

Callers use `getAccountForCopilotAssistedCommits`, which filters accounts by the
assisted rollout before shared `getAccountForCopilot` selection and Desktop
entitlement. Beta and development builds, or builds with preview features
enabled, do not require the account flag. Otherwise, the selected account must
have `desktop_copilot_assisted_commits` in `features`.
Test release-channel builds also require the account flag unless development or
preview features are enabled.
Runtime availability and issuing-session authorization remain required; the
feature's dialog owner manages assisted consent. The independent `assisted-commit`
model preference reuses the existing picker and account-scoped persistence, not
the ordinary commit-message preference.
Explicit built-in model IDs are retained when metadata is unavailable; planning
borrows already cached metadata and never starts an unowned shared-cache fetch.
Built-in models, including `auto`, leave
reasoning effort undefined so the SDK/model default applies, rather than selecting
the lowest supported effort. BYOK model, provider and explicit effort pass through
unchanged; an absent BYOK effort also retains the SDK/provider default. Ordinary
commit-message generation uses the lowest supported effort.
Configured timeouts must be finite, positive and within the runtime timer range,
otherwise they fail explicitly.

## Limits, errors and lifecycle

The complete serialized user prompt has an inclusive 4 MiB UTF-8 protocol limit,
including rules and delimiters. Responses have an inclusive 1 MiB UTF-8 limit.
These are transport/structural bounds, not title style rules or a promise that
every model's context window can fit that input. Nothing is truncated or batched;
smaller model context limits remain observable SDK errors. Automatic compaction
and infinite-session workspaces are disabled.

`CopilotAssistedCommitError` carries `code`, `cause` and `cleanupErrors`.
Codes include `invalid-response`, `empty-selection`, `prompt-too-large`,
`invalid-request`, `cancelled`, `timed-out` and `cleanup-failed`.
Canonical engine errors retain their original types/codes. Transport/auth
failures propagate unchanged; the existing SDK session-error adapter preserves
402 quota/billing metadata as `CopilotError`. Cleanup failure is not success:
it preserves any earlier request error in `cause` plus the cleanup errors.
Integration should inspect that cause when presenting actionable billing data.

The request deadline covers client setup, SDK session creation (including its
instruction loading) and model response. Cached model metadata is synchronous;
every SDK setup await is cancellable. Cancellation and
timeout force-stop the owned ephemeral runtime; late-created clients/sessions
are disposed. Late cleanup failures are logged because cancellation has already
been delivered.
Response waiting uses Desktop-owned send/events and the enclosing deadline,
not SDK `sendAndWait`'s independent timer; all response/idle/error/abort listeners
are removed on completion or cancellation. Successful/error cleanup disconnects
the session and awaits client shutdown, bounded to one second before force-stop.
For the owned stdio runtime, SDK force-stop waits for child exit and disconnects
sessions, pending requests and host callbacks. Desktop also joins the original
graceful continuation (with a separate one-second bound); a delayed disconnect
cannot start another stop after force-stop began. Only confirmed force-stop plus
settled graceful work recovers a teardown timeout/error, with a content-free
warning. A failed force-stop or unjoined continuation remains `cleanup-failed`;
the earlier request/billing/cancellation/timeout error stays in `cause`.
Cancellation during cleanup cannot return a successful plan.
Every owned in-memory filesystem is cleared and rejects late reads/writes.
SDK session journals use that filesystem; no per-session content is written to
disk or the shared session store. There is no Desktop-owned instruction config
directory to clean up. Unrecovered client/session cleanup failures stay visible,
including their `cleanupErrors` in the standard Details dialog.

The caller must keep using `withAssistedCommitSnapshot` for snapshot resource
cleanup. The planner never assumes ownership of it.

## Run orchestration

Apply existing account eligibility and consent **before** capture or any model
request, resolve the account's independent assisted-commit model selection, and
pause index-refreshing status requests while the snapshot is active.
The execution owner can then compose the backend contracts:

```ts
const result = await withAssistedCommitSnapshot(
  repository,
  request,
  async snapshot => {
    const checked =
      snapshot.analysis.changes.length === 0
        ? await validateAssistedCommitPlan(
            snapshot,
            createSingleAssistedCommitPlan(snapshot, {
              reason: 'empty-selection',
              title: callerProvidedEmptyCommitTitle,
            }),
            options
          )
        : await planAssistedCommits(
            snapshot,
            (analysis, mode, signal) =>
              copilotStore.proposeAssistedCommitPlan(
                account,
                analysis,
                snapshot.repositoryPath,
                {
                  request: selectedCommitMessageModel,
                  commitMessageRules,
                  mode,
                  signal,
                }
              ),
            options
          )

    // The execution owner consumes the checked plan inside the snapshot scope.
    return executeAssistedCommitPlan(snapshot, checked, options)
  },
  options
)

if (options.signal?.aborted) {
  await rollbackAssistedCommitTransaction(result, options)
} else {
  finalizeAssistedCommitTransaction(result)
}
```

Allow-empty must bypass **all model analysis** with an explicit caller title.
Non-empty planner invocation rejects empty analysis even if an integration
accidentally calls it. The [transaction engine](assisted-commit-transactions.md)
owns commit progress, hook callbacks and selected-content checks.
The [assisted commit feature owners](assisted-commit-runs.md) coordinate their UI
controls, visible errors, cancellation, result acceptance/rollback and optional
push/retry through the coordinator and its execution, recovery and push modules.
Do not turn a checked plan into a JSON capability or execute it outside the
active snapshot scope.

## Evaluation

The application store and the [headless evaluation bridge](copilot-evaluations.md)
share the planner request lifecycle in `copilot-assisted-commit-request.ts`.
The private evaluation repository owns fixtures, model comparisons, grading,
and reports; it does not copy the planner's prompts or validation.
Repository benchmarks run real snapshot capture and cumulative-tree validation
without publishing commits. Offline scripted responses establish contracts,
while live runs measure model correctness and output quality separately.
