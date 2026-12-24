// Token and code handling for the member gateway. Only sha256 hex of a token or a code is ever stored or
// compared (the lookup is by hash, so a timing difference reveals nothing about a stored secret).

export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/
/** The enrol alphabet (member_create_enrol_code): A-Z without I and O, digits 2-9. */
export const CODE_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/

export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('')
}

/** HMAC-SHA256(key, message) as lowercase hex. */
export async function hmacHex(key: string, message: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(message))
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('')
}

export function base64url(bytes: Uint8Array): string {
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** 32 random bytes, base64url without padding: 43 characters. */
export function mintToken(random: (n: number) => Uint8Array): string {
  const b = random(32)
  if (b.length !== 32) throw new Error('random_short')
  return base64url(b)
}

/** "k7q2-m9xd " -> "K7Q2M9XD"; anything that is not exactly 8 alphabet characters -> null. */
export function normalizeCode(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 32) return null
  const c = raw.toUpperCase().replace(/[^A-Z0-9]/g, '')
  return CODE_RE.test(c) ? c : null
}

/** The bearer from `Authorization: Bearer <token>`, or null when absent or malformed. */
export function bearer(req: Request): string | null {
  const h = req.headers.get('authorization') ?? ''
  const m = /^Bearer ([A-Za-z0-9_-]+)$/.exec(h.trim())
  if (!m || !TOKEN_RE.test(m[1])) return null
  return m[1]
}
