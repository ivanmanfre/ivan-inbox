// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FALLBACK_GROUPS } from '../../seatGroups'
import { FleetMatrix, type FleetTelemetry } from './FleetMatrix'
import { MotionStudio, useLanesMotion, writeLanesMotionPrefs, DEFAULT_MOTION_PREFS } from './lanesMotion'
import type { SeatCardModel } from './SeatGroups'
import type { SeatActivity } from '../acceptShift'

beforeEach(() => {
  localStorage.clear()
  writeLanesMotionPrefs(DEFAULT_MOTION_PREFS)
})
afterEach(cleanup)

const card = (key: SeatCardModel['key'], name: string, word: string, tone: string, waiting = 0, warn: string[] = []): SeatCardModel => ({
  key, name, full: `${name} Test`, state: { word, tone, time: null },
  tab: `${name} 10/40 today · ${word.toLowerCase()}`, count: '10/40', lines: [], warn, waiting, progressPct: 25,
})

const tel = (over: Partial<FleetTelemetry> = {}): FleetTelemetry => ({
  invSent: 10, invCap: 40, byWeek: false, weekUsed: 50, weekCap: 200,
  dmSent: 8, dmCap: 50, inmailSent: null, inmailCap: null, hasInmail: false,
  ready: 42, runwayDays: 4, sharedQueue: false, rampNote: null, windowNote: null, isStudio: false,
  ...over,
})

function MotionHost({ onReplay = vi.fn() }: { onReplay?: () => void }) {
  const engine = useLanesMotion()
  return (
    <div data-effective={engine.effective} data-speed={engine.prefs.speed} data-feel={engine.prefs.feel}>
      <MotionStudio engine={engine} onReplay={onReplay} />
    </div>
  )
}

it('renders every active seat in one glance, highlights urgent alerts, and drills into a seat on click', () => {
  const onOpenSeat = vi.fn()
  const onOpenGroup = vi.fn()
  const models: Partial<Record<SeatCardModel['key'], SeatCardModel>> = {
    ivan: card('ivan', 'Iván', 'Rate limited', 'warn', 2),
    anna: card('anna', 'Anna', 'Enabled', 'live', 0),
    leah: card('leah', 'Leah', 'Enabled', 'live', 0),
    swishdm: card('swishdm', 'Jonathan', 'Capacity reached', 'warn', 1),
    swishdm_zeke: card('swishdm_zeke', 'Zeke', 'Healthy', 'live', 0),
    risedtc: card('risedtc', 'Mattan', 'No leads ready', 'warn', 1),
  }
  const telemetry: Partial<Record<SeatCardModel['key'], FleetTelemetry>> = {
    ivan: tel({ invSent: 39, invCap: 40, ready: 120 }),
    anna: tel({ invSent: 19, invCap: 30, ready: 10, isStudio: true, studio: { enabled: true, pause_reason: null, daily_cap: 30, sent_today: 19, pending: 300, accepted: 90, replied: 25, queued: 10, last_sync_at: null } }),
    leah: tel({ invSent: 0, invCap: 25, ready: 21, isStudio: true, studio: { enabled: true, pause_reason: null, daily_cap: 25, sent_today: 0, pending: 100, accepted: 30, replied: 8, queued: 21, last_sync_at: null } }),
    swishdm: tel({ invSent: 40, invCap: 40, ready: 2, sharedQueue: true, hasInmail: true, inmailSent: 8, inmailCap: 10 }),
    swishdm_zeke: tel({ invSent: 22, invCap: 30, ready: 2, sharedQueue: true }),
    risedtc: tel({ invSent: 34, invCap: 55, ready: 0, runwayDays: 0 }),
  }
  const activity: SeatActivity[] = [
    { seat_key: 'risedtc', accepted: 50, invited: 200, recent_accepted: 15, recent_invited: 60, usual_accepted: 150, usual_invited: 750, poster_checked: 100, poster_yes: 42, change_at: null, since_accepted: null, since_invited: null, before_accepted: null, before_invited: null },
  ]

  function Host() {
    const engine = useLanesMotion()
    return (
      <FleetMatrix
        groups={FALLBACK_GROUPS}
        models={models}
        telemetry={telemetry}
        activity={activity}
        readyMeta={{ swishdm_awaiting_release: 5 }}
        motionEngine={engine}
        replayKey={0}
        onOpenSeat={onOpenSeat}
        onOpenGroup={onOpenGroup}
      />
    )
  }

  render(<Host />)

  // Every visible seat renders on one screen.
  const expectedSeats = FALLBACK_GROUPS.flatMap(g => g.seats).length
  expect(document.querySelectorAll('[data-fleet-seat]').length).toBe(expectedSeats)
  // Attention pills surface rate limited & 0-ready seats.
  expect(screen.getAllByText('Rate limited').length).toBeGreaterThanOrEqual(2)
  expect(screen.getAllByText('No leads ready').length).toBeGreaterThanOrEqual(2)
  // Shared SwishDM queue badge includes awaiting release count.
  expect(document.body.textContent).toContain('awaiting release')
  // Inline acceptance & posters for Mattan.
  expect(document.body.textContent).toContain('42% posters')

  // Clicking Mattan's seat card drills into RISE/risedtc.
  const mattanCard = document.querySelector('[data-fleet-seat="risedtc"]') as HTMLElement
  fireEvent.click(mattanCard)
  expect(onOpenSeat).toHaveBeenCalledWith('risedtc', 'risedtc')
})

it('lets the user adjust animation intensity, speed, feel, and replay in Motion Studio', () => {
  const onReplay = vi.fn()
  render(<MotionHost onReplay={onReplay} />)

  const trigger = screen.getByRole('button', { name: /Motion settings/i })
  fireEvent.click(trigger)
  expect(screen.getByRole('dialog', { name: 'Animation settings' })).toBeTruthy()

  fireEvent.click(screen.getByRole('radio', { name: 'Expressive' }))
  expect(document.querySelector('[data-effective="expressive"]')).not.toBeNull()

  fireEvent.click(screen.getByRole('radio', { name: 'Bouncy' }))
  expect(document.querySelector('[data-feel="bouncy"]')).not.toBeNull()

  const slider = screen.getByLabelText('Animation speed') as HTMLInputElement
  fireEvent.change(slider, { target: { value: '1.4' } })
  expect(document.querySelector('[data-speed="1.4"]')).not.toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Replay' }))
  expect(onReplay).toHaveBeenCalledTimes(1)

  fireEvent.click(screen.getByRole('button', { name: 'Reset' }))
  expect(document.querySelector('[data-effective="full"]')).not.toBeNull()
})
