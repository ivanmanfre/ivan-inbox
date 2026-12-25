// @vitest-environment jsdom
// 2026-12-24: a background land uses the follow-up read in hand (5 minutes); the land of his own action reads again.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ loadedAt: '2026-12-24T10:00:00.000Z', reads: 0, changed: [] as string[][] }))
vi.mock('../../lib/supabase', () => {
  const none = Promise.resolve({ data: [], error: null })
  const q: Record<string, unknown> = { then: none.then.bind(none) }
  for (const k of ['select', 'eq', 'not', 'is', 'in', 'order', 'limit', 'maybeSingle', 'gte', 'or']) q[k] = () => q
  return { supabase: { from: () => q, rpc: async (name: string) => {
    if (name === 'inbox_followup_sources') h.reads += 1
    return { data: name === 'inbox_followup_sources' ? [{ seat: 'ivan', prospect: { id: 'p1', stage: 'replied', icp_score: 8, enrichment_data: {} }, rows: [] }] : [], error: null }
  } } }
})
vi.mock('../../lib/swr', async orig => ({ ...(await orig<typeof import('../../lib/swr')>()), currentUserId: () => 'u1' }))
const inbox = vi.hoisted(() => ({ refresh: () => {}, refreshChanged: (p: readonly string[]) => { h.changed.push([...p]) } }))
vi.mock('../counts/inbox', () => ({ useDInbox: () => ({ threads: [], loadedAt: h.loadedAt, readStartedAt: 0, ...inbox, solved: { setLocal: () => {} } }) }))
import { forget } from '../../lib/pageMemo'
import { useDmsData } from './useDmsData'

const wait = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-24T10:00:00.000Z')); h.reads = 0; h.changed = []; h.loadedAt = '2026-12-24T10:00:00.000Z' })
afterEach(() => { cleanup(); forget(); vi.useRealTimers() })

it('a background land reads nothing new, the tick asks every 5 minutes, and a land after his own action still reads at once', async () => {
  const { result, rerender } = renderHook(() => useDmsData())
  await wait(1000)
  expect(h.reads).toBe(1)
  await wait(2 * 60_000)
  h.loadedAt = '2026-12-24T10:02:00.000Z'; rerender()
  await wait(1000)
  expect(h.reads).toBe(1)
  act(() => { result.current.refreshChanged(['p1']) })
  h.loadedAt = '2026-12-24T10:02:05.000Z'; rerender()
  await wait(1000)
  expect(h.changed).toEqual([['p1']])
  expect(h.reads).toBe(2)
  await wait(10 * 60_000)
  expect(h.reads).toBe(4)
})
