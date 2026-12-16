/** Parses an absolute HTTP(S) URL without credentials, whitespace, or controls. */
export function parseHTTPURL(value: string): URL | null {
  if (
    typeof value !== 'string' ||
    // eslint-disable-next-line no-control-regex
    /[\s\u0000-\u001f\u007f]/.test(value) ||
    !/^https?:\/\//i.test(value)
  ) {
    return null
  }

  try {
    const url = new URL(value)
    return (url.protocol === 'https:' || url.protocol === 'http:') &&
      url.username === '' &&
      url.password === ''
      ? url
      : null
  } catch {
    return null
  }
}
