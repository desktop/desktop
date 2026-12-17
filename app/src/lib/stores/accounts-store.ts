import { IDataStore, ISecureStore } from './stores'
import { getKeyForAccount } from '../auth'
import {
  Account,
  getAccountKey,
  IAccountIdentity,
  isDotComAccount,
  isSameAccountId,
} from '../../models/account'
import { fetchUser, EmailVisibility, getEnterpriseAPIURL } from '../api'
import { fatalError } from '../fatal-error'
import { TypedBaseStore } from './base-store'
import { isGHE } from '../endpoint-capabilities'
import { compare, compareDescending } from '../compare'
import { Disposable } from 'event-kit'
import { deleteToken } from '../api'
import { IOAuthToken, refreshOAuthToken } from '../oauth-token'
import { deserializeAccountCredential } from '../account-credential'
import {
  CommitIdentityMode,
  ICommitIdentityEdit,
  ICommitIdentitySettings,
  isCommitIdentitySettings,
  isValidManagedCommitIdentity,
  migrateManagedCommitIdentity,
  refreshManagedCommitIdentities,
} from '../managed-commit-identity'
import {
  AccountRequiresSignInError,
  CredentialSessions,
  IAccountTokenExpiration,
  TokenRefreshEvent,
  refreshMargin,
} from '../credential-sessions'

// Ensure that GitHub.com accounts appear first followed by Enterprise
// accounts, sorted by the order in which they were added.
const sortAccounts = (accounts: ReadonlyArray<Account>) =>
  accounts
    .map((account, ix) => [account, ix] as const)
    .sort(
      ([xAccount, xIx], [yAccount, yIx]) =>
        compareDescending(
          isDotComAccount(xAccount),
          isDotComAccount(yAccount)
        ) || compare(xIx, yIx)
    )
    .map(([account]) => account)

/** The data-only interface for storage. */
interface IEmail {
  readonly email: string
  /**
   * Represents whether GitHub has confirmed the user has access to this
   * email address. New users require a verified email address before
   * they can sign into GitHub Desktop.
   */
  readonly verified: boolean
  /**
   * Flag for the user's preferred email address. Other email addresses
   * are provided for associating commit authors with the one GitHub account.
   */
  readonly primary: boolean

  /** The way in which the email is visible. */
  readonly visibility: EmailVisibility
}

function isKeyChainError(e: any) {
  const error = e as Error
  return (
    error.message &&
    error.message.startsWith(
      'The user name or passphrase you entered is not correct'
    )
  )
}

/** The data-only interface for storage. */
interface IAccount {
  readonly token: string
  readonly login: string
  readonly endpoint: string
  readonly emails: ReadonlyArray<IEmail>
  readonly avatarURL: string
  readonly id: number
  readonly name: string
  readonly plan?: string
}

/** An account whose login changed on an endpoint while keeping the same user ID. */
export interface IAccountLoginMigration {
  readonly endpoint: string
  readonly previousLogin: string
  readonly account: Account
}

/** The store for logged in accounts. */
export class AccountsStore extends TypedBaseStore<ReadonlyArray<Account>> {
  private dataStore: IDataStore
  private secureStore: ISecureStore

  private accounts: ReadonlyArray<Account> = []
  private readonly credentials: CredentialSessions
  private commitIdentitySettings: ICommitIdentitySettings
  private readonly retiredOnSignIn = new WeakMap<
    Account,
    ReadonlyArray<Account>
  >()
  private readonly pendingPreviousLogins = new Map<string, string>()
  private readonly loginMigrationHandlers = new Set<
    (migration: IAccountLoginMigration) => void | Promise<void>
  >()

  /** A promise that will resolve when the accounts have been loaded. */
  private loadingPromise: Promise<void>

  /**
   * The endpoint and login of every account persisted when the store loaded,
   * including those whose credentials couldn't be read or were unusable.
   */
  private persistedIdentities: ReadonlyArray<IAccountIdentity> = []

