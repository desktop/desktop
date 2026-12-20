import * as React from 'react'
import { Octicon } from './octicons'
import { repositoryIcon } from './repository-tabs/tab-icons'
import { plus } from './octicons/octicons.generated'
import { TabActions } from './repository-tabs/tab-actions'
import { Repository } from '../models/repository'
import { createObservableRef } from './lib/observable-ref'
import { Tooltip, TooltipDirection } from './lib/tooltip'
import { ToolbarDropdown, DropdownState } from './toolbar/dropdown'

interface IRepositoryTabsProps {
  readonly repositories: ReadonlyArray<Repository>
  readonly selectedPath: string | null
  readonly onSelect: (repository: Repository) => void | Promise<unknown>
}

interface IRepositoryTabProps {
  readonly repository: Repository
  readonly active: boolean
  readonly disabled: boolean
  readonly canClose: boolean
  readonly onSelect: (repository: Repository) => void
  readonly onClose: (path: string) => void
}

const storageKey = 'local-repository-tabs-v1'

function loadPaths(): ReadonlyArray<string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
    return Array.isArray(value)
      ? Array.from(
          new Set(
            value.filter((item): item is string => typeof item === 'string')
          )
        )
      : []
  } catch {
    return []
  }
}

function RepositoryTab({
  repository,
  active,
  disabled,
  canClose,
  onSelect,
  onClose,
}: IRepositoryTabProps) {
  const [selectRef] = React.useState(() =>
    createObservableRef<HTMLButtonElement>()
  )
  const [closeRef] = React.useState(() =>
    createObservableRef<HTMLButtonElement>()
  )
  const tabRef = React.useRef<HTMLDivElement>(null)
  React.useLayoutEffect(() => {
    if (active) {
      tabRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  }, [active])
  const handleSelect = React.useCallback(
    () => onSelect(repository),
    [onSelect, repository]
  )

  const handleClose = React.useCallback(
    () => onClose(repository.path),
    [onClose, repository.path]
  )

  return (
    <div
      ref={tabRef}
      className={`repository-tabs__tab ${active ? 'active' : ''}`}
    >
      <button
        className="repository-tabs__select"
        type="button"
        ref={selectRef}
        aria-pressed={active}
        disabled={disabled}
        onClick={handleSelect}
      >
        <Octicon symbol={repositoryIcon(repository.id)} />
        <span>{repository.name}</span>
      </button>

      <button
        className="repository-tabs__close"
        type="button"
        ref={closeRef}
        aria-label={`Close ${repository.name} tab`}
        disabled={disabled || !canClose}
        onClick={handleClose}
      >
        ×
      </button>
      <Tooltip target={selectRef} direction={TooltipDirection.SOUTH}>
        {repository.path}
      </Tooltip>
      <Tooltip target={closeRef} direction={TooltipDirection.SOUTH}>
        Close tab
      </Tooltip>
    </div>
  )
}

export function RepositoryTabs({
  repositories,
  selectedPath,
  onSelect,
}: IRepositoryTabsProps) {
  const [dropdownState, setDropdownState] =
    React.useState<DropdownState>('closed')
  const [paths, setPaths] = React.useState(loadPaths)
  const [switching, setSwitching] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const switchingRef = React.useRef(false)
  const available = new Map(repositories.map(repo => [repo.path, repo]))

  // The main application's selected repository is authoritative.
  // Visiting a repository through the original selector opens its tab too.
  React.useEffect(() => {
    if (repositories.length === 0) {
      return
    }

    setPaths(previous => {
      const next = previous.filter(path =>
        repositories.some(repo => repo.path === path)
      )
      if (
        selectedPath !== null &&
        repositories.some(repo => repo.path === selectedPath) &&
        !next.includes(selectedPath)
      ) {
        next.push(selectedPath)
      }
      return next.length === previous.length &&
        next.every((path, index) => path === previous[index])
        ? previous
        : next
    })
  }, [repositories, selectedPath])

  React.useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(paths))
    } catch {
      // Tabs still work for the current session when storage is unavailable.
    }
  }, [paths])

  const visible = paths.filter(path => available.has(path))
  if (
    selectedPath !== null &&
    available.has(selectedPath) &&
    !visible.includes(selectedPath)
  ) {
    visible.push(selectedPath)
  }

  const remaining = repositories.filter(repo => !visible.includes(repo.path))

  const open = React.useCallback(
    async (repository: Repository, closePath?: string) => {
      // Guard against re-entrant switches triggered by rapid clicks.
      if (switchingRef.current) {
        return
      }

      switchingRef.current = true
      setSwitching(true)
      setError(null)

      try {
        await onSelect(repository)
        // Add the opened tab after the existing selection operation succeeds.
        setPaths(previous => {
          const next = previous.filter(path => path !== closePath)
          return next.includes(repository.path)
            ? next
            : [...next, repository.path]
        })
      } catch {
        setError(
          'Could not switch repositories. Try the original repository selector.'
        )
      } finally {
        switchingRef.current = false
        setSwitching(false)
      }
    },
    [onSelect]
  )

  const select = React.useCallback(
    (repository: Repository) => {
      void open(repository)
    },
    [open]
  )

  const close = React.useCallback(
    (path: string) => {
      if (switchingRef.current) {
        return
      }

      if (path !== selectedPath) {
        setPaths(previous => previous.filter(item => item !== path))
        return
      }

      // Closing an active tab switches to its neighbour first.
      // The final active tab cannot be removed from the workspace.
      const index = visible.indexOf(path)
      const neighbour = visible[index + 1] ?? visible[index - 1]
      const repository =
        neighbour !== undefined ? available.get(neighbour) : undefined

      if (repository !== undefined) {
        void open(repository, path)
      }
    },
    [available, open, selectedPath, visible]
  )

  const handleOpenChange = React.useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      setDropdownState('closed')
      const repository = available.get(event.currentTarget.value)
      if (repository !== undefined) {
        void open(repository)
      }
    },
    [available, open]
  )

  const renderMenu = React.useCallback(
    () => (
      <div className="repository-tabs__menu">
        {remaining.length === 0 ? (
          <div className="repository-tabs__empty">
            All repositories are open
          </div>
        ) : (
          remaining.map(repository => (
            <button
              key={repository.path}
              type="button"
              value={repository.path}
              className="repository-tabs__menu-item"
              disabled={switching}
              onClick={handleOpenChange}
            >
              {repository.name}
            </button>
          ))
        )}
      </div>
    ),
    [remaining, switching, handleOpenChange]
  )

  if (repositories.length === 0) {
    return null
  }

  return (
    <div
      className="repository-tabs"
      role="group"
      aria-label="Repository workspace"
    >
      <div className="repository-tabs__list">
        {visible.map(path => {
          const repository = available.get(path)
          if (repository === undefined) {
            return null
          }

          const active = path === selectedPath

          return (
            <RepositoryTab
              key={path}
              repository={repository}
              active={active}
              disabled={switching}
              canClose={!active || visible.length > 1}
              onSelect={select}
              onClose={close}
            />
          )
        })}
      </div>
      <ToolbarDropdown
        className="repository-tabs__open"
        icon={plus}
        title="Open repository in a new tab"
        showDisclosureArrow={false}
        tooltip="Open repository in a new tab"
        dropdownState={dropdownState}
        onDropdownStateChanged={setDropdownState}
        dropdownContentRenderer={renderMenu}
      />
      <TabActions
        repositories={visible.flatMap(path => available.get(path) ?? [])}
        switching={switching}
      />
      {error !== null && <span role="alert">{error}</span>}
    </div>
  )
}
