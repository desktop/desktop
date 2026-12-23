------------------------- MODULE CredentialSessions -------------------------
(*
 * TLA+ specification of OAuth credential session lifecycle, token rotation,
 * token leasing, retirement, and serialized secure-storage writes in
 * GitHub Desktop.
 *
 * Source of truth:
 *   - app/src/lib/credential-sessions.ts
 *   - app/src/lib/stores/accounts-store.ts
 *
 * Scoped to one account key (endpoint + login) with bounded sessions, tokens,
 * and write-queue depth.
 *)

EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
  MaxSessions,  \* Maximum number of distinct sign-in sessions (e.g. 2)
  MaxTokens,    \* Maximum number of distinct access tokens minted (e.g. 4)
  MaxQueueLen   \* Bound on pending credentialWriteQueues length (e.g. 3)

Sessions == 1..MaxSessions
Tokens   == 1..MaxTokens
NoSession == 0
NoToken   == 0

VARIABLES
  activeSession,  \* sessionsByKey.get(key): NoSession or s \in Sessions
  nextSession,    \* Next fresh session ID to allocate
  nextToken,      \* Next fresh access token ID to mint
  retired,        \* [Sessions -> BOOLEAN]: session.retired
  sessionCred,    \* [Sessions -> 0..MaxTokens]: session.credential?.accessToken
  leasedToken,    \* [Sessions -> 0..MaxTokens]: active lease token (0 = none)
  rotateStage,    \* [Sessions -> {"idle", "renewing", "waitingWrite", "writing"}]
  rotateToken,    \* [Sessions -> 0..MaxTokens]: renewed token during rotate()
  secureStore,    \* 0..MaxTokens: credential currently persisted in keychain
  writeQueue,     \* Seq of queued credentialWriteQueues entries
  writeInFlight,  \* {"none", "addSetItem", "deleteItem", "rotateSetItem"}
  deleteFailed    \* BOOLEAN: whether a keychain deleteItem failed since last write

vars == <<
  activeSession, nextSession, nextToken, retired, sessionCred, leasedToken,
  rotateStage, rotateToken, secureStore, writeQueue, writeInFlight, deleteFailed
>>

-----------------------------------------------------------------------------
(* Initial state: signed out, empty keychain, empty queue. *)

Init ==
  /\ activeSession = NoSession
  /\ nextSession = 1
  /\ nextToken = 1
  /\ retired = [s \in Sessions |-> FALSE]
  /\ sessionCred = [s \in Sessions |-> NoToken]
  /\ leasedToken = [s \in Sessions |-> NoToken]
  /\ rotateStage = [s \in Sessions |-> "idle"]
  /\ rotateToken = [s \in Sessions |-> NoToken]
  /\ secureStore = NoToken
  /\ writeQueue = << >>
  /\ writeInFlight = "none"
  /\ deleteFailed = FALSE

-----------------------------------------------------------------------------
(* Helper: enqueue a DeleteOp if within the queue bound. *)

CanEnqueue == Len(writeQueue) < MaxQueueLen

PendingAdds ==
  Cardinality({ i \in 1..Len(writeQueue) : writeQueue[i].op = "add" })

-----------------------------------------------------------------------------
(*
 * 1. Sign in / replace account: CredentialSessions.add()
 *    app/src/lib/credential-sessions.ts:171-192
 *)

EnqueueAdd ==
  /\ nextToken <= MaxTokens
  /\ nextSession + PendingAdds <= MaxSessions
  /\ CanEnqueue
  /\ writeQueue' = Append(writeQueue, [op |-> "add", tok |-> nextToken])
  /\ nextToken' = nextToken + 1
  /\ UNCHANGED <<
       activeSession, nextSession, retired, sessionCred, leasedToken,
       rotateStage, rotateToken, secureStore, writeInFlight, deleteFailed
     >>

StartAddWrite ==
  /\ writeInFlight = "none"
  /\ Len(writeQueue) > 0
  /\ Head(writeQueue).op = "add"
  /\ writeInFlight' = "addSetItem"
  /\ UNCHANGED <<
       activeSession, nextSession, nextToken, retired, sessionCred, leasedToken,
       rotateStage, rotateToken, secureStore, writeQueue, deleteFailed
     >>

