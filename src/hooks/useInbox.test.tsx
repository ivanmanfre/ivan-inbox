// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InboxMessage } from '../lib/inbox'

const row = (id: string, pid: string, created_at: string): InboxMessage => ({
  id, prospect_id: pid, direction: 'inbound', message_text: `t ${id}`, message_type: 'dm', channel: 'linkedin',
  sent_at: created_at, approved_at: null, read_at: null, created_at, send_blocked_at: null, send_blocked_reason: null,
  unipile_chat_id: null, ai_model: null, prospect_name: pid, prospect_company: null, prospect_headline: null,
  prospect_stage: 'replied', prospect_email: null, profile_photo_url: null,
} as InboxMessage)

const h = vi.hoisted(() => ({ handler: null as null | ((p: unknown) => void), status: null as null | ((s: string) => void), full: 0, convReads: [] as string[][], sweeps: [] as (string | null)[], sweepIds: ['B'], delay: 0, chimes: 0, empty: false,
  // N1 (2026-12-12): what the server holds, when a test sets it (whole read and conversation re-reads both read it).
  server: null as InboxMessage[] | null, wholeDelay: 0, convFail: false, wholeFail: false }))
vi.mock('../lib/supabase', () => ({
  supabase: {
    channel: () => {
      const ch = { on: (_e: string, _f: unknown, fn: (p: unknown) => void) => { h.handler = fn; return ch }, subscribe: (fn: (s: string) => void) => { h.status = fn; return ch } }
      return ch
    },
    removeChannel: () => {},
  },
}))
vi.mock('../lib/inboxCache', () => ({ readInboxCache: () => null, writeInboxCache: () => {} }))
vi.mock('../lib/chime', () => ({ playChime: () => { h.chimes += 1 } }))
vi.mock('../lib/inboxLoad', async () => {
  const { groupThreads } = await vi.importActual<typeof import('../lib/inbox')>('../lib/inbox')
  const assemble = async (rows: InboxMessage[]) => ({ rows, threads: groupThreads(rows, new Set()) })
  return {
    loadInbox: async () => { h.full += 1; if (h.wholeDelay) await new Promise(r => setTimeout(r, h.wholeDelay)); if (h.wholeFail) throw new Error('whole read failed'); const v = h.server ? [...h.server] : [row('a1', 'A', '2026-09-28T10:00:00+00:00'), row('b1', 'B', '2026-09-28T10:01:00+00:00')]; return { viewRows: v, ...(await assemble(v)) } },
    assembleInbox: assemble,
    sideProbes: async () => null,
  }
})
vi.mock('../lib/inboxDelta', async () => {
  const real = await vi.importActual<typeof import('../lib/inboxDelta')>('../lib/inboxDelta')
  return {
    ...real,
    changedSince: async (since: string | null) => { h.sweeps.push(since); return { now: '2026-09-28T10:05:00.000Z', ids: since === null ? [] : h.sweepIds } },
    fetchConversations: async (ids: string[]) => { h.convReads.push([...ids].sort()); if (h.delay) await new Promise(r => setTimeout(r, h.delay)); if (h.convFail) throw new Error('read failed'); if (h.empty) return []; if (h.server) return h.server.filter(m => ids.includes(m.prospect_id)); return ids.includes('A') ? [row('a1', 'A', '2026-09-28T10:00:00+00:00'), row('a2', 'A', '2026-09-28T10:04:00+00:00')] : [row('b1', 'B', '2026-09-28T10:01:00+00:00')] },
  }
})
import { useInbox } from './useInbox'

const flush = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(2000) }) }

