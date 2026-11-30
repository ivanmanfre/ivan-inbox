// OUTREACH SEAT GROUPS (Ivan 2026-12-01, plans/ios-app-outreach-grouping-2026-11-30.md).
//
// Two words, kept apart on purpose:
//   · Seat (seats.ts) is a TENANT: the client_id a row carries. Tenancy, sending and approval routing
//     stay on it, row by row. Nothing in this file decides where a write goes.
//   · SeatKey is a LinkedIn seat: one person's account. Every tenant has one default seat, and SwishDM
//     has a second (Zeke) whose rows carry the same client_id 'swishdm'. A thread is Zeke's only when
//     the database says so (operator_seat_owned_prospects); everything else on the tenant is the
//     default seat's (Jonathan's), the same rule the senders use (sender_account_id NULL = default).
//
// Groups are presentation only: IVAN = Iván, Anna, Leah · SWISHDM = Jonathan, Zeke · ARCH · RISE.
// A group number may add its seats' "needs you" counts; caps, invites, DMs and InMail never add.
// The list comes from outreach_seat_registry (operator_outreach_seats); FALLBACK is the same list
// built in, so a failed read never empties the tabs. Unknown keys from a newer registry are ignored.
import { seatOf, type Seat } from './seats'

export type SeatKey = Seat | 'swishdm_zeke'
export type GroupKey = 'ivan' | 'swishdm' | 'arch' | 'risedtc'

export const SEAT_KEYS: readonly SeatKey[] = ['ivan', 'anna', 'leah', 'swishdm', 'swishdm_zeke', 'arch', 'risedtc']
export const GROUP_KEYS: readonly GroupKey[] = ['ivan', 'swishdm', 'arch', 'risedtc']

export type SeatDef = {
  key: SeatKey
  group: GroupKey
  /** The client_id its rows carry. */
  tenant: Seat
  /** First name, as a chip prints it. */
  name: string
  full: string
  /** Rows of the tenant with no seat stamp belong to this seat. */
  isDefault: boolean
}
export type GroupDef = { key: GroupKey; label: string; seats: SeatDef[] }

const TENANT: Record<SeatKey, Seat> = { ivan: 'ivan', anna: 'anna', leah: 'leah', swishdm: 'swishdm', swishdm_zeke: 'swishdm', arch: 'arch', risedtc: 'risedtc' }
const GROUP_OF: Record<SeatKey, GroupKey> = { ivan: 'ivan', anna: 'ivan', leah: 'ivan', swishdm: 'swishdm', swishdm_zeke: 'swishdm', arch: 'arch', risedtc: 'risedtc' }

export const isSeatKey = (v: unknown): v is SeatKey => typeof v === 'string' && (SEAT_KEYS as readonly string[]).includes(v)
export const isGroupKey = (v: unknown): v is GroupKey => typeof v === 'string' && (GROUP_KEYS as readonly string[]).includes(v)
export const tenantOf = (k: SeatKey): Seat => TENANT[k]
export const groupOf = (k: SeatKey): GroupKey => GROUP_OF[k]

const seat = (key: SeatKey, name: string, full: string, isDefault = true): SeatDef => ({ key, group: GROUP_OF[key], tenant: TENANT[key], name, full, isDefault })

/** The built-in list: used until the registry answers, and whenever it cannot be read. */
export const FALLBACK_GROUPS: GroupDef[] = [
  { key: 'ivan', label: 'Ivan', seats: [seat('ivan', 'Iván', 'Iván Manfredi'), seat('anna', 'Anna', 'Anna Sol Manfredi'), seat('leah', 'Leah', 'Leah McMichael')] },
  { key: 'swishdm', label: 'SwishDM', seats: [seat('swishdm', 'Jonathan', 'Jonathan Kiekbusch'), seat('swishdm_zeke', 'Zeke', 'Zeke Daldy', false)] },
  { key: 'arch', label: 'ARCH', seats: [seat('arch', 'Davorin', 'Davorin Smit')] },
  { key: 'risedtc', label: 'RISE', seats: [seat('risedtc', 'Mattan', 'Mattan Danino')] },
]

type RegistrySeat = {
  seat_key?: unknown; group_key?: unknown; group_label?: unknown; group_sort?: unknown
  display_name?: unknown; short_name?: unknown; sort?: unknown; client_id?: unknown; is_default_seat?: unknown
}
export type Registry = { enabled: boolean; groups: GroupDef[] }

const str = (v: unknown, d: string) => (typeof v === 'string' && v.trim() ? v.trim() : d)
const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d)

