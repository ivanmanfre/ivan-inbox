// @vitest-environment jsdom
// Grouped DMs, cross review r3 reproducers (Codex gpt-6.2-sol), kept as regressions. Invented people only.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, waitFor } from '@testing-library/react'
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
const data = vi.hoisted(() => ({ threads: [] as unknown[], cached: false }))
vi.mock('./useDmsData', () => {
  const side = () => ({ rows: [], failed: false, loaded: true })
  return {
    useDmsData: () => ({
      threads: data.threads, loading: data.cached, error: null, loadedAt: data.cached ? null : '2026-09-27T09:00:00Z', fromCache: data.cached, cachedAt: data.cached ? '2026-09-26T09:00:00Z' : null,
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
const studio = { ai_model: 'inbox_on_demand_reply' }

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true }); vi.setSystemTime(NOW); vi.clearAllMocks(); localStorage.clear()
  __resetSkinForTests(new Set(V4))
  __setSeatGroupsForTest({ groups: FALLBACK_GROUPS, state: 'registry', on: true, own: { known: true, owners: new Map([['z1', 'swishdm_zeke']]), unresolved: new Set(), asOf: NOW }, ownersFailed: false })
  data.cached = false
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


it('keeps the Zeke body unknown when ownership was read and its one draft is unresolved', async () => {
  __setSeatGroupsForTest({own: {known: true, owners: new Map(), unresolved: new Set(['z1']), asOf: NOW}})
  page('#exp/d/dms?seat=swishdm_zeke')
  const body = await waitFor(() => {
    const node = document.querySelector('[data-seat-key="swishdm_zeke"]')
    expect(node).not.toBeNull()
    return node!
  })
  expect(document.querySelector('[data-chip="swishdm_zeke"] .dx-badge')?.textContent).toBe('?')
  expect(document.querySelector('.dx-foot')?.textContent).toContain('activity unknown')
  expect(body.textContent).not.toContain('Nothing waiting on Zeke')
})

it('keeps split counts unknown with ownership ready but only an unrelated cached row', async () => {
  data.cached = true
  data.threads = data.threads.filter(t => (t as lib.Thread).client_id === 'ivan')
  page('#exp/d/dms?seat=swishdm_zeke')
  const badge = await waitFor(() => {
    const node = document.querySelector('[data-chip="swishdm_zeke"] .dx-badge')
    expect(node).not.toBeNull()
    return node!
  })
  expect(badge.textContent).toBe('?')
  expect(document.querySelector('.dx-foot')?.textContent).toContain('activity unknown')
})
