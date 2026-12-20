import { isColor, isRecord } from '../theme-validation'

// Desktop's diff renderer exposes a smaller vocabulary than TextMate.
const scopes: Record<string, string> = {
  keyword: 'keyword',
  storage: 'keyword',
  comment: 'comment',
  string: 'string',
  variable: 'variable',
  'variable.other.property': 'alt-variable',
  constant: 'atom',
  'support.constant': 'atom',
  'support.type': 'type',
  'entity.name.type': 'type',
  'entity.name.function': 'qualifier',
  'entity.name.tag': 'tag',
  'entity.other.attribute-name': 'attribute',
  'markup.heading': 'header',
  'markup.quote': 'quote',
  'markup.underline.link': 'link',
}
export const syntaxProperties = Object.values(scopes).map(
  value => 'syntax-' + value + '-color'
)

export function syntaxColors(rules: unknown) {
  const colors: Record<string, string> = {}
  if (!Array.isArray(rules)) {
    return colors
  }
  for (const rule of rules) {
    if (
      !isRecord(rule) ||
      !isRecord(rule.settings) ||
      !isColor(rule.settings.foreground)
    ) {
      continue
    }
    for (const group of Array.isArray(rule.scope) ? rule.scope : [rule.scope]) {
      if (typeof group !== 'string') {
        continue
      }
      for (const raw of group.split(',')) {
        const parts = raw.trim().split('.')
        if (parts.length > 20) {
          continue
        }
        while (parts.length) {
          const scope = parts.join('.')
          if (Object.prototype.hasOwnProperty.call(scopes, scope)) {
            colors['syntax-' + scopes[scope] + '-color'] =
              rule.settings.foreground
            break
          }
          parts.pop()
        }
      }
    }
  }
  return colors
}
