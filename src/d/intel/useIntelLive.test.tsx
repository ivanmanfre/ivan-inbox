// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { afterPassDesk, cardUnknown, cardVideo, dayOneDesk, libraryKept, noteBody } from './fixtures'
import hookSource from './useIntelLive.ts?raw'

type Res = { data: unknown; error: { code?: string; message: string } | null }
const h = vi.hoisted(() => ({
  calls: [] as { fn: string; args: unknown }[],
  next: null as null | ((fn: string, args: unknown) => Promise<unknown>),
}))

vi.mock('../../lib/supabase', () => ({
  supabase: {
    rpc: (fn: string, args?: unknown) => {
      h.calls.push({ fn, args })
      return h.next ? h.next(fn, args) : Promise.resolve({ data: null, error: { message: 'no answer set' } })
    },
  },
}))

const { DESK_CACHE_KEY, fetchCard, fetchLibrary, fetchNoteBody, useIntelLive, useOnFront } = await import('./useIntelLive')
const CARD_ID = 'aaaa0021-0000-4000-8000-000000000021'

const ok = (data: unknown): Promise<Res> => Promise.resolve({ data, error: null })
const bad = (code: string, message: string): Promise<Res> => Promise.resolve({ data: null, error: { code, message } })
const save = (value: unknown, at: number = Date.now() - 5000) => localStorage.setItem(DESK_CACHE_KEY, JSON.stringify({ value, at }))
const saved = (): { value: unknown; at: number } | null => {
  const raw = localStorage.getItem(DESK_CACHE_KEY)
  return raw ? JSON.parse(raw) : null
}
const deskCalls = () => h.calls.filter(c => c.fn === 'intel_desk_v1').length

