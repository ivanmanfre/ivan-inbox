// @vitest-environment jsdom
import { fireEvent, render, screen, cleanup } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { InboundWhy } from './InboundWhy'
import { CollectionWhy } from '../d/lanes/v4/CollectionWhy'
import { CommentWhy } from '../d/ops/CommentWhy'
import type { InboundDecision } from '../lib/inbound'
import type { CollectedLeadItem } from '../d/lanes/v4/HarvestLogs'
import type { OpsDraft } from '../lib/ops'

afterEach(cleanup)

it('keeps restored chats distinct from automatic passes and avoids triggering a parent action', () => {
  const parent = vi.fn()
  const item = { lane: 'filtered', detail: 'VENDOR', outcome: 'passed', surfaced: true } as InboundDecision
  const view = render(<div onClick={parent}><InboundWhy item={item} /></div>)
  expect(view.container.querySelector('details')?.open).toBe(false)
  fireEvent.click(screen.getByText('Why this outcome'))
  expect(view.container.querySelector('details')?.open).toBe(true)
  expect(screen.getByText(/person restored/)).toBeTruthy()
  expect(screen.getByText('VENDOR')).toBeTruthy()
  expect(screen.queryByText(/marked the sender as a buyer/)).toBeNull()
  expect(parent).not.toHaveBeenCalled()
})

it('counts sources in the displayed sample only and reports missing origins', () => {
  const leads = ['One', 'Two', 'One', null].map(anchor => ({ anchor } as CollectedLeadItem))
  render(<CollectionWhy leads={leads} />)
  expect(screen.getByText(/One · 2 of 4/)).toBeTruthy()
  expect(screen.getByText(/1 of 4 have no named source/)).toBeTruthy()
  expect(screen.getByText(/72 hours/)).toBeTruthy()
})

it('keeps a recorded comment angle without inferring buyer fit or exposing private context', () => {
  render(<CommentWhy d={{ context: { why_this_post: 'The author asked for a comparison.', raw_prompt: 'private' } } as unknown as OpsDraft} />)
  expect(screen.getByText(/author asked/)).toBeTruthy()
  expect(screen.getByText(/No buyer fit/)).toBeTruthy()
  expect(screen.queryByText(/private/)).toBeNull()
})
