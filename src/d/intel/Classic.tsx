import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { supabase } from '../../lib/supabase'
import type { PlaceProps } from '../places'
import { dHash } from '../route'
import { useReportFailed } from '../shell/health'
import { AnswerRow, N } from '../ui/AnswerRow'
import { Btn } from '../ui/Key'
import { Empty, Failed, Skeleton } from '../ui/states'
import { useToast } from '../ui/toast'
import { DROP_WINDOW_DAYS, FEED_WINDOW_DAYS, ago, clock, inDropped, inFeed, inSeen, isVideo, kindCounts, kindLabel, kindOf, length, metaChip, openLabel, pickKind, sortSources, tabOf, thumbUrl, watchUrl, type IntelItem, type IntelSource, type IntelTab } from './model'
import './intel.css'

// D · INTEL, THE OLD LISTS. The page as it was before the Desk (index.tsx picks it by route: view=classic or any tab key).
// Research without the mess: every new upload or post from the chosen
// sources (YouTube, GitHub, blogs, Reddit, Kyle's calls, plus sources found by the weekly search) is read in full and
// judged against what we run and what is open (~/.claude/intel-feed). The feed
// shows only recent keeps (and drops Ivan rescued) he has not gone through yet.
// Useful / Noise go back into the judge; Useful and Done move a card to Seen;
// Mute stops a source. Writer: ~/.claude/intel-feed/run.py. Tables:
// db/240_intel_feed.sql.

const ITEM_COLS = 'id,source_id,source_name,url,title,published_at,duration_sec,found_via,verdict,score,headline,what_new,applies_to,try_this,watch_from_sec,drop_reason,ivan_verdict,ivan_seen_at,created_at,kind,meta,quote'

/** Cards drawn at once. A deep read can land hundreds; the rest wait behind "Show more". */
const PAGE = 60

/** Ivan's marks on a card. One row write carries both, so they travel together through the race guards. */
type Mark = Pick<IntelItem, 'ivan_verdict' | 'ivan_seen_at'>
const markOf = (i: IntelItem): Mark => ({ ivan_verdict: i.ivan_verdict, ivan_seen_at: i.ivan_seen_at })

type Load<T> = { kind: 'loading' } | { kind: 'failed'; message: string } | { kind: 'ready'; data: T }

const daysAgo = (d: number) => new Date(Date.now() - d * 86400000).toISOString()