  public constructor(
    dataStore: IDataStore,
    secureStore: ISecureStore,
    renewToken = refreshOAuthToken,
    now = Date.now,
    revokeToken = deleteToken,
    private readonly fetchAccount = fetchUser
  ) {
    super()

    this.dataStore = dataStore
    this.secureStore = secureStore
    const savedIdentities = dataStore.getItem('commit-identity-settings')
    const settings: unknown =
      savedIdentities == null
        ? { mode: 'git', identities: [] }
        : JSON.parse(savedIdentities)
    if (!isCommitIdentitySettings(settings)) {
      throw new Error('Unable to load managed commit identity settings.')
    }
    this.commitIdentitySettings = settings
    this.credentials = new CredentialSessions(
      secureStore,
      {
        requireSignIn: this.requireSignIn,
        onTokenRenewed: this.onTokenRenewed,
        onSignedIn: this.onSignedIn,
        onTokenRefreshEvent: event => this.emitter.emit('token-refresh', event),
      },
      renewToken,
      now,
      revokeToken
    )
    this.loadingPromise = this.loadFromStore()
  }

  /**
   * Get the list of accounts in the cache.
   */
  /**
   * Get the endpoint and login of every account that was persisted when the
   * store loaded, whether or not its credentials could be loaded.
   *
   * Use this when only the identity matters, such as migrating repository
   * account assignments, so a locked keychain at launch doesn't lose them.
   */
  public async getPersistedIdentities(): Promise<
    ReadonlyArray<IAccountIdentity>
  > {
    await this.loadingPromise
    return this.persistedIdentities
  }

  public async getAll(): Promise<ReadonlyArray<Account>> {
    await this.loadingPromise

    return this.accounts.slice()
  }

  /** Current credential-free identities, including accounts which have signed out. */
  public getCommitIdentitySettings(): ICommitIdentitySettings {
    return this.commitIdentitySettings
  }

  /** Save only explicitly edited fields, preserving concurrent API profile refreshes. */
  public updateCommitIdentitySettings(
    mode: CommitIdentityMode,
    edits: ReadonlyArray<ICommitIdentityEdit>,
    manageExternalApplications = this.commitIdentitySettings
      .manageExternalApplications ?? false
  ): void {
    const identities = this.commitIdentitySettings.identities.map(identity => {
      const edit = edits.find(e => getAccountKey(e) === getAccountKey(identity))
      const updated = {
        ...identity,
        name: edit?.name ?? identity.name,
        email: edit?.email ?? identity.email,
        nameOverridden: edit?.name !== undefined || identity.nameOverridden,
        emailOverridden: edit?.email !== undefined || identity.emailOverridden,
      }
      if (
        (mode === 'desktop' || edit !== undefined) &&
        !isValidManagedCommitIdentity(updated)
      ) {
        throw new Error('Enter a valid commit name and email for each account.')
      }
      return updated
    })
    if (
      edits.some(
        e => !identities.some(i => getAccountKey(i) === getAccountKey(e))
      )
    ) {
      throw new Error('The account identity is no longer available.')
    }
    this.commitIdentitySettings = {
      mode,
      identities,
      manageExternalApplications,
    }
    this.saveCommitIdentitySettings()
  }

  /** Notify once per account when invalid credentials sign it out. */
  public onTokenInvalidated(callback: (account: Account) => void): Disposable {
    return this.emitter.on('token-invalidated', callback)
  }

  /** Subscribe to credential-free renewal events, excluding debug overrides. */
  public onTokenRefreshEvent(
    callback: (event: TokenRefreshEvent) => void
  ): Disposable {
    return this.emitter.on('token-refresh', callback)
  }

  /**
   * Register a handler invoked (and awaited during `addAccount`) when an
   * account's login changes on an endpoint while preserving its immutable ID.
   */
  public onAccountLoginMigrated(
    handler: (migration: IAccountLoginMigration) => void | Promise<void>
  ): Disposable {
    this.loginMigrationHandlers.add(handler)
    return new Disposable(() => {
      this.loginMigrationHandlers.delete(handler)
    })
  }

