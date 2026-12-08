import * as React from 'react'
import { TextBox } from '../lib/text-box'
import { parseChangesFilter } from './filter-changes-logic'

interface IChangesListFilterTextBoxProps {
  readonly value: string
  readonly onValueChanged: (value: string) => void
  readonly onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void
  readonly onTextBoxRef: (textBox: TextBox | null) => void
}

/** File filter input with inline regex syntax and validation feedback. */
export function ChangesListFilterTextBox(
  props: IChangesListFilterTextBoxProps
) {
  const filter = parseChangesFilter(props.value)
  const invalid = filter.kind === 'invalid'
  const message =
    filter.kind === 'invalid'
      ? filter.message
      : filter.kind === 'regex'
      ? filter.regex.ignoreCase
        ? 'Regex (case insensitive). Matching file paths.'
        : 'Regex (case sensitive). Add /i to ignore case.'
      : 'Start with / for regex, e.g. /\\.meta$ or /\\.meta$/i.'

  return (
    <div className="changes-filter-input">
      <TextBox
        ref={props.onTextBoxRef}
        displayClearButton={true}
        placeholder="Filter"
        ariaLabel="Filter changed files"
        className="filter-list-filter-field"
        onValueChanged={props.onValueChanged}
        onKeyDown={props.onKeyDown}
        value={props.value}
        ariaInvalid={invalid}
        ariaDescribedBy="changes-list-filter-help"
      />
      <div
        id="changes-list-filter-help"
        className={invalid ? 'filter-help error' : 'filter-help'}
        role="status"
      >
        {message}
      </div>
    </div>
  )
}
