// RISE review-ad drafts (DM5 and "the other 2"): the "[ad image]" bubble shows the stored ad itself, read through
// rise_reviewad_review_image and checked against its SHA-256. Display only: the text of the draft is not changed.
import { useEffect, useState } from 'react'
import { fetchDraftAds, isAdLine, isReviewAdDraft, markAdShown, type DraftAd } from '../../lib/riseReviewAd'

type Row = { id: string; ai_model?: string | null; draft_evidence?: unknown }

function imageOrder(m: Row): string[] | null {
  const imgs = (m.draft_evidence as { reviewad?: { images?: unknown } } | null | undefined)?.reviewad?.images
  return Array.isArray(imgs) && imgs.every(x => typeof x === 'string') ? imgs as string[] : null
}

export function useDraftAds(m: Row | null | undefined, parts: readonly string[]): DraftAd[] | 'loading' | 'failed' | null {
  const wanted = !!m && isReviewAdDraft(m) && parts.some(isAdLine)
  const id = m?.id ?? null
  const order = m ? imageOrder(m)?.join(',') ?? '' : ''
  const [state, setState] = useState<{ id: string | null; ads: DraftAd[] | 'loading' | 'failed' }>({ id: null, ads: 'loading' })
  useEffect(() => {
    if (!wanted || !id) return
    let live = true
    setState({ id, ads: 'loading' })
    fetchDraftAds(id, order ? order.split(',') : null)
      .then(ads => { if (live) setState({ id, ads }) })
      .catch(() => { if (live) setState({ id, ads: 'failed' }) })
    return () => { live = false }
  }, [wanted, id, order])
  if (!wanted) return null
  return state.id === id ? state.ads : 'loading'
}

/** For bubble `i` of `parts`: the ad image when that bubble is an "[ad image]" line, else null (render the text).
 *  `messageId`: the draft row; an image that loads is recorded as shown for that draft (the card's Approve needs it). */
export function adFor(parts: readonly string[], i: number, ads: DraftAd[] | 'loading' | 'failed' | null, messageId?: string) {
  if (ads === null || !isAdLine(parts[i])) return null
  const k = parts.slice(0, i).filter(isAdLine).length
  return <ReviewAdImage ad={ads === 'loading' || ads === 'failed' ? ads : ads[k] ?? 'failed'} n={k + 1} messageId={messageId} />
}

export function ReviewAdImage({ ad, n, messageId }: { ad: DraftAd | 'loading' | 'failed'; n: number; messageId?: string }) {
  if (ad === 'loading') return <span className="dm-ad dm-ad-wait" data-ad-image="loading" role="status">Loading the ad…</span>
  if (ad === 'failed') return <span className="dm-ad dm-ad-wait" data-ad-image="failed" role="alert">The ad image could not be loaded.</span>
  return <img className="dm-ad" data-ad-image="ok" data-ad-sha={ad.sha256} src={ad.url} alt={`Ad ${n} in this message`}
    onLoad={messageId ? () => markAdShown(messageId, ad.sha256) : undefined} />
}
