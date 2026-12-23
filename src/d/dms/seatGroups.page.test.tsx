// @vitest-environment jsdom
// Grouped DMs (seatGroups, 2026-12-01). Mocks copied from hooks-order.test.tsx. Invented people only.
// Was: Brief 4 DMs (skin section `dms`): T1 hook order, T8 contract selectors, the React unsaved guard,
// the new keys and the one-primary rule. The 09-09 incident (a hook after an early return blanked
// every thread tap) is the reason for T1: every container is re-rendered through its states as the
// SAME instance, and any React hook-order complaint fails the test. Lib writes are mocked.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { renderInFrame } from '../test-utils'

vi.mock('../../lib/inbox', async orig => ({
  ...(await orig<typeof import('../../lib/inbox')>()),
  approveDraft: vi.fn(async () => {}), saveDraftText: vi.fn(async () => {}), saveDraftEmail: vi.fn(async () => {}),
  discardLegs: vi.fn(async () => []), composeReply: vi.fn(async () => []), markThreadRead: vi.fn(async () => {}),
  snoozeDraft: vi.fn(async () => {}), restoreDraft: vi.fn(async () => true), markSpam: vi.fn(async () => {}), deleteThread: vi.fn(async () => {}),
}))
vi.mock('../../lib/followUp', async orig => ({ ...(await orig<typeof import('../../lib/followUp')>()), fetchFollowUp: vi.fn(async () => null), setFollowUp: vi.fn(async () => {}) }))
vi.mock('../../lib/dmDraft', () => ({ requestDmDraft: vi.fn(async () => {}) }))
vi.mock('../../exp/v2c/chat/usePreRead', () => ({ usePreRead: () => ({ get: () => ({ s: 'none' }), run: () => {}, busy: false, spent: 0, capped: false }) }))
const data = vi.hoisted(() => ({ threads: [] as unknown[] }))
vi.mock('./useDmsData', () => {
  const side = () => ({ rows: [], failed: false, loaded: true })
  return {
    useDmsData: () => ({
      threads: data.threads, loading: false, error: null, loadedAt: '2026-09-27T09:00:00Z', fromCache: false, cachedAt: null,
      refreshList: () => {}, refreshChanged: () => {}, refreshAll: () => {}, patch: () => {}, solved: { setLocal: () => {} },
      cameBack: side(), dropCameBack: () => {}, reloadCame: () => {}, scanDays: new Map(), interestRanks: new Map(), reportOpens: side(),
      warm: side(), viewSeen: side(), dropWarm: () => {}, reloadWarm: () => {}, dated: side(), reloadDated: () => {}, upcoming: side(), strangers: side(),
      agent: { cards: [], note: null, failed: false, loaded: true }, reloadAgent: () => {},
    }),
  }
})

import * as lib from '../../lib/inbox'
import { __resetSkinForTests } from '../../ds/skin'
import { parseDHash } from '../route'
import { drafted, NOW, threads, waiting } from './fixtures'
import DmsPage from './index'
import { __setSeatGroupsForTest } from '../useSeatGroups'
import { FALLBACK_GROUPS, UNKNOWN_OWNERSHIP } from '../seatGroups'

