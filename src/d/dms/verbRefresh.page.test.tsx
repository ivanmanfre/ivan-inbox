// @vitest-environment jsdom
// N1 (2026-12-12): on the DMs page a verb's refresh re-reads only the conversation it wrote (useDmsData
// refreshChanged -> hooks/useInbox), never the whole view (refreshList). Mocks copied from
// seatGroups.page.test.tsx. Invented people only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { renderInFrame } from '../test-utils'

vi.mock('../../lib/inbox', async orig => ({
  ...(await orig<typeof import('../../lib/inbox')>()),
  approveDraft: vi.fn(async () => {}), saveDraftText: vi.fn(async () => {}), saveDraftEmail: vi.fn(async () => {}),
  discardLegs: vi.fn(async () => []), composeReply: vi.fn(async () => []), markThreadRead: vi.fn(async () => {}),
  snoozeDraft: vi.fn(async () => {}), restoreDraft: vi.fn(async () => true), markSpam: vi.fn(async () => {}), deleteThread: vi.fn(async () => {}),
  readSendState: vi.fn(async () => []),
}))
vi.mock('../../lib/followUp', async orig => ({ ...(await orig<typeof import('../../lib/followUp')>()), fetchFollowUp: vi.fn(async () => null), setFollowUp: vi.fn(async () => {}) }))
vi.mock('../../lib/dmDraft', () => ({ requestDmDraft: vi.fn(async () => {}) }))
vi.mock('../../exp/v2c/chat/usePreRead', () => ({ usePreRead: () => ({ get: () => ({ s: 'none' }), run: () => {}, busy: false, spent: 0, capped: false }) }))
const data = vi.hoisted(() => ({ threads: [] as unknown[], refreshList: vi.fn(), refreshChanged: vi.fn(), refreshAll: vi.fn(), reloadCame: vi.fn() }))
vi.mock('./useDmsData', () => {
  const side = () => ({ rows: [], failed: false, loaded: true })
  return {
    useDmsData: () => ({
      threads: data.threads, loading: false, error: null, loadedAt: '2026-09-27T09:00:00Z', fromCache: false, cachedAt: null,
      refreshList: data.refreshList, refreshChanged: data.refreshChanged, refreshAll: data.refreshAll, patch: () => {}, solved: { setLocal: () => {} },
      cameBack: side(), dropCameBack: () => {}, reloadCame: data.reloadCame, scanDays: new Map(), interestRanks: new Map(), reportOpens: side(),
      warm: side(), viewSeen: side(), dropWarm: () => {}, reloadWarm: () => {}, dated: side(), reloadDated: () => {}, upcoming: side(), strangers: side(),
      agent: { cards: [], note: null, failed: false, loaded: true }, reloadAgent: () => {},
    }),
  }
})

import { __resetSkinForTests } from '../../ds/skin'
import { parseDHash } from '../route'
import { drafted, NOW, threads } from './fixtures'
import DmsPage from './index'
import { __setSeatGroupsForTest } from '../useSeatGroups'
import { FALLBACK_GROUPS } from '../seatGroups'
import { stopWatching } from './sendWatch'

const V4 = ['dms', 'tokens', 'type', 'motion', 'shell'] as const
function slots() {
  const title = document.createElement('div'), tools = document.createElement('div')
  document.body.append(title, tools)
  return { titleSlot: title, toolsSlot: tools }
}
const page = (hash: string) => renderInFrame(<DmsPage layout="desktop" route={parseDHash(hash)} navigate={vi.fn()} />, { hash, layout: 'desktop', frame: slots() })
const press = async (sel: string) => fireEvent.click(await waitFor(() => { const b = document.querySelector(sel) as HTMLElement | null; expect(b).not.toBeNull(); return b! }))

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true }); vi.setSystemTime(NOW); vi.clearAllMocks(); localStorage.clear()
  __resetSkinForTests(new Set(V4))
  __setSeatGroupsForTest({ groups: FALLBACK_GROUPS, state: 'registry', on: true, own: { known: true, owners: new Map(), unresolved: new Set(), asOf: NOW }, ownersFailed: false })
  data.threads = threads(drafted('kv', { prospect_name: 'Kira Voss', client_id: 'ivan' }, 5))
})
afterEach(() => { cleanup(); stopWatching(); vi.useRealTimers(); __resetSkinForTests(new Set()) })

describe('DMs page: a verb re-reads its own conversation, not the whole inbox', () => {
  it('approve & send', async () => {
    page('#exp/d/dms?group=ivan&thread=kv')
    await press('.dx-keys [data-verb="send"]')
    await press('[data-verb="confirm-send"]')
    await waitFor(() => expect(data.refreshChanged).toHaveBeenCalledWith(['kv']))
    expect(data.refreshList).not.toHaveBeenCalled()
    expect(data.refreshAll).not.toHaveBeenCalled()
    expect(data.reloadCame).toHaveBeenCalled() // the rest of the verb's refresh is unchanged
  })
  it('quick discard from the list', async () => {
    page('#exp/d/dms?group=ivan&thread=kv')
    await waitFor(() => expect(document.querySelector('[data-verb="quick-discard"]')).not.toBeNull())
    fireEvent.keyDown(document.querySelector('.dm-list [data-d-row="kv"]')!, { key: 'ArrowRight' })
    await press('[data-verb="quick-discard"]')
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    await waitFor(() => expect(data.refreshChanged).toHaveBeenCalledWith(['kv']))
    expect(data.refreshList).not.toHaveBeenCalled()
  })
})
