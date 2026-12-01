import * as React from 'react'
import { PopoverDropdown } from './lib/popover-dropdown'
import {
  Account,
  accountEquals,
  isDotComAccount,
  isEnterpriseAccount,
} from '../models/account'
import { SectionFilterList } from './lib/section-filter-list'
import {
  IFilterListGroup,
  IFilterListItem,
  SelectionSource,
} from './lib/filter-list'
import { IMatches } from '../lib/fuzzy-find'
import { Avatar } from './lib/avatar'
import { lookupPreferredEmail } from '../lib/email'
import { IAvatarUser } from '../models/avatar'
import memoizeOne from 'memoize-one'
import { groupAccountsByHost } from '../lib/group-accounts-by-host'

interface IAccountPickerProps {
  readonly accounts: ReadonlyArray<Account>

  /**
   * The selected account, or null when the user still has to choose one, in
   * which case the picker shows a placeholder. When `onNoAccountSelected` is
   * provided, null means that "No account" is selected instead.
   */
  readonly selectedAccount: Account | null
  readonly onSelectedAccountChanged: (account: Account) => void

  /**
   * Called when the user selects "No account". The option is only offered
   * when this is provided.
   */
  readonly onNoAccountSelected?: () => void

  /**
   * Whether to list accounts under a heading per host, GitHub.com first and
   * then each GitHub Enterprise host alphabetically.
   */
  readonly groupByHost?: boolean

  /**
   * The class name to apply to the open button. This is useful for
   * applying the dialog-preferred-focus class to the button when it
   * should receive focus ahead of a dialog's default focus target
   */
  readonly openButtonClassName?: string
}

interface IAccountPickerState {
  readonly filterText: string
  readonly selectedItemId: string | undefined
}

interface IAccountListItem extends IFilterListItem {
  readonly id: string
  readonly text: ReadonlyArray<string>
  /** The account, or null for the "No account" option. */
  readonly account: Account | null
}

const getItemId = (account: Account) => `${account.login}@${account.endpoint}`

const NoAccountLabel = 'No account'

const noAccountItem: IAccountListItem = {
  text: [NoAccountLabel],
  id: 'no-account',
  account: null,
}

const noAccountGroup: IFilterListGroup<IAccountListItem> = {
  identifier: 'no-account',
  showHeader: false,
  items: [noAccountItem],
}

const toListItem = (account: Account): IAccountListItem => ({
  text: [account.login, account.endpoint],
  id: getItemId(account),
  account,
})

/**
 * Group accounts like the Accounts preferences: GitHub.com first, then a
 * group per GitHub Enterprise host.
 */
function getHostGroups(
  accounts: ReadonlyArray<Account>
): ReadonlyArray<IFilterListGroup<IAccountListItem>> {
  const dotComAccounts = accounts.filter(isDotComAccount)
  const enterpriseGroups = groupAccountsByHost(
    accounts.filter(isEnterpriseAccount)
  )
  return [
    ...(dotComAccounts.length > 0
      ? [{ identifier: 'GitHub.com', items: dotComAccounts.map(toListItem) }]
      : []),
    ...enterpriseGroups.map(([identifier, accounts]) => ({
      identifier,
      items: accounts.map(toListItem),
    })),
  ]
}

/**
 * A select-like element for filter and selecting an account.
 */
export class AccountPicker extends React.Component<
  IAccountPickerProps,
  IAccountPickerState
