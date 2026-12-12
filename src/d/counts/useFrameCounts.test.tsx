// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ZERO_READERS } from '../test-utils'
import type { Thread } from '../../lib/inbox'

const inboxHold = vi.hoisted(() => ({ value: null as null | { threads: Thread[]; loadedAt: string | null; cachedAt: string | null; error?: string | null } }))
vi.mock('./inbox', () => ({ useDInboxMaybe: () => inboxHold.value }))
import { FrameCountsProvider, useFrameCounts } from './useFrameCounts'

function Count() { return <span data-testid="bell-count">{useFrameCounts().bell.value?.unreadGroups ?? 'loading'}</span> }
function RefreshCount() { const counts = useFrameCounts(); return <button onClick={() => counts.refresh('bell')}>{counts.bell.value?.unreadGroups ?? 'loading'}</button> }

afterEach(() => { vi.useRealTimers(); inboxHold.value = null })

describe('frame bell expiry deadline', () => {
  it('refreshes at nextExpiryAt while the tab remains open', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-09-28T10:00:00Z'))
    const bell = vi.fn()
      .mockResolvedValueOnce({ unreadGroups: 1, nextExpiryAt: '2026-09-28T10:00:04Z' })
      .mockResolvedValue({ unreadGroups: 0, nextExpiryAt: null })
    render(<FrameCountsProvider readers={{ ...ZERO_READERS, bell }}><Count /></FrameCountsProvider>)
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(screen.getByTestId('bell-count').textContent).toBe('1')
    await act(async () => { await vi.advanceTimersByTimeAsync(4001) })
    expect(bell).toHaveBeenCalledTimes(2)
    expect(screen.getByTestId('bell-count').textContent).toBe('0')
  })
})

describe('frame count refresh during an in-flight read', () => {
  it('re-reads after the old request settles so Clear can replace a stale badge', async () => {
    let finish!: (value: { unreadGroups: number }) => void
    const bell = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      .mockResolvedValue({ unreadGroups: 0 })
    render(<FrameCountsProvider readers={{ ...ZERO_READERS, bell }}><RefreshCount /></FrameCountsProvider>)
    await act(async () => { screen.getByRole('button').click(); finish({ unreadGroups: 1 }); await Promise.resolve(); await Promise.resolve() })
    expect(bell).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('button').textContent).toBe('0')
  })
})

describe('DMs counts come off the frame inbox when it has rows', () => {
  const thread = { prospect_id: 'p1', client_id: 'ivan', messages: [], stage: 'replied' } as unknown as Thread
  it('the per-seat DM read runs while the inbox has no rows', async () => {
    const dm = vi.fn().mockResolvedValue({ drafts: 0, needs: 0 })
    render(<FrameCountsProvider readers={{ ...ZERO_READERS, dm }}><Count /></FrameCountsProvider>)
    await act(async () => { await Promise.resolve() })
    expect(dm).toHaveBeenCalledTimes(6)
  })
  it('no per-seat DM re-read on the 3-minute poll once the inbox covers the numbers', async () => {
    vi.useFakeTimers()
    inboxHold.value = { threads: [thread], loadedAt: '2026-09-29T00:00:00Z', cachedAt: null }
    const dm = vi.fn().mockResolvedValue({ drafts: 0, needs: 0 })
    const bell = vi.fn().mockResolvedValue({ unreadGroups: 0 })
    render(<FrameCountsProvider readers={{ ...ZERO_READERS, dm, bell }}><Count /></FrameCountsProvider>)
    await act(async () => { await Promise.resolve() })
    const atMount = dm.mock.calls.length
    await act(async () => { await vi.advanceTimersByTimeAsync(3 * 60_000 + 10) })
    expect(dm.mock.calls.length).toBe(atMount)
    expect(bell.mock.calls.length).toBeGreaterThan(1)
  })
  it('a saved copy alone does not cover the numbers: the per-seat read still runs', async () => {
    inboxHold.value = { threads: [thread], loadedAt: null, cachedAt: '2026-09-27T00:00:00Z', error: null }
    const dm = vi.fn().mockResolvedValue({ drafts: 0, needs: 0 })
    render(<FrameCountsProvider readers={{ ...ZERO_READERS, dm }}><Count /></FrameCountsProvider>)
    await act(async () => { await Promise.resolve() })
    expect(dm).toHaveBeenCalledTimes(6)
  })
  it('a failed live inbox read falls back to the per-seat read', async () => {
    inboxHold.value = { threads: [thread], loadedAt: '2026-09-29T00:00:00Z', cachedAt: null, error: 'inbox unavailable' }
    const dm = vi.fn().mockResolvedValue({ drafts: 0, needs: 0 })
    render(<FrameCountsProvider readers={{ ...ZERO_READERS, dm }}><Count /></FrameCountsProvider>)
    await act(async () => { await Promise.resolve() })
    expect(dm).toHaveBeenCalledTimes(6)
  })
})

