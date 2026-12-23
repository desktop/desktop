// See https://www.kernel.org/pub/software/scm/git/docs/git-check-ref-format.html
// ASCII Control chars and space, DEL, ~ ^ : ? * [ \
// | " < and > is technically a valid refname but not on Windows
// the magic sequence @{, consecutive dots, leading and trailing dot, ref ending in .lock
const invalidCharacterRegex =
  /[\x00-\x20\x7F~^:?*\[\\|""<>]+|@{|\.\.+|(?<=^|\/)\.|\.$|\.lock(?=\/|$)|\/+$|^\/+|\/{2,}/g

// Validation must not retain lastIndex between calls. Keep the global regex
// above for replacing all invalid characters when sanitizing.
const invalidCharacterTestRegex = new RegExp(invalidCharacterRegex.source)

/**
 * Sanitize a proposed reference name by replacing illegal characters. Slashes
 * and dots are stripped along with the leading dashes, since removing a dash
 * can leave one of them at the start of the name.
 */
export function sanitizedRefName(name: string): string {
  return name.replace(invalidCharacterRegex, '-').replace(/^[-+/.]+/, '')
}

/** Validate that a reference does not contain any invalid characters */
export function testForInvalidChars(name: string): boolean {
  return invalidCharacterTestRegex.test(name)
}
