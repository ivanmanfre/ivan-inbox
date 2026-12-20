import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Segmented } from '../../ds/Segmented'
import { LiveDot } from '../../ds/Working'
import { wordCount } from '../../lib/xArticleMd'
import { decideXArticle, decideXQuick, decideXQuote, fetchXQuickPhotos, photoRing, quickFate, photoThumb, saveXArticle, saveXQuick, saveXQuote, xFlagItems, type XArticle, type XPhoto, type XQuick, type XQuote, type XRingPhoto } from '../../lib/xReview'
import { useFrameCounts } from '../counts/useFrameCounts'
import type { Layout, PlaceProps } from '../places'
import { dHash } from '../route'
import { AnswerRow } from '../ui/AnswerRow'
import { useDConfirm } from '../ui/confirm'
import { Key } from '../ui/Key'
import { Failed, Skeleton } from '../ui/states'
import { warsawDayWord, warsawHm } from '../ui/time'
import { useToast } from '../ui/toast'
import { XLogo } from './glyphs'
import { XFlag } from './XFlag'
import { XArticlePreview, XPostPreview } from './XPreview'
import { useAutosave, type SaveStatus } from './useAutosave'
import { choosePhoto, flushPhoto, usePhotoSlot } from './photoSaves'
import { markQuickSeen, patchX, useXReview } from './useXReview'
import './x.css'

// X REVIEW: `#exp/d/content/x?id=<article or quote id>` (Content's X tab; `#exp/d/x` and `#exp/d/ops/x` redirect here, route.ts). Ivan, 2026-10-11: "allow me to click on the
// inputs and then on the same screen you open the X simulation so it should look like X so I can
// review in there". Phone: Preview / Edit on one screen (a tap on a paragraph in the preview opens
// the editor at that line). Desktop: editor and preview side by side. Publish and Post ask first.
// Hooks rule: every hook runs above any branch that returns.

const STATUS_WORD: Record<string, string> = { review: 'In review', draft: 'In review', approved: 'Publishing', publishing: 'Publishing', posting: 'Posting', published: 'Live', posted: 'Live', failed: 'Failed' }

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))

function SaveLine({ status, error, savedAt, retry, readOnly }: { status: SaveStatus; error: string | null; savedAt: number | null; retry: () => void; readOnly: boolean }) {
  if (readOnly) return <div className="xr-save" data-save="locked">Locked: no longer in review.</div>
  if (status === 'error') {
    return (
      <div className="xr-save xr-save-err" data-save="error" role="alert">
        Not saved: {error}. Your text is kept on this phone.
        <button type="button" className="xr-link" data-verb="retry-save" onClick={retry}>Retry</button>
      </div>
    )
  }
  const text = status === 'saving' ? 'Saving…' : status === 'dirty' ? 'Editing…' : savedAt ? `Saved ${warsawHm(savedAt)}` : 'Saved'
  return <div className="xr-save" data-save={status} aria-live="polite">{text}</div>
}