describe('on open over saved DM numbers the per-seat read waits for the inbox (2026-11-15 speed review)', () => {
  const thread = { prospect_id: 'p1', client_id: 'ivan', messages: [], stage: 'replied' } as unknown as Thread
  const savedSeed = { 'dms:ivan': { value: { drafts: 1, needs: 2 }, failed: false, at: 1 } }
  it('skips the read when the inbox covers the numbers within the wait', async () => {
    vi.useFakeTimers()
    const dm = vi.fn().mockResolvedValue({ drafts: 0, needs: 0 })
    const { rerender } = render(<FrameCountsProvider readers={{ ...ZERO_READERS, dm }} savedSeed={savedSeed}><Count /></FrameCountsProvider>)
    await act(async () => { await Promise.resolve() })
    expect(dm).not.toHaveBeenCalled()
    inboxHold.value = { threads: [thread], loadedAt: '2026-11-15T20:00:00Z', cachedAt: null }
    rerender(<FrameCountsProvider readers={{ ...ZERO_READERS, dm }} savedSeed={savedSeed}><Count /></FrameCountsProvider>)
    await act(async () => { await vi.advanceTimersByTimeAsync(12_100) })
    expect(dm).not.toHaveBeenCalled()
  })
  it('reads after the wait when the inbox has not landed', async () => {
    vi.useFakeTimers()
    const dm = vi.fn().mockResolvedValue({ drafts: 0, needs: 0 })
    render(<FrameCountsProvider readers={{ ...ZERO_READERS, dm }} savedSeed={savedSeed}><Count /></FrameCountsProvider>)
    await act(async () => { await vi.advanceTimersByTimeAsync(11_000) })
    expect(dm).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(1_100) })
    expect(dm).toHaveBeenCalledTimes(6)
  })
})

describe('a saved copy is marked until a live answer replaces it (Home never counts a saved copy as read)', () => {
  afterEach(cleanup)
  function Saved() { const c = useFrameCounts(); return <span data-testid="saved">{`${c.nextCall.value?.title ?? '-'}:${c.nextCall.saved === true}:${c.nextCall.failed}`}</span> }
  const savedSeed = { nextCall: { value: { label: 'x', title: 'Old', start: '2026-11-17T09:00:00Z' }, failed: false, at: 1 } }
  it('a seeded slice says saved; a live read clears it', async () => {
    let finish!: (v: { label: string; title: string | null; start: string | null }) => void
    const nextCall = vi.fn(() => new Promise<{ label: string; title: string | null; start: string | null }>(r => { finish = r }))
    render(<FrameCountsProvider readers={{ ...ZERO_READERS, nextCall }} savedSeed={savedSeed}><Saved /></FrameCountsProvider>)
    expect(screen.getByTestId('saved').textContent).toBe('Old:true:false')
    await act(async () => { finish({ label: 'y', title: 'New', start: null }); await Promise.resolve(); await Promise.resolve() })
    expect(screen.getByTestId('saved').textContent).toBe('New:false:false')
  })
  it('a failed live read over a saved copy keeps it marked saved and failed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const nextCall = vi.fn().mockRejectedValue(new Error('calendar down'))
    render(<FrameCountsProvider readers={{ ...ZERO_READERS, nextCall }} savedSeed={savedSeed}><Saved /></FrameCountsProvider>)
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
    expect(screen.getByTestId('saved').textContent).toBe('Old:true:true')
    vi.restoreAllMocks()
  })
})

describe('return to the app: the visibilitychange + focus pair reads each key once (2026-12-12 speed pass)', () => {
  afterEach(cleanup)
  it('a pair of events during the open-time reads does not queue a second pass', async () => {
    const hold: Array<(v: { unreadGroups: number }) => void> = []
    const bell = vi.fn(() => new Promise<{ unreadGroups: number }>(r => { hold.push(r) }))
    const ops = vi.fn().mockResolvedValue({ ivan: 0, risedtc: 0, arch: 0, swishdm: 0, anna: 0, leah: 0 })
    render(<FrameCountsProvider readers={{ ...ZERO_READERS, bell, ops }}><Count /></FrameCountsProvider>)
    await act(async () => { await Promise.resolve() })
    expect(bell).toHaveBeenCalledTimes(1)
    // bell is still being read: the pair must not queue a second read behind it
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('focus'))
      hold[0]({ unreadGroups: 1 })
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    })
    expect(bell).toHaveBeenCalledTimes(1)
    // the settled keys (ops) were read again by the first event and not by the second
    expect(ops).toHaveBeenCalledTimes(2)
  })
  it('an explicit refresh during a busy read still queues behind it', async () => {
    let finish!: (v: { unreadGroups: number }) => void
    const bell = vi.fn().mockImplementationOnce(() => new Promise(r => { finish = r })).mockResolvedValue({ unreadGroups: 0 })
    render(<FrameCountsProvider readers={{ ...ZERO_READERS, bell }}><RefreshCount /></FrameCountsProvider>)
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      screen.getByRole('button').click()
      finish({ unreadGroups: 1 })
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    })
    expect(bell).toHaveBeenCalledTimes(2)
  })
})
