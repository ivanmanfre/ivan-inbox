import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { fetchSystemAlerts, shapeAlerts, type AlertGroup, type SystemAlert } from '../../lib/systemAlerts'
import { SEATS, isStudioSeat, seatOf, type Seat, type SeatNumbers } from '../seats'
import { fetchBellCounts, type BellCounts } from './bell'
import { fetchContentWaiting } from './content'
import { countDmSeat, fetchDmSeatCount, type DmSeatCount } from './dmDrafts'
import { useDInboxMaybe } from './inbox'
import { fetchAutomationHealth, fetchCallsToday, fetchMagnetsReview, type AutomationHealth } from './glance'
import { fetchNextCall, type NextCall } from './nextCall'
import { supabase } from '../../lib/supabase'
import { fetchOpsWaiting } from './ops'
import { ReadTimeout, RETRY_MS, withTimeout } from '../ui/timeout'
import { ALL_SEAT_KEYS, isSplitTenant, seatKeyOf, tenantOf, threadStart, type SeatKey } from '../seatGroups'
import { refreshOwners, useSeatGroups, type SeatGroupsState } from '../useSeatGroups'
import type { Thread } from '../../lib/inbox'

// ---------------------------------------------------------------------------
// THE FRAME'S NUMBERS. One provider, mounted once by the Shell, read by the
// left panel, the dock, the bell and any page that wants the same number in its
// own headline (so the panel and the page can never disagree).
//
// Every slice is honest about itself: `value` null + `failed` false = not read
// yet, `failed` true = the last read failed (the last good value, if any, stays
// in `value` and the UI marks it). Seats are separate reads and separate
// numbers: one seat's failed read never blanks another seat.
//
// Re-read on mount, on focus / visible, every 3 minutes, when the service
// worker posts a push, on `refresh()` (a page calls it after a verb that
// changes a count, e.g. after sending a DM: `refresh('dms')`), and LIVE: a
// change on ops_drafts / carousel_drafts / lm_drafts_v2 / system_alerts
// (today's realtime channels) re-reads that count within 1.5 s, so a verb on
// any page moves the numbers without waiting for the poll.
//
// SAVED COPY: the last good value of every slice is kept on the device and
// painted on a cold boot with its own time (`at`), so the panel never opens on
// "…" when it has read before. A saved value is never newer than its stamp.
// Such a slice carries `saved: true` until the first live answer replaces it, so a
// page can tell "read" from "painted from the device" (Home never counts a saved copy).
// ---------------------------------------------------------------------------

export type Slice<T> = { value: T | null; failed: boolean; at: number | null; saved?: true }

export type SystemAlertsRead = { rows: SystemAlert[]; groups: AlertGroup[]; critical: number }

export type CountKey = 'dms' | 'content' | 'ops' | 'nextCall' | 'bell' | 'alerts' | 'health' | 'magnets' | 'calls'

export type FrameCounts = {
  dms: Record<Seat, Slice<DmSeatCount>>
  /** The same DM numbers per LinkedIn seat (seatGroups): equal to `dms` for a one-seat tenant; a split
   *  tenant (SwishDM: Jonathan + Zeke) is counted off the frame's inbox by owner, unknown until it can be. */
  dmsKey: Record<SeatKey, Slice<DmSeatCount>>
  content: Record<Seat, Slice<number>>
  ops: Slice<Record<Seat, number>>
  nextCall: Slice<NextCall>
  bell: Slice<BellCounts>
  alerts: Slice<SystemAlertsRead>
  /** Automation health (today's Workflows row): corroborated failures + the rest in 7 days. */
  health: Slice<AutomationHealth>
  /** Lead magnets at review, every lane. */
  magnets: Slice<number>
  /** Sales: calls today that have not started. */
  calls: Slice<number>
  refresh: (what?: CountKey | CountKey[]) => void
}

const EMPTY = <T,>(): Slice<T> => ({ value: null, failed: false, at: null })

const POLL_MS = 3 * 60_000
const ALL: CountKey[] = ['dms', 'content', 'ops', 'nextCall', 'bell', 'alerts', 'health', 'magnets', 'calls']
const SAVED = 'd-frame-counts-v1'
const LIVE_MS = 1500
/** On open over saved DM numbers, the per-seat read waits this long for the inbox to cover them (its slowest place starts at 9 s). */
export const DMS_FIRST_WAIT_MS = 12_000