export function Classic({ layout, route, navigate }: PlaceProps) {
  const tab = tabOf(route.query)
  const toast = useToast()
  const [items, setItems] = useState<Load<IntelItem[]>>({ kind: 'loading' })
  const [sources, setSources] = useState<Load<IntelSource[]>>({ kind: 'loading' })
  const [tick, setTick] = useState(0)
  const [now, setNow] = useState(() => Date.now())
  const retry = useCallback(() => setTick(t => t + 1), [])
  // One source type at a time (All by default), and how many cards are drawn. Both reset with the tab.
  const [kind, setKind] = useState<string | null>(null)
  const [shown, setShown] = useState(PAGE)
  useEffect(() => { setKind(null); setShown(PAGE) }, [tab])

  // Reads: keeps and drops are separate queries so a busy week of drops can never push a keep out.
  // Rows Ivan touched since a read started keep their local value when that read lands, so a refresh can
  // never revert a tap (finding r2-5). `confirmed` holds the last value the server accepted per row.
  const touched = useRef(new Map<string, number>())
  const confirmed = useRef(new Map<string, unknown>())
  const inflight = useRef(new Map<string, number>())

  useEffect(() => {
    let live = true
    const t0 = Date.now()
    const fresh = (key: string) => (touched.current.get(key) ?? 0) >= t0 || (inflight.current.get(key) ?? 0) > 0
    Promise.all([
      supabase.from('intel_items').select(ITEM_COLS).or('verdict.eq.keep,ivan_verdict.eq.useful')
        // created_at is never older than published_at, so this covers both windows in recent() (model.ts).
        .gte('created_at', daysAgo(FEED_WINDOW_DAYS)).order('published_at', { ascending: false }).limit(1000),
      supabase.from('intel_items').select(ITEM_COLS).eq('verdict', 'drop')
        .gte('created_at', daysAgo(DROP_WINDOW_DAYS)).order('created_at', { ascending: false }).limit(300),
      supabase.from('intel_sources').select('id,name,url,topic,status,added_by,note,items_judged,items_kept,last_kept_at,kind'),
    ]).then(([k, d, s]) => {
      if (!live) return
      setNow(Date.now())
      const err = k.error ?? d.error
      if (err) setItems({ kind: 'failed', message: err.message })
      else {
        const byId = new Map<string, IntelItem>()
        for (const r of [...(k.data ?? []), ...(d.data ?? [])] as IntelItem[]) byId.set(r.id, r)
        setItems(prev => {
          const local = new Map(prev.kind === 'ready' ? prev.data.map(x => [x.id, x]) : [])
          return { kind: 'ready', data: [...byId.values()].map(r => {
            const key = 'item:' + r.id
            if (fresh(key)) { const l = local.get(r.id); return l ? { ...r, ...markOf(l) } : r }
            confirmed.current.set(key, markOf(r))  // a clean read is the server's value (finding r3-2)
            return r
          }) }
        })
      }
      if (s.error) setSources({ kind: 'failed', message: s.error.message })
      else setSources(prev => {
        const local = new Map(prev.kind === 'ready' ? prev.data.map(x => [x.id, x]) : [])
        return { kind: 'ready', data: ((s.data ?? []) as IntelSource[]).map(r => {
          const key = 'src:' + r.id
          if (fresh(key)) { const l = local.get(r.id); return l ? { ...r, status: l.status } : r }
          confirmed.current.set(key, r.status)
          return r
        }) }
      })
    })
    return () => { live = false }
  }, [tick])

  // The installed app stays open for days: re-read when it comes back to the front or back online.
  useEffect(() => {
    const again = () => { if (document.visibilityState === 'visible') retry() }
    document.addEventListener('visibilitychange', again)
    window.addEventListener('online', retry)
    return () => { document.removeEventListener('visibilitychange', again); window.removeEventListener('online', retry) }
  }, [retry])

  useReportFailed('intel', (items.kind === 'failed' ? 1 : 0) + (sources.kind === 'failed' ? 1 : 0))

  const all = useMemo(() => items.kind === 'ready' ? items.data : [], [items])
  const keeps = useMemo(() => all.filter(i => inFeed(i, now)).sort((a, b) => (b.published_at ?? '').localeCompare(a.published_at ?? '')), [all, now])
  const drops = useMemo(() => all.filter(i => inDropped(i, now)).sort((a, b) => b.created_at.localeCompare(a.created_at)), [all, now])
  const srcList = useMemo(() => sources.kind === 'ready' ? sortSources(sources.data) : [], [sources])
  const following = srcList.filter(s => s.status === 'core' || s.status === 'trial').length
  const seen = useMemo(() => all.filter(i => inSeen(i, now)).sort((a, b) => (b.ivan_seen_at ?? '').localeCompare(a.ivan_seen_at ?? '')), [all, now])

  // Writes are serialized per row: each tap waits for the previous write on that row, and only the
  // newest tap may roll back, so a slow early request can never overwrite or undo a later choice.
  const chains = useRef(new Map<string, Promise<unknown>>())
  const seqs = useRef(new Map<string, number>())
  const serial = useCallback((key: string, current: unknown, next: unknown, write: () => PromiseLike<{ error: { message: string } | null }>) => {
    const seq = (seqs.current.get(key) ?? 0) + 1
    seqs.current.set(key, seq)
    touched.current.set(key, Date.now())
    inflight.current.set(key, (inflight.current.get(key) ?? 0) + 1)
    if (!confirmed.current.has(key)) confirmed.current.set(key, current)
    const p = (chains.current.get(key) ?? Promise.resolve()).then(() => write())
    chains.current.set(key, p.catch(() => undefined))
    return p.then(r => {
      touched.current.set(key, Date.now())
      inflight.current.set(key, (inflight.current.get(key) ?? 1) - 1)
      if (!r.error) confirmed.current.set(key, next)
      // On the newest tap's failure, restore what the server last accepted (finding r2-4).
      return { error: r.error, latest: seqs.current.get(key) === seq, restore: confirmed.current.get(key) }
    })
  }, [])

  // `said` is the toast for this tap; its Undo writes `before` back with no toast of its own.
  const mark = useCallback(async (item: IntelItem, next: Mark, said?: string, before: Mark = markOf(item)) => {
    const put = (m: Mark) => setItems(p => p.kind === 'ready' ? { kind: 'ready', data: p.data.map(x => x.id === item.id ? { ...x, ...m } : x) } : p)
    put(next)
    const { error, latest, restore } = await serial('item:' + item.id, markOf(item), next, () =>
      supabase.from('intel_items').update({ ...next, ivan_verdict_at: next.ivan_verdict ? new Date().toISOString() : null }).eq('id', item.id))
    if (error) {
      if (latest && restore) put(restore as Mark)
      toast.show({ message: 'Could not save that.', sub: error.message, tone: 'failed' })
      return
    }
    if (said) toast.show({ id: 'intel-' + item.id, message: said, action: { label: 'Undo', verb: 'undo', run: () => void mark(item, before, undefined, next) } })
  }, [serial, toast])
  const stamp = () => new Date().toISOString()

  const setStatus = useCallback(async (sourceId: string, status: IntelSource['status'], prevStatus?: IntelSource['status']) => {
    const prev = prevStatus ?? (sources.kind === 'ready' ? sources.data.find(s => s.id === sourceId)?.status : undefined)
    setSources(p => p.kind === 'ready' ? { kind: 'ready', data: p.data.map(s => s.id === sourceId ? { ...s, status } : s) } : p)
    const current = sources.kind === 'ready' ? sources.data.find(s => s.id === sourceId)?.status ?? null : null
    const { error, latest, restore } = await serial('src:' + sourceId, current, status, () =>
      supabase.from('intel_sources').update({ status, updated_at: new Date().toISOString() }).eq('id', sourceId))
    if (error) {
      if (latest && restore) setSources(p => p.kind === 'ready' ? { kind: 'ready', data: p.data.map(s => s.id === sourceId ? { ...s, status: restore as IntelSource['status'] } : s) } : p)
      toast.show({ message: 'Could not change that source.', sub: error.message, tone: 'failed' })
      return
    }
    const name = srcList.find(s => s.id === sourceId)?.name ?? 'Source'
    if (status === 'muted' && prev) toast.show({ id: 'intel-src-' + sourceId, message: `${name} muted.`, sub: 'No new items from it get read.', action: { label: 'Undo', verb: 'undo', run: () => void setStatus(sourceId, prev, 'muted') } })
  }, [serial, sources, srcList, toast])

  // The old lists are chosen by the route (view=classic or any tab key), so every tab link carries view=classic.
  const go = (t: IntelTab) => navigate(dHash('intel', null, t === 'feed' ? { view: 'classic' } : { view: 'classic', tab: t }))
  const title = items.kind === 'ready'
    ? (keeps.length === 0 ? (seen.length ? 'Nothing new since you last looked.' : 'No new findings yet.') : <>Worth your time: <N v={keeps.length} /> new</>)
    : 'Intel'
  const noSources = sources.kind === 'ready' && !following
  const sub = items.kind === 'ready' && sources.kind === 'ready'
    ? `${following} active sources. ${drops.length} dropped in the last ${DROP_WINDOW_DAYS} days.`
    : undefined

  const tabs = (
    <nav className="it-tabs" aria-label="Intel views">
      {([['feed', 'For you', keeps.length], ['seen', 'Seen', seen.length], ['dropped', 'Dropped', drops.length], ['sources', 'Sources', following]] as const).map(([id, label, n]) => (
        <button key={id} type="button" className={tab === id ? 'it-on' : ''} aria-current={tab === id ? 'page' : undefined} onClick={() => go(id)}>
          {label}<i>{n}</i>
        </button>
      ))}
    </nav>
  )

  // The filter chips: only when the tab holds more than one kind. A kind that emptied falls back to All.
  const list = tab === 'feed' ? keeps : tab === 'seen' ? seen : tab === 'dropped' ? drops : []
  const kinds = kindCounts(list)
  const picked = kind && kinds.some(([k]) => k === kind) ? kind : null
  const view = pickKind(list, picked)
  const page = view.slice(0, shown)
  const chips = kinds.length > 1 && (
    <nav className="it-kinds" aria-label="Source type">
      {([[null, 'All', list.length], ...kinds.map(([k, n]) => [k, kindLabel(k), n])] as [string | null, string, number][]).map(([k, label, n]) => (
        <button key={k ?? 'all'} type="button" className={picked === k ? 'it-on' : ''} aria-pressed={picked === k} onClick={() => { setKind(k); setShown(PAGE) }}>
          {label}<i>{n}</i>
        </button>
      ))}
    </nav>
  )
  const more = view.length > shown && (
    <button type="button" className="it-showmore" onClick={() => setShown(s => s + PAGE)}>
      Show {Math.min(PAGE, view.length - shown)} more<i>{view.length - shown} left</i>
    </button>
  )

  let body
  if (tab === 'sources') {
    body = sources.kind === 'loading' ? <Skeleton lines={6} label="Reading sources" />
      : sources.kind === 'failed' ? <Failed what="the source list" detail={sources.message} onRetry={retry} />
      : <ol className="it-srcs">{srcList.map(s => <SourceRow key={s.id} s={s} onStatus={setStatus} />)}</ol>
  } else if (items.kind === 'loading') {
    body = <Skeleton lines={8} label="Reading intel" />
  } else if (items.kind === 'failed') {
    body = <Failed what="the intel feed" detail={items.message} onRetry={retry} />
  } else if (tab === 'dropped') {
    body = drops.length === 0 ? <Empty title="Nothing dropped in the last two weeks." />
      : <ol className="it-grid it-grid-drops">{page.map(i => (
        <Tile key={i.id} i={i} line={i.drop_reason} tone="drop"
          keys={inFeed({ ...i, ivan_verdict: 'useful', ivan_seen_at: null }, now) ? <Btn verb="intel-rescue" onClick={() => mark(i, { ivan_verdict: 'useful', ivan_seen_at: null }, 'Moved to For you. The judge learns it was wrong.')}>Useful after all</Btn> : null} />
      ))}</ol>
  } else if (tab === 'seen') {
    body = seen.length === 0 ? <Empty title="Nothing marked done yet." reason="Useful or Done on a card moves it here." />
      : <ol className="it-grid">{page.map(i => <Tile key={i.id} i={i} line={i.headline} tone="keep" details
          keys={<>
            <Btn verb="intel-useful" className={i.ivan_verdict === 'useful' ? 'it-pressed' : ''} aria-pressed={i.ivan_verdict === 'useful'} onClick={() => mark(i, { ...markOf(i), ivan_verdict: i.ivan_verdict === 'useful' ? null : 'useful' })}>Useful</Btn>
            <Btn verb="intel-noise" onClick={() => mark(i, { ...markOf(i), ivan_verdict: 'noise' }, 'Marked noise. The judge learns from it.')}>Noise</Btn>
            <Btn verb="intel-back" className="it-mute" onClick={() => mark(i, { ...markOf(i), ivan_seen_at: null }, 'Back in For you.')}>Back to For you</Btn>
          </>} />)}</ol>
  } else {
    body = keeps.length === 0
      ? noSources
        ? <Empty title="No active sources" reason="Review the source list to see what’s muted or stopped." action={<Btn onClick={() => go('sources')}>View sources</Btn>} />
        : <Empty title={seen.length ? 'You’ve seen all recent findings.' : 'No new findings in the last three weeks.'} reason="Items kept for review appear here." action={<Btn onClick={() => go('dropped')}>See what was dropped</Btn>} />
      : <ol className="it-grid">{page.map(i => <Tile key={i.id} i={i} line={i.headline} tone="keep" details
          keys={<>
            <Btn verb="intel-useful" onClick={() => mark(i, { ivan_verdict: 'useful', ivan_seen_at: stamp() }, 'Saved as useful. It is in Seen now.')}>Useful</Btn>
            <Btn verb="intel-noise" onClick={() => mark(i, { ...markOf(i), ivan_verdict: 'noise' }, 'Marked noise. The judge learns from it.')}>Noise</Btn>
            <Btn verb="intel-done" onClick={() => mark(i, { ...markOf(i), ivan_seen_at: stamp() }, 'Done. It is in Seen now.')}>Done</Btn>
            {i.source_id && <Btn verb="intel-mute" className="it-mute" onClick={() => void setStatus(i.source_id!, 'muted')}>Mute</Btn>}
          </>} />)}</ol>
  }

  return (
    <div className={`it-page it-${layout}`}>
      <AnswerRow title={title} sub={sub} />
      <div className="it-scroll">
        <a className="its-back" href={dHash('intel')} onClick={e => { e.preventDefault(); navigate(dHash('intel')) }}>Back to the Desk</a>
        {tabs}
        {tab !== 'sources' && items.kind === 'ready' && chips}
        {body}
        {tab !== 'sources' && items.kind === 'ready' && more}
      </div>
    </div>
  )
}