describe('useInbox reads incrementally after the first load', () => {
  beforeEach(() => { vi.useFakeTimers(); h.full = 0; h.convReads = []; h.sweeps = []; h.sweepIds = ['B']; h.handler = null; h.status = null; h.delay = 0; h.chimes = 0; h.empty = false; h.server = null; h.wholeDelay = 0; h.convFail = false; h.wholeFail = false })
  afterEach(() => { cleanup(); vi.useRealTimers() })

  it('mount = one whole read; a realtime insert = one conversation read, no second whole read', async () => {
    const { result } = renderHook(() => useInbox())
    await flush()
    expect(h.full).toBe(1)
    expect(result.current.threads.map(t => t.prospect_id).sort()).toEqual(['A', 'B'])
    act(() => { h.handler!({ eventType: 'INSERT', new: { id: 'a2', prospect_id: 'A' }, old: {} }) })
    await flush()
    expect(h.full).toBe(1)
    expect(h.convReads).toEqual([['A']])
    expect(result.current.threads.find(t => t.prospect_id === 'A')!.messages.map(m => m.id)).toEqual(['a1', 'a2'])
  })

  it('a burst of events on one conversation inside the coalesce window = one read', async () => {
    renderHook(() => useInbox())
    await flush()
    act(() => { for (let i = 0; i < 5; i++) h.handler!({ eventType: 'UPDATE', new: { id: 'a1', prospect_id: 'A' }, old: { id: 'a1' } }) })
    await flush()
    expect(h.convReads).toEqual([['A']])
    expect(h.full).toBe(1)
  })

  it('a delete carrying only the id is mapped through the held rows', async () => {
    renderHook(() => useInbox())
    await flush()
    act(() => { h.handler!({ eventType: 'DELETE', new: {}, old: { id: 'b1' } }) })
    await flush()
    expect(h.convReads).toEqual([['B']])
  })

  it('focus inside FULL_EVERY_MS = a changed-since sweep, not a whole read', async () => {
    renderHook(() => useInbox())
    await flush()
    act(() => { window.dispatchEvent(new Event('focus')) })
    await flush()
    expect(h.full).toBe(1)
    expect(h.sweeps.filter(s => s !== null).length).toBe(1)
    expect(h.convReads).toEqual([['B']])
  })

  it('2026-12-24: a focus while the first whole read runs adds a sweep, not a second whole read', async () => {
    h.wholeDelay = 17_000
    renderHook(() => useInbox())
    await flush()
    act(() => { window.dispatchEvent(new Event('focus')) })
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    expect(h.full).toBe(1)
    expect(h.sweeps.filter(s => s !== null)).toHaveLength(1)
  })

  it('a focus while a whole read runs that then fails reads the whole view again', async () => {
    h.wholeDelay = 3000; h.wholeFail = true
    const { result } = renderHook(() => useInbox())
    await flush()
    act(() => { window.dispatchEvent(new Event('focus')) })
    await act(async () => { await vi.advanceTimersByTimeAsync(1100) })
    h.wholeFail = false
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(h.full).toBe(2)
    expect(result.current.error).toBeNull()
    expect(result.current.threads).toHaveLength(2)
  })

  it('coming back after 35 minutes reads what moved; after two hours, the whole view', async () => {
    renderHook(() => useInbox())
    await flush()
    await act(async () => { await vi.advanceTimersByTimeAsync(35 * 60_000) })
    act(() => { window.dispatchEvent(new Event('focus')) })
    await flush()
    expect(h.full).toBe(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(90 * 60_000) })
    expect(h.full).toBe(2)
  })

  it('a return after a recent read surfaces a missed inbound message promptly', async () => {
    const { result } = renderHook(() => useInbox())
    await flush()
    act(() => { h.handler!({ eventType: 'UPDATE', new: { id: 'b1', prospect_id: 'B' }, old: { id: 'b1' } }) })
    await flush()
    expect(h.convReads).toEqual([['B']])
    // The phone can miss realtime events while suspended. Returning must not wait
    // out the two-minute background-read gap to discover them.
    h.sweepIds = ['A']
    act(() => { window.dispatchEvent(new Event('focus')) })
    await flush()
    expect(h.sweeps.filter(s => s !== null)).toHaveLength(1)
    expect(h.convReads).toEqual([['B'], ['A']])
    expect(result.current.threads.find(t => t.prospect_id === 'A')!.messages.map(m => m.id)).toEqual(['a1', 'a2'])
    expect(h.chimes).toBe(1)
  })

  it('reconnecting after a missed event checks changes promptly', async () => {
    renderHook(() => useInbox())
    await flush()
    act(() => { h.status!('SUBSCRIBED') })
    act(() => { h.handler!({ eventType: 'UPDATE', new: { id: 'b1', prospect_id: 'B' }, old: { id: 'b1' } }) })
    await flush()
    act(() => { h.status!('CHANNEL_ERROR'); h.status!('SUBSCRIBED') })
    await flush()
    expect(h.sweeps.filter(s => s !== null)).toHaveLength(1)
    expect(h.convReads).toEqual([['B'], ['B']])
  })

  it('a return during a slow read checks missed changes after that read', async () => {
    renderHook(() => useInbox())
    await flush()
    h.delay = 3000
    act(() => { h.handler!({ eventType: 'UPDATE', new: { id: 'b1', prospect_id: 'B' }, old: { id: 'b1' } }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    act(() => { window.dispatchEvent(new Event('focus')) })
    await act(async () => { await vi.advanceTimersByTimeAsync(8000) })
    expect(h.sweeps.filter(s => s !== null)).toHaveLength(1)
    expect(h.convReads).toEqual([['B'], ['B']])
  })

  it('refresh() is always a whole read', async () => {
    const { result } = renderHook(() => useInbox())
    await flush()
    act(() => { result.current.refresh() })
    await flush()
    expect(h.full).toBe(2)
  })

  it('an unknown event (no prospect, unknown id) falls back to a sweep', async () => {
    renderHook(() => useInbox())
    await flush()
    act(() => { h.handler!({ eventType: 'DELETE', new: {}, old: { id: 'zz' } }) })
    await flush()
    expect(h.sweeps.filter(s => s !== null).length).toBe(1)
    expect(h.full).toBe(1)
  })

  const upd = (pid: string, id = 'x') => ({ eventType: 'UPDATE', new: { id, prospect_id: pid, direction: 'outbound' }, old: { id } })

  it('events arriving during an in-flight re-read = one more read, after the gap', async () => {
    renderHook(() => useInbox())
    await flush()
    h.delay = 400
    act(() => { h.handler!(upd('A')) })
    await act(async () => { await vi.advanceTimersByTimeAsync(1600) }) // run started, read in flight
    for (let i = 0; i < 20; i++) { act(() => { h.handler!(upd(i % 2 ? 'A' : 'B')) }); await act(async () => { await vi.advanceTimersByTimeAsync(500) }) }
    expect(h.convReads.length).toBe(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(125_000) })
    expect(h.convReads.length).toBe(2)
    expect(h.convReads[1]).toEqual(['A', 'B'])
    expect(h.full).toBe(1)
  })

  it('a run owed while Ivan types waits for the typing hold', async () => {
    renderHook(() => useInbox())
    await flush()
    const input = document.createElement('textarea'); document.body.appendChild(input); input.focus()
    act(() => { h.handler!(upd('A')) })
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
    expect(h.convReads.length).toBe(0)
    input.blur(); input.remove()
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
    expect(h.convReads.length).toBe(1)
  })

  it('a new inbound message inside the gap is read at the coalesce and rings the chime', async () => {
    renderHook(() => useInbox())
    await flush()
    act(() => { h.handler!(upd('B')) })
    await flush()
    expect(h.convReads.length).toBe(1)
    act(() => { h.handler!({ eventType: 'INSERT', new: { id: 'a2', prospect_id: 'A', direction: 'inbound' }, old: {} }) })
    await flush()
    expect(h.convReads.length).toBe(2)
    expect(h.chimes).toBe(1)
  })

  it('a non-inbound event inside the gap waits for it', async () => {
    renderHook(() => useInbox())
    await flush()
    act(() => { h.handler!(upd('B')) })
    await flush()
    act(() => { h.handler!(upd('A')) })
    await flush()
    expect(h.convReads.length).toBe(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000) })
    expect(h.convReads.length).toBe(2)
  })

  it('an empty re-read of a conversation we hold is a failed read: the whole view is read instead', async () => {
    renderHook(() => useInbox())
    await flush()
    h.empty = true
    act(() => { h.handler!(upd('A')) })
    await flush()
    expect(h.convReads).toEqual([['A']])
    expect(h.full).toBe(2)
  })

  it('a new inbound message arriving during a slow re-read still rings within seconds', async () => {
    renderHook(() => useInbox())
    await flush()
    h.delay = 3000
    act(() => { h.handler!(upd('B')) })
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) }) // B's read in flight until ~4.5 s
    act(() => { h.handler!({ eventType: 'INSERT', new: { id: 'a2', prospect_id: 'A', direction: 'inbound' }, old: {} }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(8000) })
    expect(h.convReads.length).toBe(2)
    expect(h.chimes).toBe(1)
  })

  it('refresh() during a slow re-read runs the whole read right after it', async () => {
    const { result } = renderHook(() => useInbox())
    await flush()
    h.delay = 3000
    act(() => { h.handler!(upd('B')) })
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    act(() => { result.current.refresh() })
    await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
    expect(h.full).toBe(2)
  })
})

