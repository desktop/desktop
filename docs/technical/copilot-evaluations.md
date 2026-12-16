# Copilot evaluations

The private sibling `desktop/copilot-evals` repository owns benchmark fixtures,
model presets, grading, workflows, reports, and the headless CLI. Desktop owns
the feature code and its typed evaluation adapter. The private CLI loads the
checked-out Desktop adapter rather than maintaining a separate copy of its
prompts or Git validation.

## Evaluation adapter

Install Desktop's locked dependencies with `npm ci`. Then run the evaluator from
the private sibling repository, passing the Desktop checkout explicitly:

```sh
cd ../copilot-evals
npm run evaluate -- --desktop-path ../desktop --preflight
npm run evaluate -- --desktop-path ../desktop --list-models
```

Desktop provides `runCopilotEvaluation` and `listCopilotEvaluationModels` in
`app/src/lib/copilot-evaluation.ts`. Its versioned input/output types and
`CopilotEvaluationCapabilities` are in
`app/src/lib/copilot-evaluation-protocol.ts`. These modules do not import the
private repository. The CLI owns JSON parsing, process startup, cancellation
forwarding, and the Node bootstrap for Desktop's build-time constants; it uses
the selected checkout's metadata and installed dependencies.

The private CLI rejects unknown versions, fields, features, and input kinds
before invoking the adapter. The adapter independently rejects escaping fixture
paths and Git metadata paths before writing files. Typed callers must supply
validated plain request data. Model preflight and active planning accept an
abort signal; preflight also retains its independent 60-second deadline.
Supported features are `assisted-commit` and `commit-message`. For
`assisted-commit`, inputs are either selected-only analysis or a disposable
repository fixture; for `commit-message`, inputs are repository fixtures only
and successful results also expose the generated `diff` alongside the commit
message response. File contents are UTF-8 strings, including
NUL-containing binary fixtures. Changed-file values of `null` delete files.
Deletions are applied before writes, independently of JSON property order, so
replacing a tracked file with child paths does not require a special ordering.
Every `baseFiles` entry is tracked in the seed commit, even if fixture
`.gitignore` rules match it.
Repository selection lists paths and optional zero-based text hunk indices.
Rename setup and arbitrary binary encodings are not part of this initial fixture
format; analysis fixtures can describe atomic renames.

For example:

```json
{
  "protocolVersion": 1,
  "feature": "assisted-commit",
  "model": "offline-fixture",
  "input": {
    "kind": "repository",
    "baseFiles": { "file.txt": "old\n" },
    "files": { "file.txt": "new\n" },
    "selection": [{ "path": "file.txt" }]
  },
  "transport": {
    "kind": "fixture",
    "responses": [
      { "type": "plan", "groups": [{ "title": "Update the selected file" }] }
    ]
  }
}
```

`fixture` transport supplies explicitly scripted offline model responses.
`copilot` transport uses the real SDK/runtime installed by the selected Desktop
lockfile. Offline runs establish contract behavior, not real-model quality.

The application and adapter share `runAssistedCommitPlanningRequest`: prompt
construction, sanitation, model request, deadline, parsing, and cleanup.
Repository fixtures additionally use real snapshot capture,
`planAssistedCommits`, and cumulative-tree validation. Only canonical
unsafe-split validation permits a fresh single-commit fallback. Turns, including
failed raw responses and fallback requests, remain available in the result.
Successful repository results expose the final canonical plan.

The shared planner submits `CopilotAssistedCommitResponseSchema` on every turn,
including the whole-selection fallback. The model-facing response is
`{"result": <outcome>}`; the adapter's top-level `response` remains the normalized
application outcome, without that wire envelope. Scripted `plan` and uncertainty
responses construct the current model envelope; `raw` responses are
sent verbatim and must explicitly include it when testing semantic rejection.
The planner schema has no refusal outcome: a plan contains one or more commits,
or uncertainty supplies one message for the complete selection.

Each recorded turn includes the exact SDK `responseSchema` and the final
request-correlated root response, including malformed JSON rejected by parsing.
Turn durations are finalized during cleanup even after cancellation or timeout.
Intermediate messages, unrelated/child responses, and superseded corrections
are not reported as the model's final answer. Completion, cancellation, and
error handling use the foundation's production event waiter rather than a
second evaluator-specific completion implementation.

Planning does not create user commits or push. Seed commits are created only
inside owned temporary fixture repositories. HEAD, index, and worktree contents
are compared before and after planning, including failed plans. Fixture
directories and isolated SDK configuration are removed before returning.