beforeEach(() => {
  localStorage.clear()
  h.calls = []
  h.next = null
})
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('useIntelLive', () => {
  it('keeps the cache key the ship gate greps for', () => {
    expect(DESK_CACHE_KEY).toBe('intel-desk-v1')
  })

  it('paints the saved copy first, then a good read replaces it and is saved', async () => {
    const at = Date.now() - 5000
    save(afterPassDesk, at)
    let settle: (r: Res) => void = () => {}
    h.next = () => new Promise<Res>(r => { settle = r })
    const { result } = renderHook(() => useIntelLive())
    expect(result.current.snap).toEqual(afterPassDesk)
    expect(result.current.syncedAt).toBe(at)
    expect(result.current.failed).toBe(false)
    await waitFor(() => expect(result.current.syncing).toBe(true))
    await act(async () => { settle({ data: dayOneDesk, error: null }) })
    await waitFor(() => expect(result.current.snap).toEqual(dayOneDesk))
    expect(result.current.syncing).toBe(false)
    expect(result.current.failed).toBe(false)
    expect(result.current.syncedAt).toBeGreaterThan(at)
    expect(saved()?.value).toEqual(dayOneDesk)
    expect(h.calls).toEqual([{ fn: 'intel_desk_v1', args: undefined }])
  })

  it('a missing function (PGRST202) sets failed and leaves snap null', async () => {
    h.next = () => bad('PGRST202', 'Could not find the function public.intel_desk_v1 in the schema cache')
    const { result } = renderHook(() => useIntelLive(true))
    await waitFor(() => expect(result.current.failed).toBe(true))
    expect(result.current.snap).toBeNull()
    expect(result.current.syncedAt).toBeNull()
    expect(result.current.syncing).toBe(false)
    expect(saved()).toBeNull()
  })

  it('a failed read with a snap keeps the snap: an error, a thrown call and a bad shape', async () => {
    for (const answer of [
      () => bad('57014', 'canceling statement due to statement timeout'),
      () => Promise.reject(new Error('network down')),
      () => ok({ items: [], sources: [] }),
      () => ok(null),
    ]) {
      cleanup()
      const at = Date.now() - 5000
      save(dayOneDesk, at)
      h.next = answer
      const { result } = renderHook(() => useIntelLive())
      await waitFor(() => expect(result.current.failed).toBe(true))
      expect(result.current.snap).toEqual(dayOneDesk)
      expect(result.current.syncedAt).toBe(at)
      expect(saved()?.value).toEqual(dayOneDesk)
    }
  })

  it('a later good read clears failed', async () => {
    h.next = () => bad('500', 'boom')
    const { result } = renderHook(() => useIntelLive())
    await waitFor(() => expect(result.current.failed).toBe(true))
    h.next = () => ok(dayOneDesk)
    await act(async () => { result.current.refresh() })
    await waitFor(() => expect(result.current.failed).toBe(false))
    expect(result.current.snap).toEqual(dayOneDesk)
  })

  it('enabled=false reads nothing, not even the saved copy', async () => {
    save(dayOneDesk)
    h.next = () => ok(dayOneDesk)
    const { result } = renderHook(() => useIntelLive(false))
    await act(async () => { result.current.refresh() })
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')) })
    expect(h.calls).toHaveLength(0)
    expect(result.current.snap).toBeNull()
    expect(result.current.failed).toBe(false)
    expect(result.current.syncing).toBe(false)
  })

  it('a payload with a capability link in it is shown but never saved', async () => {
    const risky = { ...dayOneDesk, rows: [{ ...dayOneDesk.rows[0], what_new: 'See https://example.com/open?k=secret' }, ...dayOneDesk.rows.slice(1)] }
    h.next = () => ok(risky)
    const { result } = renderHook(() => useIntelLive())
    await waitFor(() => expect(result.current.snap).toEqual(risky))
    expect(result.current.failed).toBe(false)
    expect(saved()).toBeNull()
  })

  it('ignores a saved copy that is over 24 hours old or has the wrong shape', () => {
    h.next = () => new Promise<Res>(() => {})
    save(dayOneDesk, Date.now() - 25 * 3600_000)
    expect(renderHook(() => useIntelLive()).result.current.snap).toBeNull()
    cleanup()
    save({ items: [] })
    expect(renderHook(() => useIntelLive()).result.current.snap).toBeNull()
    cleanup()
    localStorage.setItem(DESK_CACHE_KEY, '{not json')
    expect(renderHook(() => useIntelLive()).result.current.snap).toBeNull()
  })

  it('reads again when the app comes back, one read at a time', async () => {
    let settle: (r: Res) => void = () => {}
    h.next = () => new Promise<Res>(r => { settle = r })
    const { result, unmount } = renderHook(() => useIntelLive())
    await waitFor(() => expect(deskCalls()).toBe(1))
    // A second ask while the first is still out does not start a second read.
    await act(async () => { result.current.refresh(); document.dispatchEvent(new Event('visibilitychange')) })
    expect(deskCalls()).toBe(1)
    await act(async () => { settle({ data: dayOneDesk, error: null }) })
    await waitFor(() => expect(result.current.snap).toEqual(dayOneDesk))
    h.next = () => ok(afterPassDesk)
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    await waitFor(() => expect(result.current.snap).toEqual(afterPassDesk))
    expect(deskCalls()).toBe(2)
    // Coming back to the window (a focus, with no visibility change) reads again too.
    h.next = () => ok(dayOneDesk)
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    await waitFor(() => expect(result.current.snap).toEqual(dayOneDesk))
    expect(deskCalls()).toBe(3)
    unmount()
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')) })
    expect(deskCalls()).toBe(3)
  })

  it('a read that never answers becomes a failed read after 12 s, and Try again really reads again', async () => {
    vi.useFakeTimers()
    h.next = () => new Promise<Res>(() => {})
    const { result } = renderHook(() => useIntelLive())
    expect(deskCalls()).toBe(1)
    expect(result.current.failed).toBe(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(11_000) })
    expect(result.current.failed).toBe(false)
    expect(result.current.syncing).toBe(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500) })
    expect(result.current.failed).toBe(true)
    expect(result.current.syncing).toBe(false)
    expect(result.current.snap).toBeNull()
    // The hung request no longer blocks the next ask: Try again sends a second read, and its answer paints.
    h.next = () => ok(dayOneDesk)
    await act(async () => { result.current.refresh(); await vi.advanceTimersByTimeAsync(0) })
    expect(deskCalls()).toBe(2)
    expect(result.current.failed).toBe(false)
    expect(result.current.snap).toEqual(dayOneDesk)
  })

  it('a hung refresh over a saved copy keeps the copy and says the read failed', async () => {
    vi.useFakeTimers()
    save(dayOneDesk)
    h.next = () => new Promise<Res>(() => {})
    const { result } = renderHook(() => useIntelLive())
    await act(async () => { await vi.advanceTimersByTimeAsync(12_500) })
    expect(result.current.failed).toBe(true)
    expect(result.current.snap).toEqual(dayOneDesk)
    // Coming back to the window reads again too: the latch is free.
    h.next = () => ok(afterPassDesk)
    await act(async () => { window.dispatchEvent(new Event('focus')); await vi.advanceTimersByTimeAsync(0) })
    expect(result.current.snap).toEqual(afterPassDesk)
    expect(result.current.failed).toBe(false)
  })

  it('useOnFront runs on a return to the app and on a window focus, and stops when unmounted or off', () => {
    const again = vi.fn()
    const on = renderHook(() => useOnFront(again))
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('focus'))
    expect(again).toHaveBeenCalledTimes(2)
    on.unmount()
    window.dispatchEvent(new Event('focus'))
    expect(again).toHaveBeenCalledTimes(2)
    const off = vi.fn()
    renderHook(() => useOnFront(off, false))
    window.dispatchEvent(new Event('focus'))
    expect(off).not.toHaveBeenCalled()
  })

  it('has no write path and does not sniff the client for the function', () => {
    const src: string = hookSource
    expect(src).toContain("DESK_CACHE_KEY = 'intel-desk-v1'")
    expect(src).not.toContain(['typeof', 'supabase.rpc'].join(' '))
    expect(src).not.toContain('rpcReady')
    expect(src).not.toMatch(/\.(from|update|insert|upsert|delete)\(/)
    expect(src.match(/intel_[a-z_]+_v1/g)?.every(fn => !fn.includes('record'))).toBe(true)
  })
})

