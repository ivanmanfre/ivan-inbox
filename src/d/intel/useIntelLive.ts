/* ==========================================================================
   src/d/intel/useIntelLive.ts: the one read behind the Intel desk
   (db/20261212 intel_desk_v1) with a saved copy for the first paint, plus
   the three loaders the library and the card pane take as props.
   Read only: nothing in this file writes a row.
   ========================================================================== */
import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { swrSafe } from '../../lib/swr'
import { withTimeout } from '../ui/timeout'
import { isDeskSnap } from './deskModel'
import type { CardDetail, DeskSnap, LibraryArgs, LibrarySnap, LoadCard, LoadLibrary, LoadNoteBody, NoteBody } from './types'

/** Also the bundle marker for the ship gate: keep this exact string. */
export const DESK_CACHE_KEY = 'intel-desk-v1'
const CACHE_MAX_AGE_MS = 24 * 60 * 60_000
const REFRESH_MS = 60_000

export type IntelLive = {
  snap: DeskSnap | null
  /** ms; from the saved copy until the first good read */
  syncedAt: number | null
  syncing: boolean
  /** the last read failed (function missing, error, bad shape, thrown) */
  failed: boolean
  refresh: () => void
}

function readSaved(): { value: DeskSnap; at: number } | null {
  try {
    const raw = localStorage.getItem(DESK_CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { value?: unknown; at?: unknown }
    if (!isDeskSnap(parsed?.value) || typeof parsed.at !== 'number') return null
    if (Date.now() - parsed.at > CACHE_MAX_AGE_MS) return null
    return { value: parsed.value, at: parsed.at }
  } catch {
    return null
  }
}

function writeSaved(value: DeskSnap, at: number) {
  try {
    const json = JSON.stringify({ value, at })
    // The saved-copy guard: a payload carrying a capability link is never stored.
    if (!swrSafe(json)) return
    localStorage.setItem(DESK_CACHE_KEY, json)
  } catch { /* private mode or a full store: the live read still paints */ }
}

export function useIntelLive(enabled: boolean = true): IntelLive {
  const [initial] = useState(() => (enabled ? readSaved() : null))
  const [snap, setSnap] = useState<DeskSnap | null>(initial?.value ?? null)
  const [syncedAt, setSyncedAt] = useState<number | null>(initial?.at ?? null)
  const [syncing, setSyncing] = useState(false)
  const [failed, setFailed] = useState(false)
  const inflight = useRef(false)
  const alive = useRef(true)

  const load = useCallback(async () => {
    if (!enabled || inflight.current) return
    inflight.current = true
    setSyncing(true)
    let good: DeskSnap | null = null
    try {
      // No read waits forever (ui/timeout): a request that never settles becomes a failed read, and the next ask reads again.
      const res = await withTimeout(supabase.rpc('intel_desk_v1'))
      if (!res.error && isDeskSnap(res.data)) good = res.data
    } catch {
      good = null
    }
    inflight.current = false
    if (!alive.current) return
    if (good) {
      const at = Date.now()
      setSnap(good)
      setSyncedAt(at)
      setFailed(false)
      writeSaved(good, at)
    } else {
      setFailed(true)
    }
    setSyncing(false)
  }, [enabled])

  useEffect(() => {
    alive.current = true
    if (!enabled) return () => { alive.current = false }
    void load()
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load()
    }, REFRESH_MS)
    return () => {
      alive.current = false
      window.clearInterval(timer)
    }
  }, [enabled, load])
  useOnFront(() => { void load() }, enabled)

  const refresh = useCallback(() => { void load() }, [load])
  return { snap, syncedAt, syncing, failed, refresh }
}

/** Runs `again` each time Ivan comes back: the app returns to the front (a visibility change to visible), or the
 *  window gets the focus. On the Mac the window stays visible while he works in a chat next to it, so coming back is
 *  a focus, not a visibility change. A pass is recorded in that chat: every list that shows a status reads again here. */
export function useOnFront(again: () => void, enabled: boolean = true): void {
  const run = useRef(again)
  useEffect(() => { run.current = again })
  useEffect(() => {
    if (!enabled) return
    const onFront = () => {
      if (document.visibilityState === 'visible') run.current()
    }
    document.addEventListener('visibilitychange', onFront)
    window.addEventListener('focus', onFront)
    return () => {
      document.removeEventListener('visibilitychange', onFront)
      window.removeEventListener('focus', onFront)
    }
  }, [enabled])
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function call(fn: string, args: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  try {
    const res = await withTimeout(supabase.rpc(fn, args))
    return !res.error && isObj(res.data) && res.data.v === 1 ? res.data : null
  } catch {
    return null
  }
}

/** intel_library_v1 with only the keys that are set. Null on any error. */
export const fetchLibrary: LoadLibrary = async (args: LibraryArgs) => {
  const p: Record<string, unknown> = {}
  if (args.scope) p.p_scope = args.scope
  if (args.status) p.p_status = args.status
  if (args.bucket) p.p_bucket = args.bucket
  if (args.kind) p.p_kind = args.kind
  if (args.notes) p.p_notes = true
  if (typeof args.limit === 'number') p.p_limit = args.limit
  if (typeof args.offset === 'number' && args.offset > 0) p.p_offset = args.offset
  const d = await call('intel_library_v1', p)
  return d && Array.isArray(d.rows) && isObj(d.facets) ? (d as unknown as LibrarySnap) : null
}

/** intel_card_v1. Null on any error. An unknown id answers a detail whose item is null.
 *  An id that is not a uuid (a hand-made link, an 8-character id from a copied list) is unknown too: the database
 *  would refuse the cast, and "Try again" could never work on it. */
export const fetchCard: LoadCard = async (id: string) => {
  if (!UUID.test(id)) return { v: 1, item: null, checks: [], notes: [], memory: [] }
  const d = await call('intel_card_v1', { p_id: id })
  return d && Array.isArray(d.checks) && Array.isArray(d.notes) && Array.isArray(d.memory) ? (d as unknown as CardDetail) : null
}

/** intel_note_body_v1 by note id or by memory path. Null on any error. */
export const fetchNoteBody: LoadNoteBody = async ask => {
  const d = await call('intel_note_body_v1', 'noteId' in ask ? { p_note_id: ask.noteId } : { p_memory_path: ask.memoryPath })
  return d && typeof d.found === 'boolean' ? (d as unknown as NoteBody) : null
}
