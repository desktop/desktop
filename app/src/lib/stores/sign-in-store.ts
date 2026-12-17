import { Disposable } from 'event-kit'
import { Account } from '../../models/account'
import { fatalError } from '../fatal-error'
import {
  validateURL,
  InvalidURLErrorName,
  InvalidProtocolErrorName,
} from '../../ui/lib/enterprise-validate-url'

import {
  fetchUser,
  getDotComAPIEndpoint,
  getEnterpriseAPIURL,
  getOAuthAuthorizationURL,
  getHTMLURL,
} from '../../lib/api'

import { TypedBaseStore } from './base-store'
import { IOAuthAction } from '../parse-app-url'
import { shell } from '../app-shell'
import noop from 'lodash/noop'
import { AccountsStore } from './accounts-store'
import { isGHES } from '../endpoint-capabilities'
import { exchangeOAuthToken } from '../oauth-token'
import { shouldRequestShortLivedTokens } from '../short-lived-token-rollout'

/**
 * An enumeration of the possible steps that the sign in
 * store can be in save for the uninitialized state (null).
 */
export enum SignInStep {
  EndpointEntry = 'EndpointEntry',
  Authentication = 'Authentication',
  TwoFactorAuthentication = 'TwoFactorAuthentication',
  Success = 'Success',
}

/**
 * The union type of all possible states that the sign in
 * store can be in save the uninitialized state (null).
 */
export type SignInState =
  | IEndpointEntryState
  | IAuthenticationState
  | ISuccessState

/**
 * Base interface for shared properties between states
 */
export interface ISignInState {
  /**
   * The sign in step represented by this state
   */
  readonly kind: SignInStep

  /**
   * An error which, if present, should be presented to the
   * user in close proximity to the actions or input fields
   * related to the current step.
   */
  readonly error: Error | null

  /**
   * A value indicating whether or not the sign in store is
   * busy processing a request. While this value is true all
   * form inputs and actions save for a cancel action should
   * be disabled and the user should be made aware that the
   * sign in process is ongoing.
   */
  readonly loading: boolean

  readonly resultCallback: (result: SignInResult) => void
}

/**
 * State interface representing the endpoint entry step.
 * This is the initial step in the Enterprise sign in
 * flow and is not present when signing in to GitHub.com
 */
export interface IEndpointEntryState extends ISignInState {
  readonly kind: SignInStep.EndpointEntry
  readonly resultCallback: (result: SignInResult) => void
}

/**
 * State interface representing the Authentication step where
 * the user provides credentials and/or initiates a browser
 * OAuth sign in process. This step occurs as the first step
 * when signing in to GitHub.com and as the second step when
 * signing in to a GitHub Enterprise instance.
 */
export interface IAuthenticationState extends ISignInState {
  readonly kind: SignInStep.Authentication

  /**
   * The URL to the host which we're currently authenticating
   * against. This will be either https://api.github.com when
   * signing in against GitHub.com or a user-specified
   * URL when signing in against a GitHub Enterprise
   * instance.
   */
  readonly endpoint: string

  /** The account login required when reauthenticating a specific account. */
  readonly expectedLogin?: string

  /**
   * The immutable account ID required when reauthenticating a specific
   * account. When set, OAuth callback matching uses this ID so a user who
   * renamed their login can still reauthenticate while a different user who
   * claimed the old login is rejected.
   */
  readonly expectedAccountId?: number

  /** Whether Git supplied this unfamiliar Enterprise Server endpoint. */
  readonly isUnrecognizedEnterpriseServer?: boolean

  readonly resultCallback: (result: SignInResult) => void

  readonly oauthState?: {
    state: string
    endpoint: string
    onAuthCompleted: (account: Account) => void
    onAuthError: (error: Error) => void
  }
}

/**
 * Sentinel step representing a successful sign in process. Sign in
 * components may use this as a signal to dismiss the ongoing flow
 * or to show a message to the user indicating that they've been
 * successfully signed in.
 */