  /** Handle a rejected API token without leaving unhandled callback errors. */
  public handleTokenInvalidated = (endpoint: string, token: string): void => {
    void this.invalidateToken(endpoint, token).catch(error => {
      log.error('Unable to invalidate rejected GitHub credentials', error)
      this.emitError(error)
    })
  }

  /** Resolve token snapshots held by long-lived clients without changing identity. */
  public resolveToken = async (
    endpoint: string,
    token: string
  ): Promise<string> => {
    await this.loadingPromise
    return this.credentials.resolveToken(endpoint, token)
  }

  /** Get the current credential for an account before handing it to another consumer. */
  public async getAccountWithFreshToken(
    account: Account,
    minimumValidity = refreshMargin
  ): Promise<Account> {
    await this.loadingPromise
    const token = await this.credentials.getFreshToken(account, minimumValidity)
    const current = this.findAccount(account)
    if (current === undefined) {
      throw new AccountRequiresSignInError()
    }
    return this.credentials.inheritSession(current, current.withToken(token))
  }

  /**
   * Get the account's credential for `holder`, holding off renewal of that
   * token until the lease is released. See `CredentialSessions.leaseToken`.
   */
  public async leaseAccountToken(
    account: Account,
    holder: string
  ): Promise<{ readonly account: Account; readonly release: () => void }> {
    await this.loadingPromise
    const lease = await this.credentials.leaseToken(account, holder)
    const current = this.findAccount(account)
    if (current === undefined || current.id !== account.id) {
      lease.release()
      throw new AccountRequiresSignInError()
    }
    return {
      account: this.credentials.inheritSession(
        current,
        current.withToken(lease.token)
      ),
      release: lease.release,
    }
  }

  /** Whether an account owns a rotating credential pair. */
  public isRefreshable(account: Account): boolean {
    return this.credentials.isRefreshable(account)
  }

  /** Read test-dialog expiry metadata without acquiring or refreshing a token. */
  public async getTokenExpirationForTesting(
    account: Account
  ): Promise<IAccountTokenExpiration> {
    await this.loadingPromise
    return this.credentials.getTokenExpirationForTesting(account)
  }

  /** Apply or reset a session-only access-token expiry override for testing. */
  public async setTokenExpirationForTesting(
    account: Account,
    expiresAt: number | undefined
  ): Promise<IAccountTokenExpiration> {
    await this.loadingPromise
    return this.credentials.setTokenExpirationForTesting(account, expiresAt)
  }

  /**
   * Bind fresh access tokens and expiry metadata to the account's issuing session.
   *
   * Throws if the account snapshot is unknown or its session has retired.
   */
  public createTokenGetter(
    account: Account,
    minimumValidity = refreshMargin
  ): () => Promise<Pick<IOAuthToken, 'accessToken' | 'expiresAt'>> {
    return this.credentials.createTokenGetter(account, minimumValidity)
  }

  /** Ignore obsolete 401s; sign out when the current token is rejected. */
  public async invalidateToken(endpoint: string, token: string): Promise<void> {
    await this.loadingPromise
    await this.credentials.invalidateToken(endpoint, token)
  }

  /**
   * Revoke an unused credential, even if account lookup has not completed.
   *
   * Cleanup is bounded and failures are logged. Callers need not await it, but
   * must only pass credentials that have not been installed for an account.
   */
  public revokeUnusedToken(
    account: Pick<Account, 'endpoint' | 'token'>
  ): Promise<void> {
    return this.credentials.revokeUnusedToken(account)
  }

  /** Sign out an account whose credential can no longer be used. */
  private requireSignIn = async (account: Account): Promise<Account | null> => {
    const retired = this.retireAccount(account)
    if (retired === null) {
      return null
    }
    log.info(
      `[AccountsStore] signing out account ${retired.login} (${retired.name}) because its credentials can no longer be used`
    )
    this.emitter.emit(
      'token-invalidated',
      this.credentials.inheritSession(account, account.withToken(''))
    )
    await this.deleteStoredAccount(retired)
    return retired
  }

  private onTokenRenewed = (account: Account, accessToken: string) => {
    const key = getAccountKey(account)
    this.accounts = this.accounts.map(a =>
      getAccountKey(a) === key
        ? this.credentials.inheritSession(a, a.withToken(accessToken))
        : a
    )
    this.save()
  }

