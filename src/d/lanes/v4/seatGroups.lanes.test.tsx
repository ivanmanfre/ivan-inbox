
// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, waitFor } from '@testing-library/react'
import { renderInFrame } from '../../test-utils'
import { parseDHash } from '../../route'
import { __setSeatGroupsForTest } from '../../useSeatGroups'
import { FALLBACK_GROUPS } from '../../seatGroups'
import LanesPage from './LanesV4'

const seen = vi.hoisted(() => ({ scopes: [] as (string | null)[] }))
vi.mock('../LogSheet', () => ({
  LogSheet: ({seat}: {seat: string | null}) => {
    seen.scopes.push(seat)
    return <span data-review-log-scope={seat ?? 'all'} />
  },
}))

vi.mock('../ChannelsSheet', () => ({
  ChannelsSheet: ({seat}: {seat: string}) => <span data-review-channels-scope={seat} />,
}))
function page(hash: string) {
  __setSeatGroupsForTest({ groups: FALLBACK_GROUPS, state: 'registry', on: true })
  renderInFrame(<LanesPage layout="desktop" route={parseDHash(hash)} navigate={vi.fn()} />, { hash })
}
afterEach(() => { cleanup(); seen.scopes = []; localStorage.clear() })

it('blocks a direct send log explicitly targeting the SwishDM client', async () => {
  page('#exp/d/lanes?group=swishdm&sheet=log&for=swishdm')
  await waitFor(() => expect(document.querySelector('[data-seat-groups="registry"]')).not.toBeNull())
  expect(seen.scopes).toEqual([])
})
it('blocks the combined Send log on a SwishDM group link without a for filter', async () => {
  page('#exp/d/lanes?group=swishdm&sheet=log')
  await waitFor(() => expect(document.querySelector('[data-seat-groups="registry"]')).not.toBeNull())
  expect(document.querySelector('[data-review-log-scope="all"]')).toBeNull()
})

it('Jonathan’s chip is his own seat page: his today and control cells, no client-wide sends', async () => {
  page('#exp/d/lanes?seat=swishdm')
  await waitFor(() => expect(document.querySelector('.dl4-seat[data-seat-key="swishdm"]')).not.toBeNull())
  expect(document.querySelector('[data-band="today"][data-seat="swishdm"]')).not.toBeNull()
  expect(document.querySelector('.dl4-first')).toBeNull()
  expect(document.querySelector('[data-client-totals]')).toBeNull()
})
it('SwishDM All shows only per-client interest, labelled as both seats together (no mislabelled send history)', async () => {
  page('#exp/d/lanes?group=swishdm')
  await waitFor(() => expect(document.querySelector('[data-client-totals="swishdm"]')).not.toBeNull())
  expect(document.querySelector('[data-client-totals="swishdm"] h2')?.textContent).toMatch(/both seats together/)
  expect(document.querySelector('[data-client-totals="swishdm"] [data-band="history"], [data-client-totals="swishdm"] .dl4-below')).toBeNull()
})
it('an old ?seat=swishdm&sheet=range link still opens Custom range', async () => {
  page('#exp/d/lanes?seat=swishdm&sheet=range')
  await waitFor(() => expect(document.querySelector('.dl4-seat[data-seat-key="swishdm"]')).not.toBeNull())
  await waitFor(() => expect(document.querySelector(".dl-rng")).not.toBeNull())
})

it('does not open Ivan’s channels from a SwishDM All link', async () => {
  page('#exp/d/lanes?group=swishdm&sheet=channels')
  await waitFor(() => expect(document.querySelector('[data-seat-groups="registry"]')).not.toBeNull())
  expect(document.querySelector('[data-review-channels-scope="ivan"]')).toBeNull()
})
it('ARCH group sheets read ARCH only (log, decisions, delivery)', async () => {
  page('#exp/d/lanes?group=arch&sheet=log')
  await waitFor(() => expect(document.querySelector('[data-review-log-scope]')).not.toBeNull())
  expect(document.querySelector('[data-review-log-scope]')?.getAttribute('data-review-log-scope')).toBe('arch')
})
