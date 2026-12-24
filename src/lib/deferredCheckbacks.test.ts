import { describe, expect, it, vi } from 'vitest'

const eqCalls: [string, unknown][] = []
const notCalls: [string, string, unknown][] = []

vi.mock('./supabase', () => ({
  supabase: {
    from: () => {
      const q = {
        select: () => q,
        eq: (col: string, val: unknown) => { eqCalls.push([col, val]); return q },
        not: (col: string, op: string, val: unknown) => { notCalls.push([col, op, val]); return q },
        order: () => q,
        limit: () => Promise.resolve({
          data: [
            { id: 'p-them', inbound_id: 'm1', next_touch_after: '2027-01-04T07:00:00Z', call: null },
            { id: 'p-us', inbound_id: 'm2', next_touch_after: '2027-01-11T07:00:00Z', call: 'true' },
          ],
          error: null,
        }),
      }
      return q
    },
  },
}))

vi.mock('./swr', () => ({ currentUserId: () => 'u1' }))

import { fetchDeferredCheckbacks } from './deferredCheckbacks'

describe('fetchDeferredCheckbacks', () => {
  it('reads all dated deferred_reply rows without filtering by who=us', async () => {
    eqCalls.length = 0
    notCalls.length = 0
    const parks = await fetchDeferredCheckbacks()
    expect(eqCalls).toContainEqual(['skip_reason', 'deferred_reply'])
    expect(eqCalls.some(([col]) => col.includes('who'))).toBe(false)
    expect(notCalls).toContainEqual(['next_touch_after', 'is', null])
    expect(parks.get('p-them')?.next_touch_after).toBe('2027-01-04T07:00:00Z')
    expect(parks.get('p-us')?.call).toBe('true')
  })
})