  /** Add the account, or replace an existing account with the same identity. */
  private onSignedIn = (account: Account) => {
    const key = getAccountKey(account)
    const stale = this.accounts.filter(
      a => isSameAccountId(a, account) && getAccountKey(a) !== key
    )
    if (stale.length > 0) {
      for (const staleAccount of stale) {
        this.credentials.retire(staleAccount)
        this.commitIdentitySettings = {
          ...this.commitIdentitySettings,
          identities: migrateManagedCommitIdentity(
            this.commitIdentitySettings.identities,
            staleAccount,
            account,
            true
          ),
        }
      }
      this.retiredOnSignIn.set(account, stale)
    }

    const pendingPreviousLogin = this.pendingPreviousLogins.get(key)
    if (
      pendingPreviousLogin !== undefined &&
      pendingPreviousLogin.toLowerCase() !== account.login.toLowerCase() &&
      !stale.some(
        s => s.login.toLowerCase() === pendingPreviousLogin.toLowerCase()
      )
    ) {
      this.commitIdentitySettings = {
        ...this.commitIdentitySettings,
        identities: migrateManagedCommitIdentity(
          this.commitIdentitySettings.identities,
          { endpoint: account.endpoint, login: pendingPreviousLogin },
          account,
          true
        ),
      }
    }

    const staleSet = new Set(stale)
    const existing = this.accounts.findIndex(a => getAccountKey(a) === key)
    if (existing !== -1) {
      this.accounts = this.accounts
        .map((a, i) => (i === existing ? account : a))
        .filter(a => !staleSet.has(a))
    } else if (stale.length > 0) {
      const firstStale = stale[0]
      this.accounts = this.accounts
        .map(a => (a === firstStale ? account : a))
        .filter(a => !staleSet.has(a))
    } else {
      this.accounts = sortAccounts([...this.accounts, account])
    }
    this.save()
  }

  /** The installed account with the same identity (endpoint, login and id). */
  private findAccount(account: Account): Account | undefined {
    const key = getAccountKey(account)
    return this.accounts.find(
      a => getAccountKey(a) === key && a.id === account.id
    )
  }

  /**
   * Add the account, or refresh an existing endpoint and login identity.
   *
   * If an existing signed-in account has the same `(endpoint, id)` under a
   * different login, its stale session and credential are retired and removed.
   * When `previousLogin` is supplied (for example after ID-verified recovery
   * of a renamed account) or a stale login was retired, managed commit
   * identities and registered migration handlers are updated before returning.
   *
   * Returns a new signed-in snapshot. Previous snapshots retain their old session.
   */
  public async addAccount(
    account: Account,
    credential: IOAuthToken = { accessToken: account.token },
    previousLogin?: string
  ): Promise<Account | null> {
    await this.loadingPromise
    const accountKey = getAccountKey(account)
    if (previousLogin !== undefined) {
      this.pendingPreviousLogins.set(accountKey, previousLogin)
    }
    let authenticatedAccount: Account
    try {
      authenticatedAccount = await this.credentials.add(account, credential)
    } catch (e) {
      log.error('Unable to save GitHub credentials in secure storage.')

      if (__DARWIN__ && isKeyChainError(e)) {
        this.emitError(
          new Error(
            `GitHub Desktop was unable to store the account token in the keychain. Please check you have unlocked access to the 'login' keychain.`
          )
        )
      } else {
        this.emitError(
          new Error('Unable to save GitHub credentials in secure storage.')
        )
      }
      return null
    } finally {
      if (this.pendingPreviousLogins.get(accountKey) === previousLogin) {
        this.pendingPreviousLogins.delete(accountKey)
      }
    }

    const retired = this.retiredOnSignIn.get(authenticatedAccount) ?? []
    this.retiredOnSignIn.delete(authenticatedAccount)
    for (const stale of retired) {
      await this.deleteStoredAccount(stale)
    }

    const migratedLogins = retired.map(s => s.login)
    if (
      previousLogin !== undefined &&
      previousLogin.toLowerCase() !==
        authenticatedAccount.login.toLowerCase() &&
      !migratedLogins.some(
        login => login.toLowerCase() === previousLogin.toLowerCase()
      )
    ) {
      migratedLogins.push(previousLogin)
    }

    const keysToPrune = new Set<string>()
    for (const oldLogin of migratedLogins) {
      const migration: IAccountLoginMigration = {
        endpoint: authenticatedAccount.endpoint,
        previousLogin: oldLogin,
        account: authenticatedAccount,
      }
      let allSucceeded = true
      await Promise.all(
        [...this.loginMigrationHandlers].map(async handler => {
          try {
            await handler(migration)
          } catch (error) {
            allSucceeded = false
            log.error(
              `Error migrating account login from '${oldLogin}' to '${authenticatedAccount.login}'`,
              error
            )
            this.emitError(error)
          }
        })
      )
      if (allSucceeded) {
        keysToPrune.add(
          getAccountKey({
            endpoint: authenticatedAccount.endpoint,
            login: oldLogin,
          })
        )
      }
    }

    if (keysToPrune.size > 0) {
      const activeKeys = new Set(this.accounts.map(getAccountKey))
      const pruned = this.commitIdentitySettings.identities.filter(identity => {
        const key = getAccountKey(identity)
        return !keysToPrune.has(key) || activeKeys.has(key)
      })
      if (pruned.length !== this.commitIdentitySettings.identities.length) {
        this.commitIdentitySettings = {
          ...this.commitIdentitySettings,
          identities: pruned,
        }
        this.saveCommitIdentitySettings()
        this.emitUpdate(this.accounts)
      }
    }

    return authenticatedAccount
  }

