import * as React from 'react'

import { commitGrammar, RepositoryListItem } from './repository-list-item'
import {
  groupRepositories,
  IRepositoryListItem,
  Repositoryish,
  RepositoryListGroup,
  getGroupKey,
} from './group-repositories'
import { IFilterListGroup } from '../lib/filter-list'
import { IMatches, match } from '../../lib/fuzzy-find'
import { ILocalRepositoryState, Repository } from '../../models/repository'
import { Account } from '../../models/account'
import { Dispatcher } from '../dispatcher'
import { Button } from '../lib/button'
import { Octicon } from '../octicons'
import * as octicons from '../octicons/octicons.generated'
import { showContextualMenu } from '../../lib/menu-item'
import { IMenuItem } from '../../lib/menu-item'
import { PopupType } from '../../models/popup'
import { encodePathAsUrl } from '../../lib/path'
import { TooltippedContent } from '../lib/tooltipped-content'
import memoizeOne from 'memoize-one'
import { KeyboardShortcut } from '../keyboard-shortcut/keyboard-shortcut'
import { generateRepositoryListContextMenu } from '../repositories-list/repository-list-item-context-menu'
import { SectionFilterList, getText } from '../lib/section-filter-list'
import { assertNever } from '../../lib/fatal-error'
import { IAheadBehind } from '../../models/branch'

const BlankSlateImage = encodePathAsUrl(__dirname, 'static/empty-no-repo.svg')

interface IRepositoriesListProps {
  readonly selectedRepository: Repositoryish | null
  readonly repositories: ReadonlyArray<Repositoryish>
  readonly recentRepositories: ReadonlyArray<number>

  /** A cache of the latest repository state values, keyed by the repository id */
  readonly localRepositoryStateLookup: ReadonlyMap<
    number,
    ILocalRepositoryState
  >

  /** Called when a repository has been selected. */
  readonly onSelectionChanged: (repository: Repositoryish) => void

  /** Whether the user has enabled the setting to confirm removing a repository from the app */
  readonly askForConfirmationOnRemoveRepository: boolean

  /** Called when the repository should be removed. */
  readonly onRemoveRepository: (repository: Repositoryish) => void

  /** Called when the repository should be shown in Finder/Explorer/File Manager. */
  readonly onShowRepository: (repository: Repositoryish) => void

  /** Called when the repository should be opened on GitHub in the default web browser. */
  readonly onViewOnGitHub: (repository: Repositoryish) => void

  /** Called when the repository should be shown in the shell. */
  readonly onOpenInShell: (repository: Repositoryish) => void

  /** Called when the repository should be opened in an external editor */
  readonly onOpenInExternalEditor: (repository: Repositoryish) => void

  /** The current external editor selected by the user */
  readonly externalEditorLabel?: string

  /** Whether finished bulk operation results are available to reopen */
  readonly hasLastBulkResults?: boolean

  /** The label for the user's preferred shell. */
  readonly shellLabel?: string

  /** The callback to fire when the filter text has changed */
  readonly onFilterTextChanged: (text: string) => void

  /** The text entered by the user to filter their repository list */
  readonly filterText: string

  /** The signed-in accounts, used to offer repository account choices. */
  readonly accounts: ReadonlyArray<Account>

  /** Called when the repository should be assigned to another account. */
  readonly onChangeRepositoryAccount: (
    repository: Repository,
    login: string
  ) => void

  /** Called when the repository's settings should be shown. */
  readonly onShowRepositorySettings: (repository: Repository) => void

  readonly dispatcher: Dispatcher
}

interface IRepositoriesListState {
  readonly newRepositoryMenuExpanded: boolean
  readonly selectedItem: IRepositoryListItem | null
  readonly isMultiSelectMode: boolean
  readonly selectedRepositoryIds: ReadonlySet<number>
}

const RowHeight = 29

/**
 * Iterate over all groups until a list item is found that matches
 * the id of the provided repository.
 */
function findMatchingListItem(
  groups: ReadonlyArray<
    IFilterListGroup<IRepositoryListItem, RepositoryListGroup>
  >,
  selectedRepository: Repositoryish | null
) {
  if (selectedRepository !== null) {
    for (const group of groups) {
      for (const item of group.items) {
        if (item.repository.id === selectedRepository.id) {
          return item
        }
      }
    }
  }

  return null
}

/** The list of user-added repositories. */
export class RepositoriesList extends React.Component<
  IRepositoriesListProps,
  IRepositoriesListState
