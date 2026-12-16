import { DecisionHistory } from './DecisionHistory'
import type { InboundDecision } from '../lib/inbound'
import { when, words } from '../lib/decisionEvidence'
import { DecisionNote } from './DecisionNote'

export function InboundWhy({ item }: { item: InboundDecision }) {
  const request = item.lane === 'requests'
  const passed = item.outcome === 'passed'
  const verdict = !request && words(item.detail)
  return <DecisionNote title="Why this outcome" decision={{
    rows: [
      ['Decision recorded', when(item.decided_at)],
      ['How it was counted', item.surfaced ? 'A person restored this chat. That counts as let in even if the original filter stopped it.'
        : request ? passed ? 'The invitation record is outside the skipped stage. This alone does not confirm a connection.' : 'The invitation was marked skipped. This does not mean the invitation was declined on LinkedIn.'
        : passed ? 'The filter marked the sender as a buyer.' : 'The filter did not classify the sender as a buyer.'],
      ['Original verdict', verdict || null],
      ['Evidence gap', item.judged_blind ? 'The decision was made without an enriched profile. The role and company need checking.'
        : !words(item.reason) ? 'No explanation was saved. The result alone cannot tell us why it was chosen.'
        : !words(item.quote) ? 'There is no original message here to compare with the recorded reason.'
        : 'The initial assessment can miss a need the person discloses later.'],
    ],
    change: item.surfaced ? 'Use the restored conversation to reassess the original verdict. The override alone does not prove a sale.'
      : request ? 'A current role, employer or invitation note that contradicts the assessment warrants another look.'
      : passed ? 'A later clarification that they are selling to us would change the buyer assessment.'
      : 'A concrete request for pricing or help in the conversation would be a reason to revisit the filter.',
    caution: item.judged_blind || !words(item.reason),
  }}><DecisionHistory surface={request ? "prospect" : "triage"} client={item.client_id} id={item.id} /></DecisionNote>
}
