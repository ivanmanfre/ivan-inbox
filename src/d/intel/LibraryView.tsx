import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { JSX, RefObject } from 'react'
import { DIcon } from '../ui/icons'
import { Btn } from '../ui/Key'
import { Empty, Skeleton } from '../ui/states'
import { CardRow } from './CardRow'
import { BUCKET_LABEL, STATUS_LABEL, cardCount, searchRows } from './deskModel'
import { kindCounts, kindLabel } from './model'
import { BUCKETS, CHECK_STATUSES } from './types'
import type { Bucket, EffStatus, IntelRow, LibraryArgs, LibraryScope, LibrarySnap, LibraryStatus, LoadLibrary } from './types'
import { useOnFront } from './useIntelLive'
import './library.css'

// D · Intel · Library. Every card the feed ever kept or dropped, with no date cut-off.
// One load per scope, status and area. Search and the kind chips filter the loaded rows in memory.
// The same load runs again when Ivan comes back to the app or the window: a pass recorded in a chat changes
// the statuses, and a status from before the pass must not stay on screen as if it were current.

export type LibraryViewProps = {
  layout: 'desktop' | 'phone'
  load: LoadLibrary
  /** From parseLibQuery(route.query). Read once on mount. */
  initial: LibraryArgs & { q?: string }
  /** After every change. The shell mirrors it into the url. */
  onArgs: (args: LibraryArgs & { q?: string }) => void
  openId: string | null
  onOpen: (id: string) => void
  searchRef?: RefObject<HTMLInputElement | null>
}

/** Rows asked for in one call (the RPC clamps at 1000). */
const LOAD_LIMIT = 1000
/** Rows drawn before "Show more". */
const PAGE = 100

const SCOPES: [LibraryScope, string][] = [['keeps', 'Kept'], ['drops', 'Dropped'], ['all', 'All']]
const STATUS_CHIPS: [LibraryStatus, string][] = [
  ['open', 'Open'], ['checked', 'Checked'], ['unchecked', 'Not checked'], ['seen_only', STATUS_LABEL.seen_only], ['built', 'Built'], ['proposed', 'Proposed'],
]
const OPEN_STATUSES: EffStatus[] = ['do', 'test', 'parked']

type Server = { scope: LibraryScope; status: LibraryStatus | null; bucket: Bucket | 'none' | null }
type Loaded = { rows: IntelRow[]; total: number; facets: LibrarySnap['facets'] }

function sum(of: Partial<Record<string, number>>, keys: readonly string[]): number {
  let n = 0
  for (const k of keys) n += of[k] ?? 0
  return n
}

/** The count a status chip shows, from the scope facets. */
function statusCount(facets: LibrarySnap['facets'] | null, s: LibraryStatus): number | null {
  if (!facets) return null
  if (s === 'open') return sum(facets.status, OPEN_STATUSES)
  if (s === 'checked') return sum(facets.status, CHECK_STATUSES)
  return facets.status[s] ?? 0
}

function callArgs(s: Server, offset: number): LibraryArgs {
  const a: LibraryArgs = { scope: s.scope, limit: LOAD_LIMIT, offset }
  if (s.status) a.status = s.status
  if (s.bucket) a.bucket = s.bucket
  return a
}

/** An answer with no rows over a scope the facets say has cards is a failed read, not an empty library. */
function emptyOverKnown(snap: LibrarySnap, s: Server): boolean {
  if (snap.rows.length > 0 || s.status || s.bucket) return false
  return snap.total > 0 || sum(snap.facets?.status ?? {}, Object.keys(snap.facets?.status ?? {})) > 0
}

const num = (n: number): string => n.toLocaleString('en-US')

function LibFailed({ onRetry, text = 'The library did not load.' }: { onRetry: () => void; text?: string }) {
  return (
    <div className="d-failed itl-failed" role="alert">
      <DIcon name="alert" />
      <div><p>{text}</p></div>
      <Btn onClick={onRetry} verb="retry">Try again</Btn>
    </div>
  )
}

