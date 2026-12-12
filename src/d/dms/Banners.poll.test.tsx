// @vitest-environment jsdom
// The two 60 s per-thread reads (SwishDM search check, build status) do not run while the tab is hidden,
// and run once when it is visible again if a tick was skipped.
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NoDraftBanner } from './Banners'
import { NOW, owedNoDraft, threads } from './fixtures'
import { fetchBuildRaw } from '../../lib/buildStatus'
import { fetchCheckState } from '../../lib/checkWait'

vi.mock('../../lib/buildStatus', async orig => ({ ...(await orig<typeof import('../../lib/buildStatus')>()), fetchBuildRaw: vi.fn(async () => null) }))
vi.mock('../../lib/checkWait', async orig => ({ ...(await orig<typeof import('../../lib/checkWait')>()), fetchCheckState: vi.fn(async () => null) }))
let vis: ReturnType<typeof vi.spyOn>
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); vis = vi.spyOn(document, 'visibilityState', 'get') })
afterEach(() => { cleanup(); vi.clearAllMocks(); vis.mockRestore(); vi.useRealTimers() })

it('skips the minute tick while hidden and reads once when the tab is visible again', async () => {
  vis.mockReturnValue('visible')
  const [t] = threads(owedNoDraft('p9', { prospect_name: 'Sam Example', client_id: 'swishdm' }, 1))
  render(<NoDraftBanner t={t} now={NOW} />)
  await act(async () => { await Promise.resolve() })
  expect(fetchCheckState).toHaveBeenCalledTimes(1)
  expect(fetchBuildRaw).toHaveBeenCalledTimes(1)
  // visible: a tick reads
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
  expect(fetchCheckState).toHaveBeenCalledTimes(2)
  expect(fetchBuildRaw).toHaveBeenCalledTimes(2)
  // hidden for three ticks: nothing read
  vis.mockReturnValue('hidden')
  await act(async () => { await vi.advanceTimersByTimeAsync(180_000) })
  expect(fetchCheckState).toHaveBeenCalledTimes(2)
  expect(fetchBuildRaw).toHaveBeenCalledTimes(2)
  // visible again: one read each, not three
  vis.mockReturnValue('visible')
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(fetchCheckState).toHaveBeenCalledTimes(3)
  expect(fetchBuildRaw).toHaveBeenCalledTimes(3)
  // no skipped tick pending now: a second visibility event reads nothing
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(fetchCheckState).toHaveBeenCalledTimes(3)
})
