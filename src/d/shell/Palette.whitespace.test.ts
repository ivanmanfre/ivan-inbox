
import { expect, it } from 'vitest'
import { laneOnScreen } from './Palette'
import { FALLBACK_GROUPS, resolvePick } from '../seatGroups'

it('matches the DMs lane when the seat parameter contains only whitespace', () => {
  const query = 'seat=%20&group=swishdm'
  const params = new URLSearchParams(query)
  expect(resolvePick(FALLBACK_GROUPS, params.get('seat'), params.get('group'), 'arch', 'ivan').group).toBe('swishdm')
  expect(laneOnScreen('#exp/d/dms?' + query, 'arch')).toBe('swishdm')
})
