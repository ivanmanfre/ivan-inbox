import { ClientRpcError } from '../../lib/content'

// WHY A DATE DID NOT CHANGE, in plain words (Ivan 2026-10-15: a post he dragged onto Friday "doesn't
// let me add it" and nothing said why). Every calendar date write (drop, Remove date, the date and
// time editor) ends in one of these when the server or the network refuses. The database's own
// refusals already come worded (ClientRpcError, content.ts CLIENT_RPC_MESSAGES); a dropped
// connection or a raw Postgres error gets a sentence instead of "TypeError: Failed to fetch".

function detail(e: unknown): string {
  if (typeof e === 'string') return e
  return e && typeof e === 'object' && 'message' in e && typeof e.message === 'string' ? e.message : ''
}

// A response can be lost after the publisher has already accepted the change.
export function dateUncertain(e: unknown): boolean {
  if (e instanceof ClientRpcError) return false
  const raw = detail(e)
  return !raw || /couldn.t confirm|service unavailable|failed to fetch|network|load failed|fetch failed|time[ -]?out|timed out|abort|connection (lost|closed)|gateway|offline/i.test(raw)
}

export function plainWhy(e: unknown): string {
  if (e instanceof ClientRpcError) return e.message
  if (/couldn.t confirm cancellation/i.test(detail(e))) return 'Check the publishing queue before trying again.'
  if (dateUncertain(e)) return 'Refresh the post and check its date before trying again.'
  const raw = detail(e)
  if (/jwt|expired|not authenticated|401/i.test(raw)) return 'Your sign-in ran out, so nothing changed. Reload the app and try again.'
  if (/permission denied|42501|403/i.test(raw)) return 'The database did not allow this change, so nothing changed.'
  // Already a sentence written for a person (rpcOk's Mattan's-OK message, our own words): keep it.
  if (/^[A-Z][^_]*[.!]$/.test(raw.trim()) && raw.includes(' ')) return raw.trim()
  return `The database refused it (${raw.trim().slice(0, 140)}), so nothing changed.`
}

/** What a drag says when the post was let go somewhere that is not a day. */
export const MISSED_DROP = 'Not moved: let go of it over a day on the calendar.'
