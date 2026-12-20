import { parseDocument, visit, isNode, isAlias } from 'yaml'

export function parseYAMLTheme(text: string): unknown {
  const doc = parseDocument(text, {
    schema: 'failsafe',
    customTags: [],
    resolveKnownTags: false,
    merge: false,
    prettyErrors: false,
  })
  if (doc.errors.length || doc.warnings.length) {
    throw new Error('Invalid YAML or unsupported YAML tag.')
  }
  visit(doc, (_, node, path) => {
    if (path.length > 64 || isAlias(node) || (isNode(node) && node.tag)) {
      throw new Error(
        'YAML tags, aliases and deeply nested data are not supported.'
      )
    }
  })
  return doc.toJS({ maxAliasCount: 0 })
}