function useAutosize(value: string) {
  const ref = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight + 2}px`
  }, [value])
  return ref
}

function StatusBanner({ kind, status, url, error }: { kind: 'article' | 'quote' | 'quick'; status: string; url: string | null; error: string | null }) {
  if (status === 'approved' || status === 'publishing' || status === 'posting') {
    return <div className="xr-ban xr-ban-moving" data-x-state="moving"><LiveDot label="Going out" />{kind === 'article' ? 'Publishing on X. Usually under a minute.' : 'Posting on X. Usually under a minute.'}</div>
  }
  if (status === 'published' || status === 'posted') {
    return <div className="xr-ban xr-ban-live" data-x-state="live"><XLogo size={14} /><b>Live on X</b>{url && <a href={url} target="_blank" rel="noreferrer">{url.replace(/^https?:\/\//, '')} ↗</a>}</div>
  }
  if (status === 'failed') {
    return <div className="xr-ban xr-ban-failed" data-x-state="failed" role="alert"><b>Did not go out.</b> {error ?? 'No error was recorded.'}</div>
  }
  return null
}

function host(u: string) { try { return new URL(u).hostname.replace(/^www\./, '') } catch { return u } }

function Checks({ a, words }: { a: XArticle; words: number }) {
  const risks = a.qa?.remaining_risks ?? []
  const lint = a.qa?.lint ?? []
  const unconfirmed = (a.qa?.claims_checked ?? []).filter(c => c.ok === false && c.claim)
  const sources = a.sources ?? []
  return (
    <details className="xr-checks" data-x-checks>
      <summary>
        <span>Checks</span>
        <small>{words.toLocaleString('en-US')} words · {lint.length ? `${lint.length} lint` : 'lint clean'} · {risks.length} to check</small>
      </summary>
      {risks.length > 0 && <><h4>To check</h4><ul>{risks.map((r, i) => <li key={i}>{r}</li>)}</ul></>}
      <h4>Lint</h4>
      {lint.length ? <ul className="xr-lint">{lint.map((r, i) => <li key={i}>{r}</li>)}</ul> : <p className="xr-quiet">Nothing flagged.</p>}
      {unconfirmed.length > 0 && <><h4>Claims the source did not confirm</h4><ul>{unconfirmed.map((c, i) => <li key={i}>{c.claim}{c.url && <> · <a href={c.url} target="_blank" rel="noreferrer">{host(c.url)}</a></>}</li>)}</ul></>}
      {sources.length > 0 && <><h4>Sources</h4><ul className="xr-sources">{sources.map((s, i) => <li key={i}><a href={s.url} target="_blank" rel="noreferrer">{host(s.url)} ↗</a>{s.supports && <span>{s.supports}</span>}</li>)}</ul></>}
    </details>
  )
}

function Head({ layout, label, title, navigate, actions, back = true }: { layout: Layout; label?: string; title: string; navigate: (h: string) => void; actions?: ReactNode; back?: boolean }) {
  return (
    <div className={`xr-head xr-head-${layout}`}>
      {back && <button type="button" className="d-ib xr-back" aria-label="Back to X" onClick={() => { if (!document.querySelector('.d-confirm')) navigate(dHash('content', 'x')) }}>‹</button>}
      <div className="xr-head-t">{label && <small><XLogo size={11} /> {label}</small>}<b>{title}</b></div>
      {actions && <div className="xr-head-k">{actions}</div>}
    </div>
  )
}

function useDecide(kind: 'article' | 'quote' | 'quick', id: string, title: string, navigate: (h: string) => void, flush: () => Promise<boolean>, getText?: () => string, getMedia?: () => string | null) {
  const confirm = useDConfirm()
  const toast = useToast()
  const c = useFrameCounts()
  const { refresh: refreshCounts } = c
  const [busy, setBusy] = useState<null | 'go' | 'discard'>(null)
  const [err, setErr] = useState<string | null>(null)
  const go = useCallback(async () => {
    // the photo the preview shows when he taps Post; the server refuses if the stored one differs by then
    const media = getMedia ? getMedia() : null
    const ok = await confirm(kind === 'article'
      ? { title: 'Publish this article on X?', message: 'It goes live on @theivanpill within about a minute, with the title, cover, images and text as the preview shows them.', confirmText: 'Publish to X', verb: 'x-publish-confirm' }
      : kind === 'quick'
        ? { title: 'Post this on X?', message: `It goes live on @theivanpill within about a minute, exactly as the preview shows it: ${media ? 'the text and the photo' : 'text only, no photo'}.`, confirmText: 'Post on X', verb: 'x-post-confirm' }
        : { title: 'Post this on X?', message: 'It goes live on @theivanpill within about a minute: your line, the GIF, and the article quoted underneath.', confirmText: 'Post on X', verb: 'x-post-confirm' })
    if (!ok) return
    // what the preview showed when he confirmed; the editor locks while busy, the server checks it
    const confirmed = getText ? getText() : ''
    setBusy('go'); setErr(null)
    try {
      // the photo on screen at the confirm tap must be the one the dialog named (Sol r2: checking only after
      // the flush lets a refresh that lands during a slow text save put the other photo back first)
      if (getMedia && getMedia() !== media) throw new Error('The photo changed while you confirmed, so nothing went out. Check it and tap Post again')
      if (!await flush()) throw new Error('Your last change is not saved, so nothing went out. Retry it first')
      // the photo shown after every pending save settled must still be the one he confirmed (Sol r1: a save
      // whose answer failed puts the old photo back on screen while the server may hold the new one)
      if (getMedia && getMedia() !== media) throw new Error('The photo changed while you confirmed, so nothing went out. Check it and tap Post again')
      if (kind === 'article') {
        await decideXArticle(id, 'publish')
        patchX(l => ({ ...l, articles: l.articles.map(a => a.id === id ? { ...a, status: 'approved' } : a) }))
      } else if (kind === 'quick') {
        await decideXQuick(id, 'post', confirmed, media)
        patchX(l => ({ ...l, quicks: l.quicks.map(k => k.id === id ? { ...k, status: 'approved' } : k) }))
      } else {
        await decideXQuote(id, 'post')
        patchX(l => ({ ...l, quotes: l.quotes.map(q => q.id === id ? { ...q, status: 'approved' } : q) }))
      }
      refreshCounts('ops')
    } catch (e) { setErr(msg(e)) } finally { setBusy(null) }
  }, [confirm, kind, id, flush, refreshCounts, getText, getMedia])
  const discard = useCallback(async () => {
    const ok = await confirm({ title: kind === 'article' ? 'Discard this article?' : kind === 'quick' ? 'Discard this post?' : 'Discard this quote post?', message: 'It is cancelled and never goes to X.', confirmText: 'Discard', verb: 'x-discard-confirm', danger: true })
    if (!ok) return
    setBusy('discard'); setErr(null)
    try {
      if (kind === 'article') await decideXArticle(id, 'discard')
      else if (kind === 'quick') await decideXQuick(id, 'discard')
      else await decideXQuote(id, 'discard')
      patchX(l => ({ articles: l.articles.filter(a => a.id !== id), quotes: l.quotes.filter(q => q.id !== id), quicks: l.quicks.filter(k => k.id !== id) }))
      refreshCounts('ops')
      toast.show({ id: `x-${id}`, message: `Discarded · ${title}` })
      navigate(dHash('content', 'x'))
    } catch (e) { setErr(msg(e)) } finally { setBusy(null) }
  }, [confirm, kind, id, title, navigate, refreshCounts, toast])
  return { busy, err, go, discard }
}

function Actions({ kind, d, canAct }: { kind: 'article' | 'quote' | 'quick'; d: ReturnType<typeof useDecide>; canAct: boolean }) {
  if (!canAct) return null
  return (
    <div className="xr-keys">
      <Key verb="x-discard" onClick={() => void d.discard()} disabled={d.busy !== null}>{d.busy === 'discard' ? 'Discarding…' : 'Discard'}</Key>
      <Key primary verb={kind === 'article' ? 'x-publish' : 'x-post'} onClick={() => void d.go()} disabled={d.busy !== null}>
        {d.busy === 'go' ? 'Sending…' : kind === 'article' ? 'Publish to X' : 'Post on X'}
      </Key>
    </div>
  )
}

const sameArticle = (x: { title: string; body: string }, y: { title: string; body: string }) => x.title === y.title && x.body === y.body

function ArticleReview({ a, layout, navigate }: { a: XArticle; layout: Layout; navigate: (h: string) => void }) {
  const editable = a.status === 'review'
  const server = useMemo(() => ({ title: a.title ?? '', body: a.body_md ?? '' }), []) // eslint-disable-line react-hooks/exhaustive-deps
  const save = useCallback((v: { title: string; body: string }) => saveXArticle(a.id, v.title, v.body), [a.id])
  const auto = useAutosave({ backupKey: `x-review-draft:${a.id}`, server, equal: sameArticle, save, enabled: editable })
  const { title, body } = auto.value
  const [mode, setMode] = useState<'preview' | 'edit'>('preview')
  const bodyRef = useAutosize(body)
  const titleRef = useAutosize(title)
  const editCol = useRef<HTMLDivElement>(null)
  const d = useDecide('article', a.id, title || 'Untitled article', navigate, auto.flush)
  const words = wordCount(body)

  // A tap on a block in the preview: open the editor with the caret at that line.
  const onLine = useCallback((line: number | null) => {
    if (!editable) return
    if (layout === 'phone') setMode('edit')
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (line === null) { titleRef.current?.focus(); return }
      const el = bodyRef.current
      if (!el) return
      const lines = el.value.split('\n')
      const off = lines.slice(0, line).reduce((n, l) => n + l.length + 1, 0)
      el.focus({ preventScroll: true })
      el.setSelectionRange(off, off + (lines[line]?.length ?? 0))
      const ratio = el.value.length ? off / el.value.length : 0
      const y = el.getBoundingClientRect().top + ratio * el.scrollHeight - 140
      const col = editCol.current
      if (layout === 'desktop' && col) col.scrollBy({ top: y - col.getBoundingClientRect().top })
      else window.scrollBy({ top: y })
    }))
  }, [editable, layout, bodyRef, titleRef])

  const editor = (
    <div className="xr-editor" data-x-editor>
      <label className="xr-field">
        <span>Title</span>
        <textarea ref={titleRef} rows={1} className="xr-input xr-title" value={title} readOnly={!editable} data-x-title
          onKeyDown={e => { if (e.key === 'Enter') e.preventDefault() }}
          onChange={e => auto.setValue({ title: e.target.value.replace(/\n/g, ' '), body })} onBlur={() => void auto.flush()} />
      </label>
      <label className="xr-field">
        <span>Article text <small>{words.toLocaleString('en-US')} words</small></span>
        <textarea ref={bodyRef} className="xr-input xr-body" value={body} readOnly={!editable} data-x-body spellCheck
          onChange={e => auto.setValue({ title, body: e.target.value })} onBlur={() => void auto.flush()} />
      </label>
      <p className="xr-hint">## heading · ### small heading · **bold** · [text](https://link) · - bullet · 1. numbered · &gt; quote · {'{{IMAGE:1}}'} on its own line</p>
    </div>
  )
  const preview = <XArticlePreview title={title} body={body} cover={a.cover_url} images={a.images} handle={a.account || 'theivanpill'} onLine={editable ? onLine : undefined} />
  const top = (
    <>
      <StatusBanner kind="article" status={a.status} url={a.x_url} error={a.error} />
      {auto.restored && editable && <div className="xr-ban">Restored edits from this device that had not reached the server. They save now.</div>}
      {d.err && <div className="xr-ban xr-ban-failed" role="alert">{d.err}</div>}
    </>
  )
  const saveLine = <SaveLine status={auto.status} error={auto.error} savedAt={auto.savedAt} retry={() => void auto.flush()} readOnly={!editable} />

  if (layout === 'desktop') {
    return (
      <div className="xr xr-desktop" data-x-review="article">
        <AnswerRow title="X review" sub="What you see on the right is what X receives." />
        <Head layout={layout} label={`Article · ${STATUS_WORD[a.status] ?? a.status}`} title={title || 'Untitled article'} navigate={navigate} actions={<>{saveLine}<Actions kind="article" d={d} canAct={editable} /></>} />
        <div className="xr-top">{top}</div>
        <div className="xr-cols">
          <div className="xr-col xr-col-edit" ref={editCol}>{editor}<Checks a={a} words={words} /></div>
          <div className="xr-col xr-col-prev"><div className="xr-stage">{preview}</div></div>
        </div>
      </div>
    )
  }
  return (
    <div className="xr xr-phone" data-x-review="article">
      <Head layout={layout} label={`Article · ${STATUS_WORD[a.status] ?? a.status}`} title={title || 'Untitled article'} navigate={navigate} />
      {top}
      <div className="xr-bar">
        <Segmented options={[{ id: 'preview', label: 'Preview on X' }, { id: 'edit', label: 'Edit' }]} value={mode} onChange={m => setMode(m as 'preview' | 'edit')} label="Preview or edit" markerId="xr-mode" block className="xr-seg" />
        {saveLine}
      </div>
      {mode === 'edit' ? editor : <div className="xr-stage">{preview}{editable && <p className="xr-tip">Tap any paragraph to edit it.</p>}</div>}
      <Checks a={a} words={words} />
      <Actions kind="article" d={d} canAct={editable} />
    </div>
  )
}

const sameHook = (x: string, y: string) => x === y

function QuoteReview({ q, layout, navigate }: { q: XQuote; layout: Layout; navigate: (h: string) => void }) {
  const editable = q.status === 'draft'
  const server = useMemo(() => q.hook ?? '', []) // eslint-disable-line react-hooks/exhaustive-deps
  const save = useCallback((v: string) => saveXQuote(q.id, v), [q.id])
  const auto = useAutosave({ backupKey: `x-review-quote:${q.id}`, server, equal: sameHook, save, enabled: editable })
  const hook = auto.value
  const ref = useAutosize(hook)
  const d = useDecide('quote', q.id, hook || 'Quote post', navigate, auto.flush)
  const options = (q.hook_options ?? []).filter(o => typeof o === 'string' && o.trim())
  const editor = (
    <div className="xr-editor" data-x-editor>
      <label className="xr-field">
        <span>Line <small>{hook.length} characters</small></span>
        <textarea ref={ref} rows={2} className="xr-input xr-line" value={hook} readOnly={!editable} data-x-hook
          onChange={e => auto.setValue(e.target.value)} onBlur={() => void auto.flush()} />
      </label>
      {options.length > 0 && (
        <div className="xr-chips" role="group" aria-label="Other lines">
          {options.map((o, i) => (
            <button key={i} type="button" className={`xr-chip${o === hook ? ' xr-chip-on' : ''}`} data-verb="x-hook-option" disabled={!editable}
              onClick={() => auto.setValue(o)}>{o}</button>
          ))}
        </div>
      )}
      <div className="xr-links">
        {q.dry_run_shot_url && <a href={q.dry_run_shot_url} target="_blank" rel="noreferrer">Real composer screenshot ↗</a>}
        {q.quoted_url && <a href={q.quoted_url} target="_blank" rel="noreferrer">Quoted post ↗</a>}
      </div>
    </div>
  )
  const preview = <XPostPreview text={hook} media={q.media_url} handle={q.account || 'theivanpill'} quoteTitle={q.article_title} quoteCover={q.article_cover} />
  const saveLine = <SaveLine status={auto.status} error={auto.error} savedAt={auto.savedAt} retry={() => void auto.flush()} readOnly={!editable} />
  const top = (
    <>
      <StatusBanner kind="quote" status={q.status} url={q.posted_url} error={q.error} />
      {auto.restored && editable && <div className="xr-ban">Restored edits from this device that had not reached the server. They save now.</div>}
      {d.err && <div className="xr-ban xr-ban-failed" role="alert">{d.err}</div>}
    </>
  )
  if (layout === 'desktop') {
    return (
      <div className="xr xr-desktop" data-x-review="quote">
        <AnswerRow title="X review" sub="What you see on the right is what X posts." />
        <Head layout={layout} label={`Quote post · ${STATUS_WORD[q.status] ?? q.status}`} title={q.article_title ? `Quoting: ${q.article_title}` : 'Quote post'} navigate={navigate} actions={<>{saveLine}<Actions kind="quote" d={d} canAct={editable} /></>} />
        <div className="xr-top">{top}</div>
        <div className="xr-cols">
          <div className="xr-col xr-col-edit">{editor}</div>
          <div className="xr-col xr-col-prev"><div className="xr-stage">{preview}</div></div>
        </div>
      </div>
    )
  }
  return (
    <div className="xr xr-phone" data-x-review="quote">
      <Head layout={layout} label={`Quote post · ${STATUS_WORD[q.status] ?? q.status}`} title={q.article_title ? `Quoting: ${q.article_title}` : 'Quote post'} navigate={navigate} />
      {top}
      <div className="xr-stage">{preview}</div>
      <div className="xr-bar xr-bar-plain">{saveLine}</div>
      {editor}
      <Actions kind="quote" d={d} canAct={editable} />
    </div>
  )
}

const KIND_WORD: Record<string, string> = { win: 'Win', doubt: 'Doubt', funny: 'Funny', build: 'Building', take: 'Take' }
const X_LIMIT = 280

// THE PHOTO (Ivan 2026-11-05: every quick post carries one of his own photos, picked to fit; 2026-11-06:
// "why does it show 5 pictures and when i remove one its removing others"). A post carries ONE photo. The
// preview shows only that one; the lane's ranked fits sit under the post as a row of options, with "No photo"
// and "All photos" (his whole gallery) at the end. Removing the photo keeps the options, so one tap brings
// one back. Every pick is saved on the server at once (one queue per post, latest wins), and Post is bound
// to the photo the preview shows.
type PhotoPick = { shown: XRingPhoto | null; options: XRingPhoto[]; pending: boolean; err: string | null; flush: () => Promise<boolean> }

function usePhotoPick(k: XQuick): PhotoPick {
  const { ring } = useMemo(() => photoRing(k), [k.media_url, k.media_photo_id, k.media_place, k.media_ring]) // eslint-disable-line react-hooks/exhaustive-deps
  const slotView = usePhotoSlot(k.id)
  const want = slotView.want
  const saved: XRingPhoto | null = k.media_url ? { id: k.media_photo_id ?? '', url: k.media_url, place: k.media_place ?? null } : null
  const shown = want ? want.photo : saved
  // a gallery pick still saving is not on the ring yet: it leads, so the row always marks what the preview shows
  const options = shown && !ring.some(p => p.url === shown.url) ? [shown, ...ring] : ring
  const id = k.id
  const flush = useCallback(() => flushPhoto(id), [id])
  return { shown, options, pending: want !== null || slotView.saving, err: slotView.err, flush }
}

function photoNote(k: XQuick, pick: PhotoPick): string {
  if (pick.shown) return pick.pending || k.media_source === 'ivan' ? 'Your pick.' : k.media_reason ? `Picked: ${k.media_reason}` : 'Picked for this post.'
  if (pick.pending || k.media_source === 'ivan') return 'No photo: this one posts as text only.'
  if (k.media_source === 'auto') return `No photo fits: ${(k.media_reason ?? '').replace(/^none:\s*/, '') || 'nothing in your gallery matched.'}`
  return 'No photo picked yet.'
}

function PhotoPanel({ k, locked, pick }: { k: XQuick; locked: boolean; pick: PhotoPick }) {
  const [open, setOpen] = useState(false)
  const [photos, setPhotos] = useState<XPhoto[] | null>(null)
  const [loadErr, setLoadErr] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const media = pick.shown ? pick.shown.url : null
  const load = useCallback(async () => {
    setLoadErr(null)
    try { setPhotos(await fetchXQuickPhotos()) } catch (e) { setLoadErr(msg(e)) }
  }, [])
  const choose = useCallback(async (p: XRingPhoto | null, fromGallery: boolean) => {
    setBusy(p ? p.id : 'none')
    // the same per-post queue for every photo change: one write at a time, the latest choice wins
    try { if (await choosePhoto(k.id, p) && fromGallery) setOpen(false) } finally { setBusy(b => (b === (p ? p.id : 'none') ? null : b)) }
  }, [k.id])
  const toggle = () => { const next = !open; setOpen(next); if (next && !photos) void load() }
  // never blocked while a save runs: the queue saves the latest pick, so a second tap just wins
  const disabled = locked
  const count = pick.options.length
  return (
    <section className="xr-sec" data-x-photo-panel>
      <div className="xr-sec-h">
        <span>Photo</span>
        <small>{media ? `1 photo${pick.shown?.place ? ` · ${pick.shown.place}` : ''}` : 'Text only'}</small>
      </div>
      <p className="xr-sec-note">{photoNote(k, pick).replace(/([^.!?])$/, '$1.')}{!locked && count > 1 ? ` ${count} options fit this post: tap one to use it.` : ''}</p>
      {locked ? (media && <img className="xr-pick-locked" src={photoThumb(media, 200)} alt="" onError={e => { const el = e.currentTarget; if (media && el.getAttribute('src') !== media) el.src = media }} />) : (
        <div className="xr-picks" role="radiogroup" aria-label="Photo for this post">
          {pick.options.map((p, i) => {
            const on = p.url === media
            return (
              <button key={p.url} type="button" role="radio" aria-checked={on} className={`xr-pick${on ? ' xr-pick-on' : ''}`}
                data-verb="x-photo-option" data-photo-id={p.id} disabled={disabled}
                aria-label={`${p.place ?? `Option ${i + 1}`}${on ? ', on the post' : ''}`} onClick={() => { if (!on) void choose(p, false) }}>
                <span className="xr-pick-img"><img src={photoThumb(p.url, 200)} alt="" loading="lazy" onError={e => { const el = e.currentTarget; if (el.getAttribute('src') !== p.url) el.src = p.url }} />{on && <span className="xr-pick-check" aria-hidden>✓</span>}</span>
                <span className="xr-pick-cap">{busy === p.id ? 'Saving…' : on ? 'On the post' : `Option ${i + 1}`}</span>
              </button>
            )
          })}
          <button type="button" role="radio" aria-checked={!media} className={`xr-pick xr-pick-text${!media ? ' xr-pick-on' : ''}`}
            data-verb="x-photo-remove" disabled={disabled} onClick={() => { if (media) void choose(null, false) }}>
            <span className="xr-pick-img"><span className="xr-pick-glyph" aria-hidden>Aa</span>{!media && <span className="xr-pick-check" aria-hidden>✓</span>}</span>
            <span className="xr-pick-cap">{busy === 'none' ? 'Saving…' : 'No photo'}</span>
          </button>
          <button type="button" className="xr-pick xr-pick-more" data-verb="x-photo-change" aria-expanded={open} disabled={disabled} onClick={toggle}>
            <span className="xr-pick-img"><span className="xr-pick-glyph" aria-hidden>{open ? '×' : '+'}</span></span>
            <span className="xr-pick-cap">{open ? 'Close' : 'All photos'}</span>
          </button>
        </div>
      )}
      {pick.err && <div className="xr-ban xr-ban-failed" role="alert">Photo not changed: {pick.err}</div>}
      {open && !locked && (
        <div className="xr-gallery" role="group" aria-label="Your photos">
          {loadErr ? <div className="xr-ban xr-ban-failed" role="alert">Could not read your gallery: {loadErr} <button type="button" className="xr-link" onClick={() => void load()}>Retry</button></div>
            : !photos ? <p className="xr-quiet">Reading your gallery…</p>
              : photos.map(p => (
                <button key={p.id} type="button" className={`xr-gal${p.url === media ? ' xr-gal-on' : ''}`} data-verb="x-photo-pick" data-photo-id={p.id}
                  disabled={disabled || p.url === media} aria-label={`${p.place ?? 'Photo'}: ${p.description ?? ''}${p.recent ? ' (used recently)' : ''}`}
                  onClick={() => void choose({ id: p.id, url: p.url, place: p.place }, true)}>
                  <img src={photoThumb(p.url)} alt="" loading="lazy" onError={e => { const el = e.currentTarget; if (el.getAttribute('src') !== p.url) el.src = p.url }} />
                  {p.recent && <span className="xr-gal-tag">used</span>}
                  {busy === p.id && <span className="xr-gal-tag xr-gal-busy">saving…</span>}
                </button>
              ))}
        </div>
      )}
    </section>
  )
}

function QuickReview({ k, layout, navigate }: { k: XQuick; layout: Layout; navigate: (h: string) => void }) {
  const editable = k.status === 'draft'
  const server = useMemo(() => k.text ?? '', []) // eslint-disable-line react-hooks/exhaustive-deps
  const save = useCallback((v: string) => saveXQuick(k.id, v), [k.id])
  const auto = useAutosave({ backupKey: `x-review-quick:${k.id}`, server, equal: sameHook, save, enabled: editable })
  const text = auto.value
  const ref = useAutosize(text)
  const textRef = useRef(text)
  textRef.current = text
  const getText = useCallback(() => textRef.current, [])
  const pick = usePhotoPick(k)
  const shownUrl = pick.shown ? pick.shown.url : null
  const mediaRef = useRef<string | null>(shownUrl)
  mediaRef.current = shownUrl
  const getMedia = useCallback(() => mediaRef.current, [])
  const { flush: flushText } = auto
  const { flush: flushPick } = pick
  // Post waits for the text save AND any photo change still saving
  const flush = useCallback(async () => (await flushText()) && (await flushPick()), [flushText, flushPick])
  const d = useDecide('quick', k.id, text.split('\n')[0] || 'Quick post', navigate, flush, getText, getMedia)
  const locked = !editable || d.busy !== null
  const options = [k.text ?? '', ...(k.options ?? [])].filter((o, i, a) => typeof o === 'string' && o.trim() && a.indexOf(o) === i)
  // the version in the editor is the post itself; the list shows only the others (swapping one in moves the old one here)
  const others = options.filter(o => o !== text)
  const kind = k.kind && KIND_WORD[k.kind] ? KIND_WORD[k.kind] : null
  // Opening this card counts as seeing the post (2026-11-07): an unseen draft moves to the next day instead of
  // expiring, a seen one expires. Stamped when the page is in front of him; a failed stamp is resent (useXReview).
  useEffect(() => {
    if (!editable || k.seen_at) return
    const stamp = () => { if (document.visibilityState === 'visible') markQuickSeen(k.id) }
    stamp()
    document.addEventListener('visibilitychange', stamp)
    return () => document.removeEventListener('visibilitychange', stamp)
  }, [editable, k.id, k.seen_at])
  const fate = editable ? quickFate(k, Date.now(), true) : null
  const carried = editable && (k.rolls ?? 0) > 0 ? ` · from ${warsawDayWord(k.created_at).toLowerCase()}` : ''
  const label = `${STATUS_WORD[k.status] ?? k.status}${carried}${fate ? ` · ${fate}` : ''}`
  const title = kind ? `Quick post · ${kind}` : 'Quick post'
  const over = text.length > X_LIMIT
  const editor = (
    <div className="xr-editor" data-x-editor>
      <label className="xr-field">
        <span>Post <small className={over ? 'xr-over' : undefined}>{text.length} / {X_LIMIT}</small></span>
        <textarea ref={ref} rows={4} className="xr-input xr-line" value={text} readOnly={locked} data-x-quick
          onChange={e => auto.setValue(e.target.value)} onBlur={() => void auto.flush()} />
      </label>
      <PhotoPanel k={k} locked={locked} pick={pick} />
      {others.length > 0 && (
        <section className="xr-sec">
          <div className="xr-sec-h"><span>Other versions</span><small>{locked ? `${others.length} more written` : 'Tap one to swap it in'}</small></div>
          <div className="xr-chips xr-chips-quick" role="group" aria-label="Other versions">
            {others.map(o => (
              <button key={o} type="button" className="xr-chip" data-verb="x-quick-option" disabled={locked} onClick={() => auto.setValue(o)}>{o}</button>
            ))}
          </div>
        </section>
      )}
      {(k.source_label || k.source_excerpt) && (
        <details className="xr-checks" data-x-source>
          <summary><span>Where it came from</span><small>{k.source_label ?? 'Source'}</small></summary>
          {k.source_excerpt && <p className="xr-quiet xr-src">{k.source_excerpt}</p>}
        </details>
      )}
    </div>
  )
  const preview = <XPostPreview text={text} media={null} photo={shownUrl} handle={k.account || 'theivanpill'} quoteTitle={null} quoteCover={null} />
  const saveLine = <SaveLine status={auto.status} error={auto.error} savedAt={auto.savedAt} retry={() => void auto.flush()} readOnly={!editable} />
  const top = (
    <>
      <StatusBanner kind="quick" status={k.status} url={k.posted_url} error={k.error} />
      {auto.restored && editable && <div className="xr-ban">Restored edits from this device that had not reached the server. They save now.</div>}
      {d.err && <div className="xr-ban xr-ban-failed" role="alert">{d.err}</div>}
    </>
  )
  if (layout === 'desktop') {
    return (
      <div className="xr xr-desktop xr-quick" data-x-review="quick">
        <Head layout={layout} label={label} title={title} navigate={navigate} actions={<>{saveLine}<Actions kind="quick" d={d} canAct={editable} /></>} />
        <div className="xr-top">{top}</div>
        <div className="xr-cols">
          <div className="xr-col xr-col-edit">{editor}</div>
          <div className="xr-col xr-col-prev"><div className="xr-stage"><div className="xr-stage-h">On X</div>{preview}</div></div>
        </div>
      </div>
    )
  }
  return (
    <div className="xr xr-phone xr-quick" data-x-review="quick">
      <Head layout={layout} label={label} title={title} navigate={navigate} />
      {top}
      <div className="xr-stage">{preview}</div>
      <div className="xr-bar xr-bar-plain">{saveLine}</div>
      {editor}
      <Actions kind="quick" d={d} canAct={editable} />
    </div>
  )
}

/** embedded: the page sits under Content's own "X" title, so the list head does not say X again. */
export default function XReviewPage({ layout, route, navigate, embedded = false }: PlaceProps & { embedded?: boolean }) {
  const x = useXReview()
  const id = route.query.get('id')
  const items = useMemo(() => xFlagItems(x.list), [x.list])
  const article = id ? x.list?.articles.find(a => a.id === id) ?? null : null
  const quote = id && !article ? x.list?.quotes.find(q => q.id === id) ?? null : null
  const quick = id && !article && !quote ? x.list?.quicks.find(k => k.id === id) ?? null : null
  const first = !id ? items.find(i => i.state === 'waiting') ?? null : null

  if (article) return <ArticleReview key={article.id} a={article} layout={layout} navigate={navigate} />
  if (quote) return <QuoteReview key={quote.id} q={quote} layout={layout} navigate={navigate} />
  if (quick) return <QuickReview key={quick.id} k={quick} layout={layout} navigate={navigate} />
  const head = <Head layout={layout} label={embedded ? undefined : 'X'} title={first ? 'Waiting on you' : 'X review'} navigate={navigate} back={false} />
  if (!x.list && x.error) return <div className={`xr xr-${layout}`}>{head}<Failed what="the X review list" detail={x.error} onRetry={() => void x.refresh()} /></div>
  if (!x.list) return <div className={`xr xr-${layout}`}>{head}<Skeleton lines={8} label="Reading the X review" /></div>
  return (
    <div className={`xr xr-${layout} xr-index`}>
      {head}
      {id && <div className="xr-ban">That item is not in the X review any more: it was discarded or it aged out.</div>}
      {items.length ? <XFlag detailed /> : <p className="xr-quiet xr-none">Nothing waiting on X.</p>}
    </div>
  )
}
