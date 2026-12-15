import type { Decision } from '../../../components/DecisionNote'
import type { SeatAnalysisInput } from './SeatInsights'
import { recentPct } from '../acceptShift'

/** These are descriptions of the existing display rules. They never set delivery limits or ranks. */
export function insightDecision(id: string, input: SeatAnalysisInput): Decision {
  const a = input.activity
  const explain = (rule: string, gap: string, change: string, sample?: string): Decision => ({
    rows: [['Why it appeared', rule], ['Sample', sample], ['Limit', gap]], change,
  })
  const fraction = (n?: number | null, total?: number | null) => n != null && total ? n + ' of ' + total : null
  const recent = a && recentPct(a) != null
  const sample = a ? [
    recent ? fraction(a.recent_accepted, a.recent_invited) + ' accepted within a day, from invitations sent 1–4 days ago.'
      : a.invited ? fraction(a.accepted, a.invited) + ' accepted in the mature sample.' : null,
    id === 'accept-dip' && a.usual_invited ? 'Previous baseline · ' + fraction(a.usual_accepted, a.usual_invited) : null,
    a.poster_checked && a.poster_checked >= 10 && a.poster_yes != null ? fraction(a.poster_yes, a.poster_checked) + ' checked profiles posted in the prior 30 days.' : null,
  ].filter(Boolean).join('\n') : undefined
  const acceptance: Record<string, string> = {
    'poster-gap': 'Acceptance below 14% and fewer than 35% active posters.',
    'copy-lever': 'Acceptance below 14% despite at least 55% active posters.',
    'accept-dip': 'Recent acceptance is below this account’s usual rate by at least two standard errors.',
    'accept-strong': 'Acceptance reached at least 20%.',
    'poster-lift': 'Fewer than 35% of the checked profiles posted recently.',
  }
  if (acceptance[id]) return explain(acceptance[id], 'The posting and acceptance samples can differ. These figures cannot isolate the effect of the message, audience or timing.',
    'Check whether the gap remains when the same group has had a full week to respond.', sample)
  if (id.startsWith('dm-reply') || id.startsWith('studio-reply')) {
    const studio = id.startsWith('studio')
    return explain(studio ? 'At least ten accepted. The reply rate was ' + (id.endsWith('good') ? 'at least 28%.' : 'below 20%.')
      : 'At least ten messaged. The 72-hour reply rate was ' + (id.endsWith('good') ? 'at least 22%.' : 'below 12%.'),
    'Replies include people declining or asking for clarification.',
    'Compare qualified replies and attended meetings before drawing a conclusion about sales.',
    studio ? fraction(input.replied, input.accepted) + ' accepted connections replied.' : input.messaged72h + ' people messaged.')
  }
  if (id.startsWith('supply-') || ['studio-empty','studio-low'].includes(id)) {
    const rule = id === 'supply-feeding' ? 'No ready leads, with a collection run active or recently feeding the queue.'
      : id === 'supply-strong' ? 'At least three days of supply. The refill ratio is either unavailable or at least 1.2.'
      : id === 'studio-low' ? 'The ready queue is smaller than the daily invitation allowance.'
      : id === 'supply-low' ? 'Only one to five leads are ready.' : 'The ready queue is empty.'
    return explain(rule, 'A collected lead can still be waiting for qualification or release.',
      'A new release changes available supply. A completed run with no qualified leads points back to the collection results.')
  }
  switch (id) {
    case 'weekly-cap': return explain('At most ' + Math.max(5, Math.round((input.weekCap ?? 0) * 0.1)) + ' weekly invitations remain.',
      'A daily allowance can still be visible when the weekly allowance is exhausted.', 'The next weekly reset updates the remaining allowance.')
    case 'daily-done': return explain('Invitations reached the daily allowance.', 'This only measures volume.', 'The daily reset changes pacing. Replies and attended meetings measure the outcome.')
    case 'paused': case 'throttle': return explain(id === 'paused' ? 'The lane is disabled.' : 'The lane reported a hold, restriction or incident.',
      'Ready leads cannot tell us whether the sender is available.', 'Recheck the live sender state after the hold clears.')
    case 'studio-idle': case 'dm-headroom': return explain(id === 'studio-idle' ? 'The lane is enabled, has ready leads and shows no invitations today.'
      : 'At least ten invites and at most three DMs today, with room for at least 30 DMs in the daily allowance.',
    'Unused capacity can be normal before the send window or when no message is due.', 'Check the next eligible send time and delivery log before assuming the lane has stalled.')
    case 'ramp': return explain('A ramp is recorded for this account.', 'The planned pace can differ from actual sends.', 'Compare the next day’s delivery with the planned pace.')
    default: return explain('None of the current checks raised a flag.', 'A missing metric can leave a check unevaluated.', 'New delivery, supply or response data could change this assessment.')
  }
}
