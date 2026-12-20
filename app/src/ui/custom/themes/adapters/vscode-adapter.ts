import { BaseTheme, Colors } from '../theme-types'
import { isColor } from '../theme-validation'
import { syntaxProperties } from './syntax-adapter'

// Keys on the left are the only Desktop properties an import may set.
// The first available VS Code token wins. Omitted properties stay native.
const mappings: Record<string, ReadonlyArray<string>> = {
  'background-color': ['editor.background'],
  'box-background-color': ['editor.background'],
  'box-alt-background-color': ['sideBar.background', 'panel.background'],
  'text-color': ['foreground', 'editor.foreground'],
  'text-secondary-color': ['descriptionForeground', 'disabledForeground'],
  'link-button-color': ['textLink.foreground'],
  'link-button-hover-color': ['textLink.activeForeground'],
  'box-border-color': ['panel.border', 'sideBar.border', 'contrastBorder'],
  'box-border-contrast-color': ['contrastBorder', 'input.border'],
  'box-border-accent-color': ['focusBorder'],
  'box-placeholder-color': ['input.placeholderForeground'],
  'focus-color': ['focusBorder'],
  'accent-color': ['focusBorder', 'button.background'],
  'box-hover-background-color': ['list.hoverBackground'],
  'box-hover-text-color': ['list.hoverForeground'],
  'box-selected-active-background-color': ['list.activeSelectionBackground'],
  'box-selected-active-text-color': ['list.activeSelectionForeground'],
  'box-selected-background-color': ['list.inactiveSelectionBackground'],
  'box-selected-text-color': ['list.inactiveSelectionForeground'],
  'box-selected-border-color': ['list.focusOutline'],
  'button-background': ['button.background'],
  'button-hover-background': ['button.hoverBackground'],
  'button-text-color': ['button.foreground'],
  'button-focus-border-color': ['focusBorder'],
  'secondary-button-background': ['button.secondaryBackground'],
  'secondary-button-hover-background': ['button.secondaryHoverBackground'],
  'secondary-button-text-color': ['button.secondaryForeground'],
  'secondary-button-border-color': ['button.border'],
  'custom-input-bg': ['input.background'],
  'custom-input-fg': ['input.foreground'],
  'custom-input-border': ['input.border'],
  'custom-sidebar-bg': ['sideBar.background'],
  'custom-sidebar-fg': ['sideBar.foreground'],
  'custom-dropdown-bg': ['dropdown.background', 'menu.background'],
  'custom-dropdown-fg': ['dropdown.foreground', 'menu.foreground'],
  'custom-dropdown-border': ['dropdown.border', 'menu.border'],
  'app-menu-pane-background-color': ['menu.background', 'dropdown.background'],
  'app-menu-pane-color': ['menu.foreground', 'dropdown.foreground'],
  'app-menu-divider-color': ['menu.separatorBackground', 'menu.border'],
  'app-menu-button-color': ['titleBar.activeForeground'],
  'app-menu-button-hover-color': ['menubar.selectionForeground'],
  'app-menu-button-hover-background-color': ['menubar.selectionBackground'],
  'win32-title-bar-background-color': ['titleBar.activeBackground'],
  'toolbar-background-color': [
    'titleBar.activeBackground',
    'activityBar.background',
    'editorGroupHeader.tabsBackground',
  ],
  'toolbar-text-color': ['titleBar.activeForeground', 'activityBar.foreground'],
  'toolbar-text-secondary-color': [
    'titleBar.inactiveForeground',
    'titleBar.activeForeground',
  ],
  'toolbar-button-color': [
    'titleBar.activeForeground',
    'activityBar.foreground',
  ],
  'toolbar-button-secondary-color': [
    'titleBar.inactiveForeground',
    'titleBar.activeForeground',
  ],
  'toolbar-border-color': ['titleBar.border', 'panel.border'],
  'toolbar-button-border-color': ['titleBar.border', 'panel.border'],
  'toolbar-button-hover-background-color': [
    'toolbar.hoverBackground',
    'menubar.selectionBackground',
  ],
  'toolbar-button-hover-color': [
    'menubar.selectionForeground',
    'titleBar.activeForeground',
  ],
  'toolbar-button-focus-background-color': ['toolbar.hoverBackground'],
  'toolbar-button-active-background-color': [
    'dropdown.background',
    'menu.background',
  ],
  'toolbar-button-active-color': ['dropdown.foreground', 'menu.foreground'],
  'tab-bar-background-color': [
    'editorGroupHeader.tabsBackground',
    'tab.inactiveBackground',
  ],
  'tab-bar-hover-background-color': ['tab.hoverBackground'],
  'tab-bar-active-color': [
    'tab.activeBorderTop',
    'tab.activeBorder',
    'focusBorder',
  ],
  'custom-tab-bg': ['tab.activeBackground'],
  'custom-tab-fg': ['tab.activeForeground'],
  'custom-tab-inactive-bg': ['tab.inactiveBackground'],
  'custom-tab-inactive-fg': ['tab.inactiveForeground'],
  'custom-tab-border': ['tab.border'],
  'scroll-bar-thumb-background-color': ['scrollbarSlider.background'],
  'scroll-bar-thumb-background-color-active': [
    'scrollbarSlider.activeBackground',
    'scrollbarSlider.hoverBackground',
  ],
  'color-new': [
    'gitDecoration.addedResourceForeground',
    'gitDecoration.untrackedResourceForeground',
  ],
  'color-deleted': ['gitDecoration.deletedResourceForeground'],
  'color-modified': ['gitDecoration.modifiedResourceForeground'],
  'color-conflicted': ['gitDecoration.conflictingResourceForeground'],
  'color-renamed': ['gitDecoration.renamedResourceForeground'],
  'diff-text-color': ['editor.foreground'],
  'diff-alt-text-color': ['editor.foreground'],
  'diff-border-color': ['diffEditor.border', 'panel.border'],
  'diff-gutter-background-color': [
    'editorGutter.background',
    'editor.background',
  ],
  'diff-line-number-color': ['editorLineNumber.foreground'],
  'diff-selected-background-color': ['editor.selectionBackground'],
  'diff-selected-text-color': ['editor.selectionForeground'],
  'diff-add-background-color': [
    'diffEditor.insertedLineBackground',
    'diffEditor.insertedTextBackground',
  ],
  'diff-add-inner-background-color': ['diffEditor.insertedTextBackground'],
  'diff-add-gutter-background-color': [
    'diffEditorGutter.insertedLineBackground',
    'diffEditor.insertedLineBackground',
  ],
  'diff-add-gutter-color': ['editorGutter.addedBackground'],
  'diff-add-text-color': ['editor.foreground'],
  'diff-delete-background-color': [
    'diffEditor.removedLineBackground',
    'diffEditor.removedTextBackground',
  ],
  'diff-delete-inner-background-color': ['diffEditor.removedTextBackground'],
  'diff-delete-gutter-background-color': [
    'diffEditorGutter.removedLineBackground',
    'diffEditor.removedLineBackground',
  ],
  'diff-delete-gutter-color': ['editorGutter.deletedBackground'],
  'diff-delete-text-color': ['editor.foreground'],
}

export const allowedProperties = new Set([
  ...Object.keys(mappings),
  ...syntaxProperties,
])

export function adaptColors(source: Colors) {
  const colors: Record<string, string> = {}
  for (const [property, tokens] of Object.entries(mappings)) {
    for (const token of tokens) {
      const value = source[token]
      if (isColor(value)) {
        colors[property] = value
        break
      }
    }
  }
  return colors
}

export function inferBase(colors: Colors): BaseTheme | undefined {
  const bg = colors['background-color'] ?? colors['box-alt-background-color']
  if (!bg) {
    return undefined
  }
  const hex =
    bg.length <= 5
      ? bg
          .slice(1, 4)
          .split('')
          .map(c => c + c)
          .join('')
      : bg.slice(1, 7)
  const rgb = parseInt(hex, 16)
  return 0.299 * (rgb >> 16) +
    0.587 * ((rgb >> 8) & 255) +
    0.114 * (rgb & 255) <
    140
    ? 'dark'
    : 'light'
}
