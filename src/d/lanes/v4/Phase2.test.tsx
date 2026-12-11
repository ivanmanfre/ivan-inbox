// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FALLBACK_GROUPS } from '../../seatGroups'
import type { SeatActivity } from '../acceptShift'
import type { HarvestLiveStatus } from '../useLanesLive'
import { FleetMatrix, type FleetTelemetry } from './FleetMatrix'
import { HarvestLogs } from './HarvestLogs'
import { DEFAULT_MOTION_PREFS, useLanesMotion, writeLanesMotionPrefs } from './lanesMotion'
import type { SeatCardModel } from './SeatGroups'
import { SeatInsights, analyzeSeat } from './SeatInsights'

const rpcMock = vi.hoisted(() => vi.fn())
vi.mock('../../../lib/supabase', () => ({ supabase: { rpc: rpcMock } }))

beforeEach(() => {
  localStorage.clear()
  writeLanesMotionPrefs(DEFAULT_MOTION_PREFS)
  rpcMock.mockReset()
})
afterEach(cleanup)

const makeActivity = (over: Partial<SeatActivity> = {}): SeatActivity => ({
  seat_key: 'risedtc',
  accepted: 40,
  invited: 200,
  recent_accepted: 12,
  recent_invited: 60,
  usual_accepted: 100,
  usual_invited: 500,
  poster_checked: 100,
  poster_yes: 50,
  change_at: null,
  since_accepted: null,
  since_invited: null,
  before_accepted: null,
  before_invited: null,
  ...over,
})

const activeHarvest: HarvestLiveStatus = {
  active: true,
  burst: true,
  feeding: true,
  active_label: 'Harvesting RISE engagers',
  started_at: '2026-12-11T17:50:00Z',
  last_run_at: '2026-12-11T17:54:00Z',
  last_lead_at: '2026-12-11T17:54:00Z',
  qualified_24h: 104,
  scanned_24h: 358,
  pending_queue: null,
}

describe('analyzeSeat per-seat improvement analysis', () => {
  it('flags Leah as idle when enabled with 0 sent and 21 qualified queued, plus copy lever on 79% posters / 11% accept', () => {
    const res = analyzeSeat({
      seatKey: 'leah',
      name: 'Leah',
      isStudio: true,
      enabled: true,
      pauseReason: null,
      stateWord: 'Enabled',
      invSent: 0,
      invCap: 25,
      ready: 21,
      pending: 119,
      accepted: 31,
      replied: 9,
      activity: makeActivity({ seat_key: 'leah', recent_accepted: 7, recent_invited: 64, poster_yes: 79, poster_checked: 100 }),
    })
    expect(res.tone).toBe('urgent')
    expect(res.items.some(i => i.id === 'studio-idle')).toBe(true)
    expect(res.items.some(i => i.id === 'copy-lever')).toBe(true)
  })

  it('flags Anna’s <1 day queue while crediting her strong accepted-to-reply conversion', () => {
    const res = analyzeSeat({
      seatKey: 'anna',
      name: 'Anna',
      isStudio: true,
      enabled: true,
      pauseReason: null,
      stateWord: 'Enabled',
      invSent: 19,
      invCap: 30,
      ready: 10,
      pending: 332,
      accepted: 109,
      replied: 34,
      activity: makeActivity({ seat_key: 'anna', recent_accepted: 12, recent_invited: 60, poster_yes: 70, poster_checked: 100 }),
    })
    expect(res.items.some(i => i.id === 'studio-low')).toBe(true)
    expect(res.items.some(i => i.id === 'studio-reply-good')).toBe(true)
  })

  it('pinpoints Zeke’s low acceptance + low poster share targeting gap and DM headroom', () => {
    const res = analyzeSeat({
      seatKey: 'swishdm_zeke',
      name: 'Zeke',
      isStudio: false,
      stateWord: 'Low stock',
      invSent: 22,
      invCap: 30,
      weekUsed: 71,
      weekCap: 180,
      dmSent: 2,
      dmCap: 50,
      ready: 2,
      sharedQueue: true,
      awaitingRelease: 5,
      rampNote: 'Ramp 30 → 30 → 40 a day · week 2: 30 a day',
      activity: makeActivity({ seat_key: 'swishdm_zeke', recent_accepted: 4, recent_invited: 50, poster_yes: 21, poster_checked: 100 }),
    })
    expect(res.items.some(i => i.id === 'poster-gap')).toBe(true)
    expect(res.items.some(i => i.id === 'supply-low')).toBe(true)
    expect(res.items.some(i => i.id === 'dm-headroom')).toBe(true)
  })

  it('explains Mattan’s 0 ready reserve as live-fed when harvesting is active and highlights strong reply rate', () => {
    const res = analyzeSeat({
      seatKey: 'risedtc',
      name: 'Mattan',
      isStudio: false,
      stateWord: 'No leads ready',
      invSent: 35,
      invCap: 55,
      weekUsed: 134,
      weekCap: 240,
      ready: 0,
      replyRate72h: 25.4,
      messaged72h: 71,
      activity: makeActivity({ seat_key: 'risedtc', recent_accepted: 13, recent_invited: 60, poster_yes: 40, poster_checked: 100 }),
      harvest: activeHarvest,
    })
    expect(res.items.some(i => i.id === 'supply-feeding')).toBe(true)
    expect(res.items.some(i => i.id === 'dm-reply-good')).toBe(true)
    render(<SeatInsights analysis={res} seatName="Mattan" />)
    expect(screen.getByRole('region', { name: 'Mattan improvement analysis' })).toBeTruthy()
  })
})

