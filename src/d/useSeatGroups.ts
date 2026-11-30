// The seat groups and the seat owner map, read once per session and shared by every surface
// (panel, DMs, Lanes, counts) through one small store, so they can never disagree.
//
// · operator_outreach_seats(): the groups, their seats and the switch. One read per session, cached in
//   sessionStorage for the first paint. Until it answers, and if it fails, FALLBACK_GROUPS (the same
//   list built in) is used and `state` says so (pages put it on data-seat-groups).
// · operator_seat_owned_prospects(): which conversations are a non-default seat's (Zeke). Re-read every
//   3 minutes while anything listens, and on refreshOwners(). A failed read keeps the last good map;
//   with none, `ownersKnown` is false and a split tenant's seats say "not read" instead of guessing.
import { useSyncExternalStore } from 'react'
import { supabase } from '../lib/supabase'
import { FALLBACK_GROUPS, localGroupsOverride, parseOwners, parseRegistry, type GroupDef, type Owners, type SeatKey } from './seatGroups'

export type SeatGroupsState = {
  groups: GroupDef[]
  state: 'loading' | 'registry' | 'fallback'
  /** Grouped layout on (the default). Off = the old one-tab-per-tenant layout. */
  on: boolean
  owners: Owners
  ownersKnown: boolean
  ownersFailed: boolean
}

const CACHE = 'd-seat-groups-v1'
const OWNERS_MS = 3 * 60_000

type Snap = SeatGroupsState
let snap: Snap = initial()
const subs = new Set<() => void>()
let registryAsked = false
let ownersTimer: number | null = null
let ownersInFlight: Promise<void> | null = null

function cached(): { enabled: boolean; groups: GroupDef[] } | null {
  try {
    const raw = typeof sessionStorage === 'undefined' ? null : sessionStorage.getItem(CACHE)
    return raw ? parseRegistry(JSON.parse(raw)) : null
  } catch { return null }
}

function initial(): Snap {
  const c = cached()
  const local = localGroupsOverride()
  return { groups: c?.groups ?? FALLBACK_GROUPS, state: c ? 'registry' : 'loading', on: local ?? c?.enabled ?? true, owners: new Map(), ownersKnown: false, ownersFailed: false }
}

function set(p: Partial<Snap>) {
  snap = { ...snap, ...p }
  for (const f of subs) f()
}

async function readRegistry() {
  try {
    const { data, error } = await supabase.rpc('operator_outreach_seats')
    if (error) throw error
    const r = parseRegistry(data)
    if (!r) throw new Error('The seat list came back empty.')
    try { sessionStorage.setItem(CACHE, JSON.stringify(data)) } catch { /* private window */ }
    set({ groups: r.groups, state: 'registry', on: localGroupsOverride() ?? r.enabled })
  } catch (e) {
    console.warn('[d] seat groups read failed, using the built-in list', e)
    set({ state: snap.state === 'registry' ? 'registry' : 'fallback', on: localGroupsOverride() ?? snap.on })
  }
}

export function refreshOwners(): Promise<void> {
  if (ownersInFlight) return ownersInFlight
  ownersInFlight = (async () => {
    try {
      const { data, error } = await supabase.rpc('operator_seat_owned_prospects')
      if (error) throw error
      set({ owners: parseOwners(data), ownersKnown: true, ownersFailed: false })
    } catch (e) {
      console.warn('[d] seat owners read failed', e)
      set({ ownersFailed: true })
    } finally { ownersInFlight = null }
  })()
  return ownersInFlight
}

function subscribe(f: () => void) {
  subs.add(f)
  if (!registryAsked) { registryAsked = true; void readRegistry() }
  if (ownersTimer == null && typeof window !== 'undefined') {
    void refreshOwners()
    ownersTimer = window.setInterval(() => { void refreshOwners() }, OWNERS_MS)
  }
  return () => {
    subs.delete(f)
    if (!subs.size && ownersTimer != null) { window.clearInterval(ownersTimer); ownersTimer = null }
  }
}

export function useSeatGroups(): SeatGroupsState {
  return useSyncExternalStore(subscribe, () => snap, () => snap)
}

/** Tests only: put the store in a known state. */
export function __setSeatGroupsForTest(p: Partial<SeatGroupsState> & { owners?: Map<string, SeatKey> }) {
  registryAsked = true
  ownersTimer = ownersTimer ?? -1
  set(p)
}
