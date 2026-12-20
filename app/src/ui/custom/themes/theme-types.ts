export type Colors = Readonly<Record<string, string>>
export type BaseTheme = 'light' | 'dark'
export interface ITheme {
  readonly id: string
  readonly name: string
  readonly base?: BaseTheme
  readonly colors: Colors
}

export interface IThemeLibrary {
  readonly themes: ReadonlyArray<ITheme>
  readonly selected: string | null
}