const V4 = ['dms', 'tokens', 'type', 'motion', 'shell'] as const
function slots() {
  const title = document.createElement('div'), tools = document.createElement('div')
  document.body.append(title, tools)
  return { titleSlot: title, toolsSlot: tools }
}
function page(hash: string, navigate = vi.fn()) {
  renderInFrame(<DmsPage layout="desktop" route={parseDHash(hash)} navigate={navigate} />, { hash, layout: 'desktop', frame: slots() })
  return navigate
}
const rowIds = (sel: string) => Array.from(document.querySelectorAll(`${sel} [data-d-row]`), e => e.getAttribute('data-d-row'))
const studio = { ai_model: 'inbox_on_demand_reply' }

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true }); vi.setSystemTime(NOW); vi.clearAllMocks(); localStorage.clear()
  __resetSkinForTests(new Set(V4))
  __setSeatGroupsForTest({ groups: FALLBACK_GROUPS, state: 'registry', on: true, own: { known: true, owners: new Map([['z1', 'swishdm_zeke']]), unresolved: new Set(), asOf: NOW }, ownersFailed: false })
  data.threads = [
    ...threads(drafted('iv', { prospect_name: 'Ida Vance', client_id: 'ivan' }, 5)),
    ...threads(drafted('an', { prospect_name: 'Ana Nunes', client_id: 'anna', ...studio }, 6)),
    ...threads(drafted('le', { prospect_name: 'Lee Evans', client_id: 'leah', ...studio }, 7)),
    ...threads(drafted('j1', { prospect_name: 'Joan First', client_id: 'swishdm' }, 4)),
    ...threads(drafted('z1', { prospect_name: 'Zed One', client_id: 'swishdm' }, 3)),
    ...threads(drafted('ar', { prospect_name: 'Arne Roe', client_id: 'arch' }, 2)),
    ...threads(waiting('rs', { prospect_name: 'Rosa Sun', client_id: 'risedtc' }, 2)),
  ]
})
afterEach(() => { cleanup(); vi.useRealTimers(); __resetSkinForTests(new Set()) })

describe('grouped DMs', () => {
  it('Ivan’s All lists Iván, Anna and Leah, each in a block of its own seat; nothing from another client', async () => {
    page('#exp/d/dms?group=ivan')
    await waitFor(() => expect(document.querySelectorAll('.dx-seatblock')).toHaveLength(3))
    expect(Array.from(document.querySelectorAll('.dx-seatblock'), b => b.getAttribute('data-seat-key'))).toEqual(['ivan', 'anna', 'leah'])
    expect(rowIds('.dx-seatblock[data-seat-key="anna"]')).toContain('an')
    expect(rowIds('.dx-seatblock[data-seat-key="ivan"]')).not.toContain('an')
    const all = rowIds('.dx-list')
    for (const other of ['j1', 'z1', 'ar', 'rs']) expect(all).not.toContain(other)
    expect(Array.from(document.querySelectorAll('[data-chip]'), c => c.getAttribute('data-chip'))).toEqual(['all', 'ivan', 'anna', 'leah'])
  })
  it('SwishDM splits Jonathan and Zeke by owner, and shows no other client’s rows', async () => {
    page('#exp/d/dms?group=swishdm')
    await waitFor(() => expect(document.querySelectorAll('.dx-seatblock')).toHaveLength(2))
    expect(rowIds('.dx-seatblock[data-seat-key="swishdm"]')).toContain('j1')
    expect(rowIds('.dx-seatblock[data-seat-key="swishdm"]')).not.toContain('z1')
    expect(rowIds('.dx-seatblock[data-seat-key="swishdm_zeke"]')).toContain('z1')
    expect(rowIds('.dx-seatblock[data-seat-key="swishdm_zeke"]')).not.toContain('j1')
    for (const other of ['iv', 'an', 'le', 'ar', 'rs']) expect(rowIds('.dx-list')).not.toContain(other)
  })
  it('an open SwishDM thread names its own sender, and only SwishDM while the owner is not proven', async () => {
    data.threads = [
      ...threads(waiting('j1', { prospect_name: 'Joan First', client_id: 'swishdm' }, 4)),
      ...threads(waiting('z1', { prospect_name: 'Zed One', client_id: 'swishdm' }, 3)),
      ...threads(waiting('ar', { prospect_name: 'Arne Roe', client_id: 'arch' }, 2)),
    ]
    const names = async (pid: string) => {
      cleanup()
      page(`#exp/d/dms?thread=${pid}`)
      return waitFor(() => { const p = document.querySelector('.dm-hist') as HTMLElement; expect(p).not.toBeNull(); return `${p.textContent} ${document.querySelector('.dm-comp')?.textContent ?? document.querySelector('.dm-comp textarea')?.getAttribute('placeholder') ?? ''}` })
    }
    expect(await names('z1')).toMatch(/Zeke/)
    expect(await names('z1')).not.toMatch(/Jonathan/)
    expect(await names('j1')).toMatch(/Jonathan/)
    expect(await names('ar')).toMatch(/Davorin/)
    __setSeatGroupsForTest({ groups: FALLBACK_GROUPS, state: 'registry', on: true, own: UNKNOWN_OWNERSHIP, ownersFailed: true })
    expect(await names('z1')).toMatch(/SwishDM/)
    expect(await names('z1')).not.toMatch(/Jonathan|Zeke/)
  })
  it('an old ?seat=anna link opens Anna’s chip only', async () => {
    page('#exp/d/dms?seat=anna')
    await waitFor(() => expect(document.querySelector('[data-chip="anna"][aria-selected="true"]')).not.toBeNull())
    expect(Array.from(document.querySelectorAll('.dx-seatblock'), b => b.getAttribute('data-seat-key'))).toEqual(['anna'])
  })
  it('approving from Ivan’s All view sends each draft through its own thread, never the tab', async () => {
    for (const pid of ['an', 'iv']) {
      cleanup()
      page(`#exp/d/dms?group=ivan&thread=${pid}`)
      const send = await waitFor(() => { const b = document.querySelector('.dx-keys [data-verb="send"]') as HTMLElement | null; expect(b).not.toBeNull(); return b! })
      fireEvent.click(send)
      const ok = await waitFor(() => { const b = document.querySelector('[data-verb="confirm-send"]') as HTMLElement | null; expect(b).not.toBeNull(); return b! })
      fireEvent.click(ok)
      await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
    }
    const calls = vi.mocked(lib.approveDraft).mock.calls.map(c => c[0])
    const draftOf = (pid: string) => data.threads.find(t => (t as { prospect_id: string }).prospect_id === pid) as { draft: { id: string; client_id: string | null } }
    expect(calls).toEqual([draftOf('an').draft.id, draftOf('iv').draft.id])
    expect(draftOf('an').draft.client_id).toBe('anna')
  })
})

