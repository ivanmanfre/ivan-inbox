// @vitest-environment jsdom
// Seat groups follow-up, cross review r2 reproducers (Codex gpt-6.2-sol), kept as regressions.
import { expect, it, vi } from 'vitest'
import { fetchSeatRollups } from './sends'
const { rpc } = vi.hoisted(() => ({ rpc: vi.fn(async () => {
  const active = JSON.parse(localStorage.getItem('sb-main-auth-token')!)
  if (active.user.id !== 'operator') return { data: null, error: new Error('operator only') }
  return { data: { sends: [{ sent_total: 100 }], daily: [], ledger: [] }, error: null }
}) }))
vi.mock('./supabase', () => ({ supabase: { rpc } }))
it('checks current authorization even if a different project left an older auth key', async () => {
  const save = (key: string, id: string) => localStorage.setItem(key, JSON.stringify({user: {id}}))
  save('sb-old-project-auth-token', 'stale-other-project')
  save('sb-main-auth-token', 'operator')
  await expect(fetchSeatRollups('swishdm')).resolves.toMatchObject({sends: [{sent_total: 100}]})
  save('sb-main-auth-token', 'ordinary')
  await expect(fetchSeatRollups('swishdm')).rejects.toThrow('operator only')
})
