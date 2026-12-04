// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SpendTrend } from './SpendTrend'

const read = vi.fn<(_signal?: AbortSignal) => Promise<unknown>>()
vi.mock('../../lib/supabase', () => ({ supabase: {} }))
vi.mock('./spendTrendData', async original => {
  const data = await original<typeof import('./spendTrendData')>()
  return { ...data, fetchSpendTrend: (signal?: AbortSignal) => read(signal).then(data.parseSpendTrend) }
})
// Invented numbers only: this repo is public.
const days = (vals: number[]) => vals.map((usd, i) => ({ day: `2026-03-${String(10 + i).padStart(2, '0')}`, usd }))
const lane = (name: string, o: Record<string, unknown> = {}) => ({
  lane: name, today: 1, yesterday: 2, days: days([1, 2, 3, 4, 5, 6, 2]),
  last7: 23, prev7: 20, last7_delta: 3, last7_pct: 15,
  mtd: 40, mtd_prev: 50, mtd_delta: -10, mtd_pct: -20,
  last30: 100, prev30: 0, last30_delta: 100, last30_pct: null, ...o,
})
const feed = (mtd_days = 9) => ({
  schema_version: 1, generated_at: '2026-03-19T12:00:00Z', timezone: 'UTC', as_of: '2026-03-19', mtd_days,
  lanes: [lane('all', { yesterday: 9.5 }), lane('unassigned', { yesterday: 0.004 }), lane('swishdm'), lane('arch'), lane('risedtc'), lane('ivan')],
})
afterEach(() => { cleanup(); read.mockReset() })

it('draws every client, then Unassigned, then the total, with numbers first', async () => {
  read.mockResolvedValue(feed())
  render(<SpendTrend />)
  await screen.findByText('Unassigned / hand-run')
  const names = [...document.querySelectorAll('.dl-sp-name')].map(n => n.textContent)
  expect(names).toEqual(['Ivan', 'Rise', 'ARCH', 'SwishDM', 'Unassigned / hand-run', 'All clients'])
  const all = document.querySelector('[data-lane=all]') as HTMLElement
  expect(within(all).getByText('$9.50')).toBeTruthy()
  expect(within(document.querySelector('[data-lane=unassigned]') as HTMLElement).getByText('<$0.01')).toBeTruthy()
  expect(screen.getByText(/Days are UTC/)).toBeTruthy()
})

it('shows direction in words and arrows, abs figures, and a 7-day bar row', async () => {
  read.mockResolvedValue(feed())
  render(<SpendTrend />)
  await screen.findByText('Unassigned / hand-run')
  const ivan = document.querySelector('[data-lane=ivan]') as HTMLElement
  expect(within(ivan).getByText('▲ up 15%')).toBeTruthy()
  expect(within(ivan).getByText('$23.00 vs $20.00 · +$3.00')).toBeTruthy()
  expect(within(ivan).getByText('▼ down 20%')).toBeTruthy()
  expect(within(ivan).getByText('$40.00 vs $50.00 · -$10.00')).toBeTruthy()
  expect(within(ivan).getByText('Month vs last month (9d)')).toBeTruthy()
  expect(ivan.querySelectorAll('.dl-sp-bars i').length).toBe(7)
  expect(ivan.querySelector('.dl-sp-bars')?.getAttribute('aria-label')).toMatch(/Last 7 days: Tue \$1\.00, Wed \$2\.00/)
})

it('reads a zero base as new, never as a made-up percent, and has no month figure on the 1st', async () => {
  read.mockResolvedValue(feed(0))
  render(<SpendTrend />)
  await screen.findByText('Unassigned / hand-run')
  const ivan = document.querySelector('[data-lane=ivan]') as HTMLElement
  expect(within(ivan).getByText('▲ up new')).toBeTruthy()
  expect(within(ivan).getByText('no full day yet this month')).toBeTruthy()
})

it('rejects a malformed feed instead of drawing it', async () => {
  read.mockResolvedValue({ ...feed(), schema_version: 2 })
  render(<SpendTrend />)
  expect(await screen.findByRole('alert')).toBeTruthy()
  expect(screen.getByText(/Spend feed is malformed at schema_version/)).toBeTruthy()
})
