import { beforeEach, expect, it, vi } from 'vitest'
const db = vi.hoisted(() => ({ rpc: vi.fn(), read: vi.fn(), update: vi.fn() }))
vi.mock('./supabase', () => ({ supabase: {
  rpc: db.rpc,
  from: () => ({ select: () => ({ eq: () => ({ single: db.read }) }), update: db.update }),
} }))
import { approveDraft, reviewedEmailMirror, setDraftSendVia, type DraftEvidence } from './inbox'
beforeEach(() => {
  vi.clearAllMocks()
  db.read.mockResolvedValue({ data: { ai_model: 'inbox_on_demand_reply' }, error: null })
  db.rpc.mockResolvedValue({ error: null })
})
it('keeps the absent email mirror null while building a thread approval snapshot', () => {
  expect(reviewedEmailMirror({ email_mirror_text: null }, '')).toBeNull()
  expect(reviewedEmailMirror({ email_mirror_text: 'Stored email' }, 'Edited email')).toBe('Edited email')
})
it('sends on-demand approval through the atomic ownership RPC', async () => {
  await approveDraft('draft-id', 'Reviewed text', 'existing-chat')
  expect(db.rpc).toHaveBeenCalledWith('approve_inbox_on_demand_reply', {
    p_message_id: 'draft-id', p_text: 'Reviewed text', p_chat_id: 'existing-chat',
  })
  expect(db.update).not.toHaveBeenCalled()
})
it('surfaces an ownership refusal without falling back to an unguarded approval', async () => {
  db.rpc.mockResolvedValue({ error: new Error('Conversation ownership could not be confirmed.') })
  await expect(approveDraft('draft-id', 'Reply')).rejects.toThrow(/ownership/)
  expect(db.update).not.toHaveBeenCalled()
})
it('fails closed when draft identity cannot be read', async () => {
  db.read.mockResolvedValue({ data: null, error: new Error('Read failed') })
  await expect(approveDraft('draft-id', 'Reply')).rejects.toThrow('Read failed')
  expect(db.rpc).not.toHaveBeenCalled()
  expect(db.update).not.toHaveBeenCalled()
})
it('routes pipeline approval through the guarded RPC with its current evidence', async () => {
  const evidence = { generated_text: 'Original', inbound_id: 'inbound-1' }
  db.read.mockResolvedValue({ data: { ai_model: 'arch_reply_draft_v2', draft_evidence: evidence }, error: null })
  await approveDraft('pipeline-draft', 'Reviewed pipeline reply', 'chat')
  expect(db.rpc).toHaveBeenCalledWith('approve_inbox_pipeline_draft', {
    p_message_id: 'pipeline-draft', p_text: 'Reviewed pipeline reply', p_expected_evidence: evidence, p_chat_id: 'chat',
    p_expected_email_mirror_text: null, p_expected_recipient_email: null, p_expected_email_subject: null, p_expected_email_cc: null, p_expected_send_via: null,
  })
  expect(db.update).not.toHaveBeenCalled()
})
it('passes the email snapshot shown at confirmation in the RPC body', async () => {
  const evidence = { email_subject: 'Reviewed subject', email_cc: ['copy@example.com'] }
  db.read.mockResolvedValue({ data: { ai_model: 'arch_reply_draft_v2', draft_evidence: evidence }, error: null })
  await approveDraft('email-draft', 'Reviewed DM', null, {
    email_mirror_text: 'Reviewed email', recipient_email: 'to@example.com',
    draft_evidence: evidence, email_cc: ['copy@example.com'],
  })
  expect(db.rpc).toHaveBeenCalledWith('approve_inbox_pipeline_draft', expect.objectContaining({
    p_expected_email_mirror_text: 'Reviewed email', p_expected_recipient_email: 'to@example.com',
    p_expected_email_subject: 'Reviewed subject', p_expected_email_cc: ['copy@example.com'],
  }))
})
it('passes absent evidence and chat as SQL null', async () => {
  db.read.mockResolvedValue({ data: { ai_model: 'arch_reply_draft_v2', draft_evidence: null }, error: null })
  await approveDraft('draft', 'Reviewed reply')
  expect(db.rpc).toHaveBeenCalledWith('approve_inbox_pipeline_draft', {
    p_message_id: 'draft', p_text: 'Reviewed reply', p_expected_evidence: null, p_chat_id: null,
    p_expected_email_mirror_text: null, p_expected_recipient_email: null, p_expected_email_subject: null, p_expected_email_cc: null, p_expected_send_via: null,
  })
})
it('surfaces a concurrent metadata change without falling back to an unguarded approval', async () => {
  db.read.mockResolvedValue({ data: { ai_model: 'arch_reply_draft_v2', draft_evidence: { inbound_id: 'old' } }, error: null })
  db.rpc.mockResolvedValue({ error: new Error('The draft changed before approval. Refresh before sending.') })
  await expect(approveDraft('draft', 'Reviewed reply')).rejects.toThrow(/changed|refresh/i)
  expect(db.update).not.toHaveBeenCalled()
})
it('refuses approval when the saved channel differs from the displayed choice', async () => {
  db.read.mockResolvedValue({ data: { ai_model: 'arch_reply_draft_v2', draft_evidence: { send_via: 'both' } }, error: null })
  await expect(approveDraft('draft', 'Reviewed DM', null, {
    send_via: 'email', recipient_email: 'doug@example.com', email_mirror_text: 'Reviewed email',
  })).rejects.toThrow(/channel changed/)
  expect(db.rpc).not.toHaveBeenCalled()
})
// The RISE scan nudge replaces or holds its own call time while the card waits. An old screen must not send past that.
const MON = { label: 'Monday, Dec 28 at 1pm Toronto time' }, WED = { label: 'Wednesday, Dec 30 at 1pm Toronto time' }
const HELD = 'lint_calendar_slot_no_longer_available'
const nudge = (calendar_slots: object, send_blocked_reason: string | null = null) => ({ ai_model: 'rise_stall_bump_open_nudge_v2', draft_evidence: { calendar_slots } as DraftEvidence, send_blocked_reason })
const nudgeText = (slot: { label: string }) => `Hey Peter, how are you?\n---\nHappy to go through the scan with you\n---\nWould ${slot.label} work for a quick chat?`
it.each([
  ['the new time', nudge({ offered_slots: [WED], replaced_slots: [MON] }), nudge({ offered_slots: [MON] })],
  ['the hold', nudge({ offered_slots: [MON], hold_reason: 'taken' }, HELD), nudge({ offered_slots: [MON] })],
  ['the hold, with its evidence read a moment later', nudge({ offered_slots: [MON], hold_reason: 'taken' }, HELD), nudge({ offered_slots: [MON], hold_reason: 'taken' })],
  ['the live card yet, only the copy saved on the phone', nudge({ offered_slots: [MON] }), { ...nudge({}), draft_evidence: null }],
])('refuses a scan nudge from a screen that has not seen %s', async (_, stored, screen) => {
  db.read.mockResolvedValue({ data: stored, error: null })
  await expect(approveDraft('nudge', nudgeText(MON), 'chat', screen)).rejects.toThrow(/call time may have changed.*refresh/i)
  expect(db.rpc).not.toHaveBeenCalled()
})
it('refuses a replaced call time that an old screen saved back, even after a refresh', async () => {
  const card = nudge({ offered_slots: [WED], replaced_slots: [MON] })
  db.read.mockResolvedValue({ data: card, error: null })
  await expect(approveDraft('nudge', nudgeText(MON), 'chat', card)).rejects.toThrow(/no longer open/)
  expect(db.rpc).not.toHaveBeenCalled()
  await approveDraft('nudge', nudgeText(WED), 'chat', card)
  expect(db.rpc).toHaveBeenCalledWith('approve_inbox_pipeline_draft', expect.objectContaining({ p_text: nudgeText(WED), p_expected_evidence: card.draft_evidence }))
})
it('sends a held scan nudge once its notice was on the screen', async () => {
  const card = nudge({ offered_slots: [MON], replaced_slots: [MON], hold_reason: 'taken' }, HELD)
  db.read.mockResolvedValue({ data: card, error: null })
  await approveDraft('nudge', nudgeText(MON), 'chat', card)
  expect(db.rpc).toHaveBeenCalledTimes(1)
})
it('leaves scan nudges without a call time and every other draft as they were', async () => {
  for (const ai_model of ['rise_stall_bump_open_nudge_v1', 'rise_stall_bump_v3']) {
    db.read.mockResolvedValue({ data: { ai_model, draft_evidence: ai_model.endsWith('nudge_v1') ? {} : { calendar_slots: { replaced_slots: [MON] } }, send_blocked_reason: null }, error: null })
    await approveDraft('draft', nudgeText(MON), 'chat', { draft_evidence: null })
  }
  expect(db.rpc).toHaveBeenCalledTimes(2)
})
it('saves the email-only choice through the guarded delivery RPC without approving', async () => {
  const evidence = { send_via: 'both' }
  db.read.mockResolvedValue({ data: { recipient_email: 'doug@example.com', draft_evidence: evidence }, error: null })
  db.rpc.mockResolvedValue({ data: { send_via: 'email', recipient_email: 'doug@example.com', draft_evidence: { send_via: 'email' } }, error: null })
  expect(await setDraftSendVia('draft', 'email')).toMatchObject({ send_via: 'email' })
  expect(db.rpc).toHaveBeenCalledTimes(1)
  expect(db.rpc).toHaveBeenCalledWith('set_inbox_draft_send_via', {
    p_message_id: 'draft', p_send_via: 'email', p_expected_evidence: evidence, p_expected_recipient: 'doug@example.com',
  })
  expect(db.update).not.toHaveBeenCalled()
})
it('approves a research-heavy draft without putting its evidence in the request URL', async () => {
  const { createClient } = await import('@supabase/supabase-js')
  const evidence = { generated_text: 'Original', research: 'x'.repeat(90000) }
  db.read.mockResolvedValue({ data: { ai_model: 'arch_reply_draft_v2', draft_evidence: evidence }, error: null })
  const requests: { url: string; body: string }[] = []
  const client = createClient('https://test.supabase.co', 'test-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const url = String(input)
      requests.push({ url, body: String(init?.body ?? '') })
      if (url.length > 8192) throw new TypeError('Failed to fetch')
      return new Response('null', { headers: { 'Content-Type': 'application/json' } })
    } },
  })
  db.update.mockImplementation(client.from('outreach_messages').update.bind(client.from('outreach_messages')))
  db.rpc.mockImplementation(client.rpc.bind(client))
  await expect(approveDraft('draft', 'Reviewed PC games reply', 'chat')).resolves.toBeUndefined()
  expect(requests).toHaveLength(1)
  expect(requests[0].url.length).toBeLessThan(8192)
  expect(JSON.parse(requests[0].body)).toMatchObject({ p_message_id: 'draft', p_text: 'Reviewed PC games reply', p_expected_evidence: evidence })
})

