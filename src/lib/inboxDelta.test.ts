import { afterEach, describe, expect, it, vi } from 'vitest'
// A fake PostgREST for fetchConversations (2026-12-12): both the RPC and the view serve `db`, ordered
// created_at, id and clamped at 1,000 rows a response the way PostgREST clamps them. Invented ids only.
const sb = vi.hoisted(() => {
  type R = { id: string; prospect_id: string; created_at: string }
  const st = { db: [] as R[], calls: [] as { src: string; ids: string[]; from: number; to: number }[], rpcError: null as unknown, rpcData: null as unknown }
  // One query: `src` is 'rpc' or 'view'; the view gets its ids from .in(), the RPC from p_ids.
  const query = (src: 'rpc' | 'view', rpcIds: string[] = []) => {
    let ids = rpcIds
    const q = {
      select: () => q, order: () => q, in: (_c: string, v: string[]) => { ids = v; return q },
      range: async (from: number, to: number) => {
        st.calls.push({ src, ids, from, to })
        if (src === 'rpc' && st.rpcError) return { data: null, error: st.rpcError }
        if (src === 'rpc' && st.rpcData !== null) return { data: st.rpcData, error: null }
        const rows = st.db.filter(r => ids.includes(r.prospect_id))
          .sort((a, b) => a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : 1)
        return { data: rows.slice(from, Math.min(to + 1, from + 1000)), error: null }
      },
    }
    return q
  }
  const supabase = { from: () => query('view'), rpc: (_name: string, args: { p_ids: string[] }) => query('rpc', args.p_ids) }
  return { st, supabase }
})
vi.mock('./supabase', () => ({ supabase: sb.supabase }))
import { byCreatedThenId, fetchConversations, mergeConversations, prospectOfEvent, withOverlap } from './inboxDelta'
import { dedupeMessages, type InboxMessage } from './inbox'

const row = (id: string, pid: string, created_at: string, over: Partial<InboxMessage> = {}): InboxMessage => ({
  id, prospect_id: pid, direction: 'outbound', message_text: `text ${id}`, message_type: 'dm', channel: 'linkedin',
  sent_at: null, approved_at: null, read_at: null, created_at, send_blocked_at: null, send_blocked_reason: null,
  unipile_chat_id: null, ai_model: null, prospect_name: pid, prospect_company: null, prospect_headline: null,
  prospect_stage: 'dm1_sent', prospect_email: null, profile_photo_url: null, ...over,
} as InboxMessage)

// What a whole read of `rows` returns: the view's order, deduped.
const fullRead = (rows: InboxMessage[]) => dedupeMessages(rows.slice().sort(byCreatedThenId))

const base = [
  row('a1', 'A', '2026-09-28T10:00:00+00:00'),
  row('b1', 'B', '2026-09-28T10:01:00+00:00'),
  row('a2', 'A', '2026-09-28T10:02:00+00:00'),
  row('c1', 'C', '2026-09-28T10:03:00+00:00'),
]

describe('mergeConversations equals a whole read', () => {
  it('insert: a new message lands in its conversation, in view order', () => {
    const after = [...base, row('b2', 'B', '2026-09-28T10:04:00+00:00', { direction: 'inbound' })]
    const fresh = after.filter(m => m.prospect_id === 'B')
    expect(mergeConversations(fullRead(base), new Set(['B']), fresh)).toEqual(fullRead(after))
  })
  it('insert of a brand-new conversation', () => {
    const after = [...base, row('d1', 'D', '2026-09-28T09:59:00+00:00')]
    expect(mergeConversations(fullRead(base), new Set(['D']), after.filter(m => m.prospect_id === 'D'))).toEqual(fullRead(after))
  })
  it('update: an edited / approved / sent row replaces the held one', () => {
    const after = base.map(m => m.id === 'a2' ? { ...m, message_text: 'edited', approved_at: '2026-09-28T11:00:00+00:00', sent_at: '2026-09-28T11:01:00+00:00' } : m)
    const merged = mergeConversations(fullRead(base), new Set(['A']), after.filter(m => m.prospect_id === 'A'))
    expect(merged).toEqual(fullRead(after))
    expect(merged.find(m => m.id === 'a2')?.message_text).toBe('edited')
  })
  it('discard / delete: a row gone from the view is gone from the merge', () => {
    const after = base.filter(m => m.id !== 'a2')
    expect(mergeConversations(fullRead(base), new Set(['A']), after.filter(m => m.prospect_id === 'A'))).toEqual(fullRead(after))
  })
  it('discard of the last row drops the conversation', () => {
    const after = base.filter(m => m.prospect_id !== 'C')
    expect(mergeConversations(fullRead(base), new Set(['C']), [])).toEqual(fullRead(after))
  })
  it('reorder: a re-stamped created_at moves the row to its new place; ties break on id', () => {
    const after = base.map(m => m.id === 'a1' ? { ...m, created_at: '2026-09-28T10:03:00+00:00' } : m)
    const merged = mergeConversations(fullRead(base), new Set(['A']), after.filter(m => m.prospect_id === 'A'))
    expect(merged).toEqual(fullRead(after))
    expect(merged.map(m => m.id)).toEqual(['b1', 'a2', 'a1', 'c1'])
  })
  it('phantom duplicates dedupe exactly as the whole read does', () => {
    const dup = row('a9', 'A', '2026-09-28T10:00:00+00:00', { message_text: 'text a1', sent_at: null })
    const after = [...base, dup]
    expect(mergeConversations(fullRead(base), new Set(['A']), after.filter(m => m.prospect_id === 'A'))).toEqual(fullRead(after))
  })
  it('rows of conversations not named are never touched, even if the re-read returned them', () => {
    const stray = row('b1', 'B', '2026-09-28T10:01:00+00:00', { message_text: 'should not land' })
    const merged = mergeConversations(fullRead(base), new Set(['A']), [...base.filter(m => m.prospect_id === 'A'), stray])
    expect(merged).toEqual(fullRead(base))
  })
  it('nothing changed = the held rows', () => {
    expect(mergeConversations(fullRead(base), new Set(), [])).toEqual(fullRead(base))
  })
})

