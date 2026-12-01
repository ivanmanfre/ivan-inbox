// @vitest-environment jsdom
// Seat groups follow-up, cross review r1 reproducers (Codex gpt-6.2-sol), kept as regressions.
import { beforeEach, expect, it, vi } from 'vitest'
import { fetchSeatRollups } from './sends'

const session = vi.hoisted(() => ({
  operator: true,
  rpc: vi.fn(async (_name: string, arg: { p_seat_key: string }) => session.operator ? {
    data: { sends: [{ sent_total: arg.p_seat_key === 'swishdm' ? 100 : 6 }], daily: [], ledger: [] }, error: null,
  } : { data: null, error: new Error('operator only') }),
}))
vi.mock('./supabase', () => ({ supabase: { rpc: session.rpc } }))

beforeEach(() => {
  session.operator = true
  session.rpc.mockClear()
  localStorage.setItem('sb-repro-auth-token', '{"user":{"id":"operator"}}')
})

it('separates Jonathan and Zeke results by the seat key', async () => {
  const jonathan = await fetchSeatRollups('swishdm', 100_000)
  const zeke = await fetchSeatRollups('swishdm_zeke', 100_001)
  expect([jonathan.sends[0].sent_total, zeke.sends[0].sent_total]).toEqual([100, 6])
  expect(session.rpc).toHaveBeenCalledTimes(2)
})

it('consults the RPC guard after switching to a different authenticated user', async () => {
  await fetchSeatRollups('swishdm', 300_000)
  session.operator = false
  localStorage.setItem('sb-repro-auth-token', '{"user":{"id":"ordinary-user"}}')
  await expect(fetchSeatRollups('swishdm', 300_001)).rejects.toThrow('operator only')
})
