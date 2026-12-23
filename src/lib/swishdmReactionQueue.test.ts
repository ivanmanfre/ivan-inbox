import { expect, it, vi } from 'vitest'
import { msg } from '../d/dms/fixtures'
import { statusOf } from '../d/dms/status'
import { groupThreads, needsAnswer, pendingSendLabel } from './inbox'
import { withReactionQueues } from './swishdmReactionQueue'

const { read } = vi.hoisted(() => ({ read: vi.fn() }))
vi.mock('./supabase', () => ({ supabase: { from: () => ({ select: () => ({ in: read }) }) } }))

const base = { prospect_id: 'k', client_id: 'swishdm', prospect_stage: 'swishdm_connected' }
const dm = msg({ ...base, id: 'dm', approved_at: '2026-11-22T11:27:27Z' })
const reaction = msg({ ...base, id: 'rx', direction: 'inbound', message_text: '👍', sent_at: '2026-11-25T03:03:38Z' })
const now = Date.parse('2026-11-25T09:48:00Z')
const proof = { id: 'dm', approved_at: dm.approved_at, sequence_step: 1, lane: 'swishdm_first_list',
  queue_state: 'queued', queue_reason: 'reaction_fast_path', due_at: '2026-11-25T03:16:00Z' }

it('shows the first DM queued for an invite reaction and resurfaces a later inbound', async () => {
  read.mockResolvedValue({ data: [proof, { id: 'rx', is_reaction: true }] })
  const rows = await withReactionQueues([dm, reaction], now)
  const thread = groupThreads(rows)[0]
  expect(needsAnswer(thread, now)).toBe(false)
  expect(statusOf(thread, now).word).toBe('first DM queued')
  for (const extra of [
    { is_reaction: true, message_text: '👍', sent_at: '2026-11-25T03:25:00Z' },
    { is_reaction: false, message_text: 'Can you email it?', sent_at: '2026-11-25T03:02:00Z' },
  ]) expect(needsAnswer(groupThreads([...rows, { ...reaction, ...extra, id: 'extra' }])[0], now)).toBe(true)
})

const check = { reason: 'awaiting_post_accept_check', until: '2100-01-01T00:00:00.000Z' }
const day = Date.parse(proof.due_at) + 24 * 3_600_000
const later = { ...reaction, id: 'rx2', sent_at: '2026-11-25T08:00:00Z' }

it.each([[{ queue_reason: 'accepted', deferred: check }, 'Sends after the ChatGPT and Gemini check'],
  [{ deferred: check }, 'Sends after the ChatGPT and Gemini check'], [{ queue_reason: 'accepted' }, 'Queued, not sent yet'],
])('the queued first DM answers reactions while it waits (%j)', async (change, label) => {
  read.mockResolvedValue({ data: [{ ...proof, ...change }, { id: 'rx', is_reaction: true }, { id: 'rx2', is_reaction: true }] })
  const rows = await withReactionQueues([dm, reaction, later], now)
  const thread = groupThreads(rows)[0]
  expect(needsAnswer(thread, now)).toBe(false)
  expect(statusOf(thread, now).word).toBe('first DM queued')
  expect(pendingSendLabel(rows[0])).toBe(label)
  // A written message is owed, and so is the reaction once the DM is a day late.
  expect(needsAnswer(groupThreads([...rows, { ...later, id: 'w', is_reaction: false, message_text: 'Can you email it?' }])[0], now)).toBe(true)
  for (const [at, owed] of [[day - 1, false], [day, true]] as const) {
    expect(needsAnswer(groupThreads(await withReactionQueues([dm, reaction, later], at))[0], at)).toBe(owed)
  }
})

it.each([{ deferred: { reason: 'profile_read_failed' } }, { stopped: true }, { send_blocked_reason: 'held' },
  { queue_reason: 'accepted', deferred: { reason: 'profile_read_failed' } }, { queue_reason: 'accepted', deferred: check, send_blocked_reason: 'post_accept_check_hold: search_read_unavailable' },
  { queue_reason: 'something_new' }, { queue_reason: 'something_new', deferred: check }, { approved_at: null }])('keeps the reaction visible when the sender cannot own it (%j)', async change => {
  read.mockResolvedValue({ data: [{ ...proof, ...change }, { id: 'rx', is_reaction: true }] })
  expect(needsAnswer(groupThreads(await withReactionQueues([dm, reaction], now))[0], now)).toBe(true)
})
