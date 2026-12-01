// @vitest-environment jsdom
// The group tabs say each seat's invites today first, the same pair as its card (invented numbers).
import { afterEach, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { GroupStrip, type SeatCardModel } from './SeatGroups'
import { FALLBACK_GROUPS } from '../../seatGroups'

afterEach(cleanup)
const m = (key: string, name: string, tab: string, count: string | null): SeatCardModel =>
  ({ key, name, full: name, state: { word: 'x', tone: 'live', time: null }, tab, count, lines: [], warn: [], waiting: null }) as unknown as SeatCardModel

it('one line per seat, count first, and the phone count line in chip order', () => {
  const models = {
    ivan: m('ivan', 'Iván', 'Iván 40/40 today · capacity reached', '40/40'),
    anna: m('anna', 'Anna', 'Anna 4/20 today · enabled', '4/20'),
    risedtc: m('risedtc', 'Mattan', 'Mattan 7/40 today · 0 ready', '7/40'),
  }
  render(<GroupStrip groups={FALLBACK_GROUPS} pick={{ group: 'risedtc', seat: 'risedtc' }} setPick={() => {}} models={models as never} />)
  expect([...document.querySelectorAll('[data-group="ivan"] [data-tab-seat]')].map(x => x.textContent)).toEqual(['Iván 40/40 today · capacity reached', 'Anna 4/20 today · enabled', 'Leah …'])
  expect(document.querySelector('[data-tab-seat="risedtc"]')?.textContent).toBe('Mattan 7/40 today · 0 ready')
  expect(document.querySelector('[data-tab-counts="risedtc"]')?.textContent).toBe('7/40 today')
  expect(document.querySelector('[data-tab-counts="ivan"]')?.textContent).toBe('40/40 · 4/20 · ?')
})