describe('prospectOfEvent', () => {
  const byId = new Map([['a1', 'A']])
  it('insert / update carry prospect_id', () => {
    expect(prospectOfEvent({ eventType: 'INSERT', new: { id: 'x', prospect_id: 'P' } }, byId)).toBe('P')
    expect(prospectOfEvent({ eventType: 'UPDATE', new: { id: 'a1', prospect_id: 'A' }, old: { id: 'a1' } }, byId)).toBe('A')
  })
  it('delete carries only the id: the held rows name the prospect', () => {
    expect(prospectOfEvent({ eventType: 'DELETE', new: {}, old: { id: 'a1' } }, byId)).toBe('A')
  })
  it('unknown row = null (caller sweeps)', () => {
    expect(prospectOfEvent({ eventType: 'DELETE', new: {}, old: { id: 'zz' } }, byId)).toBeNull()
    expect(prospectOfEvent({ eventType: 'UPDATE', new: null, old: null }, byId)).toBeNull()
  })
})

describe('withOverlap', () => {
  it('reaches two minutes behind the watermark', () => {
    expect(withOverlap('2026-09-28T10:02:00.000Z')).toBe('2026-09-28T10:00:00.000Z')
  })
})

describe('fetchConversations reads through inbox_phone_rows_r2, with the view as fallback (2026-12-12)', () => {
  const at = (n: number) => new Date(Date.UTC(2026, 10, 1) + n * 60_000).toISOString()
  const seed = () => {
    // Inserted out of order: the reader must return created_at, id order (the tie on 'c' is broken by id).
    sb.st.db = [
      { id: 'm3', prospect_id: 'P1', created_at: at(3) }, { id: 'm1', prospect_id: 'P1', created_at: at(1) },
      { id: 'mb', prospect_id: 'P2', created_at: at(2) }, { id: 'ma', prospect_id: 'P2', created_at: at(2) },
      { id: 'mx', prospect_id: 'OTHER', created_at: at(0) },
    ]
  }
  const reset = () => { sb.st.calls = []; sb.st.rpcError = null; sb.st.rpcData = null }
  afterEach(() => { reset(); vi.restoreAllMocks() })

  it('the RPC path returns the same parsed rows, in the same order, as the view path', async () => {
    seed(); reset()
    const viaRpc = await fetchConversations(['P1', 'P2'])
    expect(sb.st.calls.every(c => c.src === 'rpc')).toBe(true)
    sb.st.rpcError = { code: 'PGRST202', message: 'missing' }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const viaView = await fetchConversations(['P1', 'P2'])
    expect(viaRpc).toEqual(viaView)
    expect(viaRpc.map(r => r.id)).toEqual(['m1', 'ma', 'mb', 'm3'])
    expect(viaRpc.some(r => r.prospect_id === 'OTHER')).toBe(false)
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('an RPC error reads that chunk from the view (one warning), and a view error still throws as before', async () => {
    seed(); reset()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    sb.st.rpcError = { code: '500', message: 'boom' }
    const ids = Array.from({ length: 150 }, (_, i) => `Q${i}`).concat('P1')
    const rows = await fetchConversations(ids)
    expect(rows.map(r => r.id)).toEqual(['m1', 'm3'])
    expect(sb.st.calls.filter(c => c.src === 'rpc')).toHaveLength(2) // two chunks of <= 100 ids
    expect(sb.st.calls.filter(c => c.src === 'view')).toHaveLength(2)
    expect(sb.st.calls.every(c => c.ids.length <= 100)).toBe(true)
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('a payload that is not an array is a failed RPC: the view is read instead', async () => {
    seed(); reset()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    sb.st.rpcData = { not: 'rows' }
    expect((await fetchConversations(['P2'])).map(r => r.id)).toEqual(['ma', 'mb'])
    expect(sb.st.calls.map(c => c.src)).toEqual(['rpc', 'view'])
  })

  it('a conversation over 1,000 rows is paged to the end through the RPC (PostgREST clamps a set at 1,000)', async () => {
    reset()
    sb.st.db = Array.from({ length: 2345 }, (_, i) => ({ id: `r${String(i).padStart(5, '0')}`, prospect_id: 'BIG', created_at: at(i) }))
    const rows = await fetchConversations(['BIG'])
    expect(rows).toHaveLength(2345)
    expect(rows.map(r => r.id)).toEqual(sb.st.db.map(r => r.id))
    expect(sb.st.calls.map(c => [c.src, c.from, c.to])).toEqual([['rpc', 0, 999], ['rpc', 1000, 1999], ['rpc', 2000, 2999]])
  })
})

