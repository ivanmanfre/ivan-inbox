// @vitest-environment jsdom
// Seat groups follow-up, cross review r2 reproducers (Codex gpt-6.2-sol), kept as regressions.
import { expect, it } from 'vitest'
import { laneOnScreen } from './Palette'
import { FALLBACK_GROUPS, resolvePick } from '../seatGroups'
it('follows the visible group when a bookmark includes an empty seat parameter', () => {
  const params = new URLSearchParams('seat=&group=swishdm')
  expect(resolvePick(FALLBACK_GROUPS, params.get('seat'), params.get('group'), 'arch', 'ivan').group).toBe('swishdm')
  expect(laneOnScreen('#exp/d/dms?seat=&group=swishdm', 'arch')).toBe('swishdm')
})
