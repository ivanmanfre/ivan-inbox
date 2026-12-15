import type { Decision } from '../components/DecisionNote'
import type { ProspectContext } from './context'

export function words(v: unknown) {
  return typeof v === 'string' && v.trim() ? v.trim() : null
}
const stamp = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Warsaw', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
})
export function when(value: unknown) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? stamp.format(Date.parse(value)) + ' Warsaw' : null
}

export type FitRecord = Pick<ProspectContext, 'icp_score' | 'icp_reasoning' | 'connection_sent_at' | 'last_reply_at'
  | 'engagement_type' | 'topic_query' | 'topic_reason' | 'topic_author_name' | 'post_url'
  | 'connected_at' | 'scored_at' | 'icp_score_at_send' | 'trigger_type' | 'last_engaged_at' | 'last_dm_sent_at'>

const signals: Record<string, string> = {
  engaged_post: 'Post engagement', profile_view: 'Profile view', commented_own_post: 'Comment on a post',
  reacted_two_posts: 'Reactions on two posts', search: 'Search', linkedin_search: 'LinkedIn search',
}

export function fitDecision(p: FitRecord, signal?: string | null, listedScore?: number | null): Decision {
  const score = p.icp_score
  const changed = listedScore != null && score != null && listedScore !== score
  const old = p.icp_score_at_send
  const reason = words(p.icp_reasoning)
  const reply = when(p.last_reply_at)
  const sent = when(p.last_dm_sent_at)
  const outboundLast = sent && (!reply || Date.parse(p.last_dm_sent_at!) > Date.parse(p.last_reply_at!))
  const timing = words(signal) ?? words(signals[p.trigger_type ?? ''])
  const engagement = when(p.last_engaged_at)
  const interaction = p.engagement_type === 'comment' ? 'Comment' : p.engagement_type === 'reaction' ? 'Reaction' : null
  const postUrl = words(p.post_url)
  const sourcePost = postUrl && /^https:\/\/(?:www\.)?linkedin\.com\/(?:posts|feed\/update)\/[^\s]+$/i.test(postUrl) ? postUrl : undefined
  const scoreLine = score == null ? 'No current score' : 'Current fit ' + score + '/10'
  return {
    rows: [
      ['Fit assessment', [scoreLine, when(p.scored_at)].filter(Boolean).join(' · ')],
      ['Recorded reason', reason ?? 'No explanation was saved with the score.'],
      ['Earlier score', changed ? 'The list showed ' + listedScore + '/10. This is a more recent lookup.' : null],
      ['At send time', old != null ? old + '/10' + (score != null && score !== old ? '. The reason above describes the current assessment.' : '') : null],
      ['Source signal', [timing, interaction].filter(Boolean).join(' · ')],
      ['Post author', words(p.topic_author_name)],
      ['Search that found the post', words(p.topic_query)],
      ['Why the post was chosen', words(p.topic_reason)],
      ['Latest recorded engagement', engagement],
      ['Conversation', [reply && 'Last reply · ' + reply, sent && 'Last outgoing DM · ' + sent,
        !reply && !sent && (when(p.connected_at) ? 'Connected · ' + when(p.connected_at) :
          when(p.connection_sent_at) ? 'Invitation sent · ' + when(p.connection_sent_at) : null)].filter(Boolean).join('\n')],
      ['Still uncertain', reply ? 'The reply date alone cannot tell us whether they want to buy.'
        : 'No reply date is recorded here. Fit and activity alone cannot establish interest or budget.'],
    ],
    change: outboundLast ? 'A response after our last message would change the timing. Check for one before acting on the earlier signal.'
      : reply ? 'Use the latest reply to check whether the need still exists or they asked us to wait.'
      : !reason ? 'Verify their current role and company before relying on this score.'
      : 'A direct request would establish timing. A change of employer or responsibility would put the fit assessment in question.',
    sourcePost,
    caution: changed || !reason,
  }
}
