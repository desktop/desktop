---
name: verify-credential-sessions
description: Formally verify OAuth credential session lifecycle invariants in GitHub Desktop (CredentialSessions & AccountsStore) using TLA+/TLC. Use whenever changing token renewal, leasing, retirement, sign-in/sign-out ordering, or serialized keychain writes in app/src/lib/credential-sessions.ts or app/src/lib/stores/accounts-store.ts.
---

# Verify CredentialSessions Invariants

This skill formally model-checks the concurrent OAuth credential lifecycle in GitHub Desktop using **TLA+ / TLC** (`tla2tools.jar` `v1.7.4`). It explores every reachable interleaving of sign-in, sign-out, token rotation, token leasing, and serialized secure-storage writes within bounded scope.

## Properties Verified

1. **`StorageMatchesSessionAtQuiescence`** — When all queued keychain writes and token renewals have finished (and no keychain delete failed), the OS keychain holds the exact credential of the installed session, or is empty when signed out.
   - *Harm if broken:* A stale token renewal or stale sign-out deletion overwrites or erases a newer sign-in's credential, silently logging the user out on restart or persisting a revoked token.
2. **`NoRenewalWhileLeased`** — While a Git process holds an active lease on a session's access token (outside the imminent-expiry window), token renewal never starts for that session.
   - *Harm if broken:* Renewal revokes the leased access token out from under a running Git fetch/push/pull, causing transient authentication failures.
3. **`LeaseMatchesActiveCredential`** — While a session remains active, every held lease refers to that session's current access token.
   - *Harm if broken:* A caller receives a lease on an obsolete or rotated-past token.
4. **`RetiredSessionHasNoCredential`** — Once a session is retired, it never receives a credential again and is never re-installed as the active session.
   - *Harm if broken:* A signed-out or replaced session resurrects an access token after retirement.

## Coverage Record & Sync Commit

- **Last confirmed sync commit:** `95ef838fcbeccd2daa1f0d8d68d0016b6dbb58ea`
- **Covered files and functions:**
  - `app/src/lib/credential-sessions.ts`
    - `CredentialSessions.add` (serialized keychain save + atomic retire/install swap)
    - `CredentialSessions.retire` / `retireSession` (synchronous retirement & lease-waiter wake)
    - `CredentialSessions.delete` (queued keychain delete skipped if a newer session is installed)
    - `CredentialSessions.leaseToken` & lease `release` (lease acquisition gated on `!retired && refreshing === undefined && credential?.accessToken === token`)
    - `CredentialSessions.validToken` & `rotate` (lease check, `renewToken`, transient/non-transient failures, pre-write/in-write/post-write retirement checks, `secureStore.setItem`, credential install)
    - `CredentialSessions.write` (per-account FIFO `credentialWriteQueues`)
  - `app/src/lib/stores/accounts-store.ts`
    - `AccountsStore.removeAccount` / `retireAccount` / `deleteStoredAccount`
    - `AccountsStore.requireSignIn` (synchronous retire before deleting stored credential)

### Check if a change touches verified code

```bash
git diff 95ef838fcbeccd2daa1f0d8d68d0016b6dbb58ea -- \
  app/src/lib/credential-sessions.ts \
  app/src/lib/stores/accounts-store.ts
```

If this diff touches any of the functions above, update the model if the behavior change is intentional, rerun the check, and only move the sync commit forward after confirming every action in `model/CredentialSessions.tla` still matches the real code's await boundaries and guards.

## Run the Verification

### 1. Run TLC directly (fast check, ~1s, 4,107 distinct states)

```bash
node .github/skills/verify-credential-sessions/scripts/run-tlc.mjs
```

Requires Java 11+ (`java`) and Node.js. On first run, the script downloads and SHA-256-verifies `tla2tools.jar` `v1.7.4` into `~/.cache/tlaplus/v1.7.4/tla2tools.jar` (or uses `$TLA2TOOLS` if already set).

### 2. Read every result with `/statechart`

Always interpret TLC results with the pstack `/statechart` skill against:

- Spec: `.github/skills/verify-credential-sessions/model/CredentialSessions.tla`
- Full config: `.github/skills/verify-credential-sessions/model/CredentialSessions.cfg`
- Chart-sized config (<= 500 states for Mermaid statechart rendering): `.github/skills/verify-credential-sessions/model/CredentialSessions.chart.cfg`
- Plain-English view: `.github/skills/verify-credential-sessions/model/CredentialSessions.view.mjs`

When an invariant breaks, `/statechart` translates the counterexample into the shortest plain-English sequence of events. When the check passes on the chart-sized config, `/statechart` draws the state transition diagram.

## Scope, Bounds, and Assumptions

- **Verified scope:** One account key (`endpoint + login`) with up to `MaxSessions = 3` sequential sign-ins, `MaxTokens = 4` minted tokens, and `MaxQueueLen = 3` concurrent queued writes in `credentialWriteQueues`.
- **Assumptions:**
  - JavaScript single-threaded event loop: code between `await` points executes atomically.
  - `AccountsStore.requireSignIn` calls `retire` synchronously before its first `await` (matching the contract documented on `ICredentialSessionsDelegate.requireSignIn`).
  - `leaseToken` / `validToken` is modeled outside the `leasedRenewalMargin` (60s imminent-expiry override, where renewal is intentionally allowed even while leased).
- **Not covered:**
  - Multiple distinct account keys interacting (assumed independent by `getAccountKey` partitioning).
  - Real clock arithmetic, `setTimeout` scheduling, `setTokenExpirationForTesting`, or `revokeUnusedToken` network timeouts.
  - `invalidateToken` 401 races, `resolveToken` empty-token fan-out, and `createTokenGetter` token/expiry pairing loop (good candidates for future extensions).
  - Keychain errors on `deleteItem` are tracked via `deleteFailed` because `AccountsStore.deleteStoredAccount` explicitly surfaces an error to the user rather than retrying indefinitely.

## Interpreting Failures & Updating the Model

1. **Real bug vs. modeling error:** Map every step of the counterexample trace back to exact lines in `app/src/lib/credential-sessions.ts` and `app/src/lib/stores/accounts-store.ts`.
   - If every step in the trace is possible in the real TypeScript code, **it is a real bug** — report the counterexample in the code's terms and fix the code (never weaken the invariant to make it pass).
   - If a step in the trace is blocked in the real code by a guard or atomicity boundary that the model omitted, **it is a modeling error** — cite the exact code line and tighten the action precondition.
2. **Intentional behavior changes:** If you intentionally change the lifecycle protocol (e.g., adding a new `await`, changing queue semantics, or changing lease rules):
   - Update `model/CredentialSessions.tla` so each indivisible step matches the new `await` boundaries.
   - Update `model/CredentialSessions.view.mjs` if you add or rename actions/states.
   - Re-run `run-tlc.mjs` and `/statechart` to verify all invariants hold.
   - Update the **Last confirmed sync commit** in this file once the code and model match at the new commit.
