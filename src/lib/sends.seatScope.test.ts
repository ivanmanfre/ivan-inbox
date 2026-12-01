// Seat groups follow-up, cross review r1 reproducers (Codex gpt-6.2-sol), kept as regressions.
import { expect, it, vi } from 'vitest'
import { fetchSendLogTotals } from './sends'

vi.mock('./supabase', () => {
  const query = {
    select: () => query, eq: () => query, not: () => query, is: () => query, or: () => query,
    then: (resolve: (result: { data: null, error: null, count: null }) => void) => resolve({ data: null, error: null, count: null }),
  }
  return { supabase: { from: () => query } }
})

it('rejects a seat-scoped HEAD response with a missing exact count', async () => {
  await expect(fetchSendLogTotals('swishdm', { seatKey: 'swishdm', isDefault: true })).rejects.toThrow()
})
