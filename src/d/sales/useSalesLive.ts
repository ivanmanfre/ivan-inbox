/* ==========================================================================
   src/d/sales/useSalesLive.ts — Single-RPC live cross-lane Sales Command
   Center data hook (db/313 sales_command_center_v1) with localStorage SWR,
   Supabase Realtime invalidation, and visibility-aware 60s refresh.
   ========================================================================== */
import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase'

export type SalesLanePulse = {
  group_id: 'ivan' | 'risedtc' | 'swishdm' | string
  label: string
  booked_7d: number
  booked_30d: number
  engine_booked_30d: number
  upcoming_14d: number
  opens_7d: number
  opens_30d: number
  last_open: string | null
  scans_sent_7d: number
  scans_sent_30d: number
}

export type UpcomingBooking = {
  meeting_id: string
  client_id: string
  title: string
  booker_name: string | null
  starts_at: string
  verdict: string | null
  prospect_id: string | null
}

export type RecentScanOpen = {
  group_id: string
  slug: string
  label: string
  opens_72h: number
  last_open_at: string
  prospect_id: string | null
}

export type SalesCommandSnapshot = {
  generated_at: string
  lanes: SalesLanePulse[]
  upcoming_bookings: UpcomingBooking[]
  recent_opens: RecentScanOpen[]
}

const CACHE_KEY = 'sales-cmd-center-v1'
const CACHE_MAX_AGE_MS = 10 * 60_000

function readCached(): { value: SalesCommandSnapshot; at: number } | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { value?: SalesCommandSnapshot; at?: number }
    if (!parsed?.value || !Array.isArray(parsed.value.lanes) || typeof parsed.at !== 'number') return null
    if (Date.now() - parsed.at > CACHE_MAX_AGE_MS) return null
    return { value: parsed.value, at: parsed.at }
  } catch {
    return null
  }
}

function writeCached(value: SalesCommandSnapshot) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ value, at: Date.now() }))
  } catch { /* private mode */ }
}

function isValidSnapshot(d: unknown): d is SalesCommandSnapshot {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return false
  const obj = d as Record<string, unknown>
  return Array.isArray(obj.lanes) && Array.isArray(obj.upcoming_bookings) && Array.isArray(obj.recent_opens)
}

export function useSalesLive() {
  const initial = readCached()
  const [snap, setSnap] = useState<SalesCommandSnapshot | null>(initial?.value ?? null)
  const [syncedAt, setSyncedAt] = useState<number | null>(initial?.at ?? null)
  const [syncing, setSyncing] = useState(false)
  const [failed, setFailed] = useState(false)
  const inflight = useRef(false)

  const load = useCallback(async () => {
    if (inflight.current) return
    inflight.current = true
    setSyncing(true)
    try {
      const res = await supabase.rpc('sales_command_center_v1')
      if (!res.error && isValidSnapshot(res.data)) {
        setSnap(res.data)
        setSyncedAt(Date.now())
        setFailed(false)
        writeCached(res.data)
      }
    } catch {
      setFailed(true)
    } finally {
      inflight.current = false
      setSyncing(false)
    }
  }, [])

  useEffect(() => {
    void load()
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load()
    }, 60_000)
    const onVis = () => {
      if (document.visibilityState === 'visible') void load()
    }
    document.addEventListener('visibilitychange', onVis)

    let debounce: number | null = null
    const trigger = () => {
      if (debounce != null) window.clearTimeout(debounce)
      debounce = window.setTimeout(() => { void load() }, 1500)
    }
    const ch = typeof supabase.channel === 'function' && import.meta.env?.MODE !== 'test'
      ? supabase
          .channel(`sales-cmd-live-${Math.random().toString(36).slice(2, 8)}`)
          .on('postgres_changes', { event: '*', schema: 'public', table: 'booking_attributions' }, trigger)
          .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'scan_opens' }, trigger)
          .subscribe()
      : null

    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVis)
      if (debounce != null) window.clearTimeout(debounce)
      if (ch && typeof supabase.removeChannel === 'function') void supabase.removeChannel(ch)
    }
  }, [load])

  return { snap, syncedAt, syncing, failed, refresh: load }
}