> {
  private getFilterListGroups = memoizeOne(
    (
      accounts: ReadonlyArray<Account>,
      groupByHost: boolean,
      allowNoAccount: boolean
    ): ReadonlyArray<IFilterListGroup<IAccountListItem>> => [
      ...(allowNoAccount ? [noAccountGroup] : []),
      ...(groupByHost
        ? getHostGroups(accounts)
        : [{ identifier: 'accounts', items: accounts.map(toListItem) }]),
    ]
  )

  private getSelectedItem = memoizeOne(
    (
      accounts: ReadonlyArray<Account>,
      groupByHost: boolean,
      allowNoAccount: boolean,
      selectedItemId: string | undefined,
      selectedAccount: Account | null
    ) =>
      this.getFilterListGroups(accounts, groupByHost, allowNoAccount)
        .flatMap(x => x.items)
        .find(x =>
          // Prioritize selectedItemId (i.e. our own internal state) which
          // gets reset when the selectedAccount props changes.
          selectedItemId
            ? x.id === selectedItemId
            : selectedAccount === null
            ? x.account === null
            : x.account !== null && accountEquals(x.account, selectedAccount)
        ) ?? null
  )

  private popoverRef = React.createRef<PopoverDropdown>()

  public constructor(props: IAccountPickerProps) {
    super(props)

    this.state = {
      filterText: '',
      selectedItemId: undefined,
    }
  }

  public componentDidUpdate(prevProps: IAccountPickerProps) {
    if (prevProps.selectedAccount !== this.props.selectedAccount) {
      this.setState({ selectedItemId: undefined })
    }
  }

  private onFilterTextChanged = (text: string) => {
    this.setState({ filterText: text })
  }

  private getAvatarUser = (account: Account): IAvatarUser => {
    return {
      name: account.name,
      email: lookupPreferredEmail(account),
      avatarURL: account.avatarURL,
      endpoint: account.endpoint,
    }
  }

  private renderAccount = (item: IAccountListItem, matches: IMatches) => {
    const account = item.account

    if (account === null) {
      return (
        <div className="account-list-item no-account">
          <div className="info">
            <div className="title">{NoAccountLabel}</div>
          </div>
        </div>
      )
    }

    return (
      <div className="account-list-item">
        <Avatar
          accounts={this.props.accounts}
          user={this.getAvatarUser(account)}
        />
        <div className="info">
          <div className="title">@{account.login}</div>
          <div className="subtitle">{account.friendlyEndpoint}</div>
        </div>
      </div>
    )
  }

  private onItemClick = (item: IAccountListItem, source: SelectionSource) => {
    const account = item.account
    this.popoverRef.current?.closePopover()

    this.setState({ selectedItemId: item.id })
    if (account === null) {
      this.props.onNoAccountSelected?.()
    } else {
      this.props.onSelectedAccountChanged(account)
    }
  }

  private onSelectionChanged = (selectedItem: IAccountListItem | null) =>
    this.setState({ selectedItemId: selectedItem?.id })

  private getItemAriaLabel = (item: IAccountListItem) =>
    item.account === null
      ? NoAccountLabel
      : `@${item.account.login} ${item.account.friendlyEndpoint}`

  private renderGroupHeader = (identifier: string) => (
    <div className="filter-list-group-header">{identifier}</div>
  )

  private getRowHeight = (info: { readonly item: IAccountListItem | null }) =>
    info.item === null ? 29 : 47

  private renderButtonContent() {
    const account = this.props.selectedAccount
    if (account === null && this.props.onNoAccountSelected !== undefined) {
      return <div className="account no-account">{NoAccountLabel}</div>
    }

    if (account === null) {
      return (
        <div className="account placeholder">
          {__DARWIN__ ? 'Choose an Account…' : 'Choose an account…'}
        </div>
      )
    }

    return (
      <div className="account">
        <span className="login">@{account.login}</span> -{' '}
        <span className="endpoint">{account.friendlyEndpoint}</span>
      </div>
    )
  }

  public render() {
    const groupByHost = this.props.groupByHost === true
    const allowNoAccount = this.props.onNoAccountSelected !== undefined

    return (
      <PopoverDropdown
        className="account-picker"
        contentTitle="Choose an account"
        buttonContent={this.renderButtonContent()}
        label="Account"
        ref={this.popoverRef}
        openButtonClassName={this.props.openButtonClassName}
      >
        <SectionFilterList<IAccountListItem>
          className="account-list"
          rowHeight={groupByHost ? this.getRowHeight : 47}
          groups={this.getFilterListGroups(
            this.props.accounts,
            groupByHost,
            allowNoAccount
          )}
          renderGroupHeader={groupByHost ? this.renderGroupHeader : undefined}
          selectedItem={this.getSelectedItem(
            this.props.accounts,
            groupByHost,
            allowNoAccount,
            this.state.selectedItemId,
            this.props.selectedAccount
          )}
          renderItem={this.renderAccount}
          filterText={this.state.filterText}
          onFilterTextChanged={this.onFilterTextChanged}
          invalidationProps={this.props.accounts}
          onItemClick={this.onItemClick}
          onSelectionChanged={this.onSelectionChanged}
          getItemAriaLabel={this.getItemAriaLabel}
        />
      </PopoverDropdown>
    )
  }
}
