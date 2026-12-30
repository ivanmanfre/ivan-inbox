// Run only AFTER Supabase Auth has validated this same bearer with getUser.
// JWT parsing here selects the required assurance level. It cannot authenticate a caller.
export function inboxAssuranceMatches(account: unknown, bearer: string): boolean {
  if (!account || typeof account !== 'object') return false
  const user = account as { id?: unknown; factors?: { status?: string }[] }
  if (user.factors == null) return true // GoTrue omits the field when there are no factors.
  if (!Array.isArray(user.factors)) return false
  if (user.factors.every(f => f?.status === 'unverified')) return true
  if (!user.id || !user.factors.some(f => f?.status === 'verified')) return false
  try {
    const parts = bearer.replace(/^Bearer\s+/i, '').split('.')
    if (parts.length !== 3 || !parts.every(Boolean)) return false
    const claims = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')))
    return claims.sub === user.id && claims.role === 'authenticated' && claims.aal === 'aal2'
  } catch { return false }
}

export function requireInboxAssurance<T extends { data: { user: unknown } | null }>(result: T, bearer: string) {
  if (!result.data?.user || inboxAssuranceMatches(result.data.user, bearer)) return result
  return { data: { user: null }, error: { status: 403, code: 'mfa_required', message: 'Additional verification required' } }
}