type Saved = Partial<Record<string, Slice<unknown>>>

function readSaved(): Saved {
  try { return JSON.parse(localStorage.getItem(SAVED) ?? '{}') as Saved } catch { return {} }
}

/** A saved slice, painted as not-failed with its own stamp and marked `saved`; a missing one is "not read yet". */
function seed<T>(saved: Saved, key: string): Slice<T> {
  const s = saved[key]
  return s && s.value != null && s.at != null ? { value: s.value as T, failed: false, at: s.at, saved: true } : EMPTY<T>()
}

const Ctx = createContext<FrameCounts | null>(null)

export type Readers = {
  dm: (s: Seat) => Promise<DmSeatCount>
  content: (s: Seat) => Promise<number>
  ops: () => Promise<Record<Seat, number>>
  nextCall: () => Promise<NextCall>
  bell: () => Promise<BellCounts>
  alerts: () => Promise<SystemAlertsRead>
  health: () => Promise<AutomationHealth>
  magnets: () => Promise<number>
  calls: () => Promise<number>
}

async function readAlerts(): Promise<SystemAlertsRead> {
  const rows = await fetchSystemAlerts(100)
  const groups = shapeAlerts(rows)
  return { rows, groups, critical: groups.filter(g => g.severity === 'critical').length }
}

const LIVE: Readers = {
  dm: s => fetchDmSeatCount(s),
  content: s => fetchContentWaiting(s),
  ops: () => fetchOpsWaiting(),
  nextCall: () => fetchNextCall(),
  bell: () => fetchBellCounts(),
  alerts: readAlerts,
  health: () => fetchAutomationHealth(),
  magnets: () => fetchMagnetsReview(),
  calls: () => fetchCallsToday(),
}