it('binds SwishDM approval to the email recipient and copy shown at confirmation', async () => {
  db.read.mockResolvedValue({ data: { ai_model: 'swishdm_reply_page_v1', draft_evidence: { lane: 'swishdm_reply' } }, error: null })
  await approveDraft('swish-draft', 'Reviewed DM', null, { recipient_email: 'sue@biatchtequila.com', email_mirror_text: 'Reviewed email' })
  expect(db.rpc).toHaveBeenCalledWith('approve_swishdm_reply_draft', {
    p_message_id: 'swish-draft', p_text: 'Reviewed DM',
    p_expected_evidence: { lane: 'swishdm_reply', _reviewed_email: { recipient_email: 'sue@biatchtequila.com', email_mirror_text: 'Reviewed email' } },
  })
})

it.each(['arch_reply_draft_v2', 'swishdm_reply_page_v1', 'inbox_on_demand_reply'])('rejects a signature changed after review for %s', async ai_model => {
  const composition = { version: 1 as const, source_text: 'Subject: Hi\n\nHello', body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello' }] }] }, signature: null }
  const changed = { ...composition, signature: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Unreviewed signature' }] }] } }
  db.read.mockResolvedValue({ data: { ai_model, draft_evidence: { email_composition: changed } }, error: null })
  await expect(approveDraft('draft', composition.source_text, null, { draft_evidence: { email_composition: composition } })).rejects.toThrow(/formatting changed|refresh/i)
  expect(db.rpc).not.toHaveBeenCalled()
})
it('refuses a rich approval from a caller that never loaded its formatting', async () => {
  db.read.mockResolvedValue({ data: { ai_model: 'arch_reply_draft_v2', draft_evidence: { email_mirror_composition: { version: 1 } } }, error: null })
  await expect(approveDraft('draft', 'DM')).rejects.toThrow(/formatting changed|refresh/i)
  expect(db.rpc).not.toHaveBeenCalled()
})
it('routes Leah’s held ladder step and reply through Leah’s guarded approval only', async () => {
  db.read.mockResolvedValue({ data: { ai_model: 'leah_content_system_dm4_v1', draft_evidence: { client_id: 'leah', lane: 'leah' } }, error: null })
  await approveDraft('leah-ladder', 'Reviewed ladder text', 'leah-chat')
  expect(db.rpc).toHaveBeenCalledWith('leah_approve_reply', { p_message_id: 'leah-ladder', p_text: 'Reviewed ladder text', p_expected_scan: null })
  db.rpc.mockClear()
  db.read.mockResolvedValue({ data: { ai_model: 'inbox_on_demand_reply', draft_evidence: { client_id: 'leah' } }, error: null })
  await approveDraft('leah-reply', 'Reviewed reply', 'leah-chat')
  expect(db.rpc).toHaveBeenCalledWith('leah_approve_reply', { p_message_id: 'leah-reply', p_text: 'Reviewed reply', p_expected_scan: null })
  expect(db.rpc).not.toHaveBeenCalledWith('anna_approve_reply', expect.anything())
  expect(db.rpc).not.toHaveBeenCalledWith('approve_inbox_on_demand_reply', expect.anything())
})
it('never sends an Anna ladder model through Leah’s approval', async () => {
  db.read.mockResolvedValue({ data: { ai_model: 'anna_content_system_dm4_v1', draft_evidence: { client_id: 'leah', lane: 'leah' } }, error: null })
  await approveDraft('mixed', 'text', 'chat').catch(() => {})
  expect(db.rpc).not.toHaveBeenCalledWith('leah_approve_reply', expect.anything())
})
it('routes a held Anna ladder step through Anna’s guarded approval, never the pipeline RPC', async () => {
  db.read.mockResolvedValue({ data: { ai_model: 'anna_content_system_dm4_v1', draft_evidence: { client_id: 'anna', lane: 'anna' } }, error: null })
  await approveDraft('ladder-draft', 'Reviewed ladder text', 'anna-chat')
  expect(db.rpc).toHaveBeenCalledWith('anna_approve_reply', { p_message_id: 'ladder-draft', p_text: 'Reviewed ladder text', p_expected_scan: null })
  expect(db.rpc).not.toHaveBeenCalledWith('approve_inbox_pipeline_draft', expect.anything())
})
