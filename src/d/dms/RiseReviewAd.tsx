// RISE review-ad DMs to review (Mattan's seat). Each held DM5 opens in a sheet with its bubbles in order and the exact
// ad image between them; a "the other 2" reply shows both ads. Approve sends exactly that; Discard drops it and closes
// this follow-up ladder for the person (no DM6 or DM7 after a discarded DM5).
import { useCallback, useEffect, useState } from 'react'
import { AD_LINES, REVIEWAD_CHANGED, approveReviewAd, discardReviewAd, fetchReviewAdQueue, fetchVerifiedAds, type ReviewAdItem, type VerifiedAd } from '../../lib/riseReviewAd'
import { Btn, Key } from '../ui/Key'
import { Sheet } from '../ui/Sheet'
import { Failed } from '../ui/states'
import { Quiet, Row } from './Row'
import { Section, type Folds } from './Section'

export function RiseReviewAd({ folds, v4 }: { folds: Folds; v4?: boolean }) {
  const [rows, setRows] = useState<ReviewAdItem[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)
  const load = useCallback(() => {
    setFailed(false)
    fetchReviewAdQueue().then(setRows).catch(() => setFailed(true))
  }, [])
  useEffect(() => { load() }, [load])
  // An approve or discard from the conversation draft card takes the row out here too.
  useEffect(() => { window.addEventListener(REVIEWAD_CHANGED, load); return () => window.removeEventListener(REVIEWAD_CHANGED, load) }, [load])
  if (!failed && (rows === null || rows.length === 0)) return null
  const open = (rows ?? []).find(r => r.id === openId) ?? null
  return <>
    <Section id="rise-reviewad" label="Review-ad DMs to review" n={failed ? '?' : (rows ?? []).length} folds={folds}
      before={failed ? <Failed compact what="the review-ad drafts" onRetry={load} /> : null}
      rows={(rows ?? []).map(r => <Row key={r.id} v4={v4} id={`rva:${r.id}`} name={r.name} company={r.company ?? undefined} conversation={false}
        tags={[{ kind: 'lane', text: r.kind === 'dm5' ? 'DM5 with ad' : 'The other 2 ads' }]}
        line={r.kind === 'dm5' ? r.bubbles[0] : `They said yes. ${r.product ?? ''}`.trim()} onOpen={() => setOpenId(r.id)} />)} />
    {open && <RiseReviewAdSheet item={open} onClose={() => setOpenId(null)} onDone={() => { setOpenId(null); load() }} />}
  </>
}

export function RiseReviewAdSheet({ item, onClose, onDone }: { item: ReviewAdItem; onClose: () => void; onDone: () => void }) {
  const [ads, setAds] = useState<VerifiedAd[] | null>(null)
  const [adError, setAdError] = useState<string | null>(null)
  const [shown, setShown] = useState<Set<number>>(new Set())   // which verified images actually rendered on screen
  const [busy, setBusy] = useState<null | 'approve' | 'discard'>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true, got: VerifiedAd[] = []
    setAds(null); setAdError(null); setShown(new Set())
    fetchVerifiedAds(item).then(v => { got = v; if (live) setAds(v); else v.forEach(a => URL.revokeObjectURL(a.url)) })
      .catch(e => { if (live) setAdError(e instanceof Error ? e.message : 'The images could not be read.') })
    return () => { live = false; got.forEach(a => URL.revokeObjectURL(a.url)) }
  }, [item])
  const canApprove = !busy && ads !== null && !adError && shown.size === item.images.length
  const run = async (k: 'approve' | 'discard') => {
    if (busy) return
    setBusy(k); setError(null)
    try { await (k === 'approve' ? approveReviewAd(item, ads ?? []) : discardReviewAd(item)); onDone() }
    catch (e) { setError(e instanceof Error ? e.message : 'Not saved. Try again.') }
    finally { setBusy(null) }
  }
  let nth = 0
  return (
    <Sheet open onClose={onClose} title={item.name} sub={[item.company, item.product].filter(Boolean).join(' · ')} label="Review-ad DM review"
      foot={<div className="dm-ban-row">
        <Key primary verb="approve-rise-reviewad" disabled={!canApprove} onClick={() => { void run('approve') }}>{busy === 'approve' ? 'Approving…' : item.kind === 'dm5' ? 'Approve this DM5' : 'Approve the 2 ads'}</Key>
        <Btn danger verb="discard-rise-reviewad" disabled={Boolean(busy)} onClick={() => { void run('discard') }}>{busy === 'discard' ? 'Discarding…' : 'Discard'}</Btn>
      </div>}>
      {item.headline && <p className="dm-meta">{item.headline}</p>}
      <ol className="dm-bubbles" aria-label="Messages in send order">
        {item.bubbles.map((b, i) => {
          if (!AD_LINES.includes(b)) return <li key={i} data-bubble="text" style={{ whiteSpace: 'pre-wrap' }}>{b}</li>
          const k = nth++, ad = ads?.[k]
          return <li key={i} data-bubble="image">
            {ad && !adError ? <img src={ad.url} alt={`Ad ${k + 1} that will be sent`} style={{ width: '100%', height: 'auto' }}
                onLoad={() => setShown(s => new Set(s).add(k))} onError={() => setAdError('An image could not be displayed. It cannot be approved.')} />
              : adError ? <p role="alert">{adError}</p> : <p>Checking the image…</p>}
          </li>
        })}
      </ol>
      <Quiet>{item.kind === 'dm5' ? 'Goes out from Mattan\'s seat in the existing chat, text, then the ad, then the question. Approving sends exactly this.'
        : 'Goes out from Mattan\'s seat as a reply to their yes: the two other ads. Approving sends exactly these.'}</Quiet>
      {error && <p role="alert">{error}</p>}
    </Sheet>
  )
}
