// Per-seat acceptance shifts and posters, read from operator_menu_seat_activity (db/20261207b + db/20261207d), the
// same RPC and the same rules as the Mac menu's Accept 3d / Posters / Accept 7d columns (ios/Shared/MenuBarWire.swift).
//  - Accept 3d: invites sent 1-4 days ago, accepted within 24h, against the seat's usual 24h rate (the 30 days before).
//    ↑ / ↓ only when it sits 2+ standard errors off the usual (20+ recent and 50+ usual invites).
//  - Posters: of the invites sent 1 hour to 4 days ago whose LinkedIn was checked, the share who posted in the 30 days
//    before the invite. Blank under 10 checked.
//  - Since the change: 72h acceptance on invites sent after the seat's change time (integration_config
//    menu_accept_change_at) against the 30 days of invites before it; ↑ / ↓ only on a two-proportion z of 2+ with 30+
//    invites since and 50+ before.
import { supabase } from '../../lib/supabase'

export type SeatActivity = {
  seat_key: string
  accepted: number | null
  invited: number | null
  recent_accepted: number | null
  recent_invited: number | null
  usual_accepted: number | null
  usual_invited: number | null
  poster_checked: number | null
  poster_yes: number | null
  change_at: string | null
  since_accepted: number | null
  since_invited: number | null
  before_accepted: number | null
  before_invited: number | null
}

export type Shift = -1 | 0 | 1

export async function fetchSeatActivity(): Promise<SeatActivity[]> {
  const { data, error } = await supabase.rpc('operator_menu_seat_activity')
  if (error) throw error
  return (data ?? []) as SeatActivity[]
}

const pct = (a: number | null | undefined, n: number | null | undefined, min = 1): number | null =>
  a == null || n == null || n < min ? null : Math.round((a / n) * 100)

const sign = (z: number): Shift => (z <= -2 ? -1 : z >= 2 ? 1 : 0)

export const recentPct = (s: SeatActivity) => pct(s.recent_accepted, s.recent_invited)
export const usualPct = (s: SeatActivity) => pct(s.usual_accepted, s.usual_invited, 50)
export const acceptPct = (s: SeatActivity) => pct(s.accepted, s.invited)
export const posterPct = (s: SeatActivity) => pct(s.poster_yes, s.poster_checked, 10)

/** The last 3 days against the seat's usual 24h rate (the menu's recentShift). */
export function recentShift(s: SeatActivity): Shift {
  const a = s.recent_accepted, n = s.recent_invited, ua = s.usual_accepted, un = s.usual_invited
  if (a == null || n == null || n < 20 || ua == null || un == null || un < 50) return 0
  const p = ua / un
  if (p <= 0 || p >= 1) return 0
  return sign((a - n * p) / Math.sqrt(n * p * (1 - p)))
}

/** Since the change against the 30 days before it (the menu's changeShift). */
export function changeShift(s: SeatActivity): Shift {
  const a = s.since_accepted, n = s.since_invited, b = s.before_accepted, m = s.before_invited
  if (!s.change_at || a == null || n == null || n < 30 || b == null || m == null || m < 50) return 0
  const p = (a + b) / (n + m)
  if (p <= 0 || p >= 1) return 0
  return sign((a / n - b / m) / Math.sqrt(p * (1 - p) * (1 / n + 1 / m)))
}

/** "Dec 7" (Warsaw) from a timestamptz; null when it does not parse. */
export function changeDay(iso: string | null): string | null {
  if (!iso) return null
  const t = Date.parse(iso.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00'))
  if (Number.isNaN(t)) return null
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'Europe/Warsaw' }).format(t)
}

/** "Posted in last 30 days: 7 of 12 invites checked"; null before any check. */
export function posterLine(s: SeatActivity): string | null {
  if (!s.poster_checked) return null
  return `Posted in last 30 days: ${s.poster_yes ?? 0} of ${s.poster_checked} invites checked`
}

/** "Since posters-first (Dec 7): 50% of 60 vs 25% of 1000 before"; null when the seat has no change set. */
export function changeLine(s: SeatActivity): string | null {
  const day = changeDay(s.change_at)
  if (!day) return null
  const part = (a: number | null, n: number | null) => (a == null || !n ? null : `${Math.round((a / n) * 100)}% of ${n}`)
  const since = part(s.since_accepted, s.since_invited) ?? 'no invites 3 days old yet'
  const before = part(s.before_accepted, s.before_invited)
  return `Since posters-first (${day}): ${since} vs ${before ? `${before} before` : 'nothing before'}`
}

export const arrow = (x: Shift) => (x < 0 ? '↓' : x > 0 ? '↑' : '')
