// @vitest-environment jsdom
// Seat groups follow-up, cross review r1 reproducers (Codex gpt-6.2-sol), kept as regressions.
import { useLayoutEffect } from 'react'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SharedSeatView } from './SeatGroups'
import { FALLBACK_GROUPS } from '../../seatGroups'
import { laneOnScreen } from '../../shell/Palette'

vi.mock('../prefs', () => ({ useOpenSections: () => [{log: true}, () => {}] }))
vi.mock('./History', () => ({ History: () => null }))
vi.mock('../seatCells', () => ({ TodayCell: () => null, ControlCell: () => null }))
vi.mock('../../../lib/sends', async importOriginal => ({
  ...(await importOriginal<object>()),
  fetchSendLog: async (_client: string, _limit: number, scope: {seatKey: string}) => [{
    id: scope.seatKey, prospect_id: scope.seatKey, prospect_name: `lead-from-${scope.seatKey}`, client_id: 'swishdm',
    event_at: '2026-12-01T10:00:00Z', message_type: 'dm', kind: 'sent', message_text: 'sample',
  }],
  fetchSendLogTotals: async () => ({ sent: 1, blocked: 0 }),
  fetchLeadTags: async () => new Map(),
}))

afterEach(cleanup)

it('takes the group from the explicit DMs URL', () => {
  expect(laneOnScreen('#exp/d/dms?group=swishdm', 'arch')).toBe('swishdm')
})

it('never commits a send row under a different seat when switching SwishDM chips', async () => {
  const [jonathan, zeke] = FALLBACK_GROUPS.find(g => g.key === 'swishdm')!.seats
  const commits: [string | undefined, string | undefined][] = []
  function Probe({ seat }: { seat: typeof jonathan }) {
    useLayoutEffect(() => {
      commits.push([
        document.querySelector<HTMLElement>('.dl4-seat')?.dataset.seatKey,
        document.querySelector('.dl-nm')?.textContent ?? undefined,
      ])
    }, [seat])
    return <SharedSeatView s={seat} m={undefined} ctx={{now: Date.parse('2026-12-01T11:00:00Z')} as never} defaultName="Jonathan" openDefault={() => {}} />
  }
  const page = render(<Probe seat={jonathan} />)
  await waitFor(() => expect(page.getByText('lead-from-swishdm')).toBeTruthy())
  page.rerender(<Probe seat={zeke} />)
  await waitFor(() => expect(page.getByText('lead-from-swishdm_zeke')).toBeTruthy())
  expect(commits).not.toContainEqual(['swishdm_zeke', 'lead-from-swishdm'])
})
