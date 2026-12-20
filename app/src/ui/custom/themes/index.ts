import { themeManager } from './theme-manager'
import { allowedProperties } from './adapters/vscode-adapter'
import { isColor } from './theme-validation'

export { themeManager }

// Only remove inline properties owned by this layer. In particular, leave
// repository tab dimensions, native classes and unrelated renderer styles alone.
const previous = new Map<string, string>()
export function clearImportedColors(body: HTMLElement) {
  body.classList.remove('has-imported-theme')
  for (const [key, value] of previous) {
    body.style.setProperty(key, value)
  }
  previous.clear()
}

export function applyImportedColors(body: HTMLElement) {
  clearImportedColors(body)
  const theme = themeManager.current
  body.classList.toggle('has-imported-theme', !!theme)
  if (!theme) {
    return
  }
  for (const [name, value] of Object.entries(theme.colors)) {
    if (!allowedProperties.has(name) || !isColor(value)) {
      continue
    }
    const key = '--' + name
    previous.set(key, body.style.getPropertyValue(key))
    body.style.setProperty(key, value)
  }
}
