// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LinkedInConnectionLane } from './LinkedInConnectionLane'
import { AnnaLane } from './AnnaLane'
import { parseAnnaStatus, useAnnaLane, type AnnaStatus } from './anna'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('../../lib/supabase', () => ({ supabase: { rpc } }))
const status: AnnaStatus = {
  enabled: true, pause_reason: null, daily_cap: 25, sent_today: 7, pending: 12, accepted: 4, replied: 2, queued: 40, qualified_queued: 37, setups: [],
  last_sync_at: '2026-11-04T10:00:00Z', events: [{ id: 'anna-prospect', name: 'Taylor', company: 'Example', linkedin_url: 'https://www.linkedin.com/in/taylor', status: 'replied', invited_at: '2026-11-01T10:00:00Z', accepted_at: '2026-11-02T10:00:00Z', last_reply_at: '2026-11-04T09:00:00Z', error: null }],
}
beforeEach(() => rpc.mockReset())
afterEach(cleanup)

describe('Anna lane', () => {
  it('shows only the supplied account’s counts and opens replies in Anna’s inbox', () => {
    const control = vi.fn()
    render(<AnnaLane read={{ value: status, error: null, busy: false }} refresh={vi.fn()} control={control} />)
    expect(screen.getByText('Invited today').parentElement?.textContent).toBe('Invited today7')
    expect(screen.getByText('Accepted', { selector: 'small' }).parentElement?.textContent).toBe('Accepted4')
    expect(screen.getByRole('link', { name: 'Open conversation' }).getAttribute('href')).toContain('seat=anna')
    expect(screen.getByRole('link', { name: 'Open conversation' }).getAttribute('href')).toContain('thread=anna-prospect')
    expect(screen.getByText('37')).toBeTruthy()
    expect(screen.queryByText('40')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Pause lane' }))
    expect(control).toHaveBeenCalledWith(false)
  })
  it('never shows an unread value as zero or offers a toggle after a failed read', () => {
    const view = render(<AnnaLane read={{ value: null, error: null, busy: false }} refresh={vi.fn()} control={vi.fn()} />)
    expect(screen.getByRole('status', { name: 'Reading Anna’s lane' })).toBeTruthy()
    expect(screen.queryByText('Invited today')).toBeNull()
    view.rerender(<AnnaLane read={{ value: null, error: 'No answer', busy: false }} refresh={vi.fn()} control={vi.fn()} />)
    expect(screen.getByRole('alert').textContent).toContain('No answer')
    expect(screen.queryByRole('button', { name: /Pause lane|Resume lane/ })).toBeNull()
  })
  it('shows Leah’s recorded connection and planned caps without sender controls', () => {
    const setup = { key: 'leah', name: 'Leah McMichael', week_caps: [15,20,25,30], verified_at: '2026-11-23T14:24:00Z' }
    render(<LinkedInConnectionLane setup={setup} read={{ value: { ...status, setups: [setup] }, busy: false, error: null }} refresh={vi.fn()} />)
    expect(screen.getByText('Week 4+ daily cap').parentElement?.textContent).toBe('Week 4+ daily cap30')
    expect(screen.getByRole('heading', { name: 'Leah McMichael · LinkedIn' })).toBeTruthy()
    expect(screen.getByText(/Automated invitations are off/)).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })
  it('renders Leah’s lane like Anna’s, with her own name and DMs link', () => {
    const control = vi.fn()
    render(<AnnaLane seat="leah" read={{ value: { ...status, daily_cap: 15 }, error: null, busy: false }} refresh={vi.fn()} control={control} />)
    expect(screen.getByRole('region', { name: 'Leah’s LinkedIn lane' })).toBeTruthy()
    expect(screen.getByText(/Up to 15 invitations a day\. Replies appear in Leah’s DMs\./)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open conversation' }).getAttribute('href')).toContain('seat=leah')
    expect(screen.queryByText(/Anna/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Pause lane' }))
    expect(control).toHaveBeenCalledWith(false)
  })
  it.each(['anna', 'leah'] as const)('a lane that checks an unclear send says so and can be kept off (%s)', seat => {
    const control = vi.fn()
    const lane = (pause_reason: string | null, enabled = false) => (
      <AnnaLane seat={seat} read={{ value: { ...status, enabled, pause_reason }, error: null, busy: false }} refresh={vi.fn()} control={control} />
    )
    const view = render(lane('manual_reply_uncertain:errors/proxy_error'))
    for (const reason of ['manual_reply_uncertain:errors/proxy_error', 'invite_uncertain:provider_transport_0']) {
      view.rerender(lane(reason))
      expect(screen.getByText(/can switch itself back on/)).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Resume lane' })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Keep paused' }))
      expect(control).toHaveBeenLastCalledWith(false)
    }
    for (const reason of ['Paused by Ivan', 'runtime_check_failed:account_not_healthy', null]) {
      view.rerender(lane(reason))
      expect(screen.queryByText(/can switch itself back on/)).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Resume lane' }))
      expect(control).toHaveBeenLastCalledWith(true)
    }
    view.rerender(lane(null, true))
    fireEvent.click(screen.getByRole('button', { name: 'Pause lane' }))
    expect(control).toHaveBeenLastCalledWith(false)
  })
  it('Leah’s hook reads and controls only her own lane', async () => {
    rpc.mockResolvedValueOnce({ data: status, error: null })
      .mockResolvedValueOnce({ data: {}, error: null })
      .mockResolvedValueOnce({ data: { ...status, enabled: false }, error: null })
    const { result } = renderHook(() => useAnnaLane('leah'))
    await waitFor(() => expect(result.current.read.value?.enabled).toBe(true))
    expect(rpc).toHaveBeenNthCalledWith(1, 'leah_linkedin_lane_overview')
    await act(() => result.current.control(false))
    expect(rpc).toHaveBeenNthCalledWith(2, 'leah_lane_control', { p_enabled: false })
    expect(rpc).toHaveBeenNthCalledWith(3, 'leah_linkedin_lane_overview')
    expect(rpc.mock.calls.some(c => String(c[0]).startsWith('anna') || c[0] === 'inbox_linkedin_lane_overview')).toBe(false)
  })
  it('rejects incomplete counts', () => {
    expect(() => parseAnnaStatus({ ...status, sent_today: null })).toThrow('incomplete')
    expect(() => parseAnnaStatus({ ...status, events: [{}] })).toThrow('incomplete')
  })
  it('pause writes the requested setting then reads the actual result', async () => {
    rpc.mockResolvedValueOnce({ data: status, error: null })
      .mockResolvedValueOnce({ data: {}, error: null })
      .mockResolvedValueOnce({ data: { ...status, enabled: false }, error: null })
    const { result } = renderHook(useAnnaLane)
    await waitFor(() => expect(result.current.read.value?.enabled).toBe(true))
    await act(() => result.current.control(false))
    expect(rpc).toHaveBeenNthCalledWith(2, 'anna_lane_control', { p_enabled: false })
    expect(rpc).toHaveBeenNthCalledWith(3, 'inbox_linkedin_lane_overview')
    expect(result.current.read.value?.enabled).toBe(false)
  })
  it('does not claim a toggle succeeded when the write got no answer', async () => {
    rpc.mockResolvedValueOnce({ data: status, error: null }).mockResolvedValueOnce({ data: null, error: { message: 'timeout' } })
    const { result } = renderHook(useAnnaLane)
    await waitFor(() => expect(result.current.read.value?.enabled).toBe(true))
    await act(() => result.current.control(false))
    expect(result.current.read.value).toBeNull()
    expect(result.current.read.error).toContain('Refresh before changing it again')
    expect(result.current.read.busy).toBe(false)
  })
})
