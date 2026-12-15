import type { Decision } from '../components/DecisionNote'
import { draftExplanationFreshness, normalizeDraftExplanation } from './draftExplanation'
import { when, words } from './decisionEvidence'
import { eventTime, isFollowUp, type InboxMessage, type Thread } from './inbox'

/** These fields are pointers to inbox messages. Never display raw writer context, prompt text or IDs. */
type Pointers = {
  replies_to_inbound?: unknown; input_message_ids?: unknown; seen_inbound_at?: unknown
  followup?: { anchor_message_id?: unknown; anchor_sent_at?: unknown; due_at?: unknown }
}
const time = (m: InboxMessage) => Date.parse(eventTime(m))
function excerpt(m: InboxMessage) {
  const clean = (m.message_text ?? '').replace(/\s+/g,' ').trim()
  return [when(eventTime(m)), clean && '“' + clean.slice(0, 220) + (clean.length > 220 ? '…' : '') + '”'].filter(Boolean).join('\n')
}

export function replyDecision(thread: Thread, draft: InboxMessage, edited: string): Decision | undefined {
  if (draft.prospect_id !== thread.prospect_id || draft.client_id !== thread.client_id || draft.draft_evidence_unavailable) return
  const ev = draft.draft_evidence as Pointers | null | undefined
  const brief = normalizeDraftExplanation(ev)
  const created = Date.parse(draft.created_at)
  const rows = thread.messages.filter(m => m.id !== draft.id && m.prospect_id === draft.prospect_id &&
    m.client_id === draft.client_id && m.send_blocked_reason !== 'discarded_in_inbox' && !m.is_reaction && m.message_type !== 'connection_note' &&
    (m.direction === 'inbound' || !!m.sent_at) && Number.isFinite(time(m))).sort((a,b) => time(b) - time(a))
  const incoming = rows.filter(m => m.direction === 'inbound' && time(m) <= created)
  const direct = words(ev?.replies_to_inbound)
  const seen = words(ev?.seen_inbound_at)
  const ids = Array.isArray(ev?.input_message_ids) ? ev.input_message_ids.filter(x => typeof x === 'string') : []
  const sameTime = seen ? incoming.filter(m => time(m) === Date.parse(seen)) : []
  const exact = direct ? incoming.find(m => m.id === direct)
    : seen ? (sameTime.length === 1 ? sameTime[0] : undefined)
    : incoming.find(m => ids.includes(m.id))
  const linked = Boolean(direct || seen || ids.length)
  const later = rows.filter(m => time(m) > created)
  const laterReply = later.find(m => m.direction === 'inbound')
  const laterSend = later.find(m => m.direction === 'outbound')
  const last = incoming[0]
  const follow = ev?.followup
  const anchor = words(follow?.anchor_message_id)
  const priorMatches = rows.filter(m => m.direction === 'outbound' && time(m) <= created &&
    (anchor ? m.id === anchor : !!follow?.anchor_sent_at && time(m) === Date.parse(String(follow.anchor_sent_at))))
  const prior = priorMatches.length === 1 ? priorMatches[0] : undefined
  const expectedSend = !!anchor || !!words(follow?.anchor_sent_at)
  const isReturn = isFollowUp(draft) || expectedSend || !!when(follow?.due_at)
  const changed = draftExplanationFreshness(brief.generatedText, draft.message_text, edited) === 'edited'
  const superseded = !!(last && ((exact && time(last) > time(exact)) || (prior && time(last) > time(prior))))
  const missing = (linked && !exact) || (expectedSend && !prior)
  const stale = thread.draft?.id === draft.id && thread.draftStale
  if (!(brief.theyMean || brief.move || brief.limits || brief.unresolved.length || brief.facts.length || brief.sources.length || linked || isReturn || later.length || stale || last)) return
  const caution = later.length > 0 || superseded || changed || missing || !!stale
  const due = when(follow?.due_at)
  const unresolved = brief.unresolved[0]
  return {
    caution,
    rows: [
      ['Drafted', when(draft.created_at)],
      [direct ? 'Linked reply' : 'Matched input', exact ? excerpt(exact) : null],
      ['Earlier conversation', !exact && last ? excerpt(last) : null],
      ['Follow-up timing', [prior && 'Previous send · ' + when(prior.sent_at), due && 'Due · ' + due].filter(Boolean).join('\n')],
      ['Since drafting', [laterReply && 'They replied · ' + when(eventTime(laterReply)),
        laterSend && 'We sent another message · ' + when(eventTime(laterSend))].filter(Boolean).join('\n')],
      ['Evidence gap', missing ? 'A referenced message could not be matched in this conversation.'
        : superseded ? 'There is a reply after the message linked to this draft.'
        : !exact && !prior ? (last ? 'The earlier message is context. The writer did not identify a specific input.' : 'No linked message is available here.')
        : isReturn ? 'A follow-up date alone cannot establish that they asked to hear from us.' : null],
    ],
    change: later.length || superseded || stale ? 'Check the latest exchange first. If it already resolves the request, this draft may be redundant.'
      : changed ? 'Check the edited text against the original request. The saved rationale belongs to the first version.'
      : missing ? 'Verify the original exchange before relying on this assessment.'
      : unresolved ? 'Check this open point before using the reply. ' + unresolved
      : isReturn ? 'A new reply, booking or request to wait would change whether this follow-up is still appropriate.'
      : brief.limits ? 'If the missing detail is confirmed, check whether the stated limit still applies.'
      : 'A correction or a newer request from this person would supersede this reading.',
  }
}
