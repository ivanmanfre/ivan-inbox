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
import { isHiddenClient, visibleOnly } from '../lib/hiddenClients'

export type SeatKey = Seat | 'swishdm_zeke'
export type GroupKey = 'ivan' | 'swishdm' | 'arch' | 'risedtc'

/** Every key the data can carry, hidden or not: validators and per-thread views only. */
export const ALL_SEAT_KEYS: readonly SeatKey[] = ['ivan', 'anna', 'leah', 'swishdm', 'swishdm_zeke', 'arch', 'risedtc']
export const ALL_GROUP_KEYS: readonly GroupKey[] = ['ivan', 'swishdm', 'arch', 'risedtc']
/** What the tabs list: the same minus HIDDEN_CLIENTS (src/lib/hiddenClients.ts). */
export const SEAT_KEYS: readonly SeatKey[] = ALL_SEAT_KEYS.filter(k => !isHiddenClient(k))
export const GROUP_KEYS: readonly GroupKey[] = visibleOnly(ALL_GROUP_KEYS)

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

export const isSeatKey = (v: unknown): v is SeatKey => typeof v === 'string' && (ALL_SEAT_KEYS as readonly string[]).includes(v)
export const isGroupKey = (v: unknown): v is GroupKey => typeof v === 'string' && (ALL_GROUP_KEYS as readonly string[]).includes(v)
export const tenantOf = (k: SeatKey): Seat => TENANT[k]
export const groupOf = (k: SeatKey): GroupKey => GROUP_OF[k]

const seat = (key: SeatKey, name: string, full: string, isDefault = true): SeatDef => ({ key, group: GROUP_OF[key], tenant: TENANT[key], name, full, isDefault })

/** The built-in list: used until the registry answers, and whenever it cannot be read. */
export const ALL_FALLBACK_GROUPS: GroupDef[] = [
  { key: 'ivan', label: 'Ivan', seats: [seat('ivan', 'Iván', 'Iván Manfredi'), seat('anna', 'Anna', 'Anna Sol Manfredi'), seat('leah', 'Leah', 'Leah McMichael')] },
  { key: 'swishdm', label: 'SwishDM', seats: [seat('swishdm', 'Jonathan', 'Jonathan Kiekbusch'), seat('swishdm_zeke', 'Zeke', 'Zeke Daldy', false)] },
  { key: 'arch', label: 'ARCH', seats: [seat('arch', 'Davorin', 'Davorin Smit')] },
  { key: 'risedtc', label: 'RISE', seats: [seat('risedtc', 'Mattan', 'Mattan Danino')] },
]
/** The groups the tabs show: hidden clients left out. */
export const FALLBACK_GROUPS: GroupDef[] = ALL_FALLBACK_GROUPS.filter(g => !isHiddenClient(g.key))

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
  const known = new Map(ALL_FALLBACK_GROUPS.flatMap(g => g.seats).map(s => [s.key, s] as const))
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
    groups.push({ key: g, label: mine[0].label || ALL_FALLBACK_GROUPS.find(f => f.key === g)!.label, seats: mine.map(x => x.def) })
  }
  const order = new Map(rows.map(x => [x.def.group, x.gs] as const))
  groups.sort((a, b) => (order.get(a.key) ?? 99) - (order.get(b.key) ?? 99))
  // Every tenant must keep a default seat, or its unstamped rows would have nowhere to go.
  const tenants = new Set(rows.map(x => x.def.tenant))
  for (const t of tenants) if (!rows.some(x => x.def.tenant === t && x.def.isDefault)) return null
  return { enabled: r.enabled !== false, groups }
}

/** Who owns which conversation of a split client (operator_seat_owned_prospects, 20261201b).
 *  `known` false = not read, read failed, or a seat's account is not configured: every row of a split client is
 *  then UNRESOLVED, never the default seat's. `asOf` = when the database answered: a conversation that started
 *  after it is unresolved until the next read. `unresolved` = rows whose evidence disagrees with their stamp. */
export type Ownership = { known: boolean; owners: ReadonlyMap<string, SeatKey>; unresolved: ReadonlySet<string>; asOf: number | null }
export const UNKNOWN_OWNERSHIP: Ownership = { known: false, owners: new Map(), unresolved: new Set(), asOf: null }

/** The answer, strictly. A malformed answer throws (a failed read, never an empty map that looks like "nobody"). */
export function parseOwnership(raw: unknown): Ownership {
  const r = raw as { ok?: unknown; as_of?: unknown; owners?: unknown; unresolved?: unknown } | null
  if (!r || typeof r !== 'object' || typeof r.ok !== 'boolean' || !Array.isArray(r.owners) || !Array.isArray(r.unresolved)) throw new Error('The seat owners read returned no usable answer.')
  const asOf = typeof r.as_of === 'string' ? Date.parse(r.as_of) : NaN
  if (!r.ok || !Number.isFinite(asOf)) return UNKNOWN_OWNERSHIP
  const owners = new Map<string, SeatKey>()
  for (const x of r.owners as Array<{ prospect_id?: unknown; seat_key?: unknown }>) {
    if (!x || typeof x.prospect_id !== 'string' || !isSeatKey(x.seat_key)) throw new Error('The seat owners read returned a row it should not.')
    owners.set(x.prospect_id, x.seat_key)
  }
  const unresolved = new Set((r.unresolved as unknown[]).filter((x): x is string => typeof x === 'string'))
  return { known: true, owners, unresolved, asOf }
}

/** Where a row sits: a LinkedIn seat, 'unresolved' (a split client's row whose owner is not proven), or null for a
 *  client this app does not know (sending refused, as seatOf). The owner map only moves a row inside its own tenant.
 *  `startedAt`: the conversation's first message, to catch one newer than the ownership read. */
export type SeatSlot = SeatKey | 'unresolved'
export function seatKeyOf(t: { client_id: string | null | undefined; prospect_id: string; startedAt?: string | null }, own: Ownership, groups: readonly GroupDef[] = FALLBACK_GROUPS): SeatSlot | null {
  const tenant = seatOf(t.client_id)
  if (!tenant) return null
  if (!isSplitTenant(groups, tenant)) return tenant
  if (!own.known || own.unresolved.has(t.prospect_id)) return 'unresolved'
  const o = own.owners.get(t.prospect_id)
  if (o) return TENANT[o] === tenant ? o : 'unresolved'
  if (t.startedAt && own.asOf != null && Date.parse(t.startedAt) > own.asOf) return 'unresolved'
  return groups.flatMap(g => g.seats).find(x => x.tenant === tenant && x.isDefault)?.key ?? 'unresolved'
}

/** A thread's first message time (for the ownership read's cover check). */
export function threadStart(t: { messages: ReadonlyArray<{ created_at?: string | null; sent_at?: string | null }> }): string | null {
  let min: string | null = null
  for (const m of t.messages) { const v = m.created_at ?? m.sent_at ?? null; if (v && (min == null || v < min)) min = v }
  return min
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
  return groups.map(g => ({ key: g.key, label: g.key === 'swishdm' ? 'SDM' : g.label, name: g.label, tenants: groupTenants(g), title: `${g.label} (${g.seats.map(x => x.name).join(', ')})` }))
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