// N1 / F4-a (2026-12-12): a DMs verb re-reads the conversations it wrote (plus a changed-since sweep), never the
// whole view. loadInbox (mocked here) is the whole read: the first-rows RPC, the page-0 view read and every
// inbox_phone_messages_page_r2 page go through it, so h.full counts them.
describe('useInbox refreshChanged (a verb re-reads its own conversations)', () => {
  const out = (id: string, pid: string, created_at: string, p: Partial<InboxMessage> = {}): InboxMessage =>
    ({ ...row(id, pid, created_at), direction: 'outbound', sent_at: null, ai_model: 'reply_v1', ...p } as InboxMessage)
  const A_IN = row('a1', 'A', '2026-09-28T10:00:00+00:00')
  const B_IN = row('b1', 'B', '2026-09-28T10:01:00+00:00')
  const A_DRAFT = out('ad', 'A', '2026-09-28T10:02:00+00:00')
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-09-28T10:05:00Z')); h.full = 0; h.convReads = []; h.sweeps = []; h.sweepIds = []; h.handler = null; h.status = null; h.delay = 0; h.chimes = 0; h.empty = false; h.wholeDelay = 0; h.wholeFail = false; h.convFail = false
    h.server = [A_IN, B_IN, A_DRAFT] })
  afterEach(() => { cleanup(); vi.useRealTimers() })
  const mount = async () => { const r = renderHook(() => useInbox()); await flush(); expect(h.full).toBe(1); return r }
  const thread = (r: { current: ReturnType<typeof useInbox> }, pid: string) => r.current.threads.find(t => t.prospect_id === pid)

  it('approve: re-reads that conversation with a sweep, no whole read, and the list shows the new state', async () => {
    const { result } = await mount()
    expect(thread(result, 'A')!.draft?.id).toBe('ad')
    h.server = [A_IN, B_IN, { ...A_DRAFT, approved_at: '2026-09-28T10:05:00Z' }]
    act(() => { result.current.refreshChanged(['A']) })
    await flush()
    expect(h.full).toBe(1)
    expect(h.convReads).toEqual([['A']])
    expect(h.sweeps.filter(x => x !== null)).toHaveLength(1)
    expect(thread(result, 'A')!.draft).toBeNull()
    expect(thread(result, 'A')!.messages.find(m => m.id === 'ad')!.approved_at).toBe('2026-09-28T10:05:00Z')
  })

  it('discard: a discarded draft leaves the thread, and a row gone from the view disappears (replace, not upsert)', async () => {
    const { result } = await mount()
    h.server = [A_IN, B_IN, { ...A_DRAFT, send_blocked_reason: 'discarded_in_inbox', send_blocked_at: '2026-09-28T10:05:00Z' }]
    act(() => { result.current.refreshChanged(['A']) })
    await flush()
    expect(thread(result, 'A')!.draft).toBeNull()
    h.server = [A_IN, B_IN]
    act(() => { result.current.refreshChanged(['A']) })
    await flush()
    expect(thread(result, 'A')!.messages.map(m => m.id)).toEqual(['a1'])
    expect(h.full).toBe(1)
  })

  it('the sweep carries what the write touched elsewhere (another conversation changed by a trigger)', async () => {
    const { result } = await mount()
    h.server = [A_IN, { ...B_IN, message_text: 'changed by a trigger' }, A_DRAFT]
    h.sweepIds = ['B']
    act(() => { result.current.refreshChanged(['A']) })
    await flush()
    expect(h.convReads).toEqual([['A', 'B']])
    expect(thread(result, 'B')!.last.message_text).toBe('changed by a trigger')
    expect(h.full).toBe(1)
  })

  it('a failed verb still ends on server truth: the conversation is re-read as the server holds it', async () => {
    const { result } = await mount()
    // The write did not land: the server still holds the pending draft.
    act(() => { result.current.refreshChanged(['A']) })
    await flush()
    expect(thread(result, 'A')!.draft?.id).toBe('ad')
    expect(result.current.error).toBeNull()
  })

  it('the read starts after the verb: readStartedAt moves past the write (optimistic patches made before it drop)', async () => {
    const { result } = await mount()
    const before = result.current.readStartedAt
    vi.setSystemTime(new Date('2026-09-28T10:06:00Z'))
    const patchAt = Date.now()
    act(() => { result.current.refreshChanged(['A']) })
    await flush()
    expect(result.current.readStartedAt).toBeGreaterThan(before)
    expect(result.current.readStartedAt).toBeGreaterThanOrEqual(patchAt)
  })

  it('two verbs in quick succession: both land, the second right after the first, still no whole read', async () => {
    const { result } = await mount()
    h.delay = 1000
    h.server = [A_IN, B_IN, { ...A_DRAFT, approved_at: '2026-09-28T10:05:00Z' }]
    act(() => { result.current.refreshChanged(['A']) })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) }) // A's read in flight
    const bDraft = out('bd', 'B', '2026-09-28T10:03:00+00:00', { send_blocked_reason: 'discarded_in_inbox', send_blocked_at: '2026-09-28T10:05:00Z' })
    h.server = [...h.server, bDraft]
    act(() => { result.current.refreshChanged(['B']) })
    await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
    expect(h.convReads).toEqual([['A'], ['B']])
    expect(h.full).toBe(1)
    expect(thread(result, 'A')!.draft).toBeNull()
    expect(thread(result, 'B')!.messages.map(m => m.id)).toContain('bd')
  })

  it('a verb during a whole read: the whole read lands, then the verb\'s conversation is re-read (one whole read only)', async () => {
    const { result } = await mount()
    h.wholeDelay = 1000
    act(() => { result.current.refresh() })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    h.server = [A_IN, B_IN, { ...A_DRAFT, approved_at: '2026-09-28T10:05:00Z' }]
    act(() => { result.current.refreshChanged(['A']) })
    await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
    expect(h.full).toBe(2)
    expect(h.convReads).toEqual([['A']])
    expect(thread(result, 'A')!.draft).toBeNull()
  })

  it('a verb queued behind a whole read that then fails takes the whole read again, never a narrow re-read over the failed list', async () => {
    const { result } = await mount()
    h.wholeDelay = 1000; h.wholeFail = true
    act(() => { result.current.refresh() })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    act(() => { result.current.refreshChanged(['A']) })
    await act(async () => { await vi.advanceTimersByTimeAsync(900) })
    expect(result.current.error).toBe('whole read failed')
    h.wholeFail = false
    await act(async () => { await vi.advanceTimersByTimeAsync(8000) })
    expect(h.convReads).toEqual([])
    expect(h.full).toBe(3)
    expect(result.current.error).toBeNull()
  })

  it('runs at once while the tab is hidden and while a field is focused (no coalesce, no typing hold)', async () => {
    const { result } = await mount()
    const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    const input = document.createElement('textarea'); document.body.appendChild(input); input.focus()
    act(() => { result.current.refreshChanged(['A']) })
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    expect(h.convReads).toEqual([['A']])
    input.blur(); input.remove(); vis.mockRestore()
  })

  it('falls back to the whole read when it cannot be trusted: no ids, or the last read failed', async () => {
    const { result } = await mount()
    act(() => { result.current.refreshChanged([]) })
    await flush()
    expect(h.full).toBe(2)
    h.convFail = true
    act(() => { result.current.refreshChanged(['A']) })
    await flush()
    expect(result.current.error).toBe('read failed')
    h.convFail = false
    act(() => { result.current.refreshChanged(['A']) })
    await flush()
    expect(h.full).toBe(3)
    expect(result.current.error).toBeNull()
  })

  it('pull-to-refresh / Retry (refresh) still read the whole view', async () => {
    const { result } = await mount()
    act(() => { result.current.refresh() })
    await flush()
    expect(h.full).toBe(2)
    expect(h.convReads).toEqual([])
  })

  it('a verb-only run does not start the background gap: a realtime change elsewhere still lands at the coalesce', async () => {
    const { result } = await mount()
    act(() => { result.current.refreshChanged(['A']) })
    await flush()
    h.server = [A_IN, { ...B_IN, message_text: 'edited' }, A_DRAFT]
    act(() => { h.handler!({ eventType: 'UPDATE', new: { id: 'b1', prospect_id: 'B', direction: 'inbound' }, old: { id: 'b1' } }) })
    await flush()
    expect(h.convReads).toEqual([['A'], ['B']])
    expect(thread(result, 'B')!.last.message_text).toBe('edited')
  })
})