/** The registry answer, decoded strictly. A seat whose key, group or tenant this build does not know is
 *  dropped (an older app reading a newer registry), never guessed. Null = not a usable answer. */
export function parseRegistry(raw: unknown): Registry | null {
  const r = raw as { enabled?: unknown; seats?: unknown } | null
  if (!r || typeof r !== 'object' || !Array.isArray(r.seats)) return null
  const known = new Map(FALLBACK_GROUPS.flatMap(g => g.seats).map(s => [s.key, s] as const))
  const rows = (r.seats as RegistrySeat[]).flatMap(x => {
    if (!x || !isSeatKey(x.seat_key) || !isGroupKey(x.group_key)) return []
    const base = known.get(x.seat_key)!
    // Tenancy and grouping are this build's own: a registry row may rename or reorder, never move a seat.
    if (x.group_key !== base.group || seatOf(typeof x.client_id === 'string' ? x.client_id : null) !== base.tenant) return []
    if (typeof x.is_default_seat === 'boolean' && x.is_default_seat !== base.isDefault) return []
    return [{ def: { ...base, name: str(x.short_name, base.name), full: str(x.display_name, base.full) }, label: str(x.group_label, ''), gs: num(x.group_sort, 99), s: num(x.sort, 99) }]
  })
  if (!rows.length) return null
  const groups: GroupDef[] = []
  for (const g of GROUP_KEYS) {
    const mine = rows.filter(x => x.def.group === g).sort((a, b) => a.s - b.s)
    if (!mine.length) continue
    groups.push({ key: g, label: mine[0].label || FALLBACK_GROUPS.find(f => f.key === g)!.label, seats: mine.map(x => x.def) })
  }
  const order = new Map(rows.map(x => [x.def.group, x.gs] as const))
  groups.sort((a, b) => (order.get(a.key) ?? 99) - (order.get(b.key) ?? 99))
  // Every tenant must keep a default seat, or its unstamped rows would have nowhere to go.
  const tenants = new Set(rows.map(x => x.def.tenant))
  for (const t of tenants) if (!rows.some(x => x.def.tenant === t && x.def.isDefault)) return null
  return { enabled: r.enabled !== false, groups }
}

/** prospect_id -> the non-default seat that owns that conversation. Missing = the tenant's default seat. */
export type Owners = ReadonlyMap<string, SeatKey>

export function parseOwners(raw: unknown): Map<string, SeatKey> {
  const out = new Map<string, SeatKey>()
  if (!Array.isArray(raw)) throw new Error('The seat owners read returned no list.')
  for (const r of raw as Array<{ prospect_id?: unknown; seat_key?: unknown }>) {
    if (r && typeof r.prospect_id === 'string' && isSeatKey(r.seat_key)) out.set(r.prospect_id, r.seat_key)
  }
  return out
}

/** The LinkedIn seat a row belongs to. Null for a client this app does not know (sending refused, as seatOf).
 *  The owner map can only move a row between seats of its OWN tenant. */
export function seatKeyOf(t: { client_id: string | null | undefined; prospect_id: string }, owners: Owners): SeatKey | null {
  const tenant = seatOf(t.client_id)
  if (!tenant) return null
  const o = owners.get(t.prospect_id)
  return o && TENANT[o] === tenant ? o : tenant
}

/** Does a tenant have more than one seat in this list (so its rows must be split by owner)? */
export function isSplitTenant(groups: readonly GroupDef[], tenant: Seat): boolean {
  return groups.flatMap(g => g.seats).filter(s => s.tenant === tenant).length > 1
}

export function seatDef(groups: readonly GroupDef[], k: SeatKey): SeatDef | null {
  for (const g of groups) for (const s of g.seats) if (s.key === k) return s
  return null
}

export function groupDef(groups: readonly GroupDef[], g: GroupKey): GroupDef | null {
  return groups.find(x => x.key === g) ?? null
}

/** The tenants inside a group (IVAN = ivan, anna, leah), for "needs you" sums and tenant reads. */
export function groupTenants(g: GroupDef): Seat[] {
  return [...new Set(g.seats.map(s => s.tenant))]
}

// ---- the pick: a group, and either All or one of its seats ---------------------------------------

export type SeatPick = { group: GroupKey; seat: SeatKey | 'all' }

/** What a page shows. `?seat=` (an old link or a push: `anna`, `swishdm`, `leah`, or a new seat key)
 *  opens that seat's chip in its group; `?group=` alone opens the group's All; then the remembered pick;
 *  then the fallback. A one-seat group is always that seat. */
