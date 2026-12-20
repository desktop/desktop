import * as React from 'react'
import { getStatus } from '../../lib/git/status'
import { getRemotes } from '../../lib/git/remote'
import { Repository } from '../../models/repository'
import {
  ToolbarDropdown,
  ToolbarDropdownStyle,
  DropdownState,
} from '../toolbar/dropdown'
import { Octicon } from '../octicons'
import { download, sync } from '../octicons/octicons.generated'
import { TabDispatcher, SyncAction, syncTabs } from './tab-sync'

export const TabActionsContext = React.createContext<TabDispatcher | null>(null)

interface IProps {
  readonly repositories: ReadonlyArray<Repository>
  readonly switching: boolean
}

const foldoutStyle: React.CSSProperties = {
  position: 'absolute',
  right: 0,
  top: 0,
  width: 300,
  maxHeight: '100%',
  overflowY: 'auto',
}

export function TabActions({ repositories, switching }: IProps) {
  const dispatcher = React.useContext(TabActionsContext)
  const [dropdown, setDropdown] = React.useState<DropdownState>('closed')
  const [progress, setProgress] = React.useState('')
  const [results, setResults] = React.useState<
    ReadonlyArray<{ readonly path: string; readonly message: string }>
  >([])
  const running = React.useRef(false)
  const disabled = switching || !!progress || repositories.length === 0
  const run = React.useCallback(
    async (action: SyncAction) => {
      if (!dispatcher || disabled || running.current) {
        return
      }
      running.current = true
      setDropdown('closed')
      setResults([])
      try {
        const reports = await syncTabs(
          repositories,
          action,
          dispatcher,
          getStatus,
          async repo => (await getRemotes(repo)).length > 0,
          index => {
            setProgress(
              (action === 'fetch' ? 'Fetching ' : 'Pulling ') +
                index +
                '/' +
                repositories.length
            )
          }
        )
        setResults(reports)
      } finally {
        running.current = false
        setProgress('')
      }
    },
    [dispatcher, disabled, repositories]
  )
  const fetchAll = React.useCallback(() => void run('fetch'), [run])
  const pullAll = React.useCallback(() => void run('pull'), [run])
  const menu = React.useCallback(
    () => (
      <div className="repository-tabs__actions">
        <button
          type="button"
          className="repository-tabs__menu-item"
          onClick={fetchAll}
          disabled={disabled}
        >
          <Octicon symbol={sync} />
          <span>Fetch all open tabs</span>
        </button>
        <button
          type="button"
          className="repository-tabs__menu-item"
          onClick={pullAll}
          disabled={disabled}
        >
          <Octicon symbol={download} />
          <span>
            Pull all open tabs
            <small>
              Skips local changes, diverged branches and branches without an
              upstream.
            </small>
          </span>
        </button>
        {results.length > 0 && (
          <div className="repository-tabs__results">
            <strong>Last run</strong>
            {results.map(r => (
              <p key={r.path}>
                {r.path}
                <small>{r.message}</small>
              </p>
            ))}
          </div>
        )}
      </div>
    ),
    [fetchAll, pullAll, disabled, results]
  )
  if (!dispatcher) {
    return null
  }
  return (
    <div className="repository-tabs__tools">
      <ToolbarDropdown
        className="repository-tabs__sync"
        title={progress || 'Fetch all'}
        icon={sync}
        tooltip="Fetch all open repositories"
        ariaLabel="Fetch, pull and last results for open tabs"
        dropdownStyle={ToolbarDropdownStyle.MultiOption}
        dropdownState={dropdown}
        onDropdownStateChanged={setDropdown}
        dropdownContentRenderer={menu}
        foldoutStyle={foldoutStyle}
        disabled={disabled}
        onClick={fetchAll}
      />
    </div>
  )
}
