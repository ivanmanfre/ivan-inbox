// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AcceptRow, AcceptShift } from './AcceptShift'
import { changeDay, changeLine, changeShift, posterLine, posterPct, recentShift, type SeatActivity } from '../acceptShift'

// Invented figures: no real seat data.
const seat = (over: Partial<SeatActivity> = {}): SeatActivity => ({
  seat_key: 'arch', accepted: 30, invited: 100,
  recent_accepted: 18, recent_invited: 60, usual_accepted: 300, usual_invited: 1000,
  poster_checked: null, poster_yes: null,
  change_at: null, since_accepted: null, since_invited: null, before_accepted: null, before_invited: null,
  ...over,
})
const rows = [seat(), seat({ seat_key: 'ivan', recent_accepted: 3 })]
vi.mock('../../../lib/supabase', () => ({ supabase: { rpc: vi.fn(async () => ({ data: rows, error: null })) } }))
afterEach(cleanup)

it('marks the last 3 days only on a real change against the usual', () => {
  expect(recentShift(seat({ recent_accepted: 3 }))).toBe(-1)
  expect(recentShift(seat({ recent_accepted: 35 }))).toBe(1)
  expect(recentShift(seat({ recent_accepted: 20 }))).toBe(0)
  expect(recentShift(seat({ recent_accepted: 0, recent_invited: 19 }))).toBe(0)
})

it('compares acceptance since the change with the 30 days before, two-proportion', () => {
  const ch = { change_at: '2030-01-02T10:00:00+00:00', before_accepted: 250, before_invited: 1000 }
  expect(changeShift(seat({ ...ch, since_accepted: 30, since_invited: 60 }))).toBe(1)
  expect(changeShift(seat({ ...ch, since_accepted: 3, since_invited: 60 }))).toBe(-1)
  expect(changeShift(seat({ ...ch, since_accepted: 17, since_invited: 60 }))).toBe(0)
  expect(changeShift(seat({ ...ch, since_accepted: 20, since_invited: 29 }))).toBe(0)
  expect(changeShift(seat({ since_accepted: 30, since_invited: 60, before_accepted: 250, before_invited: 1000 }))).toBe(0)
  expect(changeLine(seat({ ...ch, since_accepted: 30, since_invited: 60 }))).toBe('Since posters-first (Jan 2): 50% of 60 vs 25% of 1000 before')
  expect(changeLine(seat({ ...ch, since_accepted: 0, since_invited: 0 }))).toBe('Since posters-first (Jan 2): no invites 3 days old yet vs 25% of 1000 before')
  expect(changeLine(seat())).toBeNull()
})

it('reads Postgres times as the Warsaw day', () => {
  expect(changeDay('2030-01-02 10:00:00+00')).toBe('Jan 2')
  expect(changeDay('2030-01-02T23:30:00+00:00')).toBe('Jan 3')
  expect(changeDay('soon')).toBeNull()
})

it('shows posters from 10 checked invites', () => {
  expect(posterPct(seat({ poster_checked: 9, poster_yes: 5 }))).toBeNull()
  expect(posterPct(seat({ poster_checked: 12, poster_yes: 7 }))).toBe(58)
  expect(posterLine(seat({ poster_checked: 12, poster_yes: 7 }))).toBe('Posted in last 30 days: 7 of 12 invites checked')
  expect(posterLine(seat())).toBeNull()
})

it('draws a drop in orange with a down arrow and keeps a steady seat plain', () => {
  render(<ul><AcceptRow name="Down" s={seat({ seat_key: 'a', recent_accepted: 3 })} /><AcceptRow name="Steady" s={seat({ seat_key: 'b' })} /></ul>)
  const down = screen.getByText('Down').closest('li')!
  expect(down.querySelector('.dl4-acc-down')?.textContent).toBe('5% ↓')
  const steady = screen.getByText('Steady').closest('li')!
  expect(steady.querySelector('.dl4-acc-down, .dl4-acc-up')).toBeNull()
  expect(steady.textContent).toContain('usual 30%')
})

it('reads the RPC and lists the asked seats in order', async () => {
  render(<AcceptShift seats={[{ key: 'ivan', name: 'One' }, { key: 'arch', name: 'Two' }, { key: 'nobody', name: 'Three' }]} />)
  expect(await screen.findByText('One')).toBeTruthy()
  expect(screen.getByText('Two')).toBeTruthy()
  expect(screen.queryByText('Three')).toBeNull()
  expect(document.querySelector('[data-acc-seat="ivan"] .dl4-acc-down')?.textContent).toBe('5% ↓')
})
