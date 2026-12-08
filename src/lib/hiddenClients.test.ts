import { describe, expect, it, vi } from 'vitest'

// The shipped list, not the suite-wide empty one (src/test-setup.ts).
vi.unmock('./hiddenClients')

import { HIDDEN_CLIENTS, isHiddenClient, visibleOnly } from './hiddenClients'
import { ALL_SEATS, SEATS, seatOf } from '../d/seats'
import { ALL_GROUP_KEYS, ALL_SEAT_KEYS, FALLBACK_GROUPS, GROUP_KEYS, SEAT_KEYS, isGroupKey, isSeatKey, parseRegistry, resolvePick } from '../d/seatGroups'
import { LANES } from '../d/content/model'
import { SHOWS } from '../d/content/weekModel'
import { FALLBACK_LANES } from '../hooks/useLanes'

describe('hidden clients (ARCH churned 2026-12-08)', () => {
  it('lists arch and nobody else', () => {
    expect([...HIDDEN_CLIENTS]).toEqual(['arch'])
    expect(isHiddenClient('arch')).toBe(true)
    expect(isHiddenClient(' ARCH ')).toBe(true)
    for (const id of ['ivan', 'risedtc', 'swishdm', 'anna', 'leah', null, undefined]) expect(isHiddenClient(id)).toBe(false)
    expect(visibleOnly(['ivan', 'arch', 'risedtc'])).toEqual(['ivan', 'risedtc'])
  })

  it('takes arch out of every list the operator picks from, and leaves the other lanes exactly as they were', () => {
    expect([...SEATS]).toEqual(['ivan', 'risedtc', 'swishdm', 'anna', 'leah'])
    expect([...SEAT_KEYS]).toEqual(['ivan', 'anna', 'leah', 'swishdm', 'swishdm_zeke', 'risedtc'])
    expect([...GROUP_KEYS]).toEqual(['ivan', 'swishdm', 'risedtc'])
    expect(FALLBACK_GROUPS.map(g => g.key)).toEqual(['ivan', 'swishdm', 'risedtc'])
    expect([...LANES]).toEqual(['ivan', 'risedtc', 'swishdm'])
    expect([...SHOWS]).toEqual(['all', 'ivan', 'risedtc', 'swishdm'])
    expect(FALLBACK_LANES.map(l => l.client_id)).toEqual(['ivan', 'risedtc', 'swishdm'])
  })

  it('keeps arch in the data lists, so its conversations and links still resolve', () => {
    expect(ALL_SEATS).toContain('arch')
    expect(ALL_SEAT_KEYS).toContain('arch')
    expect(ALL_GROUP_KEYS).toContain('arch')
    expect(seatOf('arch')).toBe('arch')
    expect(isSeatKey('arch')).toBe(true)
    expect(isGroupKey('arch')).toBe(true)
  })

  it('drops an arch seat from a registry answer instead of drawing it', () => {
    const seat = (seat_key: string, group_key: string, client_id: string, sort: number, group_sort: number) => ({ seat_key, group_key, client_id, sort, group_sort, is_default_seat: true })
    const r = parseRegistry({ enabled: true, seats: [seat('ivan', 'ivan', 'ivan', 1, 1), seat('arch', 'arch', 'arch', 1, 2), seat('risedtc', 'risedtc', 'risedtc', 1, 3)] })
    expect(r?.groups.map(g => g.key)).toEqual(['ivan', 'risedtc'])
  })

  it('does not open an old arch link on a tab that is not there', () => {
    const pick = resolvePick(FALLBACK_GROUPS, 'arch', null, null, 'ivan')
    expect(FALLBACK_GROUPS.some(g => g.key === pick.group)).toBe(true)
  })
})
