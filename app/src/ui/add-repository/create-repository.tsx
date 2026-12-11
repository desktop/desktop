import * as React from 'react'
import * as Path from 'path'

import { Dispatcher } from '../dispatcher'
import { getDefaultObjectFormat, initGitRepository } from '../../lib/git/init'
import {
  createCommit,
  getStatus,
  getAuthorIdentity,
  getRepositoryType,
  RepositoryType,
} from '../../lib/git'
import type { GitObjectFormat } from '../../lib/git/rev-parse'
import { TextBox } from '../lib/text-box'
import { Row } from '../lib/row'
import { Checkbox, CheckboxValue } from '../lib/checkbox'
import { writeDefaultReadme } from './write-default-readme'
import { Select } from '../lib/select'
import { writeGitDescription } from '../../lib/git/description'
import { getGitIgnoreNames, writeGitIgnore } from './gitignores'
import { ILicense, getLicenses, writeLicense } from './licenses'
import { writeGitAttributes } from './git-attributes'
import { Dialog, DialogContent, DialogFooter, DialogError } from '../dialog'
import { LinkButton } from '../lib/link-button'
import { PopupType } from '../../models/popup'
import { Ref } from '../lib/ref'
import {
  enableReadmeOverwriteWarning,
  enableSHA256RepositoryCreation,
} from '../../lib/feature-flag'
import { OkCancelButtonGroup } from '../dialog/ok-cancel-button-group'
import { mkdir } from 'fs/promises'
import { directoryExists } from '../../lib/directory-exists'
import { FoldoutType } from '../../lib/app-state'
import { join } from 'path'
import { isTopMostDialog } from '../dialog/is-top-most'
import { InputError } from '../lib/input-description/input-error'
import { InputWarning } from '../lib/input-description/input-warning'
import { Caption } from '../lib/input-description/input-caption'
import { CreateRepositoryError } from '../../lib/error-with-metadata'
import { RepositoryPath } from '../lib/repository-path'
import { pathExists } from '../../lib/path-exists'
import {
  canonicalMutationPath,
  isRepositoryAffectedByAssistedCommit,
  withoutRepositoryGitAccess,
} from '../../lib/git/repository-operation'
import { Repository } from '../../models/repository'
import { Account, isSameAccount } from '../../models/account'
import { AccountPicker } from '../account-picker'

/** URL used to provide information about submodules to the user. */
const submoduleDocsUrl = 'https://gh.io/git-submodules'

const hashAlgorithmDocsUrl =
  'https://docs.github.com/en/repositories/creating-and-managing-repositories/about-repositories#about-sha-256-repositories'

/** The sentinel value used to indicate no gitignore should be used. */
const NoGitIgnoreValue = 'None'

/** The sentinel value used to indicate no license should be used. */
const NoLicenseValue: ILicense = {
  name: 'None',
  featured: false,
  body: '',
  hidden: false,
}

interface ICreateRepositoryProps {
  readonly dispatcher: Dispatcher
  readonly onDismissed: () => void

  /** Prefills path input so user doesn't have to. */
  readonly initialPath?: string

  /** Whether the dialog is the top most in the dialog stack */
  readonly isTopMost: boolean

  /** The signed-in accounts the repository can be assigned to. */
  readonly accounts: ReadonlyArray<Account>
}

interface ICreateRepositoryState {
  /** The resolved full path (path + sanitized name), or null if incomplete. */
  readonly fullPath: string | null

  /** The raw name entered by the user. Needed for readme/license/description. */
  readonly name: string

  /** The base directory path. Needed for persisting default directory. */
  readonly path: string | null

  readonly description: string

  /** Is the given path able to be written to? */
  readonly isValidPath: boolean | null

  /** Is the given path already a repository? */
  readonly isRepository: boolean

  /** Is the given path already a subfolder of a repository? */
  readonly isSubFolderOfRepository: boolean

  /** Should the repository be created with a default README? */
  readonly createWithReadme: boolean

  /** Is the repository currently in the process of being created? */
  readonly creating: boolean

  /** The names for the available gitignores. */
  readonly gitIgnoreNames: ReadonlyArray<string> | null

  /** The gitignore to include in the repository. */
  readonly gitIgnore: string

  /** The available licenses. */
  readonly licenses: ReadonlyArray<ILicense> | null

  /** The license to include in the repository. */
  readonly license: string

