// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BandCtx } from '../bandCells'
import { parseSpendTrend } from '../spendTrendData'
import { SeatView4 } from './SeatView'

const readSpend = vi.fn<(_signal?: AbortSignal) => Promise<unknown>>()
vi.mock('../../../lib/supabase', () => ({ supabase: {} }))
vi.mock('../spendTrendData', async original => ({ ...(await original<typeof import('../spendTrendData')>()), fetchSpendTrend: (signal?: AbortSignal) => readSpend(signal) }))
vi.mock('../ClientCost', () => ({ ClientCost: () => null }))
vi.mock('../../../ds/Segmented', () => ({ Segmented: () => null }))
vi.mock('../supply', () => ({ supplyOf: () => ({ ready: null, lanes: [], rate: 0, runwayDays: null, refill: null, in7: 0, out7: 0, emptyIn: null, days: null }) }))
vi.mock('../bandCells', () => ({ InboundCell: () => null }))
vi.mock('../seatCells', () => ({ TodayCell: () => null, ControlCell: () => null }))
vi.mock('../ChannelsSheet', () => ({ ChannelsSheet: () => null }))
vi.mock('../LogSheet', () => ({ LogSheet: () => null }))
vi.mock('../ProblemsSheet', () => ({ ProblemsSheet: () => null }))
vi.mock('./Numbers', () => ({ Numbers: () => null }))
vi.mock('./Supply', () => ({ Supply: () => null }))
vi.mock('./Sending', () => ({ Sending: () => null }))
vi.mock('./Email', () => ({ Email: () => null }))
vi.mock('./History', () => ({ History: () => null, Rates: () => null }))
vi.mock('./InterestPerformance', () => ({ InterestPerformance: () => null }))

beforeEach(() => { localStorage.clear(); readSpend.mockReset() })
afterEach(cleanup)

const lane = (name: string, yesterday: number) => ({ lane: name, today: 1, yesterday, days: Array.from({ length: 7 }, (_, i) => ({ day: `2026-03-${10 + i}`, usd: i })), last7: 10, prev7: 5, last7_delta: 5, last7_pct: 100, mtd: 3, mtd_prev: 3, mtd_delta: 0, mtd_pct: 0, last30: 40, prev30: 40, last30_delta: 0, last30_pct: 0 })

it('lazy-loads the Spend card in the Spend & Cost tab, with the unassigned line', async () => {
  readSpend.mockResolvedValue({ schema_version: 1, generated_at: '2026-03-19T12:00:00Z', timezone: 'UTC', as_of: '2026-03-19', mtd_days: 3, lanes: ['ivan', 'risedtc', 'arch', 'swishdm', 'unassigned', 'all'].map((n, i) => lane(n, 10 + i)) })
  parseSpendTrend(await readSpend())
  readSpend.mockClear()
  const ctx = { d: { cc: { value: null }, inbound: { value: null } }, now: Date.parse('2026-03-19T12:00:00Z'), range: '7d' } as unknown as BandCtx
  render(<SeatView4 seat="ivan" ctx={ctx} range="7d" setRange={() => {}} onCustom={() => {}} retry={() => {}} />)
  expect(readSpend).not.toHaveBeenCalled()
  const spendTab = screen.getByRole('tab', { name: /Spend & Cost/ })
  fireEvent.click(spendTab)
  expect(spendTab.getAttribute('aria-selected')).toBe('true')
  await screen.findByText('Unassigned / hand-run')
  expect(screen.getByText('$14.00')).toBeTruthy()
})