// One video, YouTube style: the thumbnail opens YouTube at the useful minute; under it the video's own
// title, channel and age, and ONE line on why it matters. The method and the test fold behind "Why".
function Tile({ i, line, tone, keys, details }: { i: IntelItem; line: string | null; tone: 'keep' | 'drop'; keys?: ReactNode; details?: boolean }) {
  const [open, setOpen] = useState(false)
  const kind = kindOf(i)
  const video = isVideo(i)
  const len = length(i.duration_sec)
  const thumb = thumbUrl(i.url)
  const href = watchUrl(tone === 'keep' ? i : { ...i, watch_from_sec: null })
  const chip = metaChip(i)
  // An idea from a call: the idea is the title, the call it came from sits in the byline.
  const idea = kind === 'kyle' && !!i.headline
  const shownLine = idea && tone === 'keep' ? null : line
  return (
    <li className={`it-tile it-${tone}${video ? '' : ' it-text'}${i.ivan_verdict === 'useful' ? ' it-useful' : ''}`}>
      {video && (
        <a className="it-thumb" href={href} target="_blank" rel="noreferrer" title={`Open on YouTube: ${i.title}`}>
          {thumb ? <img src={thumb} alt="" loading="lazy" /> : <span className="it-nothumb" />}
          {len && <span className="it-len">{len}</span>}
          {tone === 'keep' && i.watch_from_sec ? <span className="it-from">▶ from {clock(i.watch_from_sec)}</span> : null}
        </a>
      )}
      <div className="it-body">
        {!video && <div className="it-kindrow"><span className="it-kind">{kindLabel(kind)}</span>{chip && <span className="it-chipmeta">{chip}</span>}</div>}
        {/* A call card has no page to open (its old link went to the retired web dashboard):
            the idea opens the call notes in place. */}
        {kind === 'kyle'
          ? <button type="button" className="it-title" aria-expanded={open} onClick={() => setOpen(o => !o)}>{idea ? i.headline : i.title}</button>
          : <a className="it-title" href={href} target="_blank" rel="noreferrer">{idea ? i.headline : i.title}</a>}
        <div className="it-by">{i.source_name}{idea ? ` · ${i.title}` : ''} · {ago(i.published_at)}{i.found_via === 'discovery' ? <span className="it-new">{video ? ' · new channel' : ' · new source'}</span> : null}</div>
        {shownLine && <p className={`it-line${tone === 'drop' ? ' it-why-drop' : ''}`}>{shownLine}</p>}
        {details && (i.what_new || i.try_this) && (
          <>
            <button type="button" className="it-more" aria-expanded={open} onClick={() => setOpen(o => !o)}>
              {i.applies_to && <span className="it-for">{i.applies_to}</span>}{open ? 'Hide' : 'Why'}
            </button>
            {open && <div className="it-detail">
              {i.what_new && <p>{i.what_new}</p>}
              {i.try_this && <p><b>Try</b> {i.try_this}</p>}
              {i.quote && <p className="it-quote">{'\u201c'}{i.quote}{'\u201d'}</p>}
            </div>}
          </>
        )}
        {!video && kind !== 'kyle' && <a className="it-open" href={href} target="_blank" rel="noreferrer">{openLabel(kind)}</a>}
        {keys && <div className="it-keys">{keys}</div>}
      </div>
    </li>
  )
}