> {
  /**
   * A memoized function for grouping repositories for display
   * in the FilterList. The groups will not be recomputed while the repositories,
   * local state, recent repositories, and accounts have the same references.
   */
  private getRepositoryGroups = memoizeOne(
    (
      repositories: ReadonlyArray<Repositoryish> | null,
      localRepositoryStateLookup: ReadonlyMap<number, ILocalRepositoryState>,
      recentRepositories: ReadonlyArray<number>,
      accounts: ReadonlyArray<Account>
    ) =>
      repositories === null
        ? []
        : groupRepositories(
            repositories,
            localRepositoryStateLookup,
            recentRepositories,
            accounts
          )
  )

  /**
   * A memoized function for finding the selected list item based
   * on an IAPIRepository instance. The selected item will not be
   * recomputed as long as the provided list of repositories and
   * the selected data object is equal to the last time the method
   * was called (reference equality).
   *
   * See findMatchingListItem for more details.
   */
  private getSelectedListItem = memoizeOne(findMatchingListItem)

  public constructor(props: IRepositoriesListProps) {
    super(props)

    this.state = {
      newRepositoryMenuExpanded: false,
      selectedItem: null,
      isMultiSelectMode: false,
      selectedRepositoryIds: new Set(),
    }
  }

  private renderItem = (item: IRepositoryListItem, matches: IMatches) => {
    const repository = item.repository
    const isSelected =
      repository instanceof Repository &&
      this.state.selectedRepositoryIds.has(repository.id)

    return (
      <RepositoryListItem
        key={repository.id}
        repository={repository}
        needsDisambiguation={item.needsDisambiguation}
        matches={matches}
        aheadBehind={item.aheadBehind}
        changedFilesCount={item.changedFilesCount}
        isMultiSelectMode={this.state.isMultiSelectMode}
        isSelected={isSelected}
        onToggleSelection={this.toggleRepositorySelection}
      />
    )
  }

  private getAheadBehindTooltip = (aheadBehind: IAheadBehind | null) => {
    if (aheadBehind === null) {
      return null
    }

    const { ahead, behind } = aheadBehind

    if (behind === 0 && ahead === 0) {
      return null
    }

    return (
      'The currently checked out branch is' +
      (behind ? ` ${commitGrammar(behind)} behind ` : '') +
      (behind && ahead ? 'and' : '') +
      (ahead ? ` ${commitGrammar(ahead)} ahead of ` : '') +
      'its tracked branch.'
    )
  }

  private renderRowFocusTooltip = (
    item: IRepositoryListItem
  ): JSX.Element | string | null => {
    const { repository, aheadBehind, changedFilesCount } = item
    const gitHubRepo =
      repository instanceof Repository ? repository.gitHubRepository : null
    const alias = repository instanceof Repository ? repository.alias : null
    const realName = gitHubRepo ? gitHubRepo.fullName : repository.name
    const aheadBehindTooltip = this.getAheadBehindTooltip(aheadBehind)
    const hasChanges = changedFilesCount > 0
    const uncommittedChangesTooltip = hasChanges
      ? `There are uncommitted changes in this repository.`
      : null

    const ahead = aheadBehind?.ahead ?? 0
    const behind = aheadBehind?.behind ?? 0

    return (
      <div className="repository-list-item-tooltip list-item-tooltip">
        <div>
          <div className="label">Full Name: </div>
          {realName}
          {alias && <> ({alias})</>}
        </div>
        <div>
          <div className="label">Path: </div>
          {repository.path}
        </div>
        {aheadBehindTooltip && (
          <div>
            <div className="label">
              <div className="ahead-behind">
                {ahead > 0 && <Octicon symbol={octicons.arrowUp} />}
                {behind > 0 && <Octicon symbol={octicons.arrowDown} />}
              </div>
            </div>
            {aheadBehindTooltip}
          </div>
        )}
        {uncommittedChangesTooltip && (
          <div>
            <div className="label">
              <span className="change-indicator-wrapper">
                <Octicon symbol={octicons.dotFill} />
              </span>
            </div>
            {uncommittedChangesTooltip}
          </div>
        )}
      </div>
    )
  }

  private getGroupLabel(group: RepositoryListGroup) {
    const { kind } = group
    const qualifier =
      kind === 'recent' || group.accountLogin === undefined
        ? ''
        : ` \u2014 ${
            group.accountLogin === null
              ? 'Unassociated'
              : `@${group.accountLogin}`
          }`
    if (kind === 'enterprise') {
      return group.host + qualifier
    } else if (kind === 'other') {
      return 'Other' + qualifier
    } else if (kind === 'dotcom') {
      return group.owner.login + qualifier
    } else if (kind === 'recent') {
      return 'Recent'
    } else {
      assertNever(kind, `Unknown repository group kind ${kind}`)
    }
  }

  private renderGroupHeader = (group: RepositoryListGroup) => {
    const label = this.getGroupLabel(group)

    return (
      <TooltippedContent
        key={getGroupKey(group)}
        className="filter-list-group-header"
        tooltip={label}
        onlyWhenOverflowed={true}
        tagName="div"
      >
        {label}
      </TooltippedContent>
    )
  }

  private onItemClick = (item: IRepositoryListItem) => {
    if (this.state.isMultiSelectMode) {
      if (item.repository instanceof Repository) {
        this.toggleRepositorySelection(item.repository)
      }
      return
    }

    const hasIndicator =
      item.changedFilesCount > 0 ||
      (item.aheadBehind !== null
        ? item.aheadBehind.ahead > 0 || item.aheadBehind.behind > 0
        : false)
    this.props.dispatcher.recordRepoClicked(hasIndicator)
    this.props.onSelectionChanged(item.repository)
  }

  private onItemContextMenu = (
    item: IRepositoryListItem,
    event: React.MouseEvent<HTMLDivElement>
  ) => {
    event.preventDefault()

    const items = generateRepositoryListContextMenu({
      onRemoveRepository: this.props.onRemoveRepository,
      onShowRepository: this.props.onShowRepository,
      onOpenInShell: this.props.onOpenInShell,
      onOpenInExternalEditor: this.props.onOpenInExternalEditor,
      askForConfirmationOnRemoveRepository:
        this.props.askForConfirmationOnRemoveRepository,
      accounts: this.props.accounts,
      onChangeRepositoryAccount: this.props.onChangeRepositoryAccount,
      onShowRepositorySettings: this.props.onShowRepositorySettings,
      externalEditorLabel: this.props.externalEditorLabel,
      onChangeRepositoryAlias: this.onChangeRepositoryAlias,
      onRemoveRepositoryAlias: this.onRemoveRepositoryAlias,
      onViewOnGitHub: this.props.onViewOnGitHub,
      onCreateWorktree: this.onCreateWorktree,
      onShowWorktrees: this.onShowWorktrees,
      repository: item.repository,
      shellLabel: this.props.shellLabel,
    })

    showContextualMenu(items)
  }

  private getItemAriaLabel = (item: IRepositoryListItem) => item.repository.name
  private getGroupAriaLabelGetter =
    (
      groups: ReadonlyArray<
        IFilterListGroup<IRepositoryListItem, RepositoryListGroup>
      >
    ) =>
    (group: number) =>
      this.getGroupLabel(groups[group].identifier)

  public render() {
    const groups = this.getRepositoryGroups(
      this.props.repositories,
      this.props.localRepositoryStateLookup,
      this.props.recentRepositories,
      this.props.accounts
    )

    // So there's two types of selection at play here. There's the repository
    // selection for the whole app and then there's the keyboard selection in
    // the list itself. If the user has selected a repository using keyboard
    // navigation we want to honor that selection. If the user hasn't selected a
    // repository yet we'll select the repository currently selected in the app.
    const selectedItem =
      this.state.selectedItem ??
      this.getSelectedListItem(groups, this.props.selectedRepository)

    return (
      <div className="repository-list">
        <SectionFilterList<IRepositoryListItem, RepositoryListGroup>
          rowHeight={RowHeight}
          selectedItem={selectedItem}
          filterText={this.props.filterText}
          onFilterTextChanged={this.props.onFilterTextChanged}
          renderItem={this.renderItem}
          renderRowFocusTooltip={this.renderRowFocusTooltip}
          renderGroupHeader={this.renderGroupHeader}
          onItemClick={this.onItemClick}
          renderPreList={
            this.state.isMultiSelectMode ? this.renderMultiSelectBar : undefined
          }
          renderPostFilter={this.renderPostFilter}
          renderNoItems={this.renderNoItems}
          groups={groups}
          invalidationProps={{
            repositories: this.props.repositories,
            filterText: this.props.filterText,
            accounts: this.props.accounts,
            isMultiSelectMode: this.state.isMultiSelectMode,
            selectedRepositoryIds: this.state.selectedRepositoryIds,
          }}
          onItemContextMenu={this.onItemContextMenu}
          getGroupAriaLabel={this.getGroupAriaLabelGetter(groups)}
          getItemAriaLabel={
            this.state.isMultiSelectMode ? undefined : this.getItemAriaLabel
          }
          onSelectionChanged={this.onSelectionChanged}
        />
      </div>
    )
  }

  public componentDidUpdate(prevProps: IRepositoriesListProps) {
    if (prevProps.repositories !== this.props.repositories) {
      const validIds = new Set(
        this.props.repositories
          .filter((r): r is Repository => r instanceof Repository)
          .map(r => r.id)
      )
      const hasStaleId = Array.from(this.state.selectedRepositoryIds).some(
        id => !validIds.has(id)
      )
      if (hasStaleId) {
        this.setState(prevState => {
          const next = new Set<number>()
          for (const id of prevState.selectedRepositoryIds) {
            if (validIds.has(id)) {
              next.add(id)
            }
          }
          return { selectedRepositoryIds: next }
        })
      }
    }
  }

  private onSelectionChanged = (selectedItem: IRepositoryListItem | null) => {
    this.setState({ selectedItem })
  }

  private toggleRepositorySelection = (repository: Repository) => {
    this.setState(prevState => {
      const next = new Set(prevState.selectedRepositoryIds)
      if (next.has(repository.id)) {
        next.delete(repository.id)
      } else {
        next.add(repository.id)
      }
      return { selectedRepositoryIds: next }
    })
  }

  private onToggleMultiSelectMode = () => {
    this.setState(prevState => ({
      isMultiSelectMode: !prevState.isMultiSelectMode,
      selectedRepositoryIds: prevState.isMultiSelectMode
        ? new Set()
        : prevState.selectedRepositoryIds,
    }))
  }

  private getFilteredSelectableRepositories(): ReadonlyArray<Repository> {
    const groups = this.getRepositoryGroups(
      this.props.repositories,
      this.props.localRepositoryStateLookup,
      this.props.recentRepositories,
      this.props.accounts
    )
    const filter = this.props.filterText.toLowerCase()
    const seenIds = new Set<number>()
    const result: Repository[] = []

    for (const group of groups) {
      const items = filter
        ? match(filter, group.items, getText).map(m => m.item)
        : group.items
      for (const item of items) {
        if (
          item.repository instanceof Repository &&
          !seenIds.has(item.repository.id)
        ) {
          seenIds.add(item.repository.id)
          result.push(item.repository)
        }
      }
    }

    return result
  }

  private getSelectedRepositories(): ReadonlyArray<Repository> {
    const seenIds = new Set<number>()
    const selected: Repository[] = []
    for (const repo of this.props.repositories) {
      if (
        repo instanceof Repository &&
        this.state.selectedRepositoryIds.has(repo.id) &&
        !seenIds.has(repo.id)
      ) {
        seenIds.add(repo.id)
        selected.push(repo)
      }
    }
    return selected
  }

  private onSelectAll = () => {
    const filteredRepos = this.getFilteredSelectableRepositories()
    this.setState(prevState => {
      const next = new Set(prevState.selectedRepositoryIds)
      for (const repo of filteredRepos) {
        next.add(repo.id)
      }
      return { selectedRepositoryIds: next }
    })
  }

  private onDeselectAll = () => {
    this.setState({ selectedRepositoryIds: new Set() })
  }

  private onFetchSelected = () => {
    const selected = this.getSelectedRepositories()
    if (selected.length === 0) {
      return
    }
    this.props.dispatcher.startBulkFetch(selected).catch(error => {
      log.error('Unexpected error during bulk fetch', error)
    })
  }

  private onPullSelected = () => {
    const selected = this.getSelectedRepositories()
    if (selected.length === 0) {
      return
    }
    this.props.dispatcher.startBulkPull(selected).catch(error => {
      log.error('Unexpected error during bulk pull', error)
    })
  }

  private onViewLastBulkResults = () => {
    this.props.dispatcher.openBulkOperationDialog()
  }

  private renderMultiSelectBar = () => {
    const selectedRepositories = this.getSelectedRepositories()
    const selectedCount = selectedRepositories.length
    const filteredRepositories = this.getFilteredSelectableRepositories()
    const filteredCount = filteredRepositories.length
    const filteredIds = new Set(filteredRepositories.map(r => r.id))
    const hiddenSelectedCount = selectedRepositories.filter(
      r => !filteredIds.has(r.id)
    ).length
    const selectedLabel =
      hiddenSelectedCount > 0
        ? `${selectedCount} selected (${hiddenSelectedCount} hidden by filter)`
        : `${selectedCount} selected`

    return (
      <div className="repository-list-multi-select-bar">
        <div className="multi-select-row">
          <span className="multi-select-count">{selectedLabel}</span>
          <div className="multi-select-controls">
            <Button
              size="small"
              onClick={this.onSelectAll}
              disabled={filteredCount === 0}
            >
              Select All
            </Button>
            <Button
              size="small"
              onClick={this.onDeselectAll}
              disabled={selectedCount === 0}
            >
              Deselect All
            </Button>
          </div>
        </div>
        <div className="multi-select-actions">
          <Button
            size="small"
            type="submit"
            onClick={this.onFetchSelected}
            disabled={selectedCount === 0}
          >
            Fetch Selected
          </Button>
          <Button
            size="small"
            onClick={this.onPullSelected}
            disabled={selectedCount === 0}
          >
            Pull Selected
          </Button>
          {this.props.hasLastBulkResults && (
            <Button size="small" onClick={this.onViewLastBulkResults}>
              View last results
            </Button>
          )}
        </div>
      </div>
    )
  }

  private renderPostFilter = () => {
    return (
      <div className="repository-list-filter-actions">
        <Button
          className="multi-select-toggle-button"
          onClick={this.onToggleMultiSelectMode}
          ariaPressed={this.state.isMultiSelectMode}
          ariaLabel={
            this.state.isMultiSelectMode
              ? 'Exit multi-select mode'
              : 'Select multiple repositories'
          }
          tooltip={
            this.state.isMultiSelectMode
              ? 'Exit multi-select mode'
              : 'Select multiple repositories'
          }
        >
          <Octicon symbol={octicons.checklist} />
        </Button>
        <Button
          className="new-repository-button"
          onClick={this.onNewRepositoryButtonClick}
          ariaExpanded={this.state.newRepositoryMenuExpanded}
          onKeyDown={this.onNewRepositoryButtonKeyDown}
        >
          Add
          <Octicon symbol={octicons.triangleDown} />
        </Button>
      </div>
    )
  }

  private onNewRepositoryButtonKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>
  ) => {
    if (event.key === 'ArrowDown') {
      this.onNewRepositoryButtonClick()
    }
  }

  private renderNoItems = () => {
    return (
      <div className="no-items no-results-found">
        <img src={BlankSlateImage} className="blankslate-image" alt="" />
        <div className="title">Sorry, I can't find that repository</div>

        <div className="protip">
          ProTip! Press{' '}
          <div className="kbd-shortcut">
            <KeyboardShortcut darwinKeys={['⌘', 'O']} keys={['Ctrl', 'O']} />
          </div>{' '}
          to quickly add a local repository, and{' '}
          <div className="kbd-shortcut">
            <KeyboardShortcut
              darwinKeys={['⇧', '⌘', 'O']}
              keys={['Ctrl', 'Shift', 'O']}
            />
          </div>{' '}
          to clone from anywhere within the app
        </div>
      </div>
    )
  }

  private onNewRepositoryButtonClick = () => {
    const items: IMenuItem[] = [
      {
        label: __DARWIN__ ? 'Clone Repository…' : 'Clone repository…',
        action: this.onCloneRepository,
      },
      {
        label: __DARWIN__ ? 'Create New Repository…' : 'Create new repository…',
        action: this.onCreateNewRepository,
      },
      {
        label: __DARWIN__
          ? 'Add Existing Repository…'
          : 'Add existing repository…',
        action: this.onAddExistingRepository,
      },
    ]

    this.setState({ newRepositoryMenuExpanded: true })
    showContextualMenu(items).then(() => {
      this.setState({ newRepositoryMenuExpanded: false })
    })
  }

  private onCloneRepository = () => {
    this.props.dispatcher.showPopup({
      type: PopupType.CloneRepository,
      initialURL: null,
    })
  }

  private onAddExistingRepository = () => {
    this.props.dispatcher.showPopup({ type: PopupType.AddRepository })
  }

  private onCreateNewRepository = () => {
    this.props.dispatcher.showPopup({ type: PopupType.CreateRepository })
  }

  private onChangeRepositoryAlias = (repository: Repository) => {
    this.props.dispatcher.showPopup({
      type: PopupType.ChangeRepositoryAlias,
      repository,
    })
  }

  private onRemoveRepositoryAlias = (repository: Repository) => {
    this.props.dispatcher.changeRepositoryAlias(repository, null)
  }

  private onCreateWorktree = (repository: Repository) => {
    this.props.dispatcher.showPopup({
      type: PopupType.AddWorktree,
      repository,
    })
  }

  private onShowWorktrees = (repository: Repository) => {
    this.props.dispatcher.selectRepository(repository)
    this.props.dispatcher.showWorktreesFoldout()
  }
}
