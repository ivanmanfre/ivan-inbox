import type { Session, User } from '@supabase/supabase-js'

export type OwnerStatus =
  | { kind: 'allow' | 'check' | 'unavailable' | 'unsupported' }
  | { kind: 'challenge'; choices: { id: string; name: string }[] }

export function verificationCode(raw: string) {
  const code = raw.replace(/[\s-]/g, '')
  return /^[0-9]{6}$/.test(code) ? code : null
}

// Routing hints only. Every protected operation must also check the authorized JWT server-side.
export function ownerClaims(session: Pick<Session, 'access_token' | 'user'>) {
  try {
    const parts = session.access_token.split('.')
    if (parts.length !== 3 || !parts.every(Boolean)) return null
    const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')))
    if (!payload.sub || payload.sub !== session.user.id || typeof payload.session_id !== 'string'
        || !payload.session_id || !['aal1', 'aal2'].includes(payload.aal)) return null
    return { login: payload.session_id as string, level: payload.aal as 'aal1' | 'aal2' }
  } catch { return null }
}

export function ownerStatus(session: Pick<Session, 'access_token' | 'user'>, fresh?: User): OwnerStatus {
  const claims = ownerClaims(session)
  if (!claims || (fresh && fresh.id !== session.user.id)) return { kind: 'unavailable' }
  if (claims.level === 'aal2') return { kind: 'allow' }
  const verified = (fresh ?? session.user).factors?.filter(f => f.status === 'verified') ?? []
  if (!verified.length) return { kind: fresh ? 'allow' : 'check' }
  const choices = verified.filter(f => f.factor_type === 'totp' && f.id)
    .map(f => ({ id: f.id, name: f.friendly_name || 'Authenticator' }))
  return choices.length ? { kind: 'challenge', choices } : { kind: 'unsupported' }
}
