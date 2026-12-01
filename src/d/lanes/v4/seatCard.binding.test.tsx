// @vitest-environment jsdom
// The cap that really stops a seat (Ivan 12-01: Davorin read 30/100 while his sender stops at 40 a day, 200 a week),
// and an empty queue said as "0 ready", never "incident". Invented numbers only.
import { afterEach, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { seatCardModel } from './SeatGroups'
import { bindingOf, todayOf } from '../model'
import { ControlCell } from '../seatCells'
import type { LanesData } from '../useLanesData'
import type { SeatDef } from '../../seatGroups'
import type { CcPayload } from '../../../lib/campaignControl'

afterEach(cleanup)
const now = Date.parse('2026-12-01T14:00:00Z')
const def = (key: string, tenant: string, name: string) => ({ key, tenant, name, full: name, isDefault: key === tenant }) as unknown as SeatDef
const inc = (family: string, extra: Record<string, unknown> = {}) => ({ state: 'open', failure_family: family, cause: { status: 'probable', explanation: 'x' }, ...extra })
type Cl = { id: string; status?: string; used?: number; cap?: number; wUsed?: number; wCap?: number | null; incidents?: unknown[] }
function data(cl: Cl, over: Partial<Record<'counters' | 'budgets', unknown>> = {}): LanesData {
  const slot = <T,>(value: T) => ({ value, failed: null, generatedAt: null })
  return {
    cc: slot({
      monitor: { last_tick_at: new Date(now - 60e3).toISOString(), stale_after_s: 900 },
      ranges: { tz: 'Europe/Warsaw', rows: [], daily: [] },
      clients: [{ client_id: cl.id, status: cl.status ?? 'healthy', incidents: cl.incidents ?? [], status_reason: 'r',
        invitation: { capacity: { daily_used: cl.used ?? 30, daily_cap: cl.cap ?? 100, weekly_used: cl.wUsed ?? 70, weekly_cap: cl.wCap ?? null }, session: null },
        dm: { capacity: { daily_cap: 100 } }, inmail: null }],
    }),
    counters: slot(over.counters ?? []), budgets: slot(over.budgets ?? null), gov: slot([]), pauses: slot({}), replacement: slot([]),
    ready: slot({ saturdayNy: false, lanes: [{ seat: cl.id, lane: 'competitor_engager', label: 'x', n: 9, capped: false, campaignId: null, off: null }] }),
  } as unknown as LanesData
}
const lda = (seat: string, limit: number) => [{ seat, action_type: 'connection_request', count: 0, daily_limit: limit }]
const week = (seat: string, sent_week: number, remaining: number, cap = 200) => [{ seat, cap, sent_week, remaining, resets_at: '2026-12-07T00:00:00Z' }]

it('ARCH: the monitor says 100, the counter the sender enforces says 40, so the card says 40', () => {
  const d = data({ id: 'arch' }, { counters: lda('arch', 40), budgets: week('arch', 72, 128) })
  const m = seatCardModel(def('arch', 'arch', 'Davorin'), d, now, undefined, undefined, {})
  expect(m.lines[0]).toBe('Invites 30/40 today · 72/200 this week')
  expect(m.tab).toBe('Davorin 30/40 today · healthy')
})
it('the week budget lowers today when it has less left than the day', () => {
  const b = bindingOf(todayOf(data({ id: 'arch' }).cc.value as CcPayload, 'arch', now), 'arch', lda('arch', 40), week('arch', 195, 5))
  expect(b).toMatchObject({ sent: 30, cap: 35, byWeek: true, wUsed: 195, wCap: 200 })
  const m = seatCardModel(def('arch', 'arch', 'Davorin'), data({ id: 'arch' }, { counters: lda('arch', 40), budgets: week('arch', 195, 5) }), now, undefined, undefined, {})
  expect(m.lines[0]).toBe('Invites 30/35 today (week cap) · 195/200 this week')
})
it('a healthy seat at its binding cap says capacity reached', () => {
  const m = seatCardModel(def('arch', 'arch', 'Davorin'), data({ id: 'arch', used: 40 }, { counters: lda('arch', 40), budgets: week('arch', 80, 120) }), now, undefined, undefined, {})
  expect(m.tab).toBe('Davorin 40/40 today · capacity reached')
})
it('no budget read (Zeke, or a failed read): the lowest daily gate and the monitor’s own week', () => {
  const m = seatCardModel(def('swishdm_zeke', 'swishdm', 'Zeke'), data({ id: 'swishdm_zeke', used: 6, cap: 15, wUsed: 6, wCap: 90 }, { counters: lda('swishdm_zeke', 40) }), now, undefined, undefined, {})
  expect(m.lines[0]).toBe('Invites 6/15 today · 6/90 this week')
  const failed = bindingOf(todayOf(data({ id: 'arch' }).cc.value as CcPayload, 'arch', now), 'arch', lda('arch', 40), [{ seat: 'arch', error: 'boom' }])
  expect(failed).toMatchObject({ cap: 40, byWeek: false, wCap: null })
})

it('Zeke with only an empty-queue incident: "0 ready", no incident block on his page', () => {
  const d = data({ id: 'swishdm_zeke', status: 'incident', used: 6, cap: 15, wCap: 90, incidents: [inc('no_eligible_prospects')] })
  const m = seatCardModel(def('swishdm_zeke', 'swishdm', 'Zeke'), d, now, undefined, undefined, {})
  expect(m.tab).toBe('Zeke 6/15 today · 0 ready')
  expect(m.state).toMatchObject({ word: 'No leads ready' })
  render(<ControlCell seat="swishdm_zeke" ctx={{ d, now }} />)
  expect(document.querySelector('[data-queue-empty]')?.textContent).toMatch(/^0 ready/)
  expect(document.querySelector('[data-verb="acknowledge"]')).toBeNull()
})
it('a real fault still shows as an incident, also beside an empty queue', () => {
  const d = data({ id: 'swishdm_zeke', status: 'incident', used: 6, cap: 15, incidents: [inc('no_eligible_prospects'), inc('provider_rejection')] })
  const m = seatCardModel(def('swishdm_zeke', 'swishdm', 'Zeke'), d, now, undefined, undefined, {})
  expect(m.tab).toBe('Zeke 6/15 today · incident')
  render(<ControlCell seat="swishdm_zeke" ctx={{ d, now }} />)
  expect(document.querySelector('[data-queue-empty]')).toBeNull()
  expect(document.querySelector('[data-verb="acknowledge"]')).not.toBeNull()
})
it('a confirmed rate limit stays a rate limit', () => {
  const rl = inc('provider_rejection', { cause: { status: 'confirmed', underlying_restriction: 'invitation_limit_or_repeat' } })
  const m = seatCardModel(def('arch', 'arch', 'Davorin'), data({ id: 'arch', status: 'incident', incidents: [rl] }, { counters: lda('arch', 40) }), now, undefined, undefined, {})
  expect(m.tab).toBe('Davorin 30/40 today · rate limited')
})

it('the counter the gate compares is ahead of the monitor: its count is today’s use, and at 40/40 the seat is at capacity', () => {
  const counters = [{ seat: 'arch', action_type: 'connection_request', count: 40, daily_limit: 40 }]
  const m = seatCardModel(def('arch', 'arch', 'Davorin'), data({ id: 'arch', used: 38 }, { counters, budgets: week('arch', 80, 120) }), now, undefined, undefined, {})
  expect(m.tab).toBe('Davorin 40/40 today · capacity reached')
})
it('a week spent before today’s first send: 0/0 today, week cap reached', () => {
  const m = seatCardModel(def('arch', 'arch', 'Davorin'), data({ id: 'arch', used: 0 }, { counters: lda('arch', 40), budgets: week('arch', 200, 0) }), now, undefined, undefined, {})
  expect(m.tab).toBe('Davorin 0/0 today · week cap reached')
  expect(m.lines[0]).toBe('Invites 0/0 today (week cap) · 200/200 this week')
})
it('a real fault beside an empty queue: the fault’s own text is the one shown', () => {
  const d = data({ id: 'swishdm_zeke', status: 'incident', incidents: [inc('no_eligible_prospects', { plain_cause: 'Queue ran dry' }), inc('provider_rejection', { plain_cause: 'The provider refused the send' })] })
  render(<ControlCell seat="swishdm_zeke" ctx={{ d, now }} />)
  expect(document.querySelector('.dl-inc .dl-lead')?.textContent).toBe('The provider refused the send')
})
