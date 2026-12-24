// @vitest-environment jsdom
// Ivan 11-20: an owed yes on the Ivan and SwishDM lanes said "no draft, write it yourself" while the
// audit/report was being built. The banner now reads the build stamp and says so.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { CheckBackBanner, NoDraftBanner, WaitingBanner } from './Banners'
import { msg, NOW, owedNoDraft, threads } from './fixtures'
import { fetchBuildRaw } from '../../lib/buildStatus'

vi.mock('../../lib/buildStatus', async orig => ({ ...(await orig<typeof import('../../lib/buildStatus')>()), fetchBuildRaw: vi.fn() }))
vi.mock('../../lib/checkWait', async orig => ({ ...(await orig<typeof import('../../lib/checkWait')>()), fetchCheckState: vi.fn(async () => null) }))
// the banner reads the wall clock too (Math.max(now, Date.now())): pin it to the fixtures' NOW
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW) })
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.useRealTimers() })

const H = 3_600_000
const at = (hoursAgo: number) => new Date(NOW - hoursAgo * H).toISOString()

it('shows the draft date on an active check-back, including while an acknowledgement draft is open', () => {
  const [t] = threads(owedNoDraft('p5', { prospect_name: 'Chris Example', client_id: 'ivan' }, 1))
  const incoming = t.messages.findLast(m => m.direction === 'inbound')!
  incoming.deferred_checkback_at = '2026-12-02T00:00:00Z'
  render(<WaitingBanner t={t} />)
  expect(screen.getByText(/Check back .*2 Dec/)).toBeTruthy()
  expect(screen.queryByText(/Waiting on Chris/)).toBeNull()
  cleanup()
  render(<CheckBackBanner t={t} />)
  expect(screen.getByText(/Check back .*2 Dec/)).toBeTruthy()
})

it('says the queued first DM sends by itself, and what it waits for', () => {
  const [t] = threads([
    msg({ prospect_id: 'p6', prospect_name: 'Robin Example, CPA', prospect_company: 'Acme Mugs', client_id: 'swishdm', prospect_stage: 'swishdm_connected', approved_at: at(30), reactionQueueAt: at(-20), reactionQueueCheck: true }),
    msg({ prospect_id: 'p6', prospect_name: 'Robin Example, CPA', prospect_company: 'Acme Mugs', client_id: 'swishdm', prospect_stage: 'swishdm_connected', direction: 'inbound', message_text: '👍', is_reaction: true, sent_at: at(5) }),
  ])
  const { rerender } = render(<WaitingBanner t={t} />)
  expect(screen.getByText('The first message to Robin sends by itself.')).toBeTruthy()
  expect(screen.getByText(/It is approved and waits for the ChatGPT and Gemini check on Acme Mugs\. .*Nothing is owed\./)).toBeTruthy()
  rerender(<WaitingBanner t={{ ...t, messages: t.messages.map(m => ({ ...m, reactionQueueCheck: false })) }} />)
  expect(screen.getByText(/^It is approved\. Messages go out/)).toBeTruthy()
  // Once it is no longer queued the plain line is back.
  rerender(<WaitingBanner t={{ ...t, messages: t.messages.map(m => ({ ...m, reactionQueueAt: null })) }} />)
  expect(screen.queryByText(/sends by itself/)).toBeNull()
})

it('Ivan lane: an audit build after the yes replaces "no draft"', async () => {
  vi.mocked(fetchBuildRaw).mockResolvedValue({ sw: null, sb: { requested_at: at(0.2), first_requested_at: at(0.2), attempts: 1 } })
  const [t] = threads(owedNoDraft('p1', { prospect_name: 'Alex Example', client_id: 'ivan' }, 1))
  render(<NoDraftBanner t={t} now={NOW} />)
  expect(await screen.findByText(/Alex said yes to the audit\. It is being built now/)).toBeTruthy()
  expect(screen.queryByText(/no draft/)).toBeNull()
})

it('SwishDM lane: a running report build replaces "no draft"', async () => {
  vi.mocked(fetchBuildRaw).mockResolvedValue({ sw: { status: 'requested', at: at(0.5), v8: { state: 'running', first_at: at(0.4), until: at(-0.5) } }, sb: null })
  const [t] = threads(owedNoDraft('p2', { prospect_name: 'Sam Example', client_id: 'swishdm' }, 1))
  render(<NoDraftBanner t={t} now={NOW} />)
  expect(await screen.findByText(/Sam said yes to the report\. It is being built now/)).toBeTruthy()
})

it('a stale stamp from an older yes keeps the plain no-draft banner', async () => {
  vi.mocked(fetchBuildRaw).mockResolvedValue({ sw: null, sb: { requested_at: at(200), attempts: 3 } })
  const [t] = threads(owedNoDraft('p3', { prospect_name: 'Kim Example', client_id: 'ivan' }, 1))
  render(<NoDraftBanner t={t} now={NOW} />)
  expect(await screen.findByText(/Kim is owed a reply: today, no draft\./)).toBeTruthy()
  expect(fetchBuildRaw).toHaveBeenCalledWith('p3')
})

it('a SwishDM reply the detector has not read yet says so, with the right name', async () => {
  vi.mocked(fetchBuildRaw).mockResolvedValue({ sw: null, sb: null, readAt: null })
  const [t] = threads(owedNoDraft('p4', { prospect_name: 'C. Jane Example', client_id: 'swishdm' }, 0.05))
  render(<NoDraftBanner t={t} now={NOW} />)
  expect(await screen.findByText(/Jane replied 3 min ago\. The drafter has not read it yet\./)).toBeTruthy()
})
