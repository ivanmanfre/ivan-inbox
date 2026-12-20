// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, within } from '@testing-library/react'
import { __setSeatGroupsForTest } from '../useSeatGroups'
import { renderInFrame } from '../test-utils'
import { SubNav, contentRedirect, subOf } from './SubNav'

const flags = vi.hoisted(() => ({ desk_enabled: false }))
vi.mock('../desk/flags', () => ({ useDeskFlags: () => flags }))
beforeEach(() => { __setSeatGroupsForTest({}); flags.desk_enabled = false })
afterEach(cleanup)

it('keeps the active client and calendar date in Desk and Search links', () => {
  flags.desk_enabled = true
  renderInFrame(<SubNav on="now" lane="swishdm" day="2026-12-22" v2 />, { layout: 'phone' })
  expect(screen.getByText('Desk').getAttribute('href')).toBe('#exp/d/content/desk?lane=swishdm&day=2026-12-22')
  fireEvent.click(screen.getByRole('button', { name: 'Sources, history and more' }))
  expect(screen.getByRole('link', { name: 'Search posts' }).getAttribute('href')).toBe('#exp/d/content/now?lane=swishdm&day=2026-12-22&view=posts&search=1')
})

it('puts Plan first in seven phone tabs (X after Review), Performance last, while More reaches sources and history', () => {
  renderInFrame(<SubNav on="results" lane="risedtc" />, { layout: 'phone' })
  const tabs = within(screen.getByRole('navigation', { name: 'Content places' })).getAllByRole('link')
  expect(tabs).toHaveLength(7)
  expect(tabs[4].textContent).toBe('X')
  expect(tabs[4].getAttribute('href')).toBe('#exp/d/content/x?lane=risedtc')
  expect(tabs[0].textContent).toBe('Plan')
  expect(tabs[0].getAttribute('href')).toBe('#exp/d/content/plan?lane=risedtc')
  expect(tabs[6].textContent).toBe('Performance')
  expect(tabs[6].getAttribute('href')).toBe('#exp/d/content/results?lane=risedtc')
  expect(tabs[6].getAttribute('aria-current')).toBe('page')
  fireEvent.click(screen.getByRole('button', { name: 'More in Content' }))
  expect(screen.getByRole('link', { name: 'Patterns and benchmarks' }).getAttribute('href')).toBe('#exp/d/content/brain?lane=risedtc&view=patterns')
  expect(screen.getByRole('link', { name: 'Research library' }).getAttribute('href')).toBe('#exp/d/content/strategy?lane=risedtc&section=research')
  expect(screen.getByRole('link', { name: 'Outliers' }).getAttribute('href')).toBe('#exp/d/content/inputs?lane=risedtc')
  expect(screen.queryByRole('link', { name: 'Results' })).toBeNull()
  expect(screen.getByRole('link', { name: 'Saved weekly plans' }).getAttribute('href')).toBe('#exp/d/content/strategy?lane=risedtc&section=this-week')
})
it('sends daily Brain bookmarks to Plan with their client and draft, while keeping patterns', () => {
  const query = new URLSearchParams('lane=arch&draft=d-1')
  expect(subOf('brain', query)).toBe('plan')
  expect(contentRedirect('brain', query)).toBe('#exp/d/content/plan?lane=arch&draft=d-1&insights=1')
  const patterns = new URLSearchParams('lane=arch&view=patterns')
  expect(subOf('brain', patterns)).toBe('brain')
  expect(contentRedirect('brain', patterns)).toBeNull()
})