  /**
   * Whether or not a README.md file already exists in the
   * directory that may be overwritten by initializing with
   * a new README.md.
   */
  readonly readMeExists: boolean

  /** The account to assign to the repository, or null for no account. */
  readonly account: Account | null

  /** Git's default object format, or null when detection failed or is pending. */
  readonly defaultObjectFormat: GitObjectFormat | null

  /** The selected object format, or null to use Git's own default. */
  readonly objectFormat: GitObjectFormat | null

  /** Is Git's default object format still being detected? */
  readonly isDetectingObjectFormat: boolean
}

type ICreateRepositoryOptions = Pick<
  ICreateRepositoryState,
  | 'name'
  | 'description'
  | 'createWithReadme'
  | 'gitIgnore'
  | 'license'
  | 'licenses'
  | 'account'
> & {
  readonly objectFormat: GitObjectFormat | undefined
}

/** The Create New Repository component. */
export class CreateRepository extends React.Component<
  ICreateRepositoryProps,
  ICreateRepositoryState
> {
  private mounted = false
  private canonicalCreationPath:
    | { readonly path: string; readonly canonical: string }
    | undefined

  private checkIsTopMostDialog = isTopMostDialog(
    () => {
      if (this.state.fullPath !== null) {
        this.updateReadMeExists(this.state.fullPath)
      }
      window.addEventListener('focus', this.onWindowFocus)
    },
    () => {
      window.removeEventListener('focus', this.onWindowFocus)
    }
  )

  public constructor(props: ICreateRepositoryProps) {
    super(props)

    this.state = {
      fullPath: null,
      path: null,
      name: '',
      description: '',
      createWithReadme: false,
      creating: false,
      gitIgnoreNames: null,
      gitIgnore: NoGitIgnoreValue,
      licenses: null,
      license: NoLicenseValue.name,
      isValidPath: null,
      isRepository: false,
      readMeExists: false,
      isSubFolderOfRepository: false,
      account: null,
      defaultObjectFormat: null,
      objectFormat: null,
      isDetectingObjectFormat: enableSHA256RepositoryCreation(),
    }
  }

  public async componentDidMount() {
    this.mounted = true
    this.checkIsTopMostDialog(this.props.isTopMost)

    const creationOptionsPromise = Promise.all([
      getGitIgnoreNames(),
      getLicenses(),
    ])
      .then(([gitIgnoreNames, licenses]) => {
        if (this.mounted) {
          this.setState({ gitIgnoreNames, licenses })
        }
      })
      .catch(error => {
        log.error('createRepository: unable to load creation options', error)
        if (this.mounted) {
          this.postCreationError(error)
        }
      })

    if (enableSHA256RepositoryCreation()) {
      try {
        const defaultObjectFormat = await getDefaultObjectFormat()
        if (this.mounted) {
          this.setState({
            defaultObjectFormat,
            objectFormat: defaultObjectFormat,
            isDetectingObjectFormat: false,
          })
        }
      } catch (error) {
        log.error(
          'createRepository: unable to detect Git default object format',
          error
        )
        if (this.mounted) {
          this.setState({ isDetectingObjectFormat: false })
        }
      }
    }

    await creationOptionsPromise
  }

  public componentDidUpdate(): void {
    this.checkIsTopMostDialog(this.props.isTopMost)
  }

  public componentWillUnmount(): void {
    this.mounted = false
    this.checkIsTopMostDialog(false)
  }

  private onFullPathChanged = (fullPath: string | null) => {
    this.setState({
      fullPath,
      isRepository: false,
      isSubFolderOfRepository: false,
    })

    if (fullPath !== null) {
      this.updateIsRepository(fullPath)
      this.updateReadMeExists(fullPath)
    }
  }

  private onPathChanged = (path: string) => {
    this.setState({ path })
  }

  private onNameChanged = (name: string) => {
    this.setState({ name })
  }

  private async updateIsRepository(fullPath: string) {
    const canonical = await canonicalMutationPath(fullPath).catch(error => {
      log.error('Unable to resolve repository creation destination', error)
      return undefined
    })
    if (canonical !== undefined && this.state.fullPath === fullPath) {
      this.canonicalCreationPath = { path: fullPath, canonical }
      if (this.mounted) {
        this.forceUpdate()
      }
    }
    const type = await getRepositoryType(fullPath).catch(e => {
      log.error(`Unable to determine repository type`, e)
      return { kind: 'missing' } as RepositoryType
    })

    let isRepository: boolean = type.kind !== 'missing'
    let isSubFolderOfRepository = false
    if (type.kind === 'unsafe') {
      // If the path is considered unsafe by Git we won't be able to
      // verify that it's a repository (or worktree). So we'll fall back to this
      // naive approximation.
      isRepository = await directoryExists(join(fullPath, '.git'))
    }

    if (type.kind === 'regular') {
      // If the path is a regular repository, we'll check if the top level. If it
      // isn't than, the path is a subfolder of the repository and a user may want
      // to make it into a repository.
      isRepository = type.topLevelWorkingDirectory === fullPath
      isSubFolderOfRepository = !isRepository
    }

    if (!this.mounted) {
      return
    }
    // Only update if the full path is still what we were checking.
    this.setState(state =>
      state.fullPath === fullPath
        ? { isRepository, isSubFolderOfRepository }
        : null
    )
  }

  private onDescriptionChanged = (description: string) => {
    this.setState({ description })
  }

  private async updateReadMeExists(fullPath: string) {
    if (!enableReadmeOverwriteWarning()) {
      return
    }

    const readMePath = Path.join(fullPath, 'README.md')
    const readMeExists = await pathExists(readMePath)

    if (!this.mounted) {
      return
    }
    // Only update if the full path is still current.
    this.setState(state =>
      state.fullPath === fullPath ? { readMeExists } : null
    )
  }

  private resolveRepositoryRoot(): string | null {
    return this.state.fullPath
  }

  private createRepository = async () => {
    const fullPath = this.resolveRepositoryRoot()

    if (fullPath === null) {
      // Shouldn't be able to get here with a null full path, but if you did,
      // display error.
      this.setState({ isValidPath: true })
      return
    }

    if (this.state.creating) {
      return
    }
    if (this.state.isDetectingObjectFormat) {
      return
    }
    const initialState = Object.freeze({
      name: this.state.name,
      path: this.state.path,
      description: this.state.description,
      createWithReadme: this.state.createWithReadme,
      gitIgnore: this.state.gitIgnore,
      license: this.state.license,
      licenses: this.state.licenses,
      account: this.getSelectedAccount(),
      objectFormat: this.state.objectFormat ?? undefined,
    })
    this.setState({ creating: true })
    try {
      const repository = await this.props.dispatcher.createRepository(
        fullPath,
        () => this.createRepositoryCore(fullPath, initialState)
      )
      if (repository !== undefined) {
        this.updateDefaultDirectory(initialState.path)
        this.props.dispatcher.closeFoldout(FoldoutType.Repository)
        await this.props.dispatcher.selectRepository(repository)
        this.props.dispatcher.recordCreateRepository()
        if (this.mounted) {
          this.props.onDismissed()
        }
      }
    } catch (error) {
      log.error(`createRepository: creation failed at ${fullPath}`, error)
      this.postCreationError(error)
    } finally {
      if (this.mounted) {
        this.setState({ creating: false })
      }
    }
  }

  private async createRepositoryCore(
    fullPath: string,
    options: ICreateRepositoryOptions
  ): Promise<Repository | undefined> {
    try {
      await mkdir(fullPath, { recursive: true })
      if (this.mounted) {
        this.setState({ isValidPath: true })
      }
    } catch (e) {
      if (e.code === 'EACCES' && e.errno === -13) {
        if (this.mounted) {
          this.setState({ isValidPath: false })
        }
        return
      }

      log.error(
        `createRepository: the directory at ${fullPath} is not valid`,
        e
      )
      this.postCreationError(e)
      return
    }

    try {
      await initGitRepository(fullPath, options.objectFormat)
    } catch (e) {
      log.error(
        `createRepository: unable to initialize a Git repository at ${fullPath}`,
        e
      )
      this.postCreationError(e)
      return
    }

    const repositories = await this.props.dispatcher.addRepositories([fullPath])
    if (repositories.length < 1) {
      return
    }

    // Assign the account before writing any files so that the initial commit
    // uses its commit identity.
    const repository =
      options.account === null
        ? repositories[0]
        : await this.assignAccount(repositories[0], options.account)

    if (options.createWithReadme) {
      try {
        await writeDefaultReadme(fullPath, options.name, options.description)
      } catch (e) {
        log.error(`createRepository: unable to write README at ${fullPath}`, e)
        this.postCreationError(e)
      }
    }

    const gitIgnore = options.gitIgnore
    if (gitIgnore !== NoGitIgnoreValue) {
      try {
        await writeGitIgnore(fullPath, gitIgnore)
      } catch (e) {
        log.error(
          `createRepository: unable to write .gitignore file at ${fullPath}`,
          e
        )
        this.postCreationError(e)
      }
    }

    const description = options.description
    if (description) {
      try {
        await writeGitDescription(fullPath, description)
      } catch (e) {
        log.error(
          `createRepository: unable to write .git/description file at ${fullPath}`,
          e
        )
        this.postCreationError(e)
      }
    }

    const licenseName =
      options.license === NoLicenseValue.name ? null : options.license
    const license = (options.licenses || []).find(l => l.name === licenseName)

    if (license) {
      try {
        const author = await getAuthorIdentity(repository)

        await writeLicense(fullPath, license, {
          fullname: author ? author.name : '',
          email: author ? author.email : '',
          year: new Date().getFullYear().toString(),
          description: '',
          project: options.name,
        })
      } catch (e) {
        log.error(`createRepository: unable to write LICENSE at ${fullPath}`, e)
        this.postCreationError(e)
      }
    }

    try {
      const gitAttributes = Path.join(fullPath, '.gitattributes')
      const gitAttributesExists = await pathExists(gitAttributes)
      if (!gitAttributesExists) {
        await writeGitAttributes(fullPath)
      }
    } catch (e) {
      log.error(
        `createRepository: unable to write .gitattributes at ${fullPath}`,
        e
      )
      this.postCreationError(e)
    }

    const status = await getStatus(repository, true, true).catch(e => {
      log.error(`createRepository: unable to get status for ${fullPath}`, e)
      this.postCreationError(new CreateRepositoryError(e))
      return null
    })

    if (status === null) {
      return
    }

    try {
      const wd = status.workingDirectory
      const files = wd.files
      if (files.length > 0) {
        await createCommit(repository, 'Initial commit', files)
      }
    } catch (e) {
      log.error(`createRepository: initial commit failed at ${fullPath}`, e)
      this.postCreationError(e)
    }

    return repository
  }

  /**
   * Assign the account to the new repository, returning the updated
   * repository. Creation continues without an account if the assignment
   * fails.
   */
  private async assignAccount(
    repository: Repository,
    account: Account
  ): Promise<Repository> {
    try {
      return await this.props.dispatcher.updateRepositoryAccount(
        repository,
        account.login,
        account.endpoint
      )
    } catch (e) {
      log.error(
        `createRepository: unable to assign @${account.login} to ${repository.path}`,
        e
      )
      this.postCreationError(e)
      return repository
    }
  }

  private postCreationError(error: Error): void {
    withoutRepositoryGitAccess(() => this.props.dispatcher.postError(error))
  }

  private updateDefaultDirectory = (path: string | null) => {
    // don't update the default directory as a result of creating the
    // repository from an empty folder, because this value will be the
    // repository path itself
    if (!this.props.initialPath && path !== null) {
      RepositoryPath.setDefaultPath(path)
    }
  }

  private onCreateWithReadmeChange = (
    event: React.FormEvent<HTMLInputElement>
  ) => {
    this.setState({
      createWithReadme: event.currentTarget.checked,
    })
  }

  private onGitIgnoreChange = (event: React.FormEvent<HTMLSelectElement>) => {
    const gitIgnore = event.currentTarget.value
    this.setState({ gitIgnore })
  }

  private onLicenseChange = (event: React.FormEvent<HTMLSelectElement>) => {
    const license = event.currentTarget.value
    this.setState({ license })
  }

  private onObjectFormatChange = (
    event: React.FormEvent<HTMLSelectElement>
  ) => {
    const objectFormat = event.currentTarget.value
    if (objectFormat === 'git-default') {
      this.setState({ objectFormat: null })
    } else if (objectFormat === 'sha1' || objectFormat === 'sha256') {
      this.setState({ objectFormat })
    } else {
      log.error(`Unexpected Git object format: ${objectFormat}`)
    }
  }

  /** The selected account, if it's still signed in. */
  private getSelectedAccount(): Account | null {
    const { account } = this.state
    return account !== null &&
      this.props.accounts.some(a => isSameAccount(a, account))
      ? account
      : null
  }

  private onSelectedAccountChanged = (account: Account) => {
    this.setState({ account })
  }

  private onNoAccountSelected = () => {
    this.setState({ account: null })
  }

  private renderAccountPicker() {
    if (this.props.accounts.length === 0) {
      return null
    }

    return (
      <Row>
        <AccountPicker
          accounts={this.props.accounts}
          selectedAccount={this.getSelectedAccount()}
          onSelectedAccountChanged={this.onSelectedAccountChanged}
          onNoAccountSelected={this.onNoAccountSelected}
          groupByHost={true}
        />
      </Row>
    )
  }

  private renderGitIgnores() {
    const gitIgnores = this.state.gitIgnoreNames || []
    const options = [NoGitIgnoreValue, ...gitIgnores]

    return (
      <Row>
        <Select
          label={__DARWIN__ ? 'Git Ignore' : 'Git ignore'}
          value={this.state.gitIgnore}
          onChange={this.onGitIgnoreChange}
        >
          {options.map(n => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </Select>
      </Row>
    )
  }

  private renderLicenses() {
    const licenses = this.state.licenses || []
    const featuredLicenses = [
      NoLicenseValue,
      ...licenses.filter(l => l.featured),
    ]
    const nonFeaturedLicenses = licenses.filter(l => !l.featured)

    return (
      <Row>
        <Select
          label="License"
          value={this.state.license}
          onChange={this.onLicenseChange}
        >
          {featuredLicenses.map(l => (
            <option key={l.name} value={l.name}>
              {l.name}
            </option>
          ))}
          <option disabled={true}>────────────────────</option>
          {nonFeaturedLicenses.map(l => (
            <option key={l.name} value={l.name}>
              {l.name}
            </option>
          ))}
        </Select>
      </Row>
    )
  }

  private renderObjectFormat() {
    const { defaultObjectFormat, objectFormat, isDetectingObjectFormat } =
      this.state
    return (
      <>
        <Row>
          <Select
            label="Hash algorithm"
            value={
              isDetectingObjectFormat
                ? 'detecting'
                : objectFormat ?? 'git-default'
            }
            disabled={isDetectingObjectFormat}
            onChange={this.onObjectFormatChange}
            ariaDescribedBy="hash-algorithm-caption"
          >
            {isDetectingObjectFormat ? (
              <option value="detecting">Detecting Git default…</option>
            ) : (
              <>
                <option value="git-default">
                  Git default
                  {defaultObjectFormat === null ? ' (not detected)' : ''}
                </option>
                <option value="sha1">
                  SHA-1{defaultObjectFormat === 'sha1' ? ' (Git default)' : ''}
                </option>
                <option value="sha256">
                  SHA-256
                  {defaultObjectFormat === 'sha256' ? ' (Git default)' : ''}
                </option>
              </>
            )}
          </Select>
        </Row>
        <Row>
          <Caption id="hash-algorithm-caption">
            <LinkButton uri={hashAlgorithmDocsUrl}>Hash algorithms</LinkButton>{' '}
            cannot be changed after creation.
          </Caption>
        </Row>
      </>
    )
  }

  private renderInvalidPathError() {
    const isValidPath = this.state.isValidPath
    const pathSet = isValidPath !== null

    if (!pathSet || isValidPath) {
      return null
    }

    return (
      <DialogError>
        Directory could not be created at this path. You may not have
        permissions to create a directory here.
      </DialogError>
    )
  }

  private renderGitRepositoryError() {
    const { isRepository, fullPath } = this.state

    if (!fullPath || !isRepository) {
      return null
    }

    return (
      <Row>
        <InputError
          id="existing-repository-path-error"
          trackedUserInput={fullPath}
          ariaLiveMessage={`The directory ${fullPath} appears to be a Git repository. Would you like to add this repository instead?`}
        >
          The directory <Ref>{fullPath}</Ref>appears to be a Git repository.
          Would you like to{' '}
          <LinkButton onClick={this.onAddRepositoryClicked}>
            add this repository
          </LinkButton>{' '}
          instead?
        </InputError>
      </Row>
    )
  }

  private renderGitRepositorySubFolderMessage() {
    const { isSubFolderOfRepository, fullPath } = this.state

    if (!fullPath || !isSubFolderOfRepository) {
      return null
    }

    return (
      <Row>
        <InputWarning
          id="path-is-subfolder-of-repository"
          trackedUserInput={fullPath}
          ariaLiveMessage={`The directory ${fullPath} appears to be a subfolder Git repository. Did you know about submodules?`}
        >
          The directory <Ref>{fullPath}</Ref>appears to be a subfolder of Git
          repository.
          <LinkButton uri={submoduleDocsUrl}>
            Learn about submodules.
          </LinkButton>
        </InputWarning>
      </Row>
    )
  }

  private renderReadmeOverwriteWarning() {
    if (!enableReadmeOverwriteWarning()) {
      return null
    }

    if (
      this.state.createWithReadme === false ||
      this.state.readMeExists === false
    ) {
      return null
    }

    return (
      <Row>
        <InputWarning
          id="readme-overwrite-warning"
          trackedUserInput={this.state.createWithReadme}
          ariaLiveMessage="This directory contains a README.md file already. Checking
          this box will result in the existing file being overwritten."
        >
          This directory contains a <Ref>README.md</Ref> file already. Checking
          this box will result in the existing file being overwritten.
        </InputWarning>
      </Row>
    )
  }

  private renderPathMessage = () => {
    const { fullPath, isRepository } = this.state

    if (fullPath === null || isRepository) {
      return null
    }

    return (
      <div id="create-repo-path-msg">
        The repository will be created at <Ref>{fullPath}</Ref>.
      </div>
    )
  }

  private onAddRepositoryClicked = () => {
    this.props.onDismissed()

    const { fullPath } = this.state

    if (fullPath !== null) {
      this.props.dispatcher.showPopup({
        type: PopupType.AddRepository,
        path: fullPath,
      })
    }
  }

  public render() {
    const fullPath = this.state.fullPath
    const protectedDestination =
      fullPath !== null &&
      isRepositoryAffectedByAssistedCommit(
        this.canonicalCreationPath?.path === fullPath
          ? this.canonicalCreationPath.canonical
          : fullPath
      )
    const disabled =
      this.state.fullPath === null ||
      this.state.creating ||
      this.state.isDetectingObjectFormat ||
      this.state.isRepository ||
      protectedDestination

    return (
      <Dialog
        id="create-repository"
        title={
          __DARWIN__ ? 'Create a New Repository' : 'Create a new repository'
        }
        loading={this.state.creating}
        onSubmit={this.createRepository}
        onDismissed={this.props.onDismissed}
      >
        {this.renderInvalidPathError()}
        {protectedDestination && (
          <DialogError>
            Finish or cancel the assisted commit run before creating a
            repository in this directory.
          </DialogError>
        )}

        <DialogContent>
          <RepositoryPath
            initialName={
              this.props.initialPath
                ? Path.basename(this.props.initialPath)
                : undefined
            }
            initialPath={
              this.props.initialPath
                ? Path.dirname(this.props.initialPath)
                : undefined
            }
            onFullPathChanged={this.onFullPathChanged}
            onNameChanged={this.onNameChanged}
            onPathChanged={this.onPathChanged}
            namePlaceholder="repository name"
            pathPlaceholder="repository path"
            nameAriaDescribedBy="existing-repository-path-error repo-sanitized-name-warning"
            pathAriaDescribedBy="existing-repository-path-error path-is-subfolder-of-repository"
          />

          <Row>
            <TextBox
              value={this.state.description}
              label="Description"
              onValueChanged={this.onDescriptionChanged}
            />
          </Row>

          {this.renderAccountPicker()}

          {this.renderGitRepositoryError()}
          {this.renderGitRepositorySubFolderMessage()}

          <Row>
            <Checkbox
              label="Initialize this repository with a README"
              value={
                this.state.createWithReadme
                  ? CheckboxValue.On
                  : CheckboxValue.Off
              }
              onChange={this.onCreateWithReadmeChange}
              ariaDescribedBy="readme-overwrite-warning"
            />
          </Row>
          {this.renderReadmeOverwriteWarning()}

          {this.renderGitIgnores()}
          {this.renderLicenses()}
          {enableSHA256RepositoryCreation() && this.renderObjectFormat()}
        </DialogContent>

        <DialogFooter>
          {this.renderPathMessage()}
          <OkCancelButtonGroup
            okButtonText={
              __DARWIN__ ? 'Create Repository' : 'Create repository'
            }
            okButtonDisabled={disabled}
            okButtonAriaDescribedBy="create-repo-path-msg"
          />
        </DialogFooter>
      </Dialog>
    )
  }

  private onWindowFocus = () => {
    // Verify whether or not a README.md file exists at the chosen directory
    // in case one has been added or removed and the warning can be displayed.
    if (this.state.fullPath !== null) {
      this.updateReadMeExists(this.state.fullPath)
    }
  }
}