export function FrameCountsProvider({ children, readers = LIVE, savedSeed }: { children: ReactNode; readers?: Readers; savedSeed?: Saved }) {
  const live = readers === LIVE
  const [saved] = useState<Saved>(() => savedSeed ?? (live ? readSaved() : {}))
  const [dms, setDms] = useState(() => ({ ivan: seed<DmSeatCount>(saved, 'dms:ivan'), risedtc: seed<DmSeatCount>(saved, 'dms:risedtc'), arch: seed<DmSeatCount>(saved, 'dms:arch') , swishdm: seed<DmSeatCount>(saved, 'dms:swishdm'), anna: seed<DmSeatCount>(saved, 'dms:anna'), leah: seed<DmSeatCount>(saved, 'dms:leah')}))
  const [content, setContent] = useState(() => ({ ivan: seed<number>(saved, 'content:ivan'), risedtc: seed<number>(saved, 'content:risedtc'), arch: seed<number>(saved, 'content:arch') , swishdm: seed<number>(saved, 'content:swishdm'), anna: EMPTY<number>(), leah: EMPTY<number>()}))
  const [ops, setOps] = useState(() => seed<Record<Seat, number>>(saved, 'ops'))
  const [nextCall, setNextCall] = useState(() => seed<NextCall>(saved, 'nextCall'))
  const [bell, setBell] = useState(() => seed<BellCounts>(saved, 'bell'))
  const [alerts, setAlerts] = useState(EMPTY<SystemAlertsRead>)
  const [health, setHealth] = useState(() => seed<AutomationHealth>(saved, 'health'))
  const [magnets, setMagnets] = useState(() => seed<number>(saved, 'magnets'))
  const [calls, setCalls] = useState(() => seed<number>(saved, 'calls'))
  // The frame inbox's scope when the frame opened (counts/inbox): 'all' = opened on the DMs page.
  const openScope = useDInboxMaybe()?.scope
  const inboxScope = useRef(openScope ?? 'all')
  // One read in flight per key: a focus event during a slow read does not
  // stack a second one on the database.
  const busy = useRef(new Set<string>())
  const pending = useRef(new Map<string, () => void>())
  const alive = useRef(true)
  // Set on every mount, not only the first: StrictMode's rehearsal unmount runs
  // the cleanup once, and a flag left false would drop every read that lands.
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  // A failed or timed-out read tries again quietly after RETRY_MS, one timer per key.
  const retries = useRef(new Map<string, number>())
  useEffect(() => () => { for (const t of retries.current.values()) window.clearTimeout(t); retries.current.clear() }, [])

  // `soft`: a return-to-app or poll caller (the visibilitychange + focus pair fires both within ms): a key that is
  // already being read is skipped, not queued, because the read in flight answers the same question. Explicit
  // refreshes, realtime nudges and pushes stay hard: they queue, so a write is never missed.
  const run = useCallback(function go<T>(key: string, read: () => Promise<T>, set: (f: (prev: Slice<T>) => Slice<T>) => void, soft = false) {
    if (busy.current.has(key)) { if (!soft) pending.current.set(key, () => go(key, read, set)); return }
    busy.current.add(key)
    // No read waits forever: past READ_TIMEOUT_MS it counts as failed (the UI
    // says "could not read" with Retry) and busy is released for the retry.
    withTimeout(read()).then(
      v => {
        if (!alive.current) return
        const slice = { value: v, failed: false, at: Date.now() }
        set(() => slice)
        // System alerts carry bodies; every other slice is a few numbers.
        if (live && key !== 'alerts') {
          try { localStorage.setItem(SAVED, JSON.stringify({ ...readSaved(), [key]: slice })) } catch { /* full or private */ }
        }
      },
      (e: unknown) => {
        if (e instanceof ReadTimeout) console.warn(`[d] ${key} count read: ${e.message}`)
        else console.error(`[d] ${key} count read failed`, e)
        if (!alive.current) return
        set(prev => ({ ...prev, failed: true }))
        if (!retries.current.has(key)) {
          retries.current.set(key, window.setTimeout(() => {
            retries.current.delete(key)
            if (alive.current) go(key, read, set)
          }, RETRY_MS))
        }
      },
    ).finally(() => {
      busy.current.delete(key)
      const next = pending.current.get(key)
      pending.current.delete(key)
      next?.()
    })
  }, [live])

  // True while the frame's ONE inbox has rows: the DMs numbers shown are then counted off that
  // list (dmsLive below), so the per-seat read would only re-read inbox_messages_v for a value
  // nobody sees (2026-09-29, CB-24: ~14 view requests every 3 min on an idle app).
  const inboxCovers = useRef(false)
  const readKeys = useCallback((what: CountKey | CountKey[] | undefined, soft: boolean) => {
    const keys = what == null ? ALL : Array.isArray(what) ? what : [what]
    for (const k of keys) {
      if (k === 'dms' && !inboxCovers.current) for (const s of SEATS) run(`dms:${s}`, () => readers.dm(s), f => setDms(p => ({ ...p, [s]: f(p[s]) })), soft)
      if (k === 'content') for (const s of SEATS.filter(s => !isStudioSeat(s))) run(`content:${s}`, () => readers.content(s), f => setContent(p => ({ ...p, [s]: f(p[s]) })), soft)
      if (k === 'ops') run('ops', readers.ops, setOps, soft)
      if (k === 'nextCall') run('nextCall', readers.nextCall, setNextCall, soft)
      if (k === 'bell') run('bell', readers.bell, setBell, soft)
      if (k === 'alerts') run('alerts', readers.alerts, setAlerts, soft)
      if (k === 'health') run('health', readers.health, setHealth, soft)
      if (k === 'magnets') run('magnets', readers.magnets, setMagnets, soft)
      if (k === 'calls') run('calls', readers.calls, setCalls, soft)
    }
  }, [run, readers])
  const refresh = useCallback((what?: CountKey | CountKey[]) => readKeys(what, false), [readKeys])
  const refreshSoft = useCallback(() => readKeys(undefined, true), [readKeys])

  useEffect(() => {
    // 2026-11-15 speed review: the DM numbers come off the frame's inbox once it lands, and with the
    // inbox's warm start that is a few seconds after open. A device that already shows saved numbers
    // waits DMS_FIRST_WAIT_MS before the per-seat read (~1 MB, the first-rows RPC) and skips it when
    // the inbox covers the numbers by then. A device with nothing saved reads at once, as before.
    // 2026-11-17 speed pass: only an open ON the DMs page waits (its inbox may warm-start from the
    // snapshot). Off it the inbox reads the Needs-you conversations itself, a few seconds in, and
    // takes this read's first-rows answer (lib/firstRows reuse) instead of a second one; the wait
    // used to hold Home's queue on "Reading what needs you" for the full 12 s on every reopen.
    const dmsSaved = SEATS.some(s => saved[`dms:${s}`]?.value != null) && inboxScope.current === 'all'
    refresh(dmsSaved ? ALL.filter(k => k !== 'dms') : undefined)
    const firstDms = dmsSaved ? window.setTimeout(() => refresh('dms'), DMS_FIRST_WAIT_MS) : null
    const onVisible = () => { if (document.visibilityState === 'visible') refreshSoft() }
    const onFocus = () => refreshSoft()
    const onSw = (e: MessageEvent) => {
      if ((e.data as { type?: string } | undefined)?.type === 'push') refresh(['bell', 'dms', 'alerts'])
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onFocus)
    navigator.serviceWorker?.addEventListener?.('message', onSw)
    const t = window.setInterval(refreshSoft, POLL_MS)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onFocus)
      navigator.serviceWorker?.removeEventListener?.('message', onSw)
      window.clearInterval(t)
      if (firstDms !== null) window.clearTimeout(firstDms)
    }
  }, [refresh, refreshSoft, saved])

  // The count query finds the earliest expiry across every open row, including
  // rows already read and rows outside the feed's 200-row window.
  useEffect(() => {
    const at = bell.value?.nextExpiryAt
    if (!at) return
    const delay = Math.max(1, Date.parse(at) - Date.now() + 1)
    const timer = window.setTimeout(() => refresh('bell'), delay)
    return () => window.clearTimeout(timer)
  }, [bell.value?.nextExpiryAt, refresh])

  // LIVE: today's realtime tables, one coalesced re-read per count.
  useEffect(() => {
    if (!live) return
    const due = new Map<CountKey, number>()
    const nudge = (k: CountKey) => () => {
      if (due.has(k)) return
      due.set(k, window.setTimeout(() => { due.delete(k); refresh(k) }, LIVE_MS))
    }
    const ch = supabase.channel(`d-frame-counts:${Math.random().toString(36).slice(2)}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'ops_drafts' }, nudge('ops'))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'carousel_drafts' }, nudge('content'))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'lm_drafts_v2' }, nudge('magnets'))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'system_alerts' }, nudge('alerts'))
      .subscribe()
    return () => { for (const t of due.values()) window.clearTimeout(t); void supabase.removeChannel(ch) }
  }, [live, refresh])

  // DMs from the frame's ONE inbox (today's badge came off the same list), per seat,
  // live with its realtime channel and painted from its saved copy. The small
  // per-seat read above stays the answer until the inbox has rows, and when it fails.
  const inbox = useDInboxMaybe()
  const inboxThreads = inbox?.threads
  // Only a live read that has not since failed counts. A saved copy, or a failed read, falls back to the small per-seat reads.
  // `liveAt`: off the DMs page the inbox holds the Needs-you conversations only, which is every thread these numbers count.
  const inboxLive = inbox?.liveAt ?? inbox?.loadedAt
  const inboxAt = inboxLive && !inbox?.error ? Date.parse(inboxLive) : null
  const dmsLive = useMemo(() => {
    if (!inboxThreads || inboxThreads.length === 0 || inboxAt == null || !Number.isFinite(inboxAt)) return null
    const now = Date.now()
    const one = (s: Seat): Slice<DmSeatCount> => ({ value: countDmSeat(inboxThreads, s, now), failed: false, at: inboxAt })
    return { ivan: one('ivan'), risedtc: one('risedtc'), arch: one('arch') , swishdm: one('swishdm'), anna: one('anna'), leah: one('leah')}
  }, [inboxThreads, inboxAt])
  useEffect(() => {
    const was = inboxCovers.current
    inboxCovers.current = dmsLive != null
    if (was && dmsLive == null) refresh('dms')
  }, [dmsLive, refresh])

  const sg = useSeatGroups()
  const dmsKey = useMemo(() => splitDms(dmsLive ?? dms, dmsLive ? inboxThreads ?? null : null, sg, Date.now()), [dmsLive, dms, inboxThreads, sg])
  // A split client's conversation newer than the ownership read stays unresolved: read ownership again (at most
  // every 30 s; the store shares one request in flight).
  useEffect(() => {
    if (!inboxThreads?.length || !sg.on) return
    const asOf = sg.own.asOf
    if (asOf != null && Date.now() - asOf < 30_000) return
    const stale = inboxThreads.some(t => { const s = seatOf(t.client_id); if (!s || !isSplitTenant(sg.groups, s)) return false; const st = threadStart(t); return !sg.own.known || (st != null && asOf != null && Date.parse(st) > asOf) })
    if (stale) void refreshOwners()
  }, [inboxThreads, sg.on, sg.own, sg.groups])
  const value = useMemo<FrameCounts>(
    () => ({ dms: dmsLive ?? dms, dmsKey, content, ops, nextCall, bell, alerts, health, magnets, calls, refresh }),
    [dmsLive, dms, dmsKey, content, ops, nextCall, bell, alerts, health, magnets, calls, refresh],
  )
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

/** Per LinkedIn seat. A one-seat tenant is its tenant's slice. A split tenant's seats (SwishDM: Jonathan, Zeke) are
 *  counted off the live inbox threads by proven owner, and only when ownership covers every conversation of that
 *  tenant on the list: one unresolved conversation (owner not read, evidence in conflict, or newer than the read)
 *  makes every seat of the tenant unknown. Never the tenant's number under one seat, never a guessed 0. */
export function splitDms(base: Record<Seat, Slice<DmSeatCount>>, liveThreads: Thread[] | null, sg: Pick<SeatGroupsState, 'groups' | 'own' | 'ownersFailed'>, now: number): Record<SeatKey, Slice<DmSeatCount>> {
  const out = {} as Record<SeatKey, Slice<DmSeatCount>>
  const slots = new Map<string, ReturnType<typeof seatKeyOf>>()
  const slotOf = (t: Thread) => { let v = slots.get(t.prospect_id); if (v === undefined) { v = seatKeyOf({ client_id: t.client_id, prospect_id: t.prospect_id, startedAt: threadStart(t) }, sg.own, sg.groups); slots.set(t.prospect_id, v) } return v }
  for (const k of ALL_SEAT_KEYS) {
    const tenant = tenantOf(k)
    const b = base[tenant]
    if (!isSplitTenant(sg.groups, tenant)) { out[k] = b; continue }
    const covered = liveThreads != null && sg.own.known && !liveThreads.some(t => seatOf(t.client_id) === tenant && slotOf(t) === 'unresolved')
    out[k] = covered
      ? { value: countDmSeat(liveThreads!, tenant, now, t => slotOf(t) === k), failed: false, at: b.at }
      : { value: null, failed: b.failed || sg.ownersFailed, at: null }
  }
  return out
}

/** The frame's numbers. Must be called under the D Shell (every page is). */
export function useFrameCounts(): FrameCounts {
  const v = useContext(Ctx)
  if (!v) throw new Error('useFrameCounts outside the D Shell')
  return v
}

/** DMs per seat, as plain numbers (null = unknown). `which`: 'drafts' (panel) or 'needs' (DMs headline). */
export function dmNumbers(c: FrameCounts, which: keyof DmSeatCount = 'drafts'): SeatNumbers {
  return { ivan: c.dms.ivan.value?.[which] ?? null, risedtc: c.dms.risedtc.value?.[which] ?? null, arch: c.dms.arch.value?.[which] ?? null , swishdm: c.dms.swishdm.value?.[which] ?? null, anna: c.dms.anna.value?.[which] ?? null, leah: c.dms.leah.value?.[which] ?? null}
}

/** Anna and Leah have no content seat: 0, never "reading", so a count line does not wait on her forever. */
export function contentNumbers(c: FrameCounts): SeatNumbers {
  return { ivan: c.content.ivan.value, risedtc: c.content.risedtc.value, arch: c.content.arch.value , swishdm: c.content.swishdm.value, anna: 0, leah: 0}
}

export function opsNumbers(c: FrameCounts): SeatNumbers {
  const v = c.ops.value
  return { ivan: null, risedtc: null, arch: null, swishdm: null, anna: null, leah: null, ...v }
}

/** True when any seat's read of this kind failed (the UI says so, never shows a guess). */
export function seatFailed(s: Record<Seat, Slice<unknown>>): Record<Seat, boolean> {
  return { ivan: s.ivan.failed, risedtc: s.risedtc.failed, arch: s.arch.failed , swishdm: s.swishdm.failed, anna: s.anna.failed, leah: s.leah.failed}
}