\* setItem succeeds; synchronously retires previous session and installs new one.
FinishAddWriteSuccess ==
  /\ writeInFlight = "addSetItem"
  /\ Len(writeQueue) > 0
  /\ Head(writeQueue).op = "add"
  /\ nextSession <= MaxSessions
  /\ LET tok == Head(writeQueue).tok
         prev == activeSession
         sNew == nextSession
     IN /\ secureStore' = tok
        /\ deleteFailed' = FALSE
        /\ activeSession' = sNew
        /\ nextSession' = nextSession + 1
        /\ retired' = IF prev # NoSession
                        THEN [retired EXCEPT ![prev] = TRUE]
                        ELSE retired
        /\ sessionCred' = IF prev # NoSession
                            THEN [sessionCred EXCEPT ![prev] = NoToken, ![sNew] = tok]
                            ELSE [sessionCred EXCEPT ![sNew] = tok]
        /\ writeQueue' = Tail(writeQueue)
        /\ writeInFlight' = "none"
  /\ UNCHANGED <<nextToken, leasedToken, rotateStage, rotateToken>>

\* setItem fails; memory and secureStore remain untouched.
FinishAddWriteFail ==
  /\ writeInFlight = "addSetItem"
  /\ Len(writeQueue) > 0
  /\ Head(writeQueue).op = "add"
  /\ writeQueue' = Tail(writeQueue)
  /\ writeInFlight' = "none"
  /\ UNCHANGED <<
       activeSession, nextSession, nextToken, retired, sessionCred, leasedToken,
       rotateStage, rotateToken, secureStore, deleteFailed
     >>

-----------------------------------------------------------------------------
(*
 * 2. Sign out: AccountsStore.removeAccount() -> retire() + delete()
 *    app/src/lib/stores/accounts-store.ts:437-473
 *    app/src/lib/credential-sessions.ts:195-225
 *)

SignOut ==
  /\ activeSession # NoSession
  /\ CanEnqueue
  /\ LET s == activeSession
     IN /\ retired' = [retired EXCEPT ![s] = TRUE]
        /\ sessionCred' = [sessionCred EXCEPT ![s] = NoToken]
        /\ activeSession' = NoSession
        /\ writeQueue' = Append(writeQueue, [op |-> "delete"])
  /\ UNCHANGED <<
       nextSession, nextToken, leasedToken, rotateStage, rotateToken,
       secureStore, writeInFlight, deleteFailed
     >>

\* CredentialSessions.delete(): skip deleteItem if a newer sign-in is installed.
SkipDeleteWrite ==
  /\ writeInFlight = "none"
  /\ Len(writeQueue) > 0
  /\ Head(writeQueue).op = "delete"
  /\ activeSession # NoSession
  /\ writeQueue' = Tail(writeQueue)
  /\ UNCHANGED <<
       activeSession, nextSession, nextToken, retired, sessionCred, leasedToken,
       rotateStage, rotateToken, secureStore, writeInFlight, deleteFailed
     >>

StartDeleteWrite ==
  /\ writeInFlight = "none"
  /\ Len(writeQueue) > 0
  /\ Head(writeQueue).op = "delete"
  /\ activeSession = NoSession
  /\ writeInFlight' = "deleteItem"
  /\ UNCHANGED <<
       activeSession, nextSession, nextToken, retired, sessionCred, leasedToken,
       rotateStage, rotateToken, secureStore, writeQueue, deleteFailed
     >>

FinishDeleteWriteSuccess ==
  /\ writeInFlight = "deleteItem"
  /\ Len(writeQueue) > 0
  /\ Head(writeQueue).op = "delete"
  /\ secureStore' = NoToken
  /\ deleteFailed' = FALSE
  /\ writeQueue' = Tail(writeQueue)
  /\ writeInFlight' = "none"
  /\ UNCHANGED <<
       activeSession, nextSession, nextToken, retired, sessionCred, leasedToken,
       rotateStage, rotateToken
     >>

