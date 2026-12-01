// Invites today against the cap, count first, on every group tab and seat card (Ivan 12-01: "rise doesnt even say
// how many invites tho"). Invented numbers only.
import { expect, it } from 'vitest'
import { seatCardModel, tabLine } from './SeatGroups'
import type { LanesData } from '../useLanesData'
import type { SeatDef } from '../../seatGroups'

const now = Date.parse('2026-12-01T14:00:00Z')
const seat = { key: 'risedtc', tenant: 'risedtc', name: 'Mattan', full: 'Mattan (RISE)', isDefault: true } as unknown as SeatDef
function data(status: string, ready: number | null): LanesData {
  const slot = <T,>(value: T) => ({ value, failed: null, generatedAt: null })
  return {
    cc: slot({
      monitor: { last_tick_at: new Date(now - 60e3).toISOString(), stale_after_s: 900 },
      ranges: { tz: 'Europe/Warsaw', rows: [], daily: [] },
      clients: [{ client_id: 'risedtc', status, invitation: { capacity: { daily_used: 7, daily_cap: 40, weekly_used: 12, weekly_cap: 280 } }, dm: { capacity: { daily_cap: 100 } }, inmail: null }],
    }),
    counters: slot([]), gov: slot([]), pauses: slot({}), replacement: slot([]),
    ready: ready == null ? slot(null) : slot({ saturdayNy: false, lanes: [{ seat: 'risedtc', lane: 'competitor_engager', label: 'x', n: ready, capped: false, campaignId: null, off: null }] }),
  } as unknown as LanesData
}

it('the tab says the invites today against the cap first, then the state', () => {
  expect(seatCardModel(seat, data('healthy', 12), now, undefined, undefined, {}).tab).toBe('Mattan 7/40 today · healthy')
  expect(seatCardModel(seat, data('capacity_reached', 12), now, undefined, undefined, {}).tab).toBe('Mattan 7/40 today · capacity reached')
})
it('healthy with nobody ready to invite is not called healthy', () => {
  const m = seatCardModel(seat, data('healthy', 0), now, undefined, undefined, {})
  expect(m.tab).toBe('Mattan 7/40 today · 0 ready')
  expect(m.state).toMatchObject({ word: 'No leads ready', tone: 'warn' })
  expect(m.lines[0]).toBe('Invites 7/40 today · 12/280 this week')
  expect(m.lines).toContain('Leads ready 0')
})
it('ready still being read keeps the monitor word; another state is never replaced', () => {
  expect(seatCardModel(seat, data('healthy', null), now, undefined, undefined, {}).tab).toBe('Mattan 7/40 today · healthy')
  expect(seatCardModel(seat, data('incident', 0), now, undefined, undefined, {}).tab).toBe('Mattan 7/40 today · incident')
})
it('a seat with nothing to count says so without a made-up number', () => {
  expect(tabLine('Zeke', null, null, 'Reading')).toBe('Zeke · reading')
  expect(tabLine('Zeke', 3, null, 'Healthy')).toBe('Zeke 3/? today · healthy')
})
