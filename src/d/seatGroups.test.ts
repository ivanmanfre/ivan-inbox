// Seat groups (2026-12-01). Invented data only: this repo is public.
import { describe, expect, it } from 'vitest'
import { FALLBACK_GROUPS, UNKNOWN_OWNERSHIP, colValue, localGroupsOverride, panelCols, parseOwnership, parseRegistry, resolvePick, seatKeyOf, type GroupDef, type Ownership } from './seatGroups'
import { splitDms } from './counts/useFrameCounts'
import { SEATS, SEAT_NAME } from './seats'
import { groupThreads } from '../lib/inbox'
import { drafted, NOW, owedNoDraft } from './dms/fixtures'

const G = FALLBACK_GROUPS
const reg = (seats: unknown[], enabled: unknown = true) => ({ enabled, seats })
const row = (seat_key: string, group_key: string, client_id: string, extra: Record<string, unknown> = {}) => ({ seat_key, group_key, client_id, group_label: group_key.toUpperCase(), group_sort: 1, sort: 1, short_name: seat_key, display_name: seat_key, is_default_seat: seat_key !== 'swishdm_zeke', ...extra })

describe('the registry', () => {
  it('builds the four groups Ivan asked for, with Anna and Leah inside Ivan and Zeke inside SwishDM', () => {
    expect(G.map(g => [g.key, g.seats.map(s => s.key)])).toEqual([
      ['ivan', ['ivan', 'anna', 'leah']], ['swishdm', ['swishdm', 'swishdm_zeke']], ['arch', ['arch']], ['risedtc', ['risedtc']]])
  })
  it('drops a seat this build does not know, or one the registry tries to move to another group or tenant', () => {
    const r = parseRegistry(reg([row('ivan', 'ivan', 'ivan'), row('swishdm', 'swishdm', 'swishdm'), row('future_seat', 'ivan', 'ivan'), row('anna', 'swishdm', 'anna'), row('leah', 'ivan', 'swishdm')]))!
    expect(r.groups.map(g => [g.key, g.seats.map(s => s.key)])).toEqual([['ivan', ['ivan']], ['swishdm', ['swishdm']]])
  })
  it('refuses a list where a tenant has no default seat (its unstamped rows would belong to nobody)', () => {
    expect(parseRegistry(reg([row('swishdm_zeke', 'swishdm', 'swishdm')]))).toBeNull()
    expect(parseRegistry({ seats: 'nope' })).toBeNull()
  })
  it('reads the switch', () => {
    expect(parseRegistry(reg([row('ivan', 'ivan', 'ivan')], false))!.enabled).toBe(false)
    expect(parseRegistry(reg([row('ivan', 'ivan', 'ivan')]))!.enabled).toBe(true)
  })
})

describe('who a conversation belongs to', () => {
  const own = parseOwnership({ ok: true, as_of: '2026-12-01T10:00:00Z', owners: [{ prospect_id: 'p-zeke', seat_key: 'swishdm_zeke' }, { prospect_id: 'p-ivan', seat_key: 'swishdm_zeke' }], unresolved: ['p-odd'] })
  it('moves a row only between seats of its own tenant; a cross-tenant owner entry is unresolved, never moved', () => {
    expect(seatKeyOf({ client_id: 'swishdm', prospect_id: 'p-zeke' }, own)).toBe('swishdm_zeke')
    expect(seatKeyOf({ client_id: 'swishdm', prospect_id: 'p-other', startedAt: '2026-11-30T10:00:00Z' }, own)).toBe('swishdm')
    expect(seatKeyOf({ client_id: 'ivan', prospect_id: 'p-ivan' }, own)).toBe('ivan')
    expect(seatKeyOf({ client_id: null, prospect_id: 'x' }, own)).toBe('ivan')
    expect(seatKeyOf({ client_id: 'unknown-client', prospect_id: 'x' }, own)).toBeNull()
  })
  it('conflicting evidence, an unread answer, or a conversation newer than the read are unresolved', () => {
    expect(seatKeyOf({ client_id: 'swishdm', prospect_id: 'p-odd' }, own)).toBe('unresolved')
    expect(seatKeyOf({ client_id: 'swishdm', prospect_id: 'p-new', startedAt: '2026-12-01T11:00:00Z' }, own)).toBe('unresolved')
    expect(seatKeyOf({ client_id: 'swishdm', prospect_id: 'p-zeke' }, UNKNOWN_OWNERSHIP)).toBe('unresolved')
    expect(seatKeyOf({ client_id: 'arch', prospect_id: 'x' }, UNKNOWN_OWNERSHIP)).toBe('arch')
  })
  it('an unconfigured seat account is not "nobody is Zeke’s"; a malformed answer throws', () => {
    expect(parseOwnership({ ok: false, reason: 'account_unavailable', as_of: '2026-12-01T10:00:00Z', owners: [], unresolved: [] }).known).toBe(false)
    expect(() => parseOwnership([])).toThrow()
    expect(() => parseOwnership(null)).toThrow()
  })
})