const STATUS_LABEL: Record<IntelSource['status'], string> = { core: 'Following', trial: 'On trial', muted: 'Muted', dropped: 'Dropped' }

function SourceRow({ s, onStatus }: { s: IntelSource; onStatus: (id: string, st: IntelSource['status']) => void }) {
  const live = s.status === 'core' || s.status === 'trial'
  return (
    <li className={live ? '' : 'it-off'}>
      <div className="it-st">
        <a href={s.url} target="_blank" rel="noreferrer"><b>{s.name}</b></a>
        <small>
          <span className={`it-chip it-${s.status}`}>{STATUS_LABEL[s.status]}</span>
          <span className="it-chip">{kindLabel(kindOf(s))}</span>
          {s.items_kept}/{s.items_judged} kept{s.last_kept_at ? ` · last ${ago(s.last_kept_at)}` : ''}{s.topic ? ` · ${s.topic}` : ''}
        </small>
        {s.note && <small className="it-note">{s.note}</small>}
      </div>
      <div className="it-sk">
        {s.status === 'trial' && <Btn verb="intel-follow" onClick={() => onStatus(s.id, 'core')}>Follow</Btn>}
        {live
          ? <Btn verb="intel-mute" onClick={() => onStatus(s.id, 'muted')}>Mute</Btn>
          : <Btn verb="intel-unmute" onClick={() => onStatus(s.id, 'core')}>Follow again</Btn>}
      </div>
    </li>
  )
}