The local Git host supplies a clean Git configuration, including snapshot
configuration capture and XDG ignore sources, without application
credential/trampoline services. It does not replace Git execution, ownership
fences, or snapshot/tree validation. Requests for application credentials or
intercepted hooks through this host fail explicitly. Normal application Git
operations retain the existing hook/trampoline environment.
Inherited `GIT_*` environment overrides are cleared before fixture seeding and
snapshot capture, including index/repository routing, command-scoped
configuration, and attribute/history sources. Explicit host and per-operation
overrides still apply, including the snapshot's private index and configuration.

## Live credentials and trust

Live invocations require a non-empty `COPILOT_GITHUB_TOKEN`, `GH_TOKEN`, or
`GITHUB_TOKEN`, in that order (empty or whitespace-only values fall through to
the next variable). The adapter never reads Desktop secure storage or discovers
a logged-in CLI account. The selected model is sent unchanged. For `assisted-commit`, the production
built-in reasoning default is left unset; for live `commit-message`
evaluations, the adapter resolves live model metadata and passes the lowest
supported reasoning effort (or the production fallback when metadata is
unavailable).

Live evaluation sessions use `github/desktop-evals/assisted-commit` or
`github/desktop-evals/commit-message` feature attribution; application sessions
retain `github/desktop/assisted-commit`. By
default live evaluations use the `copilot-desktop-dev` integration ID to keep
evaluation traffic separate from production `copilot-desktop` metrics.
Evaluation callers authenticating with a token bound to another integration
(such as GitHub Actions `github.token` with `copilot-requests: write`) can opt
in by setting `DESKTOP_EVAL_COPILOT_INTEGRATION_ID` (for example
`agentic-workflows`); blank or unset values default to `copilot-desktop-dev`,
and ambient `GITHUB_COPILOT_INTEGRATION_ID` values are ignored. When
overridden, evaluation usage is attributed to that integration instead of
`copilot-desktop-dev`.

The runtime uses a fresh Copilot home and in-memory session storage.
`instructions.global` and `instructions.repository` supply the intended
instruction fixtures; ambient user instructions and MCP configuration are not
loaded. The appended system prompt in a report is not a trace of SDK-internal
instruction expansion or model reasoning.

Do not run untrusted Desktop branches with inference credentials. The selected
branch executes code, regardless of the planner's model-tool restrictions.
Only approved synthetic or appropriately licensed fixtures should be sent to a
provider. The private evaluator performs model preflight and budgets; the adapter
itself does not silently substitute models or retry bad answers.

## Private workflow execution

Evaluation runs, logs, summaries, model answers, scores, and report artifacts
stay in the private `desktop/copilot-evals` repository. This public repository
owns the production feature, its typed adapter, and a thin GitHub Actions
dispatcher workflow (`.github/workflows/copilot-evals.yml`) with
`permissions: {}`. Benchmark data and evaluation diagnostics are never written
to this repository's Actions logs, summaries, artifacts, or PR comments.

`.github/workflows/copilot-evals.yml` triggers two repository-dispatch paths into
`desktop/copilot-evals`, using repository secrets `COPILOT_EVALS_APP_ID` and
`COPILOT_EVALS_APP_PRIVATE_KEY` to mint short-lived GitHub App installation
tokens scoped strictly to `desktop/copilot-evals`:

- **`dispatch-pr`** (`pull_request` `opened`, `synchronize`, `reopened`): runs
  only for same-repository pull requests
  (`github.event.pull_request.head.repo.full_name == 'desktop/desktop'`)
  excluding Dependabot (`github.actor != 'dependabot[bot]'` and
  `github.event.pull_request.user.login != 'dependabot[bot]'`), blocking fork
  PRs from accessing App secrets or triggering runs and avoiding Dependabot PRs
  that do not receive repository Actions secrets or need automated Copilot
  evaluations. It sends a `desktop-pr-eval` dispatch with a generated delivery
  UUID, PR number, and immutable `headSha` / `baseSha`.
- **`dispatch-development`** (`push` to `refs/heads/development`, excluding
  deletions): sends a `desktop-development-push` dispatch with a generated
  delivery UUID and the pushed `before` / `after` SHAs.

The private `desktop/copilot-evals` workflow verifies GitHub's authenticated App
bot sender (`COPILOT_EVALS_RELAY_LOGIN`), private repository identity, same-repo
PR origin, and exact immutable SHA resolution before checking out Desktop code
or supplying inference credentials. For `desktop-pr-eval`, it reports only a
non-required `Copilot evaluations` Check Run on `desktop/desktop` containing the
verdict and a link to the private Actions run. PR evaluations require
`desktop/copilot-evals` `main` to have `desktop-pr-eval` receiver support
deployed first; otherwise dispatches are accepted without starting a PR check.

The hosted HTTPS webhook relay in `desktop/copilot-evals` is optional and not
active when this Actions dispatcher workflow is used. Manual evaluations remain
available in the private repository. See `desktop/copilot-evals`'s README for
receiver setup, environments, and failure recovery. Reports and detailed
diagnostics remain private.
