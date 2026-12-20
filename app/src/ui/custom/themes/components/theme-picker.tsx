import * as React from 'react'
import { ApplicationTheme } from '../../../lib/application-theme'
import { Button } from '../../../lib/button'
import { Select } from '../../../lib/select'
import { TextBox } from '../../../lib/text-box'
import { showOpenDialog } from '../../../main-process-proxy'
import { themeManager } from '../theme-manager'

interface IProps {
  readonly nativeTheme: ApplicationTheme
  readonly builtIns: ReadonlyArray<ApplicationTheme>
  readonly onNativeChange: (theme: ApplicationTheme) => void
  readonly children: React.ReactNode
}

export function ThemePicker({
  nativeTheme,
  builtIns,
  onNativeChange,
  children,
}: IProps) {
  const [library, setLibrary] = React.useState(themeManager.library)
  const [query, setQuery] = React.useState('')
  const [name, setName] = React.useState('')
  const [action, setAction] = React.useState<'rename' | 'delete' | null>(null)
  const [error, setError] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const mounted = React.useRef(false)
  React.useEffect(() => {
    mounted.current = true
    const unsubscribe = themeManager.subscribe(() =>
      setLibrary(themeManager.library)
    )
    return () => {
      mounted.current = false
      unsubscribe()
    }
  }, [])
  const current = library.themes.find(t => t.id === library.selected)
  const clear = React.useCallback(() => {
    setError('')
    setAction(null)
    setQuery('')
  }, [])
  const restore = React.useCallback(() => {
    clear()
    themeManager.select(null)
  }, [clear])
  const change = React.useCallback(
    (event: React.FormEvent<HTMLSelectElement>) => {
      const value = event.currentTarget.value
      const native = builtIns.find(t => t === value)
      if (native) {
        restore()
        onNativeChange(native)
      } else if (value) {
        clear()
        themeManager.select(value)
      }
    },
    [builtIns, clear, onNativeChange, restore]
  )

  const chooseFile = React.useCallback(async () => {
    clear()
    setBusy(true)
    try {
      const file = await showOpenDialog({
        title: 'Import VS Code color theme',
        properties: ['openFile'],
        filters: [
          {
            name: 'Color themes',
            extensions: ['json', 'jsonc', 'yaml', 'yml'],
          },
        ],
      })
      if (!file || !mounted.current) {
        return
      }
      const { importTheme } = await import('../parsers/import-theme')
      const theme = await importTheme(file)
      if (mounted.current) {
        themeManager.add(theme)
      }
    } catch (e) {
      if (mounted.current) {
        setError(e instanceof Error ? e.message : 'Unable to import the theme.')
      }
    } finally {
      if (mounted.current) {
        setBusy(false)
      }
    }
  }, [clear])
  const rename = React.useCallback(() => {
    clear()
    setName(current?.name ?? '')
    setAction('rename')
  }, [clear, current])
  const remove = React.useCallback(() => {
    clear()
    setAction('delete')
  }, [clear])
  const confirm = React.useCallback(() => {
    try {
      if (action === 'rename') {
        themeManager.rename(name)
      }
      if (action === 'delete') {
        themeManager.remove()
      }
      clear()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to update the theme.')
    }
  }, [action, clear, name])

  const matches = (value: string) =>
    value.toLowerCase().includes(query.trim().toLowerCase())
  const nativeMatches = builtIns.filter(matches)
  const imported = library.themes.filter(theme => matches(theme.name))
  const selected = library.selected ?? nativeTheme
  const visible =
    nativeMatches.some(t => t === selected) ||
    imported.some(t => t.id === selected)
  const noMatches = !nativeMatches.length && !imported.length

  return (
    <div className="imported-theme-picker">
      {!current && children}
      <div className="theme-fields">
        <Select
          label="Color theme"
          value={visible ? selected : ''}
          onChange={change}
          disabled={busy}
        >
          {!visible && (
            <option value="" disabled={true}>
              {noMatches ? 'No matches' : 'Select a theme'}
            </option>
          )}
          {nativeMatches.length > 0 && (
            <optgroup label="Built-in">
              {nativeMatches.map(theme => (
                <option key={theme} value={theme}>
                  {theme.charAt(0).toUpperCase() + theme.slice(1)}
                </option>
              ))}
            </optgroup>
          )}
          {imported.length > 0 && (
            <optgroup label="Imported">
              {imported.map(theme => (
                <option key={theme.id} value={theme.id}>
                  {theme.name}
                </option>
              ))}
            </optgroup>
          )}
        </Select>
        <TextBox
          type="search"
          label="Search themes"
          placeholder="Filter by name"
          value={query}
          onValueChanged={setQuery}
          displayClearButton={true}
        />
      </div>
      {current && (
        <div className="theme-preview" role="status">
          <div className="theme-swatches" aria-hidden={true}>
            {[
              'background-color',
              'text-color',
              'tab-bar-active-color',
              'diff-add-background-color',
              'diff-delete-background-color',
            ].map(key => (
              <span
                key={key}
                style={{ backgroundColor: 'var(--' + key + ')' }}
              />
            ))}
          </div>
          <strong>{current.name}</strong>
        </div>
      )}
      <div className="theme-actions">
        <Button type="button" onClick={chooseFile} disabled={busy}>
          {busy ? 'Reading…' : 'Import theme…'}
        </Button>
        {current && (
          <>
            <Button type="button" onClick={rename} disabled={busy}>
              Rename
            </Button>
            <Button type="button" onClick={remove} disabled={busy}>
              Delete
            </Button>
            <Button type="button" className="restore-theme" onClick={restore}>
              Reset to default
            </Button>
          </>
        )}
      </div>
      {current && action && (
        <div className="theme-actions">
          {action === 'rename' ? (
            <TextBox
              label="Theme name"
              value={name}
              onValueChanged={setName}
              onEnterPressed={confirm}
              autoFocus={true}
            />
          ) : (
            <span>Delete “{current.name}” from Desktop?</span>
          )}
          <Button type="button" onClick={confirm}>
            {action === 'rename' ? 'Update name' : 'Confirm delete'}
          </Button>
          <Button type="button" onClick={clear}>
            Back
          </Button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      <p className="settings-description">
        Import a VS Code JSON, JSONC or YAML color theme. Changes preview
        immediately. Save to keep them or cancel to undo.
      </p>
    </div>
  )
}
