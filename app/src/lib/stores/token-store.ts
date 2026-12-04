import * as keytar from 'keytar'

const e2eTokenMap = new Map<string, string>()
const E2E_STORAGE_KEY = 'desktop-e2e-token-store'

function isE2ETokenStore(): boolean {
  return __E2E__ && process.env.DESKTOP_E2E === '1'
}

function loadE2ETokens(): void {
  if (typeof localStorage === 'undefined') {
    return
  }
  try {
    const raw = localStorage.getItem(E2E_STORAGE_KEY)
    if (!raw) {
      return
    }
    const parsed = JSON.parse(raw) as Record<string, string>
    for (const [k, v] of Object.entries(parsed)) {
      if (!e2eTokenMap.has(k)) {
        e2eTokenMap.set(k, v)
      }
    }
  } catch {
    // ignore malformed e2e storage
  }
}

function persistE2ETokens(): void {
  if (typeof localStorage === 'undefined') {
    return
  }
  try {
    localStorage.setItem(
      E2E_STORAGE_KEY,
      JSON.stringify(Object.fromEntries(e2eTokenMap.entries()))
    )
  } catch {
    // ignore storage quota errors
  }
}

function setItem(key: string, login: string, value: string) {
  if (isE2ETokenStore()) {
    loadE2ETokens()
    e2eTokenMap.set(`${key}\0${login}`, value)
    persistE2ETokens()
    return Promise.resolve()
  }
  return keytar.setPassword(key, login, value)
}

function getItem(key: string, login: string) {
  if (isE2ETokenStore()) {
    loadE2ETokens()
    return Promise.resolve(e2eTokenMap.get(`${key}\0${login}`) ?? null)
  }
  return keytar.getPassword(key, login)
}

function deleteItem(key: string, login: string) {
  if (isE2ETokenStore()) {
    loadE2ETokens()
    const deleted = e2eTokenMap.delete(`${key}\0${login}`)
    persistE2ETokens()
    return Promise.resolve(deleted)
  }
  return keytar.deletePassword(key, login)
}

export const TokenStore = {
  setItem,
  getItem,
  deleteItem,
}