export function resolvePick(groups: readonly GroupDef[], seatParam: string | null, groupParam: string | null, stored: string | null, fallback: GroupKey): SeatPick {
  const norm = (p: SeatPick): SeatPick => {
    const g = groupDef(groups, p.group) ?? groups[0]
    if (!g) return { group: fallback, seat: 'all' }
    if (g.seats.length === 1) return { group: g.key, seat: g.seats[0].key }
    return { group: g.key, seat: p.seat !== 'all' && g.seats.some(s => s.key === p.seat) ? p.seat : 'all' }
  }
  const seatP = (seatParam ?? '').trim().toLowerCase()
  const asSeat = seatP === 'rise' ? 'risedtc' : seatP
  if (isSeatKey(asSeat) && seatDef(groups, asSeat)) return norm({ group: groupOf(asSeat), seat: asSeat })
  if (isGroupKey(groupParam)) return norm({ group: groupParam, seat: 'all' })
  const s = (stored ?? '').trim()
  if (s.startsWith('g:') && isGroupKey(s.slice(2))) return norm({ group: s.slice(2) as GroupKey, seat: 'all' })
  // A remembered seat (also an old layout's tab, e.g. 'anna') opens its own chip.
  if (isSeatKey(s) && seatDef(groups, s)) return norm({ group: groupOf(s), seat: s })
  return norm({ group: fallback, seat: 'all' })
}

export const pickToStored = (p: SeatPick): string => (p.seat === 'all' ? `g:${p.group}` : p.seat)

/** The seats a pick shows, in order. */
export function pickSeats(groups: readonly GroupDef[], p: SeatPick): SeatDef[] {
  const g = groupDef(groups, p.group)
  if (!g) return []
  return p.seat === 'all' ? g.seats : g.seats.filter(s => s.key === p.seat)
}

/** A "needs you" style number for a group: the sum of its tenants' numbers, unknown if any is unknown. */
export function groupSum(g: GroupDef, n: Partial<Record<Seat, number | null>>): number | null {
  let sum = 0
  for (const t of groupTenants(g)) {
    const v = n[t]
    if (v == null) return null
    sum += v
  }
  return sum
}

// ---- the switch -----------------------------------------------------------------------------------

export const GROUPS_SWITCH_KEY = 'd.seat-groups.v1'

/** `?groups=0` (anywhere in the address) turns the grouping off on this device and remembers it;
 *  `?groups=1` turns it back on. The database switch (inbox_seat_groups_enabled) is the default. */
export function localGroupsOverride(href: string = typeof location === 'undefined' ? '' : location.href, store: Pick<Storage, 'getItem' | 'setItem'> | null = typeof localStorage === 'undefined' ? null : localStorage): boolean | null {
  const m = /[?&]groups=([01])(?:[&#]|$)/.exec(href)
  try {
    if (m) store?.setItem(GROUPS_SWITCH_KEY, m[1])
    const v = m ? m[1] : store?.getItem(GROUPS_SWITCH_KEY) ?? null
    return v === '0' ? false : v === '1' ? true : null
  } catch { return m ? m[1] === '1' : null }
}

// ---- the panel's count columns ---------------------------------------------------------------------

export type PanelCol = { key: string; label: string; name: string; tenants: Seat[]; title: string }

/** Grouped: one column per group (its tenants' "needs you" style numbers added, never caps).
 *  Off: one column per tenant, as before. */
export function panelCols(on: boolean, groups: readonly GroupDef[], seats: readonly Seat[], seatName: Record<Seat, string>): PanelCol[] {
  if (!on) return seats.map(s => ({ key: s, label: seatName[s], name: seatName[s], tenants: [s], title: seatName[s] }))
  return groups.map(g => ({ key: g.key, label: g.key === 'swishdm' ? 'Swish' : g.label, name: g.label, tenants: groupTenants(g), title: `${g.label} (${g.seats.map(x => x.name).join(', ')})` }))
}

/** A column's number: the sum of its tenants' numbers; unknown when any is unknown, failed when any failed. */
export function colValue(c: PanelCol, numbers: Partial<Record<Seat, number | null>>, failed?: Partial<Record<Seat, boolean>>): { n: number | null; failed: boolean } {
  let n = 0, unknown = false, bad = false
  for (const t of c.tenants) {
    const v = numbers[t]
    if (failed?.[t]) bad = true
    if (v == null) unknown = true
    else n += v
  }
  return { n: unknown ? null : n, failed: bad }
}