  /** Refresh all accounts by fetching their latest info from the API. */
  public async refresh(): Promise<void> {
    await this.loadingPromise
    await Promise.all(this.accounts.map(acc => this.tryUpdateAccount(acc)))
  }

  /**
   * Refresh profile data without resurrecting a removed account or replacing
   * credentials that rotated while the profile request was in flight.
   */
  private async tryUpdateAccount(account: Account): Promise<void> {
    const currentToken = this.credentials.trackToken(account)
    try {
      const fresh = await this.getAccountWithFreshToken(account)
      const updated = await updatedAccount(fresh, this.fetchAccount)
      const token = currentToken()
      if (token !== null) {
        const key = getAccountKey(account)
        this.accounts = this.accounts.map(a => {
          if (getAccountKey(a) !== key) {
            return a
          }
          // Preserve the session's login so sessionsByKey, secure storage, and
          // this.accounts stay aligned if the user renamed their GitHub login.
          const refreshed =
            updated.login === a.login
              ? updated.withToken(token)
              : updated.withLogin(a.login).withToken(token)
          if (getAccountKey(updated) !== key) {
            log.warn(
              `Account login changed from '${a.login}' to '${updated.login}'; keeping existing session key until sign-in.`
            )
          }
          return this.credentials.inheritSession(a, refreshed)
        })
        this.save()
      }
    } catch (e) {
      log.warn(`Error refreshing account '${account.login}'`, e)
    }
  }

  private retireAccount(account: Account): Account | null {
    const current = this.findAccount(account)
    if (current === undefined) {
      return null
    }
    this.credentials.retire(current)
    this.accounts = this.accounts.filter(a => a !== current)
    this.save()
    return current
  }

  private async deleteStoredAccount(account: Account): Promise<void> {
    try {
      await this.credentials.delete(account)
    } catch {
      log.error('Unable to remove GitHub credentials from secure storage.')
      this.emitError(
        new Error('Unable to remove GitHub credentials from secure storage.')
      )
    }
  }

  /**
   * Remove an account and return its credential snapshot for remote revocation.
   *
   * Capture and retire the current session without yielding so renewal cannot
   * publish a token between those steps. Return the snapshot even if deleting
   * secure storage fails, or null if this account is no longer installed.
   */
  public async removeAccount(account: Account): Promise<Account | null> {
    await this.loadingPromise
    const current = this.retireAccount(account)
    if (current !== null) {
      await this.deleteStoredAccount(current)
    }
    return current
  }

