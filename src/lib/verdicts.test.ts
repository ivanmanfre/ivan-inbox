import { describe, it, expect, vi, beforeEach } from 'vitest'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('./supabase', () => ({ supabase: { rpc } }))

import { DROP_REASONS, captureOrigin, reasonLabel, setVerdict } from './verdicts'

beforeEach(() => rpc.mockReset())

describe('verdicts', () => {
  it('Drop reasons end with Skip, and Skip is a reason slug the database accepts', () => {
    expect(DROP_REASONS.map(r => r[0])).toEqual(['invented_fact', 'not_my_voice', 'generic', 'wrong_topic', 'too_long', 'already_said', 'other', 'skip'])
    expect(reasonLabel('skip')).toBe('Skip')
  })

  const reviewed = { id: 'd1', client_id: null, updated_at: '2026-10-12T08:44:00.123456+00:00' }
  const approval = {
    draft_id: 'd1', client_id: 'ivan', verdict: 'edited', edit_chars: 12, draft_action: 'approved',
    draft_updated_at: '2026-10-12T08:44:00.123457+00:00',
  }
  it('pins approval to the version shown, preserves time to verdict, and returns the new revision', async () => {
    rpc.mockResolvedValue({ data: approval, error: null })
    const saved = await setVerdict('d1', 'keep', { reviewed, msToVerdict: 4200, invocation: 'i' })
    expect(rpc).toHaveBeenCalledWith('cb39_approve_checked', {
      p_draft: 'd1', p_expected_client_id: null, p_expected_updated_at: reviewed.updated_at,
      p_invocation: 'i', p_ms_to_verdict: 4200,
    })
    expect(saved.verdict).toBe('edited')
    expect(saved.draft_updated_at).toBe(approval.draft_updated_at)
  })

  it('keeps a client verdict separate from owner approval and does not change the client draft', async () => {
    const client = { ...reviewed, client_id: 'risedtc' }
    const result = { ...approval, client_id: 'risedtc', verdict: 'keep', draft_action: 'none', draft_updated_at: client.updated_at }
    rpc.mockResolvedValue({ data: result, error: null })
    await expect(setVerdict('d1', 'keep', { reviewed: client })).resolves.toEqual(result)
    expect(rpc).toHaveBeenCalledWith('cb39_approve_checked', {
      p_draft: 'd1', p_expected_client_id: 'risedtc', p_expected_updated_at: client.updated_at,
      p_invocation: null, p_ms_to_verdict: null,
    })
    rpc.mockResolvedValueOnce({ data: { ...result, draft_action: 'approved' }, error: null })
    await expect(setVerdict('d1', 'keep', { reviewed: client })).rejects.toThrow(/confirm approval/)
  })

  it('keeps drop reasons and measurement on the existing drop endpoint', async () => {
    rpc.mockResolvedValue({ data: { draft_id: 'd1', verdict: 'drop' }, error: null })
    await setVerdict('d1', 'drop', { reasons: ['other'], note: 'Duplicate', invocation: 'i', msToVerdict: 4200 })
    expect(rpc).toHaveBeenCalledWith('cb39_verdict_set', {
      p_draft: 'd1', p_verdict: 'drop', p_reasons: ['other'], p_note: 'Duplicate', p_invocation: 'i', p_ms_to_verdict: 4200,
    })
  })

  it.each([undefined, { ...reviewed, id: 'd2' }, { ...reviewed, updated_at: '' }])(
    'does not approve a missing or mismatched review %j', async row => {
      await expect(setVerdict('d1', 'keep', { reviewed: row })).rejects.toThrow(/Refresh/)
      expect(rpc).not.toHaveBeenCalled()
    },
  )

  it('requires review after a concurrent edit and never falls back to unchecked approval', async () => {
    rpc.mockResolvedValue({ data: { ok: false, error: 'version_conflict' }, error: null })
    await expect(setVerdict('d1', 'keep', { reviewed })).rejects.toThrow(/changed/)
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(['cb39_approve_checked'])
  })

  it.each([
    { draft_id: 'other' }, { client_id: 'risedtc' }, { verdict: 'drop' }, { draft_action: 'none' },
    { draft_updated_at: undefined }, { draft_updated_at: reviewed.updated_at }, { draft_updated_at: 'invalid' },
  ])('refuses an incomplete or inconsistent approval receipt %j', async patch => {
    rpc.mockResolvedValue({ data: { ...approval, ...patch }, error: null })
    await expect(setVerdict('d1', 'keep', { reviewed })).rejects.toThrow(/confirm approval/)
    expect(rpc).toHaveBeenCalledTimes(1)
  })

  it('captureOrigin calls the rpc and throws on an error', async () => {
    rpc.mockResolvedValueOnce({ data: {}, error: null })
    await expect(captureOrigin('d1')).resolves.toBeUndefined()
    expect(rpc).toHaveBeenCalledWith('cb39_capture_origin', { p_draft: 'd1' })
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'permission denied' } })
    await expect(captureOrigin('d1')).rejects.toThrow('permission denied')
  })
})
