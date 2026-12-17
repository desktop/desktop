export type CLIAction =
  | {
      readonly kind: 'open-repository'
      readonly path: string
    }
  | {
      readonly kind: 'clone-url'
      readonly url: string
      readonly branch?: string
    }
  | {
      readonly kind: 'test-add-repositories'
      readonly paths: ReadonlyArray<string>
    }
  | {
      readonly kind: 'test-seed-account'
      readonly login: string
      readonly endpoint?: string
      readonly token: string
      readonly name?: string
      readonly id?: number
      readonly email?: string
      readonly plan?: string
    }
