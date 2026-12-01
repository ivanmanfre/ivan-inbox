// @vitest-environment jsdom
// Grouped Lanes sheet scope, cross review r5 reproducers (Codex gpt-6.2-sol), kept as regressions.
import { useLayoutEffect, useState } from 'react'
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { renderInFrame } from '../../test-utils'
import { parseDHash } from '../../route'
import { __setSeatGroupsForTest } from '../../useSeatGroups'
import { FALLBACK_GROUPS } from '../../seatGroups'
import LanesPage from './LanesV4'

vi.mock('../../../lib/kpis', async (original) => ({
  ...await original<Record<string, unknown>>(),
  fetchRangeKpis: async () => [
    { client_id: 'swishdm', sent: 9, accepted: 3, convos: 2, calls: 1 },
    { client_id: 'arch', sent: 42137, accepted: 137, convos: 29, calls: 14 },
  ],
}))

vi.mock('../../../lib/inbound', async (original) => ({
  ...await original<Record<string, unknown>>(),
  fetchInboundDecisions: async (lane: string, seat: string) => lane !== 'requests' ? [] : [{
    id: 'decision-' + seat, who: 'Fixture lead belonging to ' + seat, lane, decided_at: '2026-01-02T00:00:00Z',
  }],
}))

function groupRegistry() {
  __setSeatGroupsForTest({ groups: FALLBACK_GROUPS, state: 'registry', on: true })
}
afterEach(() => { cleanup(); localStorage.clear() })

it('keeps ARCH metrics off a legacy SwishDM Custom range link', async () => {
  groupRegistry()
  const hash = '#exp/d/lanes?seat=swishdm&sheet=range&from=2026-01-01&to=2026-01-02'
  renderInFrame(<LanesPage layout="desktop" route={parseDHash(hash)} navigate={vi.fn()} />, { hash })
  await screen.findByText('9', {selector: 'td'})
  expect(screen.queryByText('42137', {selector: 'td'})).toBeNull()
})

it('does not commit an ARCH decision under the RISE heading on a same-sheet route change', async () => {
  groupRegistry()
  const commits: string[] = []
  function Page() {
    const [group, setGroup] = useState('arch')
    const hash = '#exp/d/lanes?group=' + group + '&sheet=decisions'
    useLayoutEffect(() => { commits.push(document.querySelector('[role=dialog]')?.textContent ?? '') }, [group])
    return <>
      <button onClick={() => setGroup('risedtc')}>Show RISE decisions route</button>
      <LanesPage layout="desktop" route={parseDHash(hash)} navigate={vi.fn()} />
    </>
  }
  renderInFrame(<Page />)
  await screen.findByText('Fixture lead belonging to arch')
  fireEvent.click(screen.getByText('Show RISE decisions route'))
  await screen.findByText('Fixture lead belonging to risedtc')
  expect(commits.at(-1)).toMatch(/Inbound decisions, RISE/i)
  expect(commits.at(-1)).not.toContain('Fixture lead belonging to arch')
})

vi.mock('../../../lib/sends', async (original) => ({
  ...await original<Record<string, unknown>>(),
  fetchSendLog: async (seat: string) => [{
    id: 'send-' + seat, kind: 'sent', prospect_id: 'p-' + seat,
    prospect_name: 'Fixture send for ' + seat, client_id: seat,
    message_type: 'dm', event_at: '2026-01-02T00:00:00Z', message_text: 'Fixture text',
  }],
  fetchSendLogTotals: async () => ({ sent: 1, blocked: 0 }),
}))

it('does not commit an ARCH send inside the RISE Send log on a same-sheet route change', async () => {
  groupRegistry()
  const commits: string[] = []
  function Page() {
    const [group, setGroup] = useState('arch')
    const hash = '#exp/d/lanes?group=' + group + '&sheet=log'
    useLayoutEffect(() => { commits.push(document.querySelector('[role=dialog]')?.textContent ?? '') }, [group])
    return <>
      <button onClick={() => setGroup('risedtc')}>Show RISE Send log route</button>
      <LanesPage layout="desktop" route={parseDHash(hash)} navigate={vi.fn()} />
    </>
  }
  renderInFrame(<Page />)
  await screen.findByText('Fixture send for arch')
  fireEvent.click(screen.getByText('Show RISE Send log route'))
  await screen.findByText('Fixture send for risedtc')
  expect(commits.at(-1)).toMatch(/Rise only/i)
  expect(commits.at(-1)).not.toContain('Fixture send for arch')
})

it('hides the All seats picker on the scoped ARCH Send log', async () => {
  groupRegistry()
  const hash = '#exp/d/lanes?group=arch&sheet=log'
  renderInFrame(<LanesPage layout="desktop" route={parseDHash(hash)} navigate={vi.fn()} />, { hash })
  await screen.findByText('Fixture send for arch')
  expect(screen.queryByRole('button', { name: 'All seats' })).toBeNull()
})