describe('FleetMatrix live harvesting & HarvestLogs collapsible drawer', () => {
  it('shows spinning live harvesting state for RISE instead of a dead 0-ready stop when harvest is active', () => {
    const models: Partial<Record<SeatCardModel['key'], SeatCardModel>> = {
      risedtc: {
        key: 'risedtc', name: 'Mattan', full: 'Mattan Danino',
        state: { word: 'No leads ready', tone: 'warn', time: null },
        tab: 'Mattan 35/55 today · 0 ready', count: '35/55', lines: [], warn: [], waiting: 1, progressPct: 64,
      },
    }
    const telemetry: Partial<Record<SeatCardModel['key'], FleetTelemetry>> = {
      risedtc: {
        invSent: 35, invCap: 55, byWeek: false, weekUsed: 134, weekCap: 240,
        dmSent: 41, dmCap: 100, inmailSent: 7, inmailCap: 7, hasInmail: true,
        ready: 0, runwayDays: 0, sharedQueue: false, rampNote: null, windowNote: null, isStudio: false,
      },
    }

    function Host() {
      const engine = useLanesMotion()
      return (
        <FleetMatrix
          groups={FALLBACK_GROUPS.filter(g => g.key === 'risedtc')}
          models={models}
          telemetry={telemetry}
          activity={null}
          readyMeta={null}
          harvest={{ risedtc: activeHarvest }}
          now={Date.parse('2026-12-11T17:56:00Z')}
          motionEngine={engine}
          replayKey={0}
          onOpenSeat={vi.fn()}
          onOpenGroup={vi.fn()}
        />
      )
    }

    render(<Host />)
    expect(document.querySelector('[data-fleet-harvesting="1"]')).not.toBeNull()
    expect(document.querySelector('[data-harvest-live="active"]')).not.toBeNull()
    expect(document.body.textContent).toContain('Burst harvesting')
    expect(document.body.textContent).toContain('harvesting…')
  })

  it('keeps HarvestLogs collapsed on mount and lazy-loads collected leads & runs on expand', async () => {
    rpcMock.mockResolvedValueOnce({
      data: {
        client: 'risedtc',
        status: activeHarvest,
        runs: [
          { id: 'run-1', kind: 'Anchor scrape (rise-warm-engager)', started_at: '2026-12-11T17:03:00Z', finished_at: null, running: true, ok: true, usd: 0.95, scanned: 416, qualified: 12, staged: null, detail: '416 API calls', error: null },
        ],
        leads: [
          { id: 'lead-1', name: 'Sarah H.', company: 'MILLU', title: 'Co-founder & COO', icp_score: 8, stage: 'enriched', source: 'engaged_post', anchor: 'Liah Yoo', at: '2026-12-11T17:50:00Z', connection_sent_at: null, linkedin_url: 'https://www.linkedin.com/in/sarahhartono' },
        ],
      },
      error: null,
    })

    render(
      <HarvestLogs
        client="risedtc"
        status={activeHarvest}
        now={Date.parse('2026-12-11T17:56:00Z')}
      />,
    )

    // Zero RPC calls while collapsed
    expect(rpcMock).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { expanded: false }))
    await waitFor(() => expect(rpcMock).toHaveBeenCalledWith('lanes_harvest_logs_v1', { p_client: 'risedtc', p_limit: 14 }))

    expect(await screen.findByText('Sarah H.')).toBeTruthy()
    expect(document.body.textContent).toContain('ICP 8')
    expect(document.body.textContent).toContain('via Liah Yoo')

    fireEvent.click(screen.getByRole('tab', { name: /Harvest runs/i }))
    expect(await screen.findByText('Anchor scrape (rise-warm-engager)')).toBeTruthy()
    expect(document.body.textContent).toContain('$0.95')
  })
})
