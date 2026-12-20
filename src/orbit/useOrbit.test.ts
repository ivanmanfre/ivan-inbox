// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { defaultFilters, rangeOf } from './filters'
import { useOrbit } from './useOrbit'

const { rpc, readSwr, writeSwr } = vi.hoisted(() => ({ rpc: vi.fn(), readSwr: vi.fn(), writeSwr: vi.fn() }))
vi.mock('../lib/swr', () => ({ readSwr, writeSwr }))
vi.mock('../lib/supabase', () => ({ supabase: {
  rpc, channel: () => ({ on: () => ({ subscribe: () => ({}) }) }), removeChannel: vi.fn(),
} }))
afterEach(() => { cleanup(); vi.resetAllMocks() })

it('keeps malformed Orbit reads local, retries and retains the last valid graph', async () => {
  const filters = defaultFilters('risedtc')
  const good = { tenant: 'risedtc', ...rangeOf(filters), people: [], posts: [], content_edges: [], lanes: [], stats: {}, generated_at: new Date().toISOString() }
  readSwr.mockReturnValue({ payload: [] })
  rpc.mockResolvedValueOnce({ data: [] }).mockResolvedValueOnce({ data: good }).mockResolvedValueOnce({ data: { ...good, tenant: 'ivan' } })
  const { result } = renderHook(() => useOrbit(filters))
  await waitFor(() => expect(result.current.error).toBeTruthy())
  expect(result.current.graph).toBeNull()
  expect(writeSwr).not.toHaveBeenCalled()
  act(() => result.current.retry())
  await waitFor(() => expect(result.current.graph).toEqual(good))
  expect(result.current.error).toBeNull()
  act(() => result.current.refresh())
  await waitFor(() => expect(result.current.error).toBeTruthy())
  expect(result.current.graph).toEqual(good)
  expect(writeSwr).toHaveBeenCalledTimes(1)
})
