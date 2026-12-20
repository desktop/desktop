import { ITheme, IThemeLibrary } from './theme-types'
import { loadLibrary, saveLibrary } from './theme-storage'
import { themeName } from './theme-validation'

/** Keep edits alive across Options tabs and commit them only on Save. */
export class ThemeManager {
  private saved: IThemeLibrary
  private draft: IThemeLibrary
  private readonly listeners = new Set<() => void>()

  public constructor(
    private readonly storage: Pick<Storage, 'getItem' | 'setItem'>
  ) {
    this.saved = loadLibrary(storage)
    this.draft = this.saved
  }

  public get library() {
    return this.draft
  }
  public get current() {
    return this.draft.themes.find(t => t.id === this.draft.selected)
  }
  public subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private update(next: IThemeLibrary) {
    if (this.draft === next) {
      return
    }
    this.draft = next
    for (const listener of this.listeners) {
      listener()
    }
  }
  public select(id: string | null) {
    if (this.draft.selected === id) {
      return
    }
    if (id !== null && !this.draft.themes.some(t => t.id === id)) {
      throw new Error('Theme no longer exists.')
    }
    this.update({ ...this.draft, selected: id })
  }
  public add(theme: ITheme) {
    const names = new Set(this.draft.themes.map(t => t.name.toLowerCase()))
    let name = themeName(theme.name)
    for (let i = 2; names.has(name.toLowerCase()); i++) {
      name = theme.name.slice(0, 70) + ' (' + i + ')'
    }
    this.update({
      themes: [...this.draft.themes, { ...theme, name }],
      selected: theme.id,
    })
  }
  public rename(value: string) {
    const name = themeName(value)
    const selected = this.current
    if (!selected) {
      return
    }
    if (
      this.draft.themes.some(
        t => t !== selected && t.name.toLowerCase() === name.toLowerCase()
      )
    ) {
      throw new Error('A theme with that name already exists.')
    }
    this.update({
      ...this.draft,
      themes: this.draft.themes.map(t => (t === selected ? { ...t, name } : t)),
    })
  }
  public remove() {
    this.update({
      themes: this.draft.themes.filter(t => t.id !== this.draft.selected),
      selected: null,
    })
  }
  public commit() {
    if (this.draft !== this.saved) {
      saveLibrary(this.storage, this.draft)
      this.saved = this.draft
    }
  }
  public cancel() {
    this.update(this.saved)
  }
}

export const themeManager = new ThemeManager({
  getItem: key => localStorage.getItem(key),
  setItem: (key, value) => localStorage.setItem(key, value),
})
