// The seat groups and the seat ownership, shared by every surface (panel, DMs, Lanes, counts) through one small
// store, so they can never disagree.
//
// · operator_outreach_seats(): the groups, their seats and the database switch. Read on first use, again on window
//   focus (at most once a minute), cached in sessionStorage for the first paint. Until it answers, and if it fails,
//   FALLBACK_GROUPS (the same list built in) is used and `state` says so (pages put it on data-seat-groups).
// · operator_seat_owned_prospects(): which conversations of a split client (SwishDM) are a non-default seat's (Zeke).
//   Re-read every 3 minutes while anything listens, on focus and on refreshOwners(). A failed read keeps the last
//   answer, whose `asOf` keeps every newer conversation unresolved; with no answer, every split row is unresolved.
// · The device switch (?groups=0 / ?groups=1) is re-read on every hash change.
import { useSyncExternalStore } from 'react'
import { supabase } from '../lib/supabase'
import { FALLBACK_GROUPS, UNKNOWN_OWNERSHIP, localGroupsOverride, parseOwnership, parseRegistry, type GroupDef, type Ownership } from './seatGroups'

export type SeatGroupsState = {
  groups: GroupDef[]
  state: 'loading' | 'registry' | 'fallback'
  /** Grouped layout on (the default). Off = the old one-tab-per-tenant layout. */
  on: boolean
  own: Ownership
  /** The last ownership read failed (the last answer, if any, still stands with its own asOf). */
  ownersFailed: boolean
}

const CACHE = 'd-seat-groups-v1'
const OWNERS_MS = 3 * 60_000
const REGISTRY_MS = 60_000

let dbOn: boolean | null = null
let snap: SeatGroupsState = initial()
const subs = new Set<() => void>()
let registryAt = 0
let registryInFlight = false
let ownersTimer: number | null = null
let ownersInFlight: Promise<void> | null = null
let listening = false

function cached(): { enabled: boolean; groups: GroupDef[] } | null {
  try {
    const raw = typeof sessionStorage === 'undefined' ? null : sessionStorage.getItem(CACHE)
    return raw ? parseRegistry(JSON.parse(raw)) : null
  } catch { return null }
}

function initial(): SeatGroupsState {
  const c = cached()
  dbOn = c?.enabled ?? null
  return { groups: c?.groups ?? FALLBACK_GROUPS, state: c ? 'registry' : 'loading', on: localGroupsOverride() ?? dbOn ?? true, own: UNKNOWN_OWNERSHIP, ownersFailed: false }
}

function set(p: Partial<SeatGroupsState>) {
  snap = { ...snap, ...p }
  for (const f of subs) f()
}

function syncSwitch() {
  const on = localGroupsOverride() ?? dbOn ?? true
  if (on !== snap.on) set({ on })
}

async function readRegistry(force = false) {
  if (registryInFlight || (!force && Date.now() - registryAt < REGISTRY_MS)) return
  registryInFlight = true
  registryAt = Date.now()
  try {
    const { data, error } = await supabase.rpc('operator_outreach_seats')
    if (error) throw error
    const r = parseRegistry(data)
    if (!r) throw new Error('The seat list came back empty.')
    try { sessionStorage.setItem(CACHE, JSON.stringify(data)) } catch { /* private window */ }
    dbOn = r.enabled
    set({ groups: r.groups, state: 'registry', on: localGroupsOverride() ?? r.enabled })
  } catch (e) {
    console.warn('[d] seat groups read failed, using the last or the built-in list', e)
    set({ state: snap.state === 'registry' ? 'registry' : 'fallback' })
    syncSwitch()
  } finally { registryInFlight = false }
}

export function refreshOwners(): Promise<void> {
  if (ownersInFlight) return ownersInFlight
  ownersInFlight = (async () => {
    try {
      const { data, error } = await supabase.rpc('operator_seat_owned_prospects')
      if (error) throw error
      set({ own: parseOwnership(data), ownersFailed: false })
    } catch (e) {
      console.warn('[d] seat owners read failed', e)
      set({ ownersFailed: true })
    } finally { ownersInFlight = null }
  })()
  return ownersInFlight
}

const onFocus = () => { void readRegistry(); void refreshOwners() }

function subscribe(f: () => void) {
  subs.add(f)
  if (typeof window !== 'undefined') {
    if (!listening) {
      listening = true
      window.addEventListener('hashchange', syncSwitch)
      window.addEventListener('focus', onFocus)
    }
    void readRegistry()
    if (ownersTimer == null) {
      void refreshOwners()
      ownersTimer = window.setInterval(() => { void refreshOwners() }, OWNERS_MS)
    }
  }
  return () => {
    subs.delete(f)
    if (!subs.size && ownersTimer != null) { window.clearInterval(ownersTimer); ownersTimer = null }
  }
}

export function useSeatGroups(): SeatGroupsState {
  return useSyncExternalStore(subscribe, () => snap, () => snap)
}

/** Tests only: put the store in a known state (no reads are started for it). */
export function __setSeatGroupsForTest(p: Partial<SeatGroupsState>, db: boolean | null = null) {
  registryAt = Date.now() + 1e12
  ownersTimer = ownersTimer ?? -1
  dbOn = db
  set(p)
}