// Cross review r1 (Codex gpt-6.2-sol) reproducers, kept as regressions.
describe('grouped DMs · cross review r1', () => {
  it('a remembered old tab (anna) opens Anna’s chip', async () => {
    localStorage.setItem('d.dms.seat.v1', 'anna')
    page('#exp/d/dms')
    await waitFor(() => expect(document.querySelector('[data-chip][aria-selected="true"]')?.getAttribute('data-chip')).toBe('anna'))
  })
  it('a thread-only link opens that thread in its own group', async () => {
    page('#exp/d/dms?thread=ar')
    await waitFor(() => expect(document.querySelector('.dm-pane')?.textContent).toContain('Arne Roe'))
    expect(document.querySelector('[data-group][role="tab"][aria-selected="true"]')?.getAttribute('data-group')).toBe('arch')
  })
  it('with ownership unread, SwishDM rows sit under “Seat not proven yet”, never under Jonathan; activity is unknown', async () => {
    __setSeatGroupsForTest({ own: { known: false, owners: new Map(), unresolved: new Set(), asOf: null }, ownersFailed: true })
    page('#exp/d/dms?group=swishdm')
    await waitFor(() => expect(document.querySelector('.dx-seatblock[data-seat-key="unresolved"]')).not.toBeNull())
    expect(rowIds('.dx-seatblock[data-seat-key="swishdm"]')).toEqual([])
    expect(rowIds('.dx-seatblock[data-seat-key="unresolved"]')).toEqual(expect.arrayContaining(['j1', 'z1']))
    expect(document.querySelector('.dx-foot')?.textContent).not.toMatch(/replied 7d [0-9]/)
    expect(document.querySelector('[data-chip="swishdm"] .dx-badge')?.textContent).toBe('?')
  })
  it('a conversation that started after the ownership read is unresolved, not Jonathan’s', async () => {
    __setSeatGroupsForTest({ own: { known: true, owners: new Map(), unresolved: new Set(), asOf: NOW - 3_600_000 * 27.5 } })
    page('#exp/d/dms?group=swishdm')
    // j1's first message is older than asOf (kept), z1 started after it (unresolved).
    await waitFor(() => expect(rowIds('.dx-seatblock[data-seat-key="unresolved"]')).toContain('z1'))
    expect(rowIds('.dx-seatblock[data-seat-key="swishdm"]')).toContain('j1')
    expect(rowIds('.dx-seatblock[data-seat-key="swishdm"]')).not.toContain('z1')
  })
  it('Discard stale from Zeke’s pane only touches Zeke’s drafts', async () => {
    const jon = data.threads.find(t => (t as lib.Thread).prospect_id === 'j1') as lib.Thread
    const zeke = data.threads.find(t => (t as lib.Thread).prospect_id === 'z1') as lib.Thread
    jon.draftStale = zeke.draftStale = true
    page('#exp/d/dms?seat=swishdm_zeke&thread=z1')
    fireEvent.click(await waitFor(() => { const b = document.querySelector('.dm-pane [data-verb="more"]'); expect(b).not.toBeNull(); return b! }))
    fireEvent.click(await waitFor(() => { const b = document.querySelector('.dm-pane [data-verb="stale-discard"]'); expect(b).not.toBeNull(); return b! }))
    fireEvent.click(await waitFor(() => { const b = document.querySelector('[data-verb="confirm-bulk"]'); expect(b).not.toBeNull(); return b! }))
    const ids = await waitFor(() => { expect(lib.discardLegs).toHaveBeenCalledTimes(1); return vi.mocked(lib.discardLegs).mock.calls[0][0].map(m => m!.id) })
    expect(ids).toEqual([zeke.draft!.id])
  })
  it('cancelling a group change keeps the pick and the typed reply', async () => {
    page('#exp/d/dms?group=ivan')
    const box = await waitFor(() => { const b = document.querySelector<HTMLTextAreaElement>('.dm-comp textarea'); expect(b).not.toBeNull(); return b! })
    fireEvent.change(box, { target: { value: 'my own words' } })
    const ask = vi.spyOn(window, 'confirm').mockReturnValueOnce(false)
    try {
      fireEvent.click(document.querySelector('[data-group="arch"][role="tab"]')!)
      expect(ask).toHaveBeenCalledTimes(1)
      expect(localStorage.getItem('d.dms.pick.v2')).toBeNull()
      expect(document.querySelector<HTMLTextAreaElement>('.dm-comp textarea')?.value).toBe('my own words')
    } finally { ask.mockRestore() }
  })
  it('a client this app does not know is offered no stale discard (never another client’s drafts)', async () => {
    data.threads = [...data.threads, ...threads(drafted('uk', { prospect_name: 'Una Known', client_id: 'unknown-client' }, 2))]
    const iv = data.threads.find(t => (t as lib.Thread).prospect_id === 'iv') as lib.Thread
    iv.draftStale = true
    page('#exp/d/dms?thread=uk')
    const more = await waitFor(() => { const b = document.querySelector('.dm-pane [data-verb="more"]'); expect(b).not.toBeNull(); return b! })
    fireEvent.click(more)
    expect(document.querySelector('.dm-pane [data-verb="stale-discard"]')).toBeNull()
  })
  it('with ownership unread and no SwishDM rows yet, the footer and Zeke’s body say unknown, never 0', async () => {
    data.threads = data.threads.filter(t => (t as lib.Thread).client_id !== 'swishdm')
    __setSeatGroupsForTest({ own: { known: false, owners: new Map(), unresolved: new Set(), asOf: null }, ownersFailed: true })
    page('#exp/d/dms?group=swishdm')
    await waitFor(() => expect(document.querySelector('.dx-seatblock[data-seat-key="swishdm_zeke"]')).not.toBeNull())
    expect(document.querySelector('.dx-foot')?.textContent).not.toMatch(/replied 7d [0-9]/)
    expect(document.querySelector('.dx-seatblock[data-seat-key="swishdm_zeke"]')?.textContent).not.toMatch(/Nothing waiting on Zeke/)
  })
})