FinishDeleteWriteFail ==
  /\ writeInFlight = "deleteItem"
  /\ Len(writeQueue) > 0
  /\ Head(writeQueue).op = "delete"
  /\ deleteFailed' = TRUE
  /\ writeQueue' = Tail(writeQueue)
  /\ writeInFlight' = "none"
  /\ UNCHANGED <<
       activeSession, nextSession, nextToken, retired, sessionCred, leasedToken,
       rotateStage, rotateToken, secureStore
     >>

-----------------------------------------------------------------------------
(*
 * 3. Token leasing: CredentialSessions.leaseToken() & release()
 *    app/src/lib/credential-sessions.ts:354-396
 *)

AcquireLease ==
  /\ activeSession # NoSession
  /\ LET s == activeSession
     IN /\ ~retired[s]
        /\ rotateStage[s] = "idle"
        /\ sessionCred[s] # NoToken
        /\ leasedToken[s] = NoToken
        /\ leasedToken' = [leasedToken EXCEPT ![s] = sessionCred[s]]
  /\ UNCHANGED <<
       activeSession, nextSession, nextToken, retired, sessionCred,
       rotateStage, rotateToken, secureStore, writeQueue, writeInFlight, deleteFailed
     >>

ReleaseLease(s) ==
  /\ leasedToken[s] # NoToken
  /\ leasedToken' = [leasedToken EXCEPT ![s] = NoToken]
  /\ UNCHANGED <<
       activeSession, nextSession, nextToken, retired, sessionCred,
       rotateStage, rotateToken, secureStore, writeQueue, writeInFlight, deleteFailed
     >>

-----------------------------------------------------------------------------
(*
 * 4. Token renewal: CredentialSessions.validToken() & rotate()
 *    app/src/lib/credential-sessions.ts:626-760
 *
 * Models the normal (non-imminent-expiry) lease guard where holders.length > 0
 * waits for lease release rather than starting rotate().
 *)

StartRotate ==
  /\ activeSession # NoSession
  /\ LET s == activeSession
     IN /\ ~retired[s]
        /\ rotateStage[s] = "idle"
        /\ sessionCred[s] # NoToken
        /\ leasedToken[s] = NoToken
        /\ rotateStage' = [rotateStage EXCEPT ![s] = "renewing"]
  /\ UNCHANGED <<
       activeSession, nextSession, nextToken, retired, sessionCred, leasedToken,
       rotateToken, secureStore, writeQueue, writeInFlight, deleteFailed
     >>

\* renewToken() succeeds and session is still active -> enqueue RotateSaveOp.
RenewSuccess(s) ==
  /\ rotateStage[s] = "renewing"
  /\ ~retired[s]
  /\ nextToken <= MaxTokens
  /\ CanEnqueue
  /\ rotateToken' = [rotateToken EXCEPT ![s] = nextToken]
  /\ nextToken' = nextToken + 1
  /\ rotateStage' = [rotateStage EXCEPT ![s] = "waitingWrite"]
  /\ writeQueue' = Append(writeQueue, [op |-> "rotateSave", sid |-> s, tok |-> nextToken])
  /\ UNCHANGED <<
       activeSession, nextSession, retired, sessionCred, leasedToken,
       secureStore, writeInFlight, deleteFailed
     >>

\* renewToken() succeeded, but session retired before enqueueing write -> abandon.
RenewSuccessRetired(s) ==
  /\ rotateStage[s] = "renewing"
  /\ retired[s]
  /\ rotateStage' = [rotateStage EXCEPT ![s] = "idle"]
  /\ rotateToken' = [rotateToken EXCEPT ![s] = NoToken]
  /\ UNCHANGED <<
       activeSession, nextSession, nextToken, retired, sessionCred, leasedToken,
       secureStore, writeQueue, writeInFlight, deleteFailed
     >>

\* renewToken() transient failure -> retain credentials for retry.
RenewTransientFail(s) ==
  /\ rotateStage[s] = "renewing"
  /\ rotateStage' = [rotateStage EXCEPT ![s] = "idle"]
  /\ rotateToken' = [rotateToken EXCEPT ![s] = NoToken]
  /\ UNCHANGED <<
       activeSession, nextSession, nextToken, retired, sessionCred, leasedToken,
       secureStore, writeQueue, writeInFlight, deleteFailed
     >>

