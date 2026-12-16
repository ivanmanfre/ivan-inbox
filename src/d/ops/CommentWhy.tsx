import { DecisionHistory } from '../../components/DecisionHistory'
import { DecisionBody } from '../../components/DecisionNote'
import { when, words } from '../../lib/decisionEvidence'
import type { OpsDraft } from '../../lib/ops'

export function CommentWhy({ d }: { d: OpsDraft }) {
  const fit = words(d.context?.buyer_relevance)
  const angle = words(d.context?.why_this_post)
  const excerpt = words(d.context?.post_excerpt)
  return <details className="op4-relevance" data-buyer-context>
    <summary>Why this person</summary>
    <DecisionBody decision={{
      rows: [
        ['Buyer fit', fit ?? 'No buyer fit assessment was saved.'],
        ['Why this post', angle ?? 'No reason for choosing this post was recorded.'],
        ['Posted', when(d.context?.posted_at)],
        ['Suggested', when(d.created_at)],
        ['Limit', excerpt ? 'The post gives us a topic to discuss. It does not confirm buying intent.' : 'There is no excerpt here to check the suggestion against.'],
      ],
      change: !fit ? 'Check whether their current role is relevant before using this suggestion.'
        : 'Read the full post and recent comments. If the author already covered the point, reconsider what the comment adds.',
    }} />
    <DecisionHistory surface="review" client={d.client_id} id={d.id} />
  </details>
}
