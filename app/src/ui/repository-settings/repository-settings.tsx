import * as React from 'react'
import { TabBar, TabBarType } from '../tab-bar'
import { Remote } from './remote'
import { GitIgnore } from './git-ignore'
import { assertNever } from '../../lib/fatal-error'
import { IRemote } from '../../models/remote'
import { Dispatcher } from '../dispatcher'
import { PopupType } from '../../models/popup'
import {
  Repository,
  getForkContributionTarget,
  getRepositoryAccountIdentity,
  isRepositoryWithForkedGitHubRepository,
} from '../../models/repository'
import { Dialog, DialogContent, DialogError, DialogFooter } from '../dialog'
import { NoRemote } from './no-remote'
import { readGitIgnoreAtRoot } from '../../lib/git'
import { OkCancelButtonGroup } from '../dialog/ok-cancel-button-group'
import { ForkSettings } from './fork-settings'
import { ForkContributionTarget } from '../../models/workflow-preferences'
import { GitConfigLocation, GitConfig } from './git-config'
import { getConfigValue, getGlobalConfigValue } from '../../lib/git/config'
import {
  gitAuthorNameIsValid,
  InvalidGitAuthorNameMessage,
} from '../lib/identifier-rules'
import {
  Account,
  IAccountIdentity,
  getAccountKey,
  getFriendlyEndpoint,
  isSameAccount,
} from '../../models/account'
import { Octicon } from '../octicons'
import * as octicons from '../octicons/octicons.generated'
import { Select } from '../lib/select'
import { ICommitIdentitySettings } from '../../lib/managed-commit-identity'

interface IRepositorySettingsProps {
  readonly commitIdentitySettings?: ICommitIdentitySettings
  readonly initialSelectedTab?: RepositorySettingsTab
  readonly dispatcher: Dispatcher
  readonly remote: IRemote | null
  readonly repository: Repository
  readonly repositoryAccount: Account | null
  readonly accounts: ReadonlyArray<Account>
  readonly onDismissed: () => void
}

export enum RepositorySettingsTab {
  Remote = 0,
  IgnoredFiles,
  GitConfig,
  ForkSettings,
}

interface IRepositorySettingsState {
  readonly selectedTab: RepositorySettingsTab
  readonly remote: IRemote | null
  readonly ignoreText: string | null
  readonly ignoreTextHasChanged: boolean
  readonly disabled: boolean
  readonly saveDisabled: boolean
  readonly gitConfigLocation: GitConfigLocation
  readonly committerName: string
  readonly committerEmail: string
  readonly globalCommitterName: string
  readonly globalCommitterEmail: string
  readonly initialGitConfigLocation: GitConfigLocation
  readonly initialCommitterName: string | null
  readonly initialCommitterEmail: string | null
  readonly errors?: ReadonlyArray<JSX.Element | string>
  readonly forkContributionTarget: ForkContributionTarget
  readonly isLoadingGitConfig: boolean
  /**
   * The account chosen for the repository, null for none, or undefined while
   * the assignment is unchanged.
   */
  readonly selectedIdentity?: IAccountIdentity | null
}

export class RepositorySettings extends React.Component<
  IRepositorySettingsProps,
  IRepositorySettingsState