\* renewToken() non-transient failure while active -> requireSignIn() (retire + delete).
RenewRejectedFail(s) ==
  /\ rotateStage[s] = "renewing"
  /\ ~retired[s]
  /\ activeSession = s
  /\ CanEnqueue
  /\ retired' = [retired EXCEPT ![s] = TRUE]
  /\ sessionCred' = [sessionCred EXCEPT ![s] = NoToken]
  /\ activeSession' = NoSession
  /\ rotateStage' = [rotateStage EXCEPT ![s] = "idle"]
  /\ rotateToken' = [rotateToken EXCEPT ![s] = NoToken]
  /\ writeQueue' = Append(writeQueue, [op |-> "delete"])
  /\ UNCHANGED <<
       nextSession, nextToken, leasedToken, secureStore, writeInFlight, deleteFailed
     >>

\* Inside write() callback: session retired before setItem -> throw without writing.
AbortRotateWriteBeforeSetItem(s) ==
  /\ writeInFlight = "none"
  /\ Len(writeQueue) > 0
  /\ Head(writeQueue).op = "rotateSave"
  /\ Head(writeQueue).sid = s
  /\ retired[s]
  /\ rotateStage[s] = "waitingWrite"
  /\ writeQueue' = Tail(writeQueue)
  /\ rotateStage' = [rotateStage EXCEPT ![s] = "idle"]
  /\ rotateToken' = [rotateToken EXCEPT ![s] = NoToken]
  /\ UNCHANGED <<
       activeSession, nextSession, nextToken, retired, sessionCred, leasedToken,
       secureStore, writeInFlight, deleteFailed
     >>

StartRotateWrite(s) ==
  /\ writeInFlight = "none"
  /\ Len(writeQueue) > 0
  /\ Head(writeQueue).op = "rotateSave"
  /\ Head(writeQueue).sid = s
  /\ ~retired[s]
  /\ rotateStage[s] = "waitingWrite"
  /\ writeInFlight' = "rotateSetItem"
  /\ rotateStage' = [rotateStage EXCEPT ![s] = "writing"]
  /\ UNCHANGED <<
       activeSession, nextSession, nextToken, retired, sessionCred, leasedToken,
       rotateToken, secureStore, writeQueue, deleteFailed
     >>

\* setItem succeeds; if session stayed active, install renewed credential, else abandon.
FinishRotateWriteSuccess(s) ==
  /\ writeInFlight = "rotateSetItem"
  /\ Len(writeQueue) > 0
  /\ Head(writeQueue).op = "rotateSave"
  /\ Head(writeQueue).sid = s
  /\ rotateStage[s] = "writing"
  /\ LET tok == Head(writeQueue).tok
     IN /\ secureStore' = tok
        /\ deleteFailed' = FALSE
        /\ sessionCred' = IF ~retired[s]
                            THEN [sessionCred EXCEPT ![s] = tok]
                            ELSE sessionCred
        /\ rotateStage' = [rotateStage EXCEPT ![s] = "idle"]
        /\ rotateToken' = [rotateToken EXCEPT ![s] = NoToken]
        /\ writeQueue' = Tail(writeQueue)
        /\ writeInFlight' = "none"
  /\ UNCHANGED <<activeSession, nextSession, nextToken, retired, leasedToken>>

\* setItem fails; if session still active, requireSignIn() (retire + delete).
FinishRotateWriteFail(s) ==
  /\ writeInFlight = "rotateSetItem"
  /\ Len(writeQueue) > 0
  /\ Head(writeQueue).op = "rotateSave"
  /\ Head(writeQueue).sid = s
  /\ rotateStage[s] = "writing"
  /\ LET needSignOut == ~retired[s] /\ activeSession = s
     IN /\ (~needSignOut \/ Len(Tail(writeQueue)) < MaxQueueLen)
        /\ retired' = IF needSignOut THEN [retired EXCEPT ![s] = TRUE] ELSE retired
        /\ sessionCred' = IF needSignOut THEN [sessionCred EXCEPT ![s] = NoToken] ELSE sessionCred
        /\ activeSession' = IF needSignOut THEN NoSession ELSE activeSession
        /\ writeQueue' = IF needSignOut
                           THEN Append(Tail(writeQueue), [op |-> "delete"])
                           ELSE Tail(writeQueue)
        /\ rotateStage' = [rotateStage EXCEPT ![s] = "idle"]
        /\ rotateToken' = [rotateToken EXCEPT ![s] = NoToken]
        /\ writeInFlight' = "none"
  /\ UNCHANGED <<nextSession, nextToken, leasedToken, secureStore, deleteFailed>>

