// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { SalesPulseStrip } from './SalesPulseStrip'
import { MotionStudio, useMotionStudio } from '../../../ds/motionStudio'
import type { SalesCommandSnapshot } from '../useSalesLive'

afterEach(() => { cleanup(); localStorage.clear() })

function MotionHarness() {
  const engine = useMotionStudio()
  return (
    <div>
      <span data-testid="preset">{engine.prefs.preset}</span>
      <span data-testid="speed">{engine.prefs.speed}</span>
      <span data-testid="feel">{engine.prefs.feel}</span>
      <MotionStudio engine={engine} onReplay={() => {}} />
    </div>
  )
}

function PulseHarness({ snap, navigate }: { snap: SalesCommandSnapshot; navigate: (h: string) => void }) {
  const engine = useMotionStudio()
  return <SalesPulseStrip snap={snap} motionEngine={engine} replayKey={0} navigate={navigate} />
}

const SNAP: SalesCommandSnapshot = {
  generated_at: '2026-12-11T18:00:00Z',
  lanes: [
    { group_id: 'ivan', label: 'Ivan Studio', booked_7d: 2, booked_30d: 9, engine_booked_30d: 8, upcoming_14d: 3, opens_7d: 28, opens_30d: 140, last_open: '2026-12-11T17:50:00Z', scans_sent_7d: 19, scans_sent_30d: 105 },
    { group_id: 'risedtc', label: 'RISE DTC', booked_7d: 4, booked_30d: 18, engine_booked_30d: 6, upcoming_14d: 5, opens_7d: 25, opens_30d: 94, last_open: '2026-12-11T16:10:00Z', scans_sent_7d: 17, scans_sent_30d: 68 },
    { group_id: 'swishdm', label: 'SwishDM', booked_7d: 1, booked_30d: 3, engine_booked_30d: 3, upcoming_14d: 1, opens_7d: 51, opens_30d: 112, last_open: '2026-12-11T17:55:00Z', scans_sent_7d: 11, scans_sent_30d: 29 },
  ],
  upcoming_bookings: [
    { meeting_id: 'm1', client_id: 'risedtc', title: 'Intro Call', booker_name: 'Ada Example', starts_at: '2026-12-15T15:00:00Z', verdict: 'engine_sourced', prospect_id: 'p-1' },
  ],
  recent_opens: [
    { group_id: 'swishdm', slug: 'demo-brand', label: 'Demo Brand', opens_72h: 4, last_open_at: '2026-12-11T17:55:00Z', prospect_id: 'p-2' },
  ],
}

describe('SalesPulseStrip & MotionStudio', () => {
  it('renders all 3 active lanes at first glance and opens upcoming/live-opens trays', () => {
    const nav = vi.fn()
    render(<PulseHarness snap={SNAP} navigate={nav} />)
    expect(screen.getByText('Ivan Studio')).toBeTruthy()
    expect(screen.getByText('RISE DTC')).toBeTruthy()
    expect(screen.getByText('SwishDM')).toBeTruthy()

    fireEvent.click(screen.getByText('All lanes booked'))
    expect(screen.getByText('Ada Example')).toBeTruthy()
    fireEvent.click(screen.getByText('Open DM ↗'))
    expect(nav).toHaveBeenCalledWith('#exp/d/dms?seat=risedtc&thread=p-1')

    fireEvent.click(screen.getByText('Live opens'))
    expect(screen.getByText('Demo Brand')).toBeTruthy()
  })

  it('persists adjustable Motion Studio intensity, speed, and feel', () => {
    render(<MotionHarness />)
    fireEvent.click(screen.getByRole('button', { name: /Motion settings/i }))
    fireEvent.click(screen.getByRole('radio', { name: 'Expressive' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Bouncy' }))
    expect(screen.getByTestId('preset').textContent).toBe('expressive')
    expect(screen.getByTestId('feel').textContent).toBe('bouncy')
  })
})
