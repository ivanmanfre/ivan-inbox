// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { onResume, RESUME_GAP_MS } from './resume'

const pair = () => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')) }

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-12T10:00:00Z')) })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('onResume', () => {
  it('a visibilitychange + focus burst calls once, on the first event', () => {
    const fn = vi.fn()
    const off = onResume(fn)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(fn).toHaveBeenCalledTimes(1)
    window.dispatchEvent(new Event('focus'))
    expect(fn).toHaveBeenCalledTimes(1)
    off()
  })
  it('pageshow alone does not call: it fires on a normal first load, which is not a return', () => {
    const fn = vi.fn()
    const off = onResume(fn)
    window.dispatchEvent(new Event('pageshow'))
    expect(fn).not.toHaveBeenCalled()
    off()
  })
  it('a later resume calls again', () => {
    const fn = vi.fn()
    const off = onResume(fn)
    pair()
    vi.advanceTimersByTime(RESUME_GAP_MS + 1)
    pair()
    expect(fn).toHaveBeenCalledTimes(2)
    off()
  })
  it('does not call while the page is hidden, and focus alone still counts', () => {
    const fn = vi.fn()
    const off = onResume(fn)
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(fn).not.toHaveBeenCalled()
    window.dispatchEvent(new Event('focus'))
    expect(fn).toHaveBeenCalledTimes(1)
    off()
  })
  it('each callback has its own clock', () => {
    const a = vi.fn(), b = vi.fn()
    const offA = onResume(a)
    pair()
    vi.advanceTimersByTime(600)
    const offB = onResume(b)
    pair()
    expect(a).toHaveBeenCalledTimes(1)
    expect(b).toHaveBeenCalledTimes(1)
    offA(); offB()
  })
  it('unsubscribe stops calls and removes the shared listeners with the last one', () => {
    const add = vi.spyOn(window, 'addEventListener'), remove = vi.spyOn(window, 'removeEventListener')
    const fn = vi.fn()
    const off = onResume(fn)
    const other = onResume(() => {})
    expect(add.mock.calls.filter(c => (c[0] as string) === 'focus')).toHaveLength(1)
    off()
    pair()
    expect(fn).not.toHaveBeenCalled()
    expect(remove.mock.calls.filter(c => (c[0] as string) === 'focus')).toHaveLength(0)
    other()
    expect(remove.mock.calls.filter(c => (c[0] as string) === 'focus')).toHaveLength(1)
  })
})
