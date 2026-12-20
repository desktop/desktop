import { parseTree, getNodeValue, ParseError } from 'jsonc-parser'

export function parseJSONTheme(text: string): unknown {
  const errors: ParseError[] = []
  const tree = parseTree(text.replace(/^\uFEFF/, ''), errors, {
    allowTrailingComma: true,
  })
  if (!tree || errors.length) {
    throw new Error('Invalid JSON or JSONC theme.')
  }
  return getNodeValue(tree)
}