describe('old links and saved picks', () => {
  const pick = (seat: string | null, group: string | null = null, stored: string | null = null) => resolvePick(G, seat, group, stored, 'arch')
  it('opens an old ?seat= on its own chip inside its group', () => {
    expect(pick('anna')).toEqual({ group: 'ivan', seat: 'anna' })
    expect(pick('leah')).toEqual({ group: 'ivan', seat: 'leah' })
    expect(pick('swishdm')).toEqual({ group: 'swishdm', seat: 'swishdm' })
    expect(pick('swishdm_zeke')).toEqual({ group: 'swishdm', seat: 'swishdm_zeke' })
    expect(pick('rise')).toEqual({ group: 'risedtc', seat: 'risedtc' })
    expect(pick('arch')).toEqual({ group: 'arch', seat: 'arch' })
  })
  it('?group= opens All; a stored pick or an old stored tab come next; then the fallback', () => {
    expect(pick(null, 'swishdm')).toEqual({ group: 'swishdm', seat: 'all' })
    expect(pick(null, null, 'g:ivan')).toEqual({ group: 'ivan', seat: 'all' })
    expect(pick(null, null, 'leah')).toEqual({ group: 'ivan', seat: 'leah' })
    expect(pick(null, null, 'junk')).toEqual({ group: 'arch', seat: 'arch' })
    expect(pick(null, null, 'ivan')).toEqual({ group: 'ivan', seat: 'ivan' })
    expect(pick('junk', 'junk', null)).toEqual({ group: 'arch', seat: 'arch' })
  })
})

describe('numbers are never added across seats except needs-you inside one group', () => {
  it('a panel column adds its own tenants only, and is unknown when one of them is', () => {
    const cols = panelCols(true, G, SEATS, SEAT_NAME)
    expect(cols.map(c => [c.key, c.tenants])).toEqual([['ivan', ['ivan', 'anna', 'leah']], ['swishdm', ['swishdm']], ['arch', ['arch']], ['risedtc', ['risedtc']]])
    const n = { ivan: 2, anna: 3, leah: 1, swishdm: 4, arch: 0, risedtc: null }
    expect(cols.map(c => colValue(c, n).n)).toEqual([6, 4, 0, null])
    expect(panelCols(false, G, SEATS, SEAT_NAME).map(c => c.key)).toEqual([...SEATS])
  })
  it('splits SwishDM by proven owner; every SwishDM seat is unknown while any SwishDM row is unresolved', () => {
    const threads = groupThreads([
      ...drafted('p-jon', { client_id: 'swishdm' }), ...owedNoDraft('p-zeke', { client_id: 'swishdm' }), ...drafted('p-ivan', { client_id: 'ivan' }),
    ], new Set(), NOW)
    const base = Object.fromEntries(SEATS.map(s => [s, { value: { drafts: 9, needs: 9 }, failed: false, at: 1 }])) as Parameters<typeof splitDms>[0]
    const own: Ownership = { known: true, owners: new Map([['p-zeke', 'swishdm_zeke' as const]]), unresolved: new Set(), asOf: NOW }
    const known = splitDms(base, threads, { groups: G, own, ownersFailed: false }, NOW)
    expect(known.swishdm.value).toEqual({ drafts: 1, needs: 1 })
    expect(known.swishdm_zeke.value).toEqual({ drafts: 0, needs: 1 })
    expect(known.ivan).toBe(base.ivan)
    const unknown = splitDms(base, threads, { groups: G, own: UNKNOWN_OWNERSHIP, ownersFailed: true }, NOW)
    expect(unknown.swishdm_zeke.value).toBeNull()
    expect(unknown.swishdm.value).toBeNull()
    const conflict = splitDms(base, threads, { groups: G, own: { ...own, unresolved: new Set(['p-jon']) }, ownersFailed: false }, NOW)
    expect(conflict.swishdm.value).toBeNull()
    expect(conflict.swishdm_zeke.value).toBeNull()
    // No live list to check coverage against: unknown, never the tenant's number under Jonathan.
    const noList = splitDms(base, null, { groups: G, own: { ...own, owners: new Map() }, ownersFailed: false }, NOW)
    expect(noList.swishdm.value).toBeNull()
  })
  it('with only one SwishDM seat in the list, the tenant is not split', () => {
    const one: GroupDef[] = G.map(g => g.key === 'swishdm' ? { ...g, seats: g.seats.filter(s => s.isDefault) } : g)
    const base = Object.fromEntries(SEATS.map(s => [s, { value: { drafts: 2, needs: 2 }, failed: false, at: 1 }])) as Parameters<typeof splitDms>[0]
    expect(splitDms(base, null, { groups: one, own: UNKNOWN_OWNERSHIP, ownersFailed: false }, NOW).swishdm).toBe(base.swishdm)
  })
})

describe('the switch', () => {
  it('?groups=0 turns it off on this device and remembers it; ?groups=1 turns it back on', () => {
    const m = new Map<string, string>()
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) } }
    expect(localGroupsOverride('https://x/#exp/d/dms', store)).toBeNull()
    expect(localGroupsOverride('https://x/#exp/d/dms?groups=0', store)).toBe(false)
    expect(localGroupsOverride('https://x/#exp/d/home', store)).toBe(false)
    expect(localGroupsOverride('https://x/#exp/d/dms?seat=anna&groups=1', store)).toBe(true)
  })
})
