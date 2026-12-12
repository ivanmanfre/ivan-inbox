/* ==========================================================================
   src/d/content/useContentRunway.ts — Single-RPC live Cross-Lane Content
   Runway & unified counts hook (db/313, db/20261212c content_runway_live_v1) with
   localStorage SWR and 60s visibility-aware refresh.
   ========================================================================== */
import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase'
import type { Lane } from './model'

export type LaneRunway = {
  lane: Lane
  label: string
  target_week: number
  review_waiting: number
  on_board_review: number
  this_week: number
  next_week: number
  next_week_gap: number
  runway_until: string | null
  undated_posts: number
  undated_lm_promos: number
  lm_waiting: number
  /** Posts of another seat on this client (SwishDM: Zeke) dated next week. Never part of next_week. */
  other_seat_next_week?: number
  other_seat_label?: string | null
}

export type ContentRunwaySnapshot = {
  generated_at: string
  today_warsaw: string
  lanes: LaneRunway[]
  lm_waiting_total: number
}

const CACHE_KEY = 'content-runway-live-v1'
const MAX_AGE_MS = 10 * 60_000

function readCache(): { v: ContentRunwaySnapshot; at: number } | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw) return null
    const p = JSON.parse(raw) as { v?: ContentRunwaySnapshot; at?: number }
    if (!p?.v || !Array.isArray(p.v.lanes) || typeof p.at !== 'number') return null
    if (Date.now() - p.at > MAX_AGE_MS) return null
    return { v: p.v, at: p.at }
  } catch { return null }
}

function writeCache(v: ContentRunwaySnapshot) {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify({ v, at: Date.now() })) } catch { /* private */ }
}

function isSnap(d: unknown): d is ContentRunwaySnapshot {
  return Boolean(d && typeof d === 'object' && !Array.isArray(d) && Array.isArray((d as Record<string, unknown>).lanes))
}

export function useContentRunway() {
  const cached = readCache()
  const [snap, setSnap] = useState<ContentRunwaySnapshot | null>(cached?.v ?? null)
  const [syncedAt, setSyncedAt] = useState<number | null>(cached?.at ?? null)
  const [syncing, setSyncing] = useState(false)
  const inflight = useRef(false)

  const refresh = useCallback(async () => {
    if (inflight.current || typeof supabase.rpc !== 'function') return
    inflight.current = true
    setSyncing(true)
    try {
      const res = await supabase.rpc('content_runway_live_v1')
      if (!res.error && isSnap(res.data)) {
        setSnap(res.data)
        setSyncedAt(Date.now())
        writeCache(res.data)
      }
    } catch { /* fallback silently to local data */ } finally {
      inflight.current = false
      setSyncing(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
    const t = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh()
    }, 60_000)
    const onVis = () => { if (document.visibilityState === 'visible') void refresh() }
    document.addEventListener('visibilitychange', onVis)
    return () => {
      window.clearInterval(t)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [refresh])

  return { snap, syncedAt, syncing, refresh }
}