export interface ISuccessState {
  readonly kind: SignInStep.Success
  readonly resultCallback: (result: SignInResult) => void
}

interface IAuthenticationEvent {
  readonly account: Account
}

export type SignInResult =
  | { kind: 'success'; account: Account }
  | { kind: 'cancelled' }

/**
 * A store encapsulating all logic related to signing in a user
 * to GitHub.com, or a GitHub Enterprise instance.
 */
export class SignInStore extends TypedBaseStore<SignInState | null> {
  private state: SignInState | null = null
  private resolvingOAuthState: string | undefined

  private accounts: ReadonlyArray<Account> = []

  public constructor(
    private readonly accountStore: AccountsStore,
    private readonly exchangeToken = exchangeOAuthToken,
    private readonly fetchAccount = fetchUser
  ) {
    super()

    this.accountStore.getAll().then(accounts => {
      this.accounts = accounts
    })
    this.accountStore.onDidUpdate(accounts => {
      this.accounts = accounts
    })
  }

  private emitAuthenticate(account: Account) {
    const event: IAuthenticationEvent = { account }
    this.emitter.emit('did-authenticate', event)
  }

  /**
   * Registers an event handler which will be invoked whenever
   * a user has successfully completed a sign-in process.
   */
  public onDidAuthenticate(fn: (account: Account) => void): Disposable {
    return this.emitter.on(
      'did-authenticate',
      ({ account }: IAuthenticationEvent) => {
        fn(account)
      }
    )
  }

  /**
   * Returns the current state of the sign in store or null if
   * no sign in process is in flight.
   */
  public getState(): SignInState | null {
    return this.state
  }

  /**
   * Update the internal state of the store and emit an update
   * event.
   */
  private setState(state: SignInState | null) {
    this.state = state
    this.emitUpdate(this.getState())
  }

  /**
   * Clear any in-flight sign in state and return to the
   * initial (no sign-in) state.
   */
  public reset() {
    const currentState = this.state
    this.setState(null)

    if (currentState?.kind === SignInStep.Authentication) {
      currentState.oauthState?.onAuthError(new Error('cancelled'))
    }
    if (currentState !== null && currentState.kind !== SignInStep.Success) {
      currentState.resultCallback({ kind: 'cancelled' })
    }
  }

  /**
   * Initiate a sign in flow for github.com. This will put the store
   * in the Authentication step ready to receive user credentials.
   */
  public beginDotComSignIn(resultCallback?: (result: SignInResult) => void) {
    const endpoint = getDotComAPIEndpoint()

    if (this.state !== null) {
      this.reset()
    }

    this.setState({
      kind: SignInStep.Authentication,
      endpoint,
      error: null,
      loading: false,
      resultCallback: resultCallback ?? noop,
    })
  }

  /** Begin reauthentication for a specific login at a known API endpoint. */
  public beginSignInForAccount(
    endpoint: string,
    login: string,
    resultCallback?: (result: SignInResult) => void,
    expectedAccountId?: number
  ) {
    if (this.state !== null) {
      this.reset()
    }

    this.setState({
      kind: SignInStep.Authentication,
      endpoint,
      expectedLogin: login,
      expectedAccountId,
      error: null,
      loading: false,
      resultCallback: resultCallback ?? noop,
    })
  }

