import { beforeEach, expect, it, vi } from 'vitest'
import { setBoardVisible } from './content'

const mock = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn() }))
vi.mock('./supabase', () => ({ supabase: mock }))
const old = '2026-10-16T10:00:00.123456Z'
const saved = '2026-10-16T10:00:00.123457Z'
const reply = (data: unknown) => ({ abortSignal: () => Promise.resolve({ data, error: null }) })

beforeEach(() => {
  mock.rpc.mockReset().mockReturnValue(reply({ ok: true, board_visible: true, updated_at: saved }))
})
it('routes finished Swish content with its exact reviewed timestamp to the buffer RPC', async () => {
  await expect(setBoardVisible('draft', true, { client_id: 'swishdm', updated_at: old })).resolves.toBe(saved)
  expect(mock.rpc).toHaveBeenCalledExactlyOnceWith('swishdm_set_buffer_visibility', {
    p_draft_id: 'draft', p_expected_updated_at: old, p_visible: true,
  })
})
it('routes other clients to the checked board RPC with the reviewed client and revision', async () => {
  await setBoardVisible('draft', true, { client_id: 'risedtc', updated_at: old })
  expect(mock.rpc).toHaveBeenCalledExactlyOnceWith('operator_set_board_visible_checked', {
    p_gate: 'clientops', p_draft_id: 'draft', p_visible: true, p_expected_client_id: 'risedtc', p_expected_updated_at: old,
  })
})
it('reports a stale Swish approval and never retries on the general board path', async () => {
  mock.rpc.mockReturnValue(reply({ ok: false, error: 'stale_draft' }))
  await expect(setBoardVisible('draft', true, { client_id: 'swishdm', updated_at: old })).rejects.toThrow(/changed.*review/i)
  expect(mock.rpc).toHaveBeenCalledTimes(1)
  expect(mock.from).not.toHaveBeenCalled()
})
it('returns no Undo version for an explicitly unchanged Swish receipt', async () => {
  mock.rpc.mockReturnValue(reply({ ok: true, board_visible: true, updated_at: old, unchanged: true }))
  await expect(setBoardVisible('draft', true, { client_id: 'swishdm', updated_at: old })).resolves.toBeUndefined()
})
it.each([{ id: 'other' }, { client_id: 'swishdm' }, { board_visible: false }, { updated_at: old, unchanged: true }])(
  'rejects a mismatched client board receipt %j', async patch => {
    mock.rpc.mockReturnValue(reply({ ok: true, board_visible: true, updated_at: saved, ...patch }))
    await expect(setBoardVisible('draft', true, { client_id: 'risedtc', updated_at: old })).rejects.toThrow(/confirm/)
    expect(mock.rpc).toHaveBeenCalledTimes(1)
  },
)
