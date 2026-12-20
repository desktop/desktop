import { allowedProperties } from './adapters/vscode-adapter'
import { ITheme, IThemeLibrary } from './theme-types'
import { isColor, isRecord, themeName } from './theme-validation'

const key = 'desktop-imported-themes-v1'
type ThemeStorage = Pick<Storage, 'getItem' | 'setItem'>

export function loadLibrary(storage: ThemeStorage): IThemeLibrary {
  const themes: ITheme[] = []
  try {
    const data: unknown = JSON.parse(storage.getItem(key) ?? 'null')
    if (isRecord(data) && Array.isArray(data.themes)) {
      const ids = new Set<string>()
      for (const item of data.themes) {
        if (
          !isRecord(item) ||
          typeof item.id !== 'string' ||
          !/^[a-f0-9-]{36}$/i.test(item.id) ||
          ids.has(item.id) ||
          !isRecord(item.colors)
        ) {
          continue
        }
        const colors: Record<string, string> = {}
        for (const [property, value] of Object.entries(item.colors)) {
          if (allowedProperties.has(property) && isColor(value)) {
            colors[property] = value
          }
        }
        if (!Object.keys(colors).length) {
          continue
        }
        try {
          const name = themeName(item.name)
          const base =
            item.base === 'light' || item.base === 'dark'
              ? item.base
              : undefined
          themes.push({ id: item.id, name, colors, base })
          ids.add(item.id)
        } catch {
          // Ignore an invalid entry without discarding the rest of the library.
        }
      }
      return {
        themes,
        selected:
          typeof data.selected === 'string' && ids.has(data.selected)
            ? data.selected
            : null,
      }
    }
  } catch {
    // Malformed or inaccessible local data must not block startup.
  }
  return { themes: [], selected: null }
}

export function saveLibrary(storage: ThemeStorage, library: IThemeLibrary) {
  storage.setItem(key, JSON.stringify(library))
}