  /**
   * Initiate an OAuth sign in using the system configured browser.
   * This method must only be called when the store is in the authentication
   * step or an error will be thrown.
   */
  public async authenticateWithBrowser() {
    const currentState = this.state

    if (currentState?.kind !== SignInStep.Authentication) {
      const stepText = currentState ? currentState.kind : 'null'
      return fatalError(
        `Sign in step '${stepText}' not compatible with browser authentication`
      )
    }

    const authenticatingState = { ...currentState, loading: true }
    this.setState(authenticatingState)

    const shortLived = await shouldRequestShortLivedTokens(
      currentState.endpoint
    )
    if (this.state !== authenticatingState) {
      return
    }

    const csrfToken = crypto.randomUUID()

    new Promise<Account>((resolve, reject) => {
      const { endpoint, resultCallback } = currentState
      log.info('[SignInStore] initializing OAuth flow')
      this.setState({
        kind: SignInStep.Authentication,
        endpoint,
        expectedLogin:
          currentState.kind === SignInStep.Authentication
            ? currentState.expectedLogin
            : undefined,
        expectedAccountId:
          currentState.kind === SignInStep.Authentication
            ? currentState.expectedAccountId
            : undefined,
        isUnrecognizedEnterpriseServer:
          currentState.kind === SignInStep.Authentication
            ? currentState.isUnrecognizedEnterpriseServer
            : undefined,
        resultCallback,
        error: null,
        loading: true,
        oauthState: {
          state: csrfToken,
          endpoint,
          onAuthCompleted: resolve,
          onAuthError: reject,
        },
      })
      shell.openInBrowser(
        getOAuthAuthorizationURL(
          endpoint,
          csrfToken,
          currentState.expectedLogin,
          shortLived
        )
      )
    })
      .then(account => {
        if (
          this.state?.kind !== SignInStep.Authentication ||
          this.state.oauthState?.state !== csrfToken
        ) {
          // Looks like the sign in flow has been aborted
          log.warn('[SignInStore] account resolved but session has changed')
          return
        }

        const { resultCallback } = this.state
        log.info('[SignInStore] account resolved')
        const successState: ISuccessState = {
          kind: SignInStep.Success,
          resultCallback,
        }
        // Commit completion before invoking observers, which can reset the
        // store or begin another flow. The account has already been saved.
        this.state = successState
        this.emitAuthenticate(account)
        if (this.state === successState) {
          this.emitUpdate(successState)
        }
        resultCallback({ kind: 'success', account })
      })
      .catch(e => {
        // Make sure we're still in the same sign in session
        if (
          this.state?.kind === SignInStep.Authentication &&
          this.state.oauthState?.state === csrfToken
        ) {
          log.info('[SignInStore] error with OAuth flow', e)
          this.setState({ ...this.state, error: e, loading: false })
        } else {
          log.info(`[SignInStore] OAuth error but session has changed: ${e}`)
        }
      })
  }

  public async resolveOAuthRequest(action: IOAuthAction) {
    if (!this.state || this.state.kind !== SignInStep.Authentication) {
      return
    }

    if (!this.state.oauthState) {
      return
    }

    if (this.state.oauthState.state !== action.state) {
      log.warn(
        'requestAuthenticatedUser was not called with valid OAuth state. This is likely due to a browser reloading the callback URL. Contact GitHub Support if you believe this is an error'
      )
      return
    }

    const { endpoint, expectedLogin, expectedAccountId, oauthState } =
      this.state
    if ('error' in action) {
      oauthState.onAuthError(new Error(action.errorDescription ?? action.error))
      return
    }

    if (this.resolvingOAuthState === oauthState.state) {
      return
    }
    this.resolvingOAuthState = oauthState.state
    // False once the user cancels, restarts, or leaves this browser sign-in.
    const isSignInAttemptActive = () =>
      this.state?.kind === SignInStep.Authentication &&
      this.state.oauthState === oauthState
    let unpublishedToken: string | undefined
    try {
      const credential = await this.exchangeToken(
        getHTMLURL(endpoint),
        action.code
      )
      unpublishedToken = credential.accessToken
      if (!isSignInAttemptActive()) {
        return
      }
      const account = await this.fetchAccount(
        endpoint,
        credential.accessToken,
        true
      )
      if (!isSignInAttemptActive()) {
        return
      }
      // Check before saving so a different browser account isn't signed in.
      // When an immutable account ID is known, match by ID so renamed users
      // can still reauthenticate while rejecting another user with the old login.
      const matchesExpectedAccount =
        expectedAccountId !== undefined
          ? account.id === expectedAccountId
          : expectedLogin === undefined ||
            account.login.toLowerCase() === expectedLogin.toLowerCase()
      if (!matchesExpectedAccount) {
        throw new Error(
          `Please sign in as ${expectedLogin} on ${
            new URL(getHTMLURL(endpoint)).host
          }. The browser signed in to a different account.`
        )
      }
      const previousLogin =
        expectedAccountId !== undefined &&
        expectedLogin !== undefined &&
        account.login.toLowerCase() !== expectedLogin.toLowerCase()
          ? expectedLogin
          : undefined
      const stored = await this.accountStore.addAccount(
        account,
        credential,
        previousLogin
      )
      if (stored !== null) {
        unpublishedToken = undefined
      }
      if (!isSignInAttemptActive()) {
        return
      }
      if (stored === null) {
        throw new Error(
          'Unable to save your GitHub credentials. Please try signing in again.'
        )
      }
      oauthState.onAuthCompleted(stored)
    } catch (e) {
      oauthState.onAuthError(e)
    } finally {
      if (this.resolvingOAuthState === oauthState.state) {
        this.resolvingOAuthState = undefined
      }
      if (unpublishedToken !== undefined) {
        void this.accountStore.revokeUnusedToken({
          endpoint,
          token: unpublishedToken,
        })
      }
    }
  }

