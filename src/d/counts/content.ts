import { supabase } from '../../lib/supabase'
import { seatFilter, type Seat } from '../seats'

// Content "Waiting on you", per seat: drafts at review; a client's only while
// NOT on the client's board (a board row is the client's to read, not Ivan's
// to decide); Ivan's own whatever the flag (today's useGlanceCounts rule),
// written in the last 14 days, or dated (undated older ones sit in Review's "Going
// stale" fold and stop counting, the same clock DMs use). This is the SQL the
// D mocks were drawn from (build-data-content-full.py, waiting_on_ivan).
// 2026-12-12 speed pass: ONE read of the review pile (five short columns) answers all four seats in JS with
// the rules below. The exact count it returns guards the 1000-row clamp: when the pile is bigger than the rows
// that came back, or the read fails, each seat falls back to the two head counts (no rows travel).
export const CONTENT_WAIT_DAYS = 14

type PileRow = { id: string; client_id: string | null; created_at: string | null; scheduled_at: string | null; board_visible: boolean | null }

/** The seat's rows, by the same rule as seatFilter (an exact match on client_id; Ivan's older rows are NULL). */
function inSeat(clientId: string | null, seat: Seat): boolean {
  if (seat === 'ivan') return clientId == null || clientId === 'ivan'
  if (seat === 'risedtc') return clientId === 'risedtc' || clientId === 'rise'
  return clientId === seat
}

/** Sign of a - b for two timestamptz strings, to the microsecond (Postgres compares at that precision). NaN when either is unreadable. */
function tsCmp(a: string, b: string): number {
  const d = Date.parse(a) - Date.parse(b)
  if (d !== 0) return d
  const sub = (v: string) => Number((/\.(\d+)/.exec(v)?.[1] ?? '').padEnd(6, '0').slice(3, 6))
  return sub(a) - sub(b)
}

/** The number the two head counts return, computed from the review pile's rows (all at status review). */
export function countContentRows(rows: readonly PileRow[], seat: Seat, now: number): number {
  const since = new Date(now - CONTENT_WAIT_DAYS * 86_400_000).toISOString()
  let n = 0
  for (const r of rows) {
    if (!inSeat(r.client_id, seat)) continue
    if (seat !== 'ivan' && r.board_visible === true) continue
    if (r.created_at == null) continue
    const c = tsCmp(r.created_at, since)
    if (c > 0 || (c <= 0 && r.scheduled_at != null)) n++
  }
  return n
}

let pileFlight: Promise<{ rows: PileRow[] } | null> | null = null

/** One read of the review pile, shared by the four seats' calls in the same refresh. null = use the head counts. */
function readPile(): Promise<{ rows: PileRow[] } | null> {
  if (pileFlight) return pileFlight
  const p = Promise.resolve(supabase.from('cb34_p2_safe_drafts')
    .select('id,client_id,created_at,scheduled_at,board_visible', { count: 'exact' })
    .eq('status', 'review'))
    .then(r => {
      if (r.error || r.count == null || !Array.isArray(r.data) || r.count > r.data.length) return null
      return { rows: r.data as unknown as PileRow[] }
    }, () => null)
  pileFlight = p
  // registered first, so it runs before any caller's own continuation: a refresh that starts after this read
  // settled never reuses it
  void p.finally(() => { if (pileFlight === p) pileFlight = null })
  return p
}

export async function fetchContentWaiting(seat: Seat, now: number = Date.now()): Promise<number> {
  const pile = await readPile()
  if (pile) return countContentRows(pile.rows, seat, now)
  return fetchContentWaitingHeads(seat, now)
}

/** The original read: two guarded head counts per seat. The fallback, and the reference the tests compare against. */
export async function fetchContentWaitingHeads(seat: Seat, now: number = Date.now()): Promise<number> {
  const since = new Date(now - CONTENT_WAIT_DAYS * 86_400_000).toISOString()
  // Review's own rule (weekModel goingStale, cross-review 2026-11-06): only an UNDATED draft older than 14 days
  // stops counting. A dated one still waits for a verdict, so it counts however old it is. Two head counts.
  const base = () => {
    let q = supabase.from('cb34_p2_safe_drafts')
      .select('id', { count: 'exact', head: true })
      .or(seatFilter(seat))
      .eq('status', 'review')
    // Today's rule (useGlanceCounts): every one of Ivan's own drafts at review counts,
    // board flag or not; a client's counts only while it is not on the client's board.
    if (seat !== 'ivan') q = q.not('board_visible', 'is', true)
    return q
  }
  const [fresh, oldDated] = await Promise.all([
    base().gt('created_at', since),
    base().lte('created_at', since).not('scheduled_at', 'is', null),
  ])
  for (const r of [fresh, oldDated]) {
    if (r.error) throw r.error
    if (r.count == null) throw new Error('Guarded draft count missing')
  }
  return (fresh.count ?? 0) + (oldDated.count ?? 0)
}
