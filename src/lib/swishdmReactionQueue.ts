import { supabase } from './supabase'
import { WAIT_MS } from './checkWait'
import { isPendingSend, type InboxMessage } from './inbox'

// Read only the queue decision and the reaction flag. Full scan evidence can be large.
// An unavailable read leaves the inbound visible for review.
// After an accept the first DM waits for the ChatGPT and Gemini check on the brand and for sending hours
// (09:00 to 19:00 UK), so it can go out many hours after it was due. It answers any reaction until then.
// A day after it was due it may be stuck, so the reaction shows as owed again (checkWait's limit).
export async function withReactionQueues(rows: InboxMessage[], now = Date.now()): Promise<InboxMessage[]> {
  const candidates = rows.filter(m => m.client_id === 'swishdm' && m.prospect_stage === 'swishdm_connected')
  const prospects = new Set(candidates.filter(m => m.message_type === 'dm' && isPendingSend(m)).map(m => m.prospect_id))
  const reacted = new Set(candidates.filter(m => m.direction === 'inbound').map(m => m.prospect_id))
  const ids = candidates.filter(m => prospects.has(m.prospect_id) && reacted.has(m.prospect_id) && (m.direction === 'inbound' || isPendingSend(m))).map(m => m.id)
  if (!ids.length) return rows

  const updates = new Map<string, Pick<InboxMessage, 'is_reaction' | 'reactionQueueAt' | 'reactionQueueCheck'>>()
  for (let i = 0; i < ids.length; i += 60) {
    const { data, error } = await supabase.from('outreach_messages')
      .select('id,is_reaction,sequence_step,lane:draft_evidence->>lane,queue_state:draft_evidence->dm_queue->>state,queue_reason:draft_evidence->dm_queue->>reason,due_at:draft_evidence->dm_queue->>due_at,stopped:draft_evidence->stopped,deferred:draft_evidence->send_deferred,sent_at,approved_at,send_blocked_reason,send_blocked_at')
      .in('id', ids.slice(i, i + 60))
    if (error) throw error
    for (const row of data ?? []) {
      const queued = row.sequence_step === 1 && row.lane === 'swishdm_first_list' && row.approved_at && !row.sent_at
        && !row.send_blocked_at && !row.send_blocked_reason && !row.stopped && row.queue_state === 'queued'
        && (row.queue_reason === 'accepted' || row.queue_reason === 'reaction_fast_path')
      const checking = (row.deferred as { reason?: string } | null)?.reason === 'awaiting_post_accept_check'
      const fast = queued && !row.deferred && row.queue_reason === 'reaction_fast_path'
      const until = Date.parse(row.due_at) + WAIT_MS
      const waits = queued && !fast && (checking || !row.deferred) && now < until
      updates.set(row.id, { is_reaction: row.is_reaction === true, reactionQueueCheck: Boolean(waits && checking),
        reactionQueueAt: fast ? row.due_at : waits ? new Date(until).toISOString() : null })
    }
  }
  return rows.map(m => updates.has(m.id) ? { ...m, ...updates.get(m.id) } : m)
}
