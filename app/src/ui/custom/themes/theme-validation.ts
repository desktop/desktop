export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// VS Code's #RGB, #RGBA, #RRGGBB and #RRGGBBAA forms only.
export function isColor(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^#(?:[a-f\d]{3,4}|[a-f\d]{6}|[a-f\d]{8})$/i.test(value)
  )
}

export function themeName(value: unknown) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.trim().length > 80 ||
    /[\u202a-\u202e\u2066-\u2069]/.test(value)
  ) {
    throw new Error('Use a theme name between 1 and 80 characters.')
  }
  return value.trim()
}
