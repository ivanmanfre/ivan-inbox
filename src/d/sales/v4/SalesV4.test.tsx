// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import type { CallRow } from '../../../lib/transcripts'
import type { DRoute } from '../../route'

const salesDataMounts = vi.hoisted(() => ({ n: 0 }))
const now = new Date('2026-11-17T10:00:00Z')
const mk = (id: string, ivanPct: number | null): CallRow => ({
  id, title: 'Meet', date: '2026-11-10T13:00:00Z', duration_minutes: 30, participants: ['Ivan Manfredi', 'Ada'],
  talk_stats: ivanPct == null ? null : { words: { 'Ivan Manfredi': 10, Ada: 5 }, total: 15, ivan_pct: ivanPct },
  summary: 'S', action_items: null, topics: null, follow_up_draft: null, follow_up_sent: false,
  source: 'ivan-listener', meeting_type: 'sales_call', brief: null,
})
const calls = [
  mk('a', 70), { ...mk('b', null), summary: 'Renewal', date: '2026-11-03T13:00:00Z' },
  { ...mk('client', null), source: 'fathom-risedtc' },
  { ...mk('client-copy', null), source: 'fathom-risedtc' },
  { ...mk('checkin', null), meeting_type: 'client_checkin', summary: 'Renewal' },
  { ...mk('unclear', null), meeting_type: null, title: 'Meeting with Ivan' },
]
vi.mock('../../../lib/supabase', () => ({
  supabase: {
    rpc: vi.fn(async () => ({ error: null, data: [
      { meeting_id: 'missed', name: 'Prospect A', starts_at: '2026-11-18T23:30:00Z', outcome: 'NO_SHOW', deal_status: null, prospect_id: null },
      { meeting_id: 'unknown', name: 'Prospect B', starts_at: '2026-11-17T11:00:00Z', outcome: null, deal_status: 'open', prospect_id: 'prospect-b' },
    ] })),
  },
}))
vi.mock('../../ui/AnswerRow', () => ({
  AnswerRow: ({ title, tools }: { title: ReactNode; tools: ReactNode }) => <><h1>{title}</h1>{tools}</>,
}))
vi.mock('../useSalesData', () => ({
  useSalesData: () => (salesDataMounts.n++, {
    now, week: { from: '2026-11-16', to: '2026-11-22' }, events: [], packs: [], calls,
    state: { events: 'ok', packs: 'ok', calls: 'ok' }, saved: {}, eventsError: '', retry: () => {},
  }),
}))
import SalesPage from './SalesV4'
import SalesV3 from '../V3'

afterEach(cleanup)
const route = (q = '', sub: string | null = null): DRoute => ({ place: 'sales', sub, query: new URLSearchParams(q) })

it('opens on sales recordings and shows a talk line only when the share is known', () => {
  render(<SalesPage layout="desktop" route={route()} navigate={() => {}} />)
  expect(document.querySelector('.sl4-segments [aria-selected="true"]')?.textContent).toContain('Sales')
  expect(screen.getByRole('link', { name: 'Call results' }).getAttribute('href')).toBe('#exp/d/sales/results')
  const rows = document.querySelectorAll('[data-call]')
  expect(rows.length).toBe(2)
  const talk = document.querySelectorAll('.sl4-cr [data-talk]')
  expect(talk).toHaveLength(1)
  expect(talk[0].textContent).toBe('You 70% of the talking')
})

it('client recordings have their own tab, and older call links open in the correct category', () => {
  const first = render(<SalesPage layout="desktop" route={route('seg=clients')} navigate={() => {}} />)
  expect([...document.querySelectorAll('[data-call]')].map(row => row.getAttribute('data-call'))).toEqual(['checkin', 'client'])
  expect([...document.querySelectorAll('.sl-client-group')].map(heading => heading.textContent)).toEqual(['Your client calls', 'Client team recordings'])
  expect(document.querySelector('[data-call="client"]')?.textContent).toContain('RISE DTC')
  first.unmount()
  render(<SalesPage layout="phone" route={route('seg=mine&call=client-copy')} navigate={() => {}} />)
  expect(document.querySelector('.sl-back')?.textContent).toContain('2 of 2, Clients')
  expect(document.querySelector('[data-open-call="client"]')).toBeTruthy()
})

