// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ProspectWhy } from './ProspectWhy'

const single = vi.hoisted(() => vi.fn())
const abortSignal = vi.hoisted(() => vi.fn(() => ({ single })))
vi.mock('../../lib/supabase', () => ({ supabase: { from: () => ({ select: () => ({ eq: () => ({ abortSignal }) }) }) } }))
afterEach(() => { cleanup(); vi.clearAllMocks() })

it('loads only on demand, rejects another account, retries and clears on close', async () => {
  const row = { id: 'id', icp_score: 7, icp_reasoning: 'Current buyer role', engagement_type: 'reaction', topic_query: 'agency pricing', post_url: 'https://www.linkedin.com/posts/example' }
  single.mockResolvedValueOnce({ data: { ...row, campaign: { client_id: 'other' } } })
    .mockResolvedValueOnce({ data: { ...row, campaign: { client_id: 'ivan' } } })
  render(<ProspectWhy id="id" score={5} client="ivan" />)
  expect(single).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Why this prospect'))
  const retry = await screen.findByText('Try again')
  expect(screen.queryByText(row.icp_reasoning)).toBeNull()
  fireEvent.click(retry)
  expect(await screen.findByText(row.icp_reasoning)).toBeTruthy()
  expect(screen.getByText('Reaction')).toBeTruthy()
  expect(screen.getByText('agency pricing')).toBeTruthy()
  expect(screen.getByRole('link').getAttribute('href')).toBe(row.post_url)
  expect(screen.getByText(/list showed 5/)).toBeTruthy()
  fireEvent.click(screen.getByText('Why this prospect'))
  await waitFor(() => expect(screen.queryByText(row.icp_reasoning)).toBeNull())
  expect(single).toHaveBeenCalledTimes(2)
})

it('cancels the lookup on client change and does not inherit the expanded state', async () => {
  single.mockImplementationOnce(() => new Promise(() => {}))
  const view = render(<ProspectWhy id="id" score={5} client="ivan" />)
  fireEvent.click(screen.getByText('Why this prospect'))
  await screen.findByRole('status')
  const signal = (abortSignal.mock.calls as unknown as [AbortSignal][])[0][0]
  view.rerender(<ProspectWhy id="id" score={5} client="other" />)
  expect(signal.aborted).toBe(true)
  expect(view.container.querySelector('details')?.open).toBe(false)
})
