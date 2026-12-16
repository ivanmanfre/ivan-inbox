import { DecisionHistory } from '../../components/DecisionHistory'
import { DecisionNote } from '../../components/DecisionNote'
import { brainDraftSource, isBrainPost, type DraftSource } from '../../lib/brainDraft'
import './brain-draft.css'

export function BrainDraftBadge({ draft }: { draft: DraftSource & { id?: string; client_id?: string | null } }) {
  if (!isBrainPost(draft)) return null
  const source = brainDraftSource(draft)
  return <section className="cn-brain-draft" aria-label="Content brain source" data-brain-draft={true}>
    <div><b>{source.isOutlier ? 'Repurposed outlier' : 'Brain'}</b>{source.isOutlier && <span>{source.sourceAuthor ? `From ${source.sourceAuthor}` : 'Author not recorded'}</span>}{source.sourceUrl ? <a href={source.sourceUrl} target="_blank" rel="noreferrer" data-verb="open-brain-source" onClick={e => e.stopPropagation()}>{source.isOutlier ? 'Original post ↗' : 'Source post ↗'}</a> : <span>{source.sourceRef?.startsWith('pattern:') ? 'Pattern source' : 'Source link not recorded'}</span>}</div>
    <p><strong>Why this post:</strong> {source.why ?? 'Reason not recorded.'}</p>
    {source.pattern && <p>{source.pattern}</p>}
    <DecisionNote title="How strong is the evidence?" decision={{
      rows: [
        ['Source', source.sourceUrl ? 'An original post is linked above.' : 'The original post is not linked here.'],
        ['Limit', source.isOutlier ? 'The result belongs to another post. This account may reach a different audience.'
          : source.pattern ? 'The sample describes earlier posts. It cannot tell us which feature caused the result.'
          : 'No comparable sample is shown for this recommendation.'],
      ],
      change: source.isOutlier ? 'Check whether the account has its own example for the claim before reusing the angle.'
        : source.why ? 'Check the final draft against the selection reason if the hook or example has changed.'
        : 'A saved selection reason would clarify which part of the source informed this draft.',
    }}>{draft.id && <DecisionHistory surface="post" client={draft.client_id ?? "ivan"} id={draft.id} />}</DecisionNote>
  </section>
}
