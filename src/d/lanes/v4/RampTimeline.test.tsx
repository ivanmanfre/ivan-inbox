// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FALLBACK_GROUPS } from '../../seatGroups'
import type { FleetTelemetry } from './FleetMatrix'
import { RampTimeline } from './RampTimeline'
import type { SeatCardModel } from './SeatGroups'

afterEach(cleanup)

const card = (key: SeatCardModel['key'], name: string, word = 'Healthy', tone = 'live'): SeatCardModel => ({
  key, name, full: `${name} Test`, state: { word, tone, time: null },
  tab: `${name} 20/40 today`, count: '20/40', lines: [], warn: [], waiting: 0, progressPct: 50,
})

const tel = (over: Partial<FleetTelemetry> = {}): FleetTelemetry => ({
  invSent: 20, invCap: 40, byWeek: false, weekUsed: 80, weekCap: 200,
  dmSent: 5, dmCap: 40, inmailSent: null, inmailCap: null, hasInmail: false,
  ready: 40, runwayDays: 4, sharedQueue: false, rampNote: null, windowNote: 'Window 09:00–18:00', isStudio: false,
  ...over,
})

describe('RampTimeline', () => {
  it('renders per-seat rows without summing caps, toggles Today window / 7d Ramp, and opens a seat on click', () => {
    const onOpenSeat = vi.fn()
    const swishGroup = FALLBACK_GROUPS.find(g => g.key === 'swishdm')!
    const models: Partial<Record<SeatCardModel['key'], SeatCardModel>> = {
      swishdm: card('swishdm', 'Jonathan', 'Healthy', 'live'),
      swishdm_zeke: card('swishdm_zeke', 'Zeke', 'Capacity reached', 'warn'),
    }
    const telemetry: Partial<Record<SeatCardModel['key'], FleetTelemetry>> = {
      swishdm: tel({ invSent: 25, invCap: 40, rampNote: 'Ramp 30 → 30 → 40' }),
      swishdm_zeke: tel({ invSent: 15, invCap: 15, weekUsed: 60, weekCap: 90 }),
    }

    render(
      <RampTimeline
        groups={[swishGroup]}
        models={models}
        telemetry={telemetry}
        now={Date.parse('2026-12-19T12:30:00Z')}
        onOpenSeat={onOpenSeat}
      />,
    )

    expect(document.querySelectorAll('[data-tl-seat]').length).toBe(2)
    // Caps stay strictly per-seat (25/40 and 15/15, never 40/55).
    expect(screen.getByText('25/40')).toBeTruthy()
    expect(screen.getByText('15/15')).toBeTruthy()
    expect(screen.queryByText('40/55')).toBeNull()

    // Toggle to 7d Ramp mode and verify ramp steps render.
    fireEvent.click(screen.getByRole('tab', { name: '7d Ramp' }))
    expect(screen.getByText('40/d')).toBeTruthy()
    expect(screen.getByText('60/90 this week')).toBeTruthy()

    // Clicking a row drills into that exact seat.
    fireEvent.click(document.querySelector('[data-tl-seat="swishdm_zeke"]')!)
    expect(onOpenSeat).toHaveBeenCalledWith('swishdm', 'swishdm_zeke')
  })
})
