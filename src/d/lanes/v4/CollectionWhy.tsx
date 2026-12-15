import { DecisionNote } from '../../../components/DecisionNote'
import { when, words } from '../../../lib/decisionEvidence'
import type { CollectedLeadItem } from './HarvestLogs'

/** Describes the list returned by lanes_harvest_logs_v1, separate from eligibility for a send. */
export function CollectionWhy({ leads, at }: { leads: CollectedLeadItem[]; at?: string }) {
  const anchors = new Map<string, number>()
  let missing = 0
  for (const lead of leads) {
    const source = words(lead.anchor)
    if (source) anchors.set(source, (anchors.get(source) ?? 0) + 1)
    else missing++
  }
  const engaged = leads.filter(l => l.source === 'engaged_post').length
  const sources = [...anchors].sort((a,b) => b[1] - a[1]).slice(0, 3)
    .map(([source, count]) => source + ' · ' + count + ' of ' + leads.length)
  return <DecisionNote title="Why these leads are here" decision={{
    rows: [
      ['List rule', 'Scored at least 7/10 in the past 72 hours, newest scores first. Archived, disqualified and blocked profiles are excluded.'],
      ['Snapshot', when(at)],
      ['Post engagement', engaged ? engaged + ' of ' + leads.length + ' records came from post engagement. Open a prospect to check the interaction and any linked post.' : null],
      ['Most frequent named sources', sources.join('\n')],
      ['Missing source', missing ? missing + ' of ' + leads.length + ' have no named source in this list. Individual records may still identify the post.' : null],
      ['Limit', 'These ' + leads.length + ' records are a recent sample. Appearing here does not mean an invitation is due or that this source converts.'],
    ],
    change: 'Rescoring or a change of status can move a person off this list. Compare replies and held meetings by source before judging the audience.',
  }} />
}