> {
  public constructor(props: IRepositorySettingsProps) {
    super(props)

    this.state = {
      selectedTab:
        this.props.initialSelectedTab || RepositorySettingsTab.Remote,
      remote: props.remote,
      ignoreText: null,
      ignoreTextHasChanged: false,
      disabled: false,
      forkContributionTarget: getForkContributionTarget(props.repository),
      saveDisabled: false,
      gitConfigLocation: GitConfigLocation.Global,
      committerName: '',
      committerEmail: '',
      globalCommitterName: '',
      globalCommitterEmail: '',
      initialGitConfigLocation: GitConfigLocation.Global,
      initialCommitterName: null,
      initialCommitterEmail: null,
      isLoadingGitConfig: true,
    }
  }

  public async componentWillMount() {
    try {
      const ignoreText = await readGitIgnoreAtRoot(this.props.repository)
      this.setState({ ignoreText })
    } catch (e) {
      log.error(
        `RepositorySettings: unable to read root .gitignore file for ${this.props.repository.path}`,
        e
      )
      this.setState({ errors: [`Could not read root .gitignore: ${e}`] })
    }

    const localCommitterName = await getConfigValue(
      this.props.repository,
      'user.name',
      true
    )
    const localCommitterEmail = await getConfigValue(
      this.props.repository,
      'user.email',
      true
    )

    const globalCommitterName = (await getGlobalConfigValue('user.name')) || ''
    const globalCommitterEmail =
      (await getGlobalConfigValue('user.email')) || ''

    const gitConfigLocation =
      localCommitterName === null && localCommitterEmail === null
        ? GitConfigLocation.Global
        : GitConfigLocation.Local

    let committerName = globalCommitterName
    let committerEmail = globalCommitterEmail

    if (gitConfigLocation === GitConfigLocation.Local) {
      committerName = localCommitterName ?? ''
      committerEmail = localCommitterEmail ?? ''
    }

    this.setState({
      gitConfigLocation,
      committerName,
      committerEmail,
      globalCommitterName,
      globalCommitterEmail,
      initialGitConfigLocation: gitConfigLocation,
      initialCommitterName: localCommitterName,
      initialCommitterEmail: localCommitterEmail,
      isLoadingGitConfig: false,
    })
  }

  private renderErrors(): JSX.Element[] | null {
    const errors = this.state.errors

    if (!errors || !errors.length) {
      return null
    }

    return errors.map((err, ix) => {
      const key = `err-${ix}`
      return <DialogError key={key}>{err}</DialogError>
    })
  }

  public render() {
    const showForkSettings = isRepositoryWithForkedGitHubRepository(
      this.props.repository
    )

    return (
      <Dialog
        id="repository-settings"
        title={__DARWIN__ ? 'Repository Settings' : 'Repository settings'}
        onDismissed={this.props.onDismissed}
        onSubmit={this.onSubmit}
        disabled={this.state.disabled}
      >
        {this.renderErrors()}

        <div className="tab-container">
          <TabBar
            onTabClicked={this.onTabClicked}
            selectedIndex={this.state.selectedTab}
            type={TabBarType.Vertical}
          >
            <span>
              <Octicon className="icon" symbol={octicons.server} />
              Remote
            </span>
            <span>
              <Octicon className="icon" symbol={octicons.file} />
              {__DARWIN__ ? 'Ignored Files' : 'Ignored files'}
            </span>
            <span>
              <Octicon className="icon" symbol={octicons.gitCommit} />
              {__DARWIN__ ? 'Git Config' : 'Git config'}
            </span>
            {showForkSettings && (
              <span>
                <Octicon className="icon" symbol={octicons.repoForked} />
                {__DARWIN__ ? 'Fork Behavior' : 'Fork behavior'}
              </span>
            )}
          </TabBar>

          <div className="active-tab">{this.renderActiveTab()}</div>
        </div>
        <DialogFooter>
          <OkCancelButtonGroup
            okButtonText="Save"
            okButtonDisabled={this.state.saveDisabled}
          />
        </DialogFooter>
      </Dialog>
    )
  }

  private renderActiveTab() {
    const tab = this.state.selectedTab
    switch (tab) {
      case RepositorySettingsTab.Remote: {
        const remote = this.state.remote
        return (
          <DialogContent>
            {remote ? (
              <Remote
                remote={remote}
                onRemoteUrlChanged={this.onRemoteUrlChanged}
              />
            ) : (
              <NoRemote onPublish={this.onPublish} />
            )}
            {this.renderAccount()}
          </DialogContent>
        )
      }
      case RepositorySettingsTab.IgnoredFiles: {
        return (
          <GitIgnore
            text={this.state.ignoreText}
            onIgnoreTextChanged={this.onIgnoreTextChanged}
            onShowExamples={this.onShowGitIgnoreExamples}
          />
        )
      }
      case RepositorySettingsTab.ForkSettings: {
        if (!isRepositoryWithForkedGitHubRepository(this.props.repository)) {
          return null
        }

        return (
          <ForkSettings
            forkContributionTarget={this.state.forkContributionTarget}
            repository={this.props.repository}
            onForkContributionTargetChanged={
              this.onForkContributionTargetChanged
            }
          />
        )
      }

      case RepositorySettingsTab.GitConfig: {
        const selected = this.selectedIdentity
        const identity =
          selected === null
            ? undefined
            : this.props.commitIdentitySettings?.identities.find(i =>
                isSameAccount(i, selected)
              )
        return (
          <GitConfig
            managedCommitIdentityEnabled={this.usesManagedCommitIdentity}
            managedCommitIdentity={identity}
            account={this.gitConfigAccount}
            gitConfigLocation={this.state.gitConfigLocation}
            onGitConfigLocationChanged={this.onGitConfigLocationChanged}
            name={this.state.committerName}
            email={this.state.committerEmail}
            globalName={this.state.globalCommitterName}
            globalEmail={this.state.globalCommitterEmail}
            onNameChanged={this.onCommitterNameChanged}
            onEmailChanged={this.onCommitterEmailChanged}
            isLoadingGitConfig={this.state.isLoadingGitConfig}
          />
        )
      }

      default:
        return assertNever(tab, `Unknown tab type: ${tab}`)
    }
  }

  private get selectedIdentity(): IAccountIdentity | null {
    return this.state.selectedIdentity === undefined
      ? getRepositoryAccountIdentity(this.props.repository)
      : this.state.selectedIdentity
  }

  private get usesManagedCommitIdentity() {
    return (
      this.props.commitIdentitySettings?.mode === 'desktop' &&
      this.selectedIdentity !== null
    )
  }

  private get selectedAccount() {
    const identity = this.selectedIdentity
    return identity === null
      ? null
      : this.props.accounts.find(a => isSameAccount(a, identity)) ?? null
  }

  /**
   * The account whose emails Git config suggests: the selected account, or
   * the default account for an unassigned repository without a GitHub
   * repository.
   */
  private get gitConfigAccount() {
    return this.selectedIdentity === null &&
      this.props.repository.gitHubRepository === null
      ? this.props.repositoryAccount
      : this.selectedAccount
  }

  /**
   * The accounts the repository can be assigned to: those on its GitHub
   * repository's host, or any account when it has no GitHub repository.
   */
  private get eligibleAccounts() {
    const endpoint = this.props.repository.gitHubRepository?.endpoint
    return endpoint === undefined
      ? this.props.accounts
      : this.props.accounts.filter(a => a.endpoint === endpoint)
  }

  /**
   * The select option value for an account: its login for a GitHub
   * repository, whose host is implied, or its key otherwise.
   */
  private getAccountOptionValue(identity: IAccountIdentity) {
    return this.props.repository.gitHubRepository === null
      ? getAccountKey(identity)
      : identity.login
  }

  /** Label an account, including its host for repositories without one. */
  private getAccountLabel(identity: IAccountIdentity) {
    return this.props.repository.gitHubRepository === null
      ? `@${identity.login} (${getFriendlyEndpoint(identity.endpoint)})`
      : `@${identity.login}`
  }

  private renderAccount() {
    const identity = this.selectedIdentity
    const signedOut = identity !== null && this.selectedAccount === null

    if (
      this.props.repository.gitHubRepository === null &&
      identity === null &&
      this.eligibleAccounts.length === 0
    ) {
      return null
    }

    return (
      <div className="repository-account">
        <Select
          label="Account"
          value={
            identity === null
              ? ''
              : this.getAccountOptionValue(this.selectedAccount ?? identity)
          }
          onChange={this.onAccountChanged}
        >
          <option value="">None (unassigned)</option>
          {identity !== null && signedOut && (
            <option
              value={this.getAccountOptionValue(identity)}
              disabled={true}
            >
              {this.getAccountLabel(identity)} (signed out)
            </option>
          )}
          {this.eligibleAccounts.map(account => (
            <option
              key={getAccountKey(account)}
              value={this.getAccountOptionValue(account)}
            >
              {this.getAccountLabel(account)}
            </option>
          ))}
        </Select>
        <p className="repository-account-description">
          The account used for GitHub API requests and HTTPS authentication.
          {this.props.commitIdentitySettings?.mode === 'desktop'
            ? ' This also selects the commit identity used by GitHub Desktop.'
            : ' This does not change your Git author name or email.'}
        </p>
      </div>
    )
  }

  private onAccountChanged = (event: React.FormEvent<HTMLSelectElement>) => {
    const { value } = event.currentTarget
    const account = this.eligibleAccounts.find(
      a => this.getAccountOptionValue(a) === value
    )
    this.setState({ selectedIdentity: account ?? null })
  }

  private onPublish = () => {
    this.props.dispatcher.showPopup({
      type: PopupType.PublishRepository,
      repository: this.props.repository,
    })
  }

  private onShowGitIgnoreExamples = () => {
    this.props.dispatcher.openInBrowser('https://git-scm.com/docs/gitignore')
  }

  private onSubmit = async () => {
    this.setState({ disabled: true, errors: undefined })
    const errors = new Array<JSX.Element | string>()
    // Changing the account replaces the repository, and setting the remote
    // URL must refresh the GitHub association for the replacement.
    let repository = this.props.repository

    const { selectedIdentity } = this.state
    if (
      selectedIdentity !== undefined &&
      !isSameAccountOrNone(
        selectedIdentity,
        getRepositoryAccountIdentity(repository)
      )
    ) {
      try {
        repository =
          repository.gitHubRepository === null && selectedIdentity !== null
            ? await this.props.dispatcher.updateRepositoryAccount(
                repository,
                selectedIdentity.login,
                selectedIdentity.endpoint
              )
            : await this.props.dispatcher.updateRepositoryAccount(
                repository,
                selectedIdentity?.login ?? null
              )
        this.props.dispatcher.incrementMetric(
          'repositoryAccountChangedFromSettingsCount'
        )
      } catch (e) {
        errors.push(`Failed saving the repository account: ${e}`)
      }
    }

    if (this.state.remote && this.props.remote) {
      const trimmedUrl = this.state.remote.url.trim()

      if (trimmedUrl !== this.props.remote.url) {
        try {
          await this.props.dispatcher.setRemoteURL(
            repository,
            this.props.remote.name,
            trimmedUrl
          )
        } catch (e) {
          log.error(
            `RepositorySettings: unable to set remote URL at ${this.props.repository.path}`,
            e
          )
          errors.push(`Failed setting the remote URL: ${e}`)
        }
      }
    }

    if (this.state.ignoreTextHasChanged && this.state.ignoreText !== null) {
      try {
        await this.props.dispatcher.saveGitIgnore(
          this.props.repository,
          this.state.ignoreText
        )
      } catch (e) {
        log.error(
          `RepositorySettings: unable to save gitignore at ${this.props.repository.path}`,
          e
        )
        errors.push(`Failed saving the .gitignore file: ${e}`)
      }
    }

    // only update this if it will be different from what we have stored
    if (
      this.state.forkContributionTarget !==
      this.props.repository.workflowPreferences.forkContributionTarget
    ) {
      await this.props.dispatcher.updateRepositoryWorkflowPreferences(
        this.props.repository,
        {
          ...this.props.repository.workflowPreferences,
          forkContributionTarget: this.state.forkContributionTarget,
        }
      )
    }

    let shouldRefreshAuthor = false
    const gitLocationChanged =
      this.state.gitConfigLocation !== this.state.initialGitConfigLocation
    const managedIdentityEnabled =
      this.props.commitIdentitySettings?.mode === 'desktop' &&
      getRepositoryAccountIdentity(repository) !== null

    try {
      if (
        !managedIdentityEnabled &&
        gitLocationChanged &&
        this.state.gitConfigLocation === GitConfigLocation.Global
      ) {
        // If it's now configured to use the global config, just delete the local
        // user info in this repository.
        shouldRefreshAuthor = true
        await this.props.dispatcher.updateRepositoryCommitter(
          this.props.repository,
          null,
          null
        )
      } else if (
        !managedIdentityEnabled &&
        this.state.gitConfigLocation === GitConfigLocation.Local
      ) {
        // Otherwise, update the local name and email if needed
        const name =
          this.state.committerName !== this.state.initialCommitterName
            ? this.state.committerName
            : undefined
        const email =
          this.state.committerEmail !== this.state.initialCommitterEmail
            ? this.state.committerEmail
            : undefined
        if (name !== undefined || email !== undefined) {
          shouldRefreshAuthor = true
          await this.props.dispatcher.updateRepositoryCommitter(
            this.props.repository,
            name,
            email
          )
        }
      }
    } catch (error) {
      log.error(
        `RepositorySettings: unable to update Git identity at ${this.props.repository.path}`,
        error
      )
      errors.push(`Failed updating Git identity: ${error}`)
    }

    if (shouldRefreshAuthor) {
      this.props.dispatcher.refreshAuthor(this.props.repository)
    }

    if (!errors.length) {
      this.props.onDismissed()
    } else {
      this.setState({ disabled: false, errors })
    }
  }

  private onRemoteUrlChanged = (url: string) => {
    const remote = this.props.remote

    if (!remote) {
      return
    }

    const newRemote = { ...remote, url }
    this.setState({ remote: newRemote })
  }

  private onIgnoreTextChanged = (text: string) => {
    this.setState({ ignoreText: text, ignoreTextHasChanged: true })
  }

  private onTabClicked = (index: number) => {
    this.setState({ selectedTab: index })
  }

  private onForkContributionTargetChanged = (
    forkContributionTarget: ForkContributionTarget
  ) => {
    this.setState({
      forkContributionTarget,
    })
  }

  private onGitConfigLocationChanged = (value: GitConfigLocation) => {
    this.setState({ gitConfigLocation: value })
  }

  private onCommitterNameChanged = (committerName: string) => {
    const errors = new Array<JSX.Element | string>()

    if (gitAuthorNameIsValid(committerName)) {
      this.setState({ saveDisabled: false })
    } else {
      this.setState({ saveDisabled: true })
      errors.push(InvalidGitAuthorNameMessage)
    }

    this.setState({ committerName, errors })
  }

  private onCommitterEmailChanged = (committerEmail: string) => {
    this.setState({ committerEmail })
  }
}

/** Whether both identities are the same account, or both are none. */
function isSameAccountOrNone(
  a: IAccountIdentity | null,
  b: IAccountIdentity | null
) {
  return a === null || b === null ? a === b : isSameAccount(a, b)
}