describe('the three loaders', () => {
  it('fetchLibrary sends only the keys that are set', async () => {
    h.next = () => ok(libraryKept)
    expect(await fetchLibrary({})).toEqual(libraryKept)
    expect(await fetchLibrary({ scope: 'drops', status: 'open', bucket: 'none', kind: 'github', notes: true, limit: 1000, offset: 1000 })).toEqual(libraryKept)
    expect(await fetchLibrary({ scope: 'keeps', status: null, bucket: null, kind: null, notes: false, offset: 0 })).toEqual(libraryKept)
    expect(h.calls).toEqual([
      { fn: 'intel_library_v1', args: {} },
      { fn: 'intel_library_v1', args: { p_scope: 'drops', p_status: 'open', p_bucket: 'none', p_kind: 'github', p_notes: true, p_limit: 1000, p_offset: 1000 } },
      { fn: 'intel_library_v1', args: { p_scope: 'keeps' } },
    ])
  })
  it('fetchCard and fetchNoteBody pass the right argument', async () => {
    h.next = (fn: string) => ok(fn === 'intel_card_v1' ? cardVideo : noteBody)
    expect(await fetchCard('aaaa0021-0000-4000-8000-000000000021')).toEqual(cardVideo)
    expect(await fetchNoteBody({ noteId: 'n1' })).toEqual(noteBody)
    expect(await fetchNoteBody({ memoryPath: 'project/fixture-note.md' })).toEqual(noteBody)
    expect(h.calls).toEqual([
      { fn: 'intel_card_v1', args: { p_id: 'aaaa0021-0000-4000-8000-000000000021' } },
      { fn: 'intel_note_body_v1', args: { p_note_id: 'n1' } },
      { fn: 'intel_note_body_v1', args: { p_memory_path: 'project/fixture-note.md' } },
    ])
  })
  it('an unknown card is an answer, not a failure', async () => {
    h.next = () => ok(cardUnknown)
    expect(await fetchCard('bbbb9999-0000-4000-8000-000000009999')).toEqual(cardUnknown)
  })
  it('an id that is not a uuid is an unknown card, with no call the database would refuse', async () => {
    h.next = () => bad('22P02', 'invalid input syntax for type uuid')
    for (const id of ['nope', 'aaaa0021', '']) expect(await fetchCard(id)).toEqual(cardUnknown)
    expect(h.calls).toHaveLength(0)
  })
  it('a loader that never answers gives null after 12 s, so the failed state and its Try again show', async () => {
    vi.useFakeTimers()
    h.next = () => new Promise<Res>(() => {})
    const asks = [fetchLibrary({}), fetchCard(CARD_ID), fetchNoteBody({ noteId: 'n1' })]
    let done = 0
    for (const a of asks) void a.then(() => { done += 1 })
    await vi.advanceTimersByTimeAsync(11_000)
    expect(done).toBe(0)
    await vi.advanceTimersByTimeAsync(1_500)
    expect(await Promise.all(asks)).toEqual([null, null, null])
  })
  it('each answers null on an error, a thrown call or a bad shape', async () => {
    for (const answer of [() => bad('PGRST202', 'missing'), () => Promise.reject(new Error('down')), () => ok([]), () => ok({ v: 2 })]) {
      h.next = answer
      expect(await fetchLibrary({})).toBeNull()
      expect(await fetchCard(CARD_ID)).toBeNull()
      expect(await fetchNoteBody({ noteId: 'x' })).toBeNull()
    }
  })
})