  /**
   * Initiate a sign in flow for a GitHub Enterprise instance.
   * This will put the store in the EndpointEntry step ready to
   * receive the url to the enterprise instance.
   */
  public beginEnterpriseSignIn(
    resultCallback?: (result: SignInResult) => void
  ) {
    if (this.state !== null) {
      this.reset()
    }

    this.setState({
      kind: SignInStep.EndpointEntry,
      error: null,
      loading: false,
      resultCallback: resultCallback ?? noop,
    })
  }

  /**
   * Select an endpoint from the entry or existing-account step.
   *
   * Invalid URLs leave the current step with an error. When isEndpointFromGit
   * is true, the authentication state records unfamiliar Enterprise Server
   * endpoints so the UI can explain how to verify them.
   */
  public async setEndpoint(
    url: string,
    isEndpointFromGit = false
  ): Promise<void> {
    const currentState = this.state

    if (currentState?.kind !== SignInStep.EndpointEntry) {
      const stepText = currentState ? currentState.kind : 'null'
      return fatalError(
        `Sign in step '${stepText}' not compatible with endpoint entry`
      )
    }

    /**
     * If the user enters a github.com url in the GitHub Enterprise sign-in
     * flow we'll redirect them to the GitHub.com sign-in flow.
     */
    if (/^(?:https:\/\/)?(?:api\.)?github\.com($|\/)/.test(url)) {
      this.beginDotComSignIn(currentState.resultCallback)
      return
    }

    this.setState({ ...currentState, loading: true })

    let validUrl: string
    try {
      validUrl = validateURL(url)
    } catch (e) {
      let error = e
      if (e.name === InvalidURLErrorName) {
        error = new Error(
          `The GitHub Enterprise instance address doesn't appear to be a valid URL. We're expecting something like https://example.ghe.com.`
        )
      } else if (e.name === InvalidProtocolErrorName) {
        error = new Error(
          'Unsupported protocol. Only https is supported when authenticating with GitHub Enterprise instances.'
        )
      }

      this.setState({ ...currentState, loading: false, error })
      return
    }

    const endpoint = getEnterpriseAPIURL(validUrl)

    const existingAccount = this.accounts.find(
      x => x.endpoint.toLowerCase() === endpoint.toLowerCase()
    )

    this.setState({
      kind: SignInStep.Authentication,
      endpoint,
      isUnrecognizedEnterpriseServer:
        isEndpointFromGit && !existingAccount && isGHES(endpoint),
      error: null,
      loading: false,
      resultCallback: currentState.resultCallback,
    })
  }
}
