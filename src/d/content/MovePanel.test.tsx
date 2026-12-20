// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const lib = vi.hoisted(() => ({ setScheduleDateAt: vi.fn(), clearScheduleDate: vi.fn() }))
vi.mock('../../lib/content', async orig => ({ ...(await orig<typeof import('../../lib/content')>()), ...lib }))

import { renderInFrame } from '../test-utils'
import { MovePanel } from './MovePanel'
import type { ContentDraft } from '../../lib/content'

// Those December days must remain future choices even after this test was written.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-01T10:00:00Z'))
})
afterEach(() => { vi.useRealTimers() })

const r = { id: 'p1', client_id: 'risedtc', status: 'scheduled', title: 'A post', post_body: 'Body', scheduled_at: '2026-12-02T15:00:00Z' } as unknown as ContentDraft

describe('MovePanel (2026-10-09: opens as a sheet, time first, any month, Undo)', () => {
  beforeEach(() => { cleanup(); lib.setScheduleDateAt.mockReset(); lib.clearScheduleDate.mockReset() })

  it('keeps the time set before the day tap, pages months, and the receipt carries Undo', async () => {
    lib.setScheduleDateAt.mockImplementation(async (_id: string, at: string) => at)
    renderInFrame(<MovePanel r={r} lane="risedtc" seatRows={[r]} onClose={vi.fn()} onDone={vi.fn()} quickCommit />)
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.getByText('December 2026')).toBeTruthy()
    fireEvent.change(document.querySelector('[data-verb="pick-time"]')!, { target: { value: '09:30' } })
    fireEvent.click(document.querySelector('[data-verb="move-next-month"]')!)
    expect(screen.getByText('January 2027')).toBeTruthy()
    fireEvent.click(document.querySelector('[data-day="2027-01-14"]')!)
    await waitFor(() => expect(lib.setScheduleDateAt).toHaveBeenCalledTimes(1))
    // 09:30 Pacific on 14 Jan = 17:30 UTC.
    expect(lib.setScheduleDateAt.mock.calls[0]).toEqual(['p1', '2027-01-14T17:30:00.000Z'])
    fireEvent.click(await screen.findByText('Undo'))
    await waitFor(() => expect(lib.setScheduleDateAt).toHaveBeenLastCalledWith('p1', '2026-12-02T15:00:00Z'))
  })

  it('requires an explicit action to publish a dated client post and shows both dates at midnight', () => {
    const post = { ...r, board_visible: true, scheduled_at: '2027-01-20T01:00:00Z' }
    renderInFrame(<MovePanel r={post} lane="risedtc" seatRows={[post]} onClose={vi.fn()} onDone={vi.fn()} quickCommit />)
    fireEvent.click(document.querySelector('[data-day="2027-01-21"]')!)
    expect(lib.setScheduleDateAt).not.toHaveBeenCalled()
    expect(document.querySelector('.wh-say')?.textContent).toContain('Thu 21 Jan at 5:00 PM PT (Fri 22 Jan · 02:00 Warsaw)')
  })

  it('cancelling removal leaves the queued post intact', async () => {
    const post = { ...r, client_id: null }
    renderInFrame(<MovePanel r={post} lane="ivan" seatRows={[post]} onClose={vi.fn()} onDone={vi.fn()} />)
    fireEvent.click(document.querySelector('[data-verb="remove-date"]')!)
    expect(await screen.findByText(/cancels the queued post/)).toBeTruthy()
    fireEvent.click(document.querySelector('.d-confirm [data-verb="cancel"]')!)
    expect(lib.clearScheduleDate).not.toHaveBeenCalled()
  })

  it('without quickCommit a tap only picks; the key moves', async () => {
    lib.setScheduleDateAt.mockImplementation(async (_id: string, at: string) => at)
    renderInFrame(<MovePanel r={r} lane="risedtc" seatRows={[r]} onClose={vi.fn()} onDone={vi.fn()} />)
    fireEvent.click(document.querySelector('[data-day="2026-12-10"]')!)
    expect(lib.setScheduleDateAt).not.toHaveBeenCalled()
    fireEvent.click(document.querySelector('[data-verb="move-day"]')!)
    await waitFor(() => expect(lib.setScheduleDateAt).toHaveBeenCalledWith('p1', '2026-12-10T15:00:00.000Z'))
  })
})

describe('WhenEditor details', () => {
  beforeEach(() => { cleanup(); lib.setScheduleDateAt.mockReset() })
  it('typed "3pm" then ↓ is 14:45; Enter saves; a Saturday stays a Saturday', async () => {
    lib.setScheduleDateAt.mockImplementation(async (_id: string, at: string) => at)
    const ivan = { ...r, client_id: null, scheduled_at: '2026-12-02T09:00:00Z' } as unknown as ContentDraft
    renderInFrame(<MovePanel r={ivan} lane="ivan" seatRows={[ivan]} onClose={vi.fn()} onDone={vi.fn()} />)
    const t = document.querySelector<HTMLInputElement>('[data-verb="pick-time"]')!
    fireEvent.change(t, { target: { value: '3pm' } })
    fireEvent.keyDown(t, { key: 'ArrowDown' })
    expect(t.value).toBe('14:45')
    fireEvent.click(document.querySelector('[data-day="2026-12-12"]')!)
    fireEvent.keyDown(document.querySelector('[data-day="2026-12-12"]')!, { key: 'Enter' })
    // 14:45 Warsaw on Saturday 12 Dec = 13:45 UTC; a weekend is a day like any other.
    await waitFor(() => expect(lib.setScheduleDateAt).toHaveBeenCalledWith('p1', '2026-12-12T13:45:00.000Z'))
  })
})

it('on Ivan\'s lane a day that already has a post stays that day, with the other post named (Ivan 22 Oct)', () => {
  cleanup()
  const ivan = { ...r, id: 'a', client_id: null, status: 'scheduled', scheduled_at: '2026-12-02T09:00:00Z' } as unknown as ContentDraft
  const other = { ...r, id: 'b', client_id: null, status: 'scheduled', title: 'Other', scheduled_at: '2026-12-05T09:00:00Z' } as unknown as ContentDraft
  renderInFrame(<MovePanel r={ivan} lane="ivan" seatRows={[ivan, other]} onClose={vi.fn()} onDone={vi.fn()} />)
  fireEvent.click(document.querySelector('[data-day="2026-12-05"]')!)
  expect(screen.getByText(/Also on this day: Other/)).toBeTruthy()
  expect(document.querySelector('.wh-when b')!.textContent).toContain('Sat 5 Dec')
})
