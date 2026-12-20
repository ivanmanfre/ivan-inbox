// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useLanesLive } from './useLanesLive'

const rpc = vi.hoisted(() => vi.fn(async (_name: string) => ({
  data: { cc: {}, harvest: {}, heavy: { seat_activity: { value: [] } } },
})))
vi.mock('../../lib/supabase', () => ({ supabase: { rpc } }))
vi.mock('../../lib/campaignControl', () => ({ parsePayload: (v: unknown) => v, isContractError: () => false }))
vi.mock('../../lib/pageMemo', () => ({ recall: () => null, remember: () => {} }))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
  rpc.mockClear()
})

it('requests one bundle per visible interval and deduplicates simultaneous refreshes', async () => {
  vi.useFakeTimers()
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  const bundleCount = () => rpc.mock.calls.filter(([name]) => name === 'lanes_live_bundle_v1').length
  const { result } = renderHook(() => useLanesLive())
  expect(bundleCount()).toBe(0)
  visibility.mockReturnValue('visible')
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(bundleCount()).toBe(1)
  await act(async () => { await vi.advanceTimersByTimeAsync(180_000) })
  expect(bundleCount()).toBe(2)
  await act(async () => { result.current.refresh(); result.current.refresh(); window.dispatchEvent(new Event('focus')) })
  expect(bundleCount()).toBe(3)
  visibility.mockReturnValue('hidden')
  await act(async () => { await vi.advanceTimersByTimeAsync(180_000) })
  expect(bundleCount()).toBe(3)
})
