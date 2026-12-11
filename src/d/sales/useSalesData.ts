import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { fetchPackIndex, fetchWeekEvents, subscribePacks, type SalesPack, type WeekEvent } from '../../lib/salesPacks'
import { fetchCalls, type CallRow } from '../../lib/transcripts'
import { supabase } from '../../lib/supabase'
import { dayKey, weekWindow } from '../../wb/sales/match'
import { recall, remember } from '../../lib/pageMemo'

const eventsKey = (from: Date, to: Date) => `sales:events:${from.toISOString()}:${to.toISOString()}`
const PACKS_KEY = 'sales:packs'
const CALLS_KEY = 'sales:calls'
const SWR_EVENTS = 'sales-swr-events-v1'
const SWR_PACKS = 'sales-swr-packs-v1'
const SWR_CALLS = 'sales-swr-calls-v1'
const SWR_MAX_MS = 20 * 60_000
const emptyOverKnown = <T,>(rows: T[], known: T[]) => rows.length === 0 && known.length > 0

function readSwr<T>(key: string, tag?: string): T | null {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { v?: T; at?: number; tag?: string }
    if (!parsed?.v || typeof parsed.at !== 'number') return null
    if (tag && parsed.tag !== tag) return null
    if (Date.now() - parsed.at > SWR_MAX_MS) return null
    return parsed.v
  } catch { return null }
}

function writeSwr<T>(key: string, v: T, tag?: string) {
  try { localStorage.setItem(key, JSON.stringify({ v, at: Date.now(), tag })) } catch { /* quota/private */ }
}

// The three Sales reads, independent: one failing never blanks the other two,
// and each says so on its own. Read-only. The clock ticks every 30 s so Join
// lights inside the hour; the fortnight moves only when the Warsaw day does.
export type ReadState = 'loading' | 'ok' | 'failed'

export function useSalesData() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 30_000); return () => clearInterval(t) }, [])
  const today = dayKey(now)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const week = useMemo(() => weekWindow(new Date()), [today])
  const weekTag = eventsKey(week.from, week.to)
  const [events, setEvents] = useState<WeekEvent[]>(() => recall<WeekEvent[]>(weekTag)?.value ?? readSwr<WeekEvent[]>(SWR_EVENTS, weekTag) ?? [])
  const [packs, setPacks] = useState<SalesPack[]>(() => recall<SalesPack[]>(PACKS_KEY)?.value ?? readSwr<SalesPack[]>(SWR_PACKS) ?? [])
  const [calls, setCalls] = useState<CallRow[]>(() => recall<CallRow[]>(CALLS_KEY)?.value ?? readSwr<CallRow[]>(SWR_CALLS) ?? [])
  const [ev, setEv] = useState<ReadState>(() => (recall(weekTag) || readSwr(SWR_EVENTS, weekTag)) ? 'ok' : 'loading')
  const [pk, setPk] = useState<ReadState>(() => (recall(PACKS_KEY) || readSwr(SWR_PACKS)) ? 'ok' : 'loading')
  const [cl, setCl] = useState<ReadState>(() => (recall(CALLS_KEY) || readSwr(SWR_CALLS)) ? 'ok' : 'loading')
  const [saved, setSaved] = useState(() => ({ events: Boolean(recall(weekTag) || readSwr(SWR_EVENTS, weekTag)), packs: Boolean(recall(PACKS_KEY) || readSwr(SWR_PACKS)), calls: Boolean(recall(CALLS_KEY) || readSwr(SWR_CALLS)) }))
  const [evErr, setEvErr] = useState('')
  const rows = useRef({ packs, calls })
  const activeWeek = useRef(eventsKey(week.from, week.to))
  const [reads, setReads] = useState(0)
  const retry = useCallback(() => setReads(n => n + 1), [])
  const readAt = useRef(0)
  // Back on the screen after five minutes away = read again, quietly (today's
  // Sales): a booking or a new transcript lands without a Retry.
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'visible' && readAt.current > 0 && Date.now() - readAt.current > 5 * 60_000) setReads(n => n + 1)
    }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [])

  useEffect(() => {
    let active = true
    const key = eventsKey(week.from, week.to)
    if (activeWeek.current !== key) {
      activeWeek.current = key
      const seeded = recall<WeekEvent[]>(key)
      setEvents(seeded?.value ?? [])
      setEv(seeded ? 'ok' : 'loading')
      setSaved(s => ({ ...s, events: Boolean(seeded) }))
    }
    void fetchWeekEvents(week.from, week.to).then(value => {
      if (!active) return
      readAt.current = Date.now()
      setEvents(value); setEv('ok'); setEvErr(''); setSaved(s => ({ ...s, events: false })); remember(key, value); writeSwr(SWR_EVENTS, value, key)
    }).catch(reason => {
      if (!active) return
      readAt.current = Date.now()
      setEv('failed'); setEvErr(reason instanceof Error ? reason.message : String(reason?.message ?? reason))
    })
    void fetchPackIndex().then(value => {
      if (!active) return
      readAt.current = Date.now()
      if (emptyOverKnown(value, rows.current.packs)) { setPk('failed'); return }
      rows.current.packs = value; setPacks(value); setPk('ok'); setSaved(s => ({ ...s, packs: false })); remember(PACKS_KEY, value); writeSwr(SWR_PACKS, value)
    }).catch(() => { if (active) { readAt.current = Date.now(); setPk('failed') } })
    void fetchCalls().then(value => {
      if (!active) return
      readAt.current = Date.now()
      if (emptyOverKnown(value, rows.current.calls)) { setCl('failed'); return }
      rows.current.calls = value; setCalls(value); setCl('ok'); setSaved(s => ({ ...s, calls: false })); remember(CALLS_KEY, value); writeSwr(SWR_CALLS, value)
    }).catch(() => { if (active) { readAt.current = Date.now(); setCl('failed') } })
    let packDebounce: number | null = null
    const off = subscribePacks(() => {
      if (packDebounce != null) window.clearTimeout(packDebounce)
      packDebounce = window.setTimeout(() => {
        fetchPackIndex().then(r => {
          if (!active) return
          if (emptyOverKnown(r, rows.current.packs)) { setPk('failed'); return }
          rows.current.packs = r; setPacks(r); setPk('ok'); setSaved(s => ({ ...s, packs: false })); remember(PACKS_KEY, r); writeSwr(SWR_PACKS, r)
        }).catch(() => { if (active) setPk('failed') })
      }, 900)
    })
    let liveDebounce: number | null = null
    const bumpLive = () => {
      if (liveDebounce != null) window.clearTimeout(liveDebounce)
      liveDebounce = window.setTimeout(() => { if (active) setReads(n => n + 1) }, 1400)
    }
    const ch = typeof supabase.channel === 'function' && import.meta.env?.MODE !== 'test'
      ? supabase
          .channel(`sales-core-live-${Math.random().toString(36).slice(2, 8)}`)
          .on('postgres_changes', { event: '*', schema: 'public', table: 'calendar_events' }, bumpLive)
          .on('postgres_changes', { event: '*', schema: 'public', table: 'transcripts' }, bumpLive)
          .subscribe()
      : null
    return () => {
      active = false
      if (packDebounce != null) window.clearTimeout(packDebounce)
      if (liveDebounce != null) window.clearTimeout(liveDebounce)
      off()
      if (ch && typeof supabase.removeChannel === 'function') void supabase.removeChannel(ch)
    }
  }, [week, reads])

  return { now, week, events, packs, calls, state: { events: ev, packs: pk, calls: cl }, saved, eventsError: evErr, retry }
}