  private getMigratedGHEAccounts(
    accounts: ReadonlyArray<IAccount>
  ): ReadonlyArray<IAccount> | null {
    let migrated = false
    const migratedAccounts = accounts.map(account => {
      let endpoint = account.endpoint
      const endpointURL = new URL(endpoint)
      // Migrate endpoints of subdomains of `.ghe.com` that use the `/api/v3`
      // path to the correct URL using the `api.` subdomain.
      if (isGHE(endpoint) && !endpointURL.hostname.startsWith('api.')) {
        endpoint = getEnterpriseAPIURL(endpoint)
        migrated = true
      }

      return {
        ...account,
        endpoint,
      }
    })

    return migrated ? migratedAccounts : null
  }

  /**
   * Load the users into memory from storage.
   */
  private async loadFromStore(): Promise<void> {
    const raw = this.dataStore.getItem('users')
    if (!raw || !raw.length) {
      return
    }

    const parsedAccounts: ReadonlyArray<IAccount> = JSON.parse(raw)
    const migratedAccounts = this.getMigratedGHEAccounts(parsedAccounts)
    const rawAccounts = migratedAccounts ?? parsedAccounts
    this.persistedIdentities = rawAccounts.map(({ endpoint, login }) => ({
      endpoint,
      login,
    }))

    // Duplicate accounts keep the last entry, like CredentialSessions.restore.
    const accountsByKey = new Map<string, Account>()
    let removedInvalidAccounts = false
    for (const account of rawAccounts) {
      const accountWithoutToken = new Account(
        account.login,
        account.endpoint,
        '',
        account.emails,
        account.avatarURL,
        account.id,
        account.name,
        account.plan
      )
      this.commitIdentitySettings = {
        ...this.commitIdentitySettings,
        identities: refreshManagedCommitIdentities(
          this.commitIdentitySettings.identities,
          [accountWithoutToken]
        ),
      }

      const key = getKeyForAccount(accountWithoutToken)
      try {
        const stored = await this.secureStore.getItem(key, account.login)
        const credential = deserializeAccountCredential(stored)
        if (credential === null && stored !== null) {
          removedInvalidAccounts = true
          try {
            await this.secureStore.deleteItem(key, account.login)
          } catch {
            log.error('Unable to remove unusable GitHub credentials.')
            this.emitError(
              new Error('Unable to remove unusable GitHub credentials.')
            )
          }
          continue
        }
        const loaded = accountWithoutToken.withToken(
          credential?.accessToken ?? ''
        )
        const restored = this.credentials.restore(loaded, credential)
        accountsByKey.set(getAccountKey(restored), restored)
      } catch (e) {
        log.error(`Error getting token for '${key}'. Skipping.`, e)

        this.emitError(e)
      }
    }

    this.accounts = sortAccounts([...accountsByKey.values()])
    // If any account was migrated, make sure to persist the new value
    if (migratedAccounts !== null || removedInvalidAccounts) {
      this.save() // Save already emits an update
    } else {
      this.emitUpdate(this.accounts)
    }
  }

  private save() {
    this.commitIdentitySettings = {
      ...this.commitIdentitySettings,
      identities: refreshManagedCommitIdentities(
        this.commitIdentitySettings.identities,
        this.accounts
      ),
    }
    this.saveCommitIdentitySettings()
    const usersWithoutTokens = this.accounts.map(account =>
      account.withToken('')
    )
    this.dataStore.setItem('users', JSON.stringify(usersWithoutTokens))

    this.emitUpdate(this.accounts)
  }

  private saveCommitIdentitySettings() {
    this.dataStore.setItem(
      'commit-identity-settings',
      JSON.stringify(this.commitIdentitySettings)
    )
  }
}

async function updatedAccount(
  account: Account,
  fetchAccount = fetchUser
): Promise<Account> {
  if (!account.token) {
    return fatalError(
      `Cannot update an account which doesn't have a token: ${account.login}`
    )
  }

  return fetchAccount(account.endpoint, account.token)
}
