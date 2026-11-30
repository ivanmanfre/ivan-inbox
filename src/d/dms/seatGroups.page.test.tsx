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
      refreshList: () => {}, refreshAll: () => {}, patch: () => {}, solved: { setLocal: () => {} },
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
import { FALLBACK_GROUPS } from '../seatGroups'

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
  __setSeatGroupsForTest({ groups: FALLBACK_GROUPS, state: 'registry', on: true, owners: new Map([['z1', 'swishdm_zeke']]), ownersKnown: true, ownersFailed: false })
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