export default function LibraryView(p: LibraryViewProps): JSX.Element {
  const { load, onArgs, onOpen, openId, layout, searchRef } = p
  // `initial` is read once: the lazy initial state keeps the first value.
  const [server, setServer] = useState<Server>(() => ({
    scope: p.initial.scope ?? 'keeps',
    // Every dropped card is "Dropped": a status from a hand-made link would filter that scope to nothing.
    status: p.initial.scope === 'drops' ? null : p.initial.status ?? null,
    bucket: p.initial.bucket ?? null,
  }))
  const [kind, setKind] = useState<string | null>(() => p.initial.kind ?? null)
  const [q, setQ] = useState<string>(() => p.initial.q ?? '')
  const [data, setData] = useState<Loaded | null>(null)
  const [phase, setPhase] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [more, setMore] = useState<'idle' | 'loading' | 'failed'>('idle')
  const [shown, setShown] = useState(PAGE)
  const [tick, setTick] = useState(0)
  const seq = useRef(0)
  /** The filters the rows on screen were loaded for. Null until the first good load. */
  const shownFor = useRef<Server | null>(null)
  const busy = useRef(false)
  /** A reload of the same filters failed: the rows stay, with a line that says they may be old. */
  const [oldRows, setOldRows] = useState(false)

  // One load per scope, status and area. A newer load always wins: an older answer is dropped.
  // A reload of the same filters (coming back to the app, Try again) keeps the rows on screen while it reads.
  useEffect(() => {
    const mine = ++seq.current
    const again = shownFor.current === server
    if (!again) { setPhase('loading'); setOldRows(false) }
    setMore('idle')
    busy.current = true
    const failed = () => {
      if (mine !== seq.current) return
      busy.current = false
      if (again) { setOldRows(true); return }
      shownFor.current = null
      setData(null)
      setPhase('failed')
    }
    load(callArgs(server, 0)).then(
      snap => {
        if (mine !== seq.current) return
        if (!snap || !Array.isArray(snap.rows) || emptyOverKnown(snap, server)) { failed(); return }
        busy.current = false
        shownFor.current = server
        setData({ rows: snap.rows, total: snap.total, facets: snap.facets })
        setOldRows(false)
        setPhase('ready')
      },
      failed,
    )
  }, [load, server, tick])

  // Back at the app or the window: read again, unless a read is already out.
  useOnFront(() => { if (!busy.current) setTick(t => t + 1) })

  const loadMore = useCallback(() => {
    if (!data) return
    const mine = seq.current
    setMore('loading')
    load(callArgs(server, data.rows.length)).then(
      snap => {
        if (mine !== seq.current) return
        if (!snap || !Array.isArray(snap.rows)) { setMore('failed'); return }
        setData(d => {
          if (!d) return d
          const have = new Set(d.rows.map(r => r.id))
          return { rows: [...d.rows, ...snap.rows.filter(r => !have.has(r.id))], total: snap.total, facets: d.facets }
        })
        setMore('idle')
      },
      () => { if (mine === seq.current) setMore('failed') },
    )
  }, [data, load, server])

  const tell = (s: Server, k: string | null, text: string) => {
    onArgs({ scope: s.scope, status: s.status, bucket: s.bucket, kind: k, q: text.trim() ? text : undefined })
  }
  const setScope = (scope: LibraryScope) => {
    if (scope === server.scope) return
    // Every dropped card is "Dropped": a status filter makes no sense there.
    const next: Server = { scope, status: scope === 'drops' ? null : server.status, bucket: server.bucket }
    setServer(next); setShown(PAGE); tell(next, kind, q)
  }
  const setStatus = (status: LibraryStatus | null) => {
    const next: Server = { ...server, status: status === server.status ? null : status }
    setServer(next); setShown(PAGE); tell(next, kind, q)
  }
  const setBucket = (bucket: Bucket | 'none' | null) => {
    const next: Server = { ...server, bucket: bucket === server.bucket ? null : bucket }
    setServer(next); setShown(PAGE); tell(next, kind, q)
  }
  const pickKind = (k: string | null) => {
    const next = k === kind ? null : k
    setKind(next); setShown(PAGE); tell(server, next, q)
  }
  const type = (text: string) => { setQ(text); setShown(PAGE); tell(server, kind, text) }

  const rows = data?.rows
  const kinds = useMemo(() => kindCounts(rows ?? []), [rows])
  const matches = useMemo(() => {
    if (!rows) return []
    const ofKind = kind ? rows.filter(r => (r.kind || 'youtube') === kind) : rows
    return searchRows(ofKind, q.trim())
  }, [rows, kind, q])
  const page = useMemo(() => matches.slice(0, shown), [matches, shown])

  const facets = data?.facets ?? null
  const hasArea = !!facets && BUCKETS.some(b => (facets.bucket[b] ?? 0) > 0)
  const showAreas = hasArea || server.bucket !== null
  const showKinds = kinds.length > 1 || kind !== null
  const loaded = rows?.length ?? 0
  const total = data?.total ?? 0
  const query = q.trim()
  const left = matches.length - page.length
  const unloaded = Math.max(0, total - loaded)

  const chip = (key: string, label: string, on: boolean, onClick: () => void, count?: number | null) => (
    <button key={key} type="button" className={`itl-chip${on ? ' itl-on' : ''}`} aria-pressed={on} onClick={onClick}>
      {label}{count != null && <i>{count}</i>}
    </button>
  )

  return (
    <section className={`itl itl-${layout}`} aria-label="Library">
      <div className="itl-tools">
        <input
          ref={searchRef}
          type="search"
          className="itl-search"
          placeholder="Search these cards"
          aria-label="Search these cards"
          value={q}
          onChange={e => type(e.target.value)}
          onKeyDown={e => { if (e.key === 'Escape') e.currentTarget.blur() }}
          autoComplete="off"
          spellCheck={false}
        />
        <div className="itl-seg" role="group" aria-label="Scope">
          {SCOPES.map(([key, label]) => (
            <button key={key} type="button" className={server.scope === key ? 'itl-on' : ''} aria-pressed={server.scope === key} onClick={() => setScope(key)}>{label}</button>
          ))}
        </div>
        {server.scope !== 'drops' && (
          <div className="itl-chips" role="group" aria-label="Status">
            {chip('any', 'Any', server.status === null, () => setStatus(null))}
            {STATUS_CHIPS.map(([key, label]) => chip(key, label, server.status === key, () => setStatus(key), statusCount(facets, key)))}
          </div>
        )}
        {showAreas && (
          <div className="itl-chips" role="group" aria-label="Area">
            {chip('any', 'Any area', server.bucket === null, () => setBucket(null))}
            {BUCKETS.map(b => chip(b, BUCKET_LABEL[b], server.bucket === b, () => setBucket(b), facets?.bucket[b] ?? null))}
            {chip('none', 'No area', server.bucket === 'none', () => setBucket('none'), facets?.bucket.none ?? null)}
          </div>
        )}
        {showKinds && (
          <div className="itl-chips" role="group" aria-label="Kind">
            {chip('any', 'Any kind', kind === null, () => pickKind(null))}
            {kinds.map(([k, n]) => chip(k, kindLabel(k), kind === k, () => pickKind(k), n))}
            {kind !== null && !kinds.some(([k]) => k === kind) && chip(kind, kindLabel(kind), true, () => pickKind(kind), 0)}
          </div>
        )}
      </div>

      {phase === 'loading' && <Skeleton lines={6} title={false} label="Loading the library" />}
      {phase === 'failed' && <LibFailed onRetry={() => setTick(t => t + 1)} />}
      {phase === 'ready' && (
        <>
          {oldRows && <LibFailed text="The library did not refresh. These rows may be old." onRetry={() => setTick(t => t + 1)} />}
          <p className="itl-count" role="status">
            {query
              ? `${num(matches.length)} of ${cardCount(loaded)} ${matches.length === 1 ? 'matches' : 'match'} "${query}"`
              : cardCount(kind ? matches.length : Math.max(total, loaded))}
          </p>
          {unloaded > 0 && (
            <p className="itl-scope">
              <span>{query ? 'Searching' : 'Showing'} the newest {num(loaded)} of {num(total)}.</span>
              <button type="button" className="itl-link" disabled={more === 'loading'} onClick={loadMore}>Load {num(Math.min(LOAD_LIMIT, unloaded))} more</button>
            </p>
          )}
          {more === 'failed' && <LibFailed onRetry={loadMore} />}
          {matches.length === 0
            ? <Empty title="No card matches." />
            : (
              <ul className="itl-list">
                {page.map(r => <CardRow key={r.id} row={r} focused={r.id === openId} onOpen={onOpen} />)}
              </ul>
            )}
          {left > 0 && (
            <button type="button" className="itl-more" onClick={() => setShown(n => n + PAGE)}>Show {Math.min(PAGE, left)} more</button>
          )}
        </>
      )}
    </section>
  )
}