\* Explicit terminal stutter action once token/session budget is exhausted and quiescent.
QuiescentDone ==
  /\ Len(writeQueue) = 0
  /\ writeInFlight = "none"
  /\ \A s \in Sessions : rotateStage[s] = "idle"
  /\ UNCHANGED vars

-----------------------------------------------------------------------------
Next ==
  \/ EnqueueAdd
  \/ StartAddWrite
  \/ FinishAddWriteSuccess
  \/ FinishAddWriteFail
  \/ SignOut
  \/ SkipDeleteWrite
  \/ StartDeleteWrite
  \/ FinishDeleteWriteSuccess
  \/ FinishDeleteWriteFail
  \/ AcquireLease
  \/ \E s \in Sessions : ReleaseLease(s)
  \/ StartRotate
  \/ \E s \in Sessions : RenewSuccess(s)
  \/ \E s \in Sessions : RenewSuccessRetired(s)
  \/ \E s \in Sessions : RenewTransientFail(s)
  \/ \E s \in Sessions : RenewRejectedFail(s)
  \/ \E s \in Sessions : AbortRotateWriteBeforeSetItem(s)
  \/ \E s \in Sessions : StartRotateWrite(s)
  \/ \E s \in Sessions : FinishRotateWriteSuccess(s)
  \/ \E s \in Sessions : FinishRotateWriteFail(s)
  \/ QuiescentDone

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* Type invariant *)

TypeOK ==
  /\ activeSession \in 0..MaxSessions
  /\ nextSession \in 1..(MaxSessions + 1)
  /\ nextToken \in 1..(MaxTokens + 1)
  /\ retired \in [Sessions -> BOOLEAN]
  /\ sessionCred \in [Sessions -> 0..MaxTokens]
  /\ leasedToken \in [Sessions -> 0..MaxTokens]
  /\ rotateStage \in [Sessions -> {"idle", "renewing", "waitingWrite", "writing"}]
  /\ rotateToken \in [Sessions -> 0..MaxTokens]
  /\ secureStore \in 0..MaxTokens
  /\ writeInFlight \in {"none", "addSetItem", "deleteItem", "rotateSetItem"}
  /\ deleteFailed \in BOOLEAN

-----------------------------------------------------------------------------
(* Safety invariants — promises CredentialSessions makes to users *)

IsQuiescent ==
  /\ Len(writeQueue) = 0
  /\ writeInFlight = "none"
  /\ \A s \in Sessions : rotateStage[s] = "idle"

(*
 * Promise 1: When all writes and renewals have settled (and no keychain delete
 * failed), secure storage matches the installed session's credential, or is
 * empty when signed out. Stale renewals and stale sign-out deletes never
 * clobber or erase a newer sign-in.
 *)
StorageMatchesSessionAtQuiescence ==
  (IsQuiescent /\ ~deleteFailed) =>
    IF activeSession = NoSession
      THEN secureStore = NoToken
      ELSE secureStore = sessionCred[activeSession]

(*
 * Promise 2: While a Git process holds an active lease on a session's token,
 * renewal never runs for that session (mutual exclusion between leasing and
 * rotation).
 *)
NoRenewalWhileLeased ==
  \A s \in Sessions :
    (leasedToken[s] # NoToken /\ ~retired[s]) => rotateStage[s] = "idle"

(*
 * Promise 3: While a session is still active, any held lease matches that
 * session's current access token (a lease is never granted on a stale or
 * rotated-past token).
 *)
LeaseMatchesActiveCredential ==
  \A s \in Sessions :
    (leasedToken[s] # NoToken /\ ~retired[s]) => leasedToken[s] = sessionCred[s]

(*
 * Promise 4: Once a session is retired, it never holds a credential again and
 * is never installed as the active session.
 *)
RetiredSessionHasNoCredential ==
  \A s \in Sessions :
    retired[s] => (sessionCred[s] = NoToken /\ activeSession # s)

=============================================================================