it('preserves the phone search and selected Warsaw week when returning from a recording', () => {
  const page = (q: string) => <SalesPage layout="phone" route={route(q)} navigate={() => {}} />
  const view = render(page('seg=sales'))
  fireEvent.change(document.querySelector('.sl5-search')!, { target: { value: 'Ada' } })
  fireEvent.click(document.querySelector('[aria-label^="Week of 2026-11-09"]')!)
  view.rerender(page('seg=sales&call=a'))
  expect(document.querySelector('.sl-back')).toBeTruthy()
  view.rerender(page('seg=sales'))
  expect(document.querySelector<HTMLInputElement>('.sl5-search')?.value).toBe('Ada')
  expect(document.querySelector('[aria-label^="Week of 2026-11-09"]')?.getAttribute('aria-pressed')).toBe('true')
})

it('steps through search matches only and keeps position in that set on the phone', () => {
  const navigate = vi.fn()
  const page = (q: string) => <SalesPage layout="phone" route={route(q)} navigate={navigate} />
  const view = render(page('seg=all'))
  fireEvent.change(document.querySelector('.sl5-search')!, { target: { value: ' renewal ' } })
  expect([...document.querySelectorAll('[data-call]')].map(row => row.getAttribute('data-call'))).toEqual(['checkin', 'b'])
  view.rerender(page('seg=all&call=checkin'))
  expect(document.querySelector('.sl-back')?.textContent).toContain('1 of 2')
  expect(document.querySelector<HTMLButtonElement>('[data-verb="prev-call"]')?.disabled).toBe(true)
  fireEvent.click(document.querySelector('[data-verb="next-call"]')!)
  expect(navigate).toHaveBeenLastCalledWith(expect.stringContaining('call=b'))
  view.rerender(page('seg=all&call=b'))
  expect(document.querySelector('.sl-back')?.textContent).toContain('2 of 2')
  expect(document.querySelector<HTMLButtonElement>('[data-verb="next-call"]')?.disabled).toBe(true)
  fireEvent.keyDown(window, { key: 'k' })
  expect(navigate).toHaveBeenLastCalledWith(expect.stringContaining('call=checkin'))
})

it('selects only visible recordings on desktop and never steps out of a filtered week', () => {
  const navigate = vi.fn()
  render(<SalesPage layout="desktop" route={route('seg=sales&call=a')} navigate={navigate} />)
  fireEvent.click(document.querySelector('[aria-label^="Week of 2026-11-02"]')!)
  expect(document.querySelector('[data-open-call="b"]')).toBeTruthy()
  expect(document.querySelector('nav[aria-label="Step through calls"] small')?.textContent).toBe('1 of 1')
  fireEvent.keyDown(window, { key: 'j' })
  fireEvent.keyDown(window, { key: 'k' })
  expect(navigate).not.toHaveBeenCalled()
  fireEvent.change(document.querySelector('.sl5-search')!, { target: { value: 'unmatched' } })
  expect(document.querySelector('[data-open-call]')).toBeNull()
  expect(screen.getByText('No matching recordings.')).toBeTruthy()
})

it('the alternate Sales layout uses the same client archive', () => {
  render(<SalesV3 layout="desktop" route={route('seg=clients')} navigate={() => {}} />)
  expect([...document.querySelectorAll('[data-call]')].map(row => row.getAttribute('data-call'))).toEqual(['checkin', 'client'])
})

it('shows a recorded no-show without a transcript and keeps missing outcomes unconfirmed', async () => {
  render(<SalesPage layout="phone" route={route('', 'results')} navigate={() => {}} />)
  expect(await screen.findByText('No-show')).toBeTruthy()
  expect(screen.getByText('2026-11-19')).toBeTruthy()
  expect(screen.getByText('Unconfirmed')).toBeTruthy()
  expect(screen.getByText('Follow-up open')).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Prospect B' }).getAttribute('href')).toBe('#exp/d/dms?seat=ivan&thread=prospect-b')
})

it('the Email lists and Call results sub-screens (Orbit takes the same branch, not rendered here: it needs the Shell confirm provider) do not mount the Sales data; the Sales screen does', async () => {
  salesDataMounts.n = 0
  const r = render(<SalesPage layout="phone" route={route('', 'results')} navigate={() => {}} />)
  expect(await screen.findByText('No-show')).toBeTruthy()
  r.unmount()
  render(<SalesPage layout="desktop" route={route('', 'email')} navigate={() => {}} />)
  cleanup()
  expect(salesDataMounts.n).toBe(0)
  render(<SalesPage layout="desktop" route={route()} navigate={() => {}} />)
  expect(salesDataMounts.n).toBeGreaterThan(0)
})
