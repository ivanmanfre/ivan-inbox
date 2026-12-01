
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
  LogSheet: ({seat, scope}: {seat: string | null; scope?: { seatKey: string; isDefault: boolean }}) => {
    seen.scopes.push(seat)
    return <span data-review-log-scope={seat ?? 'all'} data-review-log-seat={scope ? `${scope.seatKey}:${scope.isDefault}` : 'none'} />
  },
}))

vi.mock('../ChannelsSheet', () => ({
  ChannelsSheet: ({seat, scope}: {seat: string; scope?: { seatKey: string }}) => <span data-review-channels-scope={seat} data-review-channels-seat={scope?.seatKey ?? 'none'} />,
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

it('each SwishDM seat page shows its own Send log and Channels, scoped to that seat', async () => {
  page('#exp/d/lanes?seat=swishdm_zeke')
  await waitFor(() => expect(document.querySelector('.dl4-seat[data-seat-key="swishdm_zeke"]')).not.toBeNull())
  // Folds are closed by default: open them.
  for (const t of ['Channels', 'Send log']) {
    const b = [...document.querySelectorAll('button')].find(x => x.textContent?.startsWith(t))
    b?.click()
  }
  await waitFor(() => expect(document.querySelector('[data-review-log-seat="swishdm_zeke:false"]')).not.toBeNull())
  expect(document.querySelector('[data-review-channels-seat="swishdm_zeke"]')).not.toBeNull()
})
it('a direct Send log link on Jonathan’s chip opens his own log, never both seats', async () => {
  page('#exp/d/lanes?seat=swishdm&sheet=log')
  await waitFor(() => expect(document.querySelector('[role=dialog] [data-review-log-seat], [data-review-log-seat="swishdm:true"]')).not.toBeNull())
  expect(document.querySelector('[data-review-log-seat="none"][data-review-log-scope="swishdm"]')).toBeNull()
})

it('each client’s All shows its lead stock again (Ivan 12-01): Ivan’s own queue, one shared SwishDM queue, none for Anna or Leah', async () => {
  page('#exp/d/lanes?group=ivan')
  await waitFor(() => expect(document.querySelector('[data-group-supply="ivan"] [data-band="refill"]')).not.toBeNull())
  expect(document.querySelector('[data-group-supply="anna"], [data-group-supply="leah"]')).toBeNull()
  cleanup()
  page('#exp/d/lanes?group=swishdm')
  await waitFor(() => expect(document.querySelectorAll('[data-group-supply]').length).toBe(1))
  expect(document.querySelector('[data-group-supply="swishdm"]')?.textContent).toMatch(/One lead queue for Jonathan and Zeke/)
})

it('a one-seat client (RISE) opens with its seat card first, and each group tab has one line per seat', async () => {
  page('#exp/d/lanes?group=risedtc')
  await waitFor(() => expect(document.querySelector('.dl4-seat[data-seat="risedtc"] > .dl4-seatcard[data-seat-key="risedtc"]')).not.toBeNull())
  const seat = document.querySelector('.dl4-seat[data-seat="risedtc"]')!
  expect(seat.firstElementChild?.classList.contains('dl4-seatcard')).toBe(true)
  expect(document.querySelectorAll('[data-group="ivan"] [data-tab-seat]').length).toBe(3)
  expect(document.querySelector('[data-group="risedtc"] [data-tab-seat="risedtc"]')?.textContent).toMatch(/^Mattan/)
})
it('Iván’s chip opens his seat page with his card on top', async () => {
  page('#exp/d/lanes?seat=ivan')
  await waitFor(() => expect(document.querySelector('.dl4-seat[data-seat="ivan"] > .dl4-seatcard[data-seat-key="ivan"]')).not.toBeNull())
})
