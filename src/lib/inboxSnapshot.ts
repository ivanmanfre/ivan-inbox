import { readHandoff, writeHandoff } from './handoff'
import type { InboxMessage } from './inbox'
import { readFirstRows } from './firstRows'
import { changedSince, fetchConversations, mergeConversations, withOverlap } from './inboxDelta'

/* THE LAST WHOLE READ, KEPT ON THE DEVICE (2026-11-15 speed review).
   Every open of every place read the whole message view again: ~25 pages, ~7 MB gzip, 15-25 s on
   the phone, before the list could be called live. The view's rows as last read are kept here
   (IndexedDB, the handoff store; localStorage is far too small) with the server-clock watermark
   they are good from. An open with a usable snapshot asks inbox_changed_since which conversations
   moved and re-reads only those, the same incremental read the open app already runs every few
   minutes. The whole-view read still runs in the background after the screen is live: two minutes in when
   the snapshot's whole read is FULL_EVERY_MS to 5 hours old, FULL_EVERY_MS later when it is older
   (SNAPSHOT_RECHECK_MS). */

const KEY = 'inbox-rows:v1'
/** A Needs-you read the frame's DM counts started up to this long ago is the same answer (lib/inboxLoad). */
const FIRST_ROWS_REUSE_MS = 10_000
/** Three days, so a morning or a Monday open starts from the device. inbox_changed_since answers for 4 days
 *  (db/20261224_inbox_changed_since_4d.sql); past that it answers null and the whole read runs. */
export const SNAPSHOT_MAX_AGE_MS = 3 * 86_400_000
/** From this age every Needs-you conversation is read again too. A few writers change a prospect without
 *  stamping updated_at, and the campaign, chat provider id and ARCH route come from other tables, so
 *  inbox_changed_since cannot name those changes; the next whole read (FULL_EVERY_MS on, if still open) covers the rest. */
export const SNAPSHOT_RECHECK_MS = 5 * 3_600_000
/** A snapshot read that has not answered by then is a miss: the whole read goes ahead. */
export const SNAPSHOT_READ_MS = 2_500
/** Incremental reads advance the stored snapshot at most this often (a write is a ~30 MB structured clone). */
export const SNAPSHOT_SAVE_EVERY_MS = 10 * 60_000

export type InboxSnapshot = {
  user: string
  rows: InboxMessage[]
  /** Server clock the rows are good from (inbox_changed_since `now`). */
  watermark: string
  /** When the last WHOLE read behind these rows landed (ms). */
  fullAt: number
}

/** A snapshot this user can start from now, or null. Never another user's, never an empty one. */
export function usableSnapshot(s: unknown, user: string | null, now: number): InboxSnapshot | null {
  if (!user || !s || typeof s !== 'object') return null
  const v = s as Partial<InboxSnapshot>
  if (v.user !== user || !Array.isArray(v.rows) || v.rows.length === 0 || typeof v.watermark !== 'string' || typeof v.fullAt !== 'number') return null
  const at = Date.parse(v.watermark)
  if (!Number.isFinite(at) || now - at >= SNAPSHOT_MAX_AGE_MS || at - now > 60_000) return null
  // The whole read behind it is bounded too: rolling watermarks never stretch it past this (review r1).
  if (now - v.fullAt >= SNAPSHOT_MAX_AGE_MS) return null
  return v as InboxSnapshot
}

export async function readInboxSnapshot(user: string | null, now: number = Date.now()): Promise<InboxSnapshot | null> {
  if (!user) return null
  return usableSnapshot(await readHandoff<InboxSnapshot>(KEY), user, now)
}

export async function writeInboxSnapshot(s: InboxSnapshot): Promise<void> {
  await writeHandoff(KEY, s)
}

/**
 * The snapshot brought up to now: the conversations inbox_changed_since names since its watermark,
 * re-read whole and swapped in (the same delta the open app's sweep runs). Null = cannot be trusted
 * (too old for the server, or an empty re-read of conversations it holds): read the whole view.
 * Throws when a read fails. Used by the page's warm start and the worker's push-time prefetch.
 */
export async function snapshotDelta(snap: InboxSnapshot, now: number = Date.now()): Promise<{ rows: InboxMessage[]; watermark: string } | null> {
  // Asked beside the clock, not after it: whatever moved while it ran is in `ids`, and that re-read goes over it.
  const asked = now - snap.fullAt >= SNAPSHOT_RECHECK_MS ? readFirstRows(FIRST_ROWS_REUSE_MS) : undefined
  asked?.catch(() => {}) // awaited below; a null answer from the clock returns before that
  const c = await changedSince(withOverlap(snap.watermark))
  if (c.ids === null) return null
  const pids = new Set(c.ids)
  const [fresh, first] = await Promise.all([pids.size > 0 ? fetchConversations([...pids]) : [], asked])
  let rows = snap.rows
  if (first !== undefined) {
    if (!first || first.length === 0) return null
    rows = mergeConversations(rows, new Set(first.map(m => m.prospect_id)), first)
  }
  if (pids.size > 0) {
    if (fresh.length === 0 && rows.some(m => pids.has(m.prospect_id))) return null
    rows = mergeConversations(rows, pids, fresh)
  }
  return { rows, watermark: c.now }
}
