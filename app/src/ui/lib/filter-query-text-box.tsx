import * as React from 'react'
import classNames from 'classnames'
import { ITextBoxProps, TextBox } from './text-box'
import { createUniqueId, releaseUniqueId } from './id-pool'
import { getRegexFilterStatus, parseFilterQuery } from './filter-query'

interface IFilterQueryStatusProps {
  readonly id: string
  readonly filterText: string
}

/**
 * A compact description of the regex filter mode which is only rendered when
 * the filter text starts with a slash, keeping ordinary filters uncluttered.
 */
export function FilterQueryStatus(props: IFilterQueryStatusProps) {
  const status = getRegexFilterStatus(props.filterText)
  if (status === null) {
    return null
  }

  const invalid = parseFilterQuery(props.filterText).kind === 'invalid'
  return (
    <div
      id={props.id}
      className={classNames('filter-query-status', { error: invalid })}
    >
      {status}
    </div>
  )
}

interface IFilterQueryTextBoxProps extends ITextBoxProps {
  readonly onTextBoxRef: (textBox: TextBox | null) => void
}

interface IFilterQueryTextBoxState {
  readonly statusId: string
}

/** A filter list text box with regex mode feedback. */
export class FilterQueryTextBox extends React.Component<
  IFilterQueryTextBoxProps,
  IFilterQueryTextBoxState
> {
  public constructor(props: IFilterQueryTextBoxProps) {
    super(props)
    this.state = { statusId: createUniqueId('filter-query-status') }
  }

  public componentWillUnmount() {
    releaseUniqueId(this.state.statusId)
  }

  public render() {
    const { onTextBoxRef, ...textBoxProps } = this.props
    const filterText = this.props.value ?? ''
    const query = parseFilterQuery(filterText)

    // The wrapper is always rendered so entering regex mode doesn't remount
    // the input and steal focus.
    return (
      <div className="filter-query-input">
        <TextBox
          {...textBoxProps}
          ref={onTextBoxRef}
          ariaDescribedBy={
            query.kind === 'fuzzy'
              ? this.props.ariaDescribedBy
              : this.state.statusId
          }
          ariaInvalid={query.kind === 'invalid'}
        />
        <FilterQueryStatus id={this.state.statusId} filterText={filterText} />
      </div>
    )
  }
}
