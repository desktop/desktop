export const title = 'CredentialSessions lifecycle (single account)'

export const colors = {
  SignedOut: 'tan',
  Active: 'blue',
  Leased: 'teal',
  Rotating: 'purple',
  Writing: 'orange',
}

function anyRotating(v) {
  return Object.values(v.rotateStage).some(stage => stage !== 'idle')
}

function activeHasLease(v) {
  return v.activeSession !== 0 && v.leasedToken[v.activeSession] !== 0
}

export function state(v) {
  const signedIn = v.activeSession !== 0
  const rotating = anyRotating(v)
  const leased = activeHasLease(v)
  const writing = v.writeInFlight !== 'none'

  if (!signedIn) {
    if (writing || Object.keys(v.writeQueue).length > 0 || rotating) {
      return 'Signed out (cleanup in flight)'
    }
    return 'Signed out'
  }
  if (leased) {
    return 'Signed in (token leased)'
  }
  if (rotating) {
    return 'Signed in (renewing token)'
  }
  if (writing || Object.keys(v.writeQueue).length > 0) {
    return 'Signed in (storage write pending)'
  }
  return 'Signed in'
}

export function group(v) {
  const s = state(v)
  if (s.startsWith('Signed out')) {
    return 'SignedOut'
  }
  if (s.includes('leased')) {
    return 'Leased'
  }
  if (s.includes('renewing')) {
    return 'Rotating'
  }
  if (s.includes('pending')) {
    return 'Writing'
  }
  return 'Active'
}

export function step(action, from, to) {
  switch (action) {
    case 'EnqueueAdd':
      return 'sign-in queued'
    case 'StartAddWrite':
      return 'saving new sign-in to keychain'
    case 'FinishAddWriteSuccess':
      return 'sign-in saved and installed'
    case 'FinishAddWriteFail':
      return 'sign-in keychain save fails'
    case 'SignOut':
      return 'user signs out'
    case 'SkipDeleteWrite':
      return 'skip stale keychain delete'
    case 'StartDeleteWrite':
      return 'deleting credential from keychain'
    case 'FinishDeleteWriteSuccess':
      return 'keychain credential deleted'
    case 'FinishDeleteWriteFail':
      return 'keychain delete fails'
    case 'AcquireLease':
      return 'Git process leases token'
    case 'ReleaseLease':
      return 'Git process releases token'
    case 'StartRotate':
      return 'token renewal starts'
    case 'RenewSuccess':
      return 'OAuth refresh succeeds'
    case 'RenewSuccessRetired':
      return 'refresh abandoned after sign-out'
    case 'RenewTransientFail':
      return 'refresh fails transiently'
    case 'RenewRejectedFail':
      return 'refresh rejected; force sign-out'
    case 'AbortRotateWriteBeforeSetItem':
      return 'skip saving retired renewal'
    case 'StartRotateWrite':
      return 'saving renewed token to keychain'
    case 'FinishRotateWriteSuccess':
      return 'renewed token saved'
    case 'FinishRotateWriteFail':
      return 'renewed token save fails'
    case 'QuiescentDone':
      return null
    default:
      return action
  }
}
