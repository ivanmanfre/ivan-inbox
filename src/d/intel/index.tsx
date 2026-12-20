import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type MouseEvent } from 'react'
import type { PlaceProps } from '../places'
import { dHash } from '../route'
import { useReportFailed } from '../shell/health'
import { AnswerRow } from '../ui/AnswerRow'
import { DIcon } from '../ui/icons'
import { Btn } from '../ui/Key'
import { Sheet } from '../ui/Sheet'
import { Skeleton } from '../ui/states'
import { warsawDayTime } from '../ui/time'
import { useToast } from '../ui/toast'
import WeeklyReview from './WeeklyReview'
import Benchmarks from './Benchmarks'
import CardPane from './CardPane'
import { Classic } from './Classic'
import { COPY_HEAD, COPY_TAIL, deskSub, deskTitle, libQueryPatch, librarySub, parseLibQuery, viewOf } from './deskModel'
import DeskView from './DeskView'
import LibraryView from './LibraryView'
import type { CardDetail, LibraryArgs, LoadCard } from './types'
import { fetchCard, fetchLibrary, fetchNoteBody, useIntelLive, useOnFront } from './useIntelLive'
import './intel.css'

// D · INTEL. The place opens on the Desk: what the feed kept since the last pass, then what that pass found.
// The Library is every card with its status. The page as it was (the old lists) is one link away.
//
// Which view draws is decided by the route and by nothing else (deskModel.viewOf): no query = the Desk,
// view=library = the Library, view=classic or any tab key = the old lists. A failed read never swaps the page:
// it shows the saved copy with a line, or the Failed state with a link to the old lists.
// Reads: intel_desk_v1 (useIntelLive), intel_library_v1, intel_card_v1, intel_note_body_v1 (db/20261212_intel_rpcs.sql).
// Weekly review records private decisions via intel_weekly_v1. A card pass records through ~/.claude/intel-feed/bin/intel-pass.

export default function IntelPage(p: PlaceProps) {
  return viewOf(p.route.query) === 'classic' ? <Classic {...p} /> : <IntelShell {...p} />
}

const CLASSIC_HASH = dHash('intel', null, { view: 'classic' })

/** What the pane shows of a card's state. When this changes, the open card is stale. */
function cardSig(d: CardDetail): string {
  return [d.item?.eff_status ?? 'gone', d.item?.seen_at ?? '', d.checks.length, d.checks[0]?.id ?? '', d.notes.length, d.memory.length].join('|')
}

/** The copy that works where the async clipboard does not (a web view with no permission, an old engine). */
function copyByCommand(text: string): boolean {
  if (typeof document.execCommand !== 'function') return false
  const box = document.createElement('textarea')
  box.value = text
  box.setAttribute('readonly', '')
  box.style.cssText = 'position:fixed;top:0;left:0;opacity:0'
  document.body.appendChild(box)
  let ok = false
  try {
    box.select()
    ok = document.execCommand('copy')
  } catch { ok = false }
  box.remove()
  return ok
}

function IntelShell({ layout, route, navigate }: PlaceProps) {
  const view = viewOf(route.query)
  const benchmarking = view === 'benchmarks'
  const weekly = view === 'weekly'
  const standalone = weekly || benchmarking
  const live = useIntelLive(!standalone)
  const toast = useToast()
  const routeKey = route.query.toString()

  // The query as this page last wrote it. An opened card and the Library filters go in with replaceState
  // (no back step, no hashchange), so the route prop goes stale between two navigations: this ref is the truth.
  const query = useRef(new URLSearchParams(routeKey))
  const [openId, setOpenId] = useState<string | null>(() => route.query.get('card'))
  const searchRef = useRef<HTMLInputElement>(null)
  // The Library reads its filters once, on mount. It unmounts while the Desk shows, so the last filters are
  // kept here (and in the address) and handed back when it mounts again.
  const libArgs = useRef<LibraryArgs & { q?: string }>(parseLibQuery(route.query))
  // A real navigation (a pasted link, Back) changes the route: the two refs follow it in this same render, so a
  // Library that mounts now reads the filters of the new address, not the ones from before.
  const seenKey = useRef(routeKey)
  if (seenKey.current !== routeKey) {
    seenKey.current = routeKey
    query.current = new URLSearchParams(routeKey)
    libArgs.current = parseLibQuery(query.current)
  }

  useEffect(() => {
    setOpenId(new URLSearchParams(routeKey).get('card'))
  }, [routeKey])

  const patch = useCallback((p: Record<string, string | null>) => {
    const q = new URLSearchParams(query.current)
    for (const [k, v] of Object.entries(p)) {
      if (v == null || v === '') q.delete(k)
      else q.set(k, v)
    }
    query.current = q
    try { window.history.replaceState(window.history.state, '', dHash('intel', null, q)) } catch { /* a sandboxed frame */ }
  }, [])

  const open = useCallback((id: string) => { setOpenId(id); patch({ card: id }) }, [patch])
  const close = useCallback(() => { setOpenId(null); patch({ card: null }) }, [patch])
  const onArgs = useCallback((a: LibraryArgs & { q?: string }) => { libArgs.current = a; patch(libQueryPatch(a)) }, [patch])

  // The text of a copy that no clipboard took. It is drawn in a box he can select from: a copy never fails silently.
  const [byHand, setByHand] = useState<string | null>(null)
  const copy = useCallback((text: string, said: string) => {
    const ok = () => { setByHand(null); toast.show({ id: 'intel-copy', message: said, sub: 'Paste into T3.' }) }
    // The native web view can refuse the async clipboard. Then the old command, and if that fails too, the text on screen.
    const bad = () => {
      if (copyByCommand(text)) { ok(); return }
      setByHand(text)
      toast.show({ id: 'intel-copy', message: 'Could not copy.', sub: 'The text is on the page. Select it and copy it by hand.', tone: 'failed' })
    }
    try {
      const p = navigator.clipboard?.writeText(text)
      if (p) p.then(ok, bad)
      else bad()
    } catch { bad() }
  }, [toast])

  // His habit is to select cards and paste them into a chat: a copied selection carries the instruction too.
  const onCopyEvent = useCallback((e: ClipboardEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement | null
    if (t?.closest?.('input, textarea, select, [contenteditable="true"]')) return
    const picked = window.getSelection()?.toString() ?? ''
    if (!picked.trim()) return
    e.clipboardData.setData('text/plain', `${COPY_HEAD}\n\n${picked.trim()}\n\n${COPY_TAIL}`)
    e.preventDefault()
  }, [])

  // The open card. The pane reads through this loader. When Ivan comes back to the app or the window, the card is
  // read again in the background; if what the pane shows has changed (a pass recorded a check), the loader is
  // swapped for one that hands over the fresh answer, and the pane redraws. Nothing changed: the pane is left alone.
  const held = useRef<{ id: string; sig: string; fresh: CardDetail | null } | null>(null)
  const makeLoader = useCallback((): LoadCard => async id => {
    const h = held.current
    if (h && h.id === id && h.fresh) {
      const d = h.fresh
      h.fresh = null
      return d
    }
    const d = await fetchCard(id)
    if (d) held.current = { id, sig: cardSig(d), fresh: null }
    return d
  }, [])
  // A new loader (a new function) is what makes the pane read again.
  const [loadCard, setLoadCard] = useState<LoadCard>(() => makeLoader())
  const recheck = useCallback(() => {
    if (standalone) return
    const id = query.current.get('card')
    if (!id) return
    void fetchCard(id).then(d => {
      const h = held.current
      if (!d || !h || h.id !== id || query.current.get('card') !== id) return
      const sig = cardSig(d)
      if (sig === h.sig) return
      held.current = { id, sig, fresh: d }
      setLoadCard(() => makeLoader())
    })
  }, [makeLoader, standalone])
  useOnFront(recheck)

  // Keys, Mac only: c copies, / focuses the Library search, Escape closes the pane. Nothing else is bound.
  // A handled key is marked (preventDefault) so the frame's own key layer leaves it alone.
  useEffect(() => {
    if (weekly || layout !== 'desktop') return
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return
      const t = e.target as HTMLElement | null
      const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable === true)
      if (e.key === 'Escape') {
        if (typing) { t?.blur(); e.preventDefault(); return }
        if (query.current.get('card')) { e.preventDefault(); close() }
        return
      }
      if (typing) return
      if (e.key === 'c') {
        // The Desk's copy key sits in the frame's answer row on the Mac, outside this page's own box.
        const key = document.querySelector<HTMLButtonElement>('button[data-verb="intel-copy"]:not(:disabled)')
        if (key) { e.preventDefault(); key.click() }
      } else if (e.key === '/' && searchRef.current) {
        e.preventDefault()
        searchRef.current.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [layout, close, weekly])

  const snap = live.snap
  useReportFailed('intel', !standalone && live.failed ? 1 : 0)

  // Every hook is above this line. From here on it is drawing only.
  const go = (to: 'desk' | 'library' | 'benchmarks' | 'weekly') => {
    const q = new URLSearchParams(query.current)
    if (to === 'benchmarks' || to === 'weekly') q.delete('card')
    if (to !== 'desk') q.set('view', to)
    else q.delete('view')
    navigate(dHash('intel', null, q))
  }
  const toClassic = (e: MouseEvent<HTMLAnchorElement>) => { e.preventDefault(); navigate(CLASSIC_HASH) }

  const tabs = (
    <nav className="its-tabs" aria-label="Intel views">
      <button type="button" className={view === 'desk' ? 'its-on' : ''} aria-current={view === 'desk' ? 'page' : undefined} onClick={() => go('desk')}>Desk</button>
      <button type="button" className={weekly ? 'its-on' : ''} aria-current={weekly ? 'page' : undefined} onClick={() => go('weekly')}>Weekly review</button>
      <button type="button" className={view === 'library' ? 'its-on' : ''} aria-current={view === 'library' ? 'page' : undefined} onClick={() => go('library')}>Library</button>
      <button type="button" className={benchmarking ? 'its-on' : ''} aria-current={benchmarking ? 'page' : undefined} onClick={() => go('benchmarks')}>Benchmarks</button>
      <a className="its-old" href={CLASSIC_HASH} onClick={toClassic}>Old lists</a>
    </nav>
  )

  // A failed refresh over a saved copy: said in both views, because the header numbers come from that copy.
  const staleLine = snap && live.failed && (
    <div className="d-failed d-failed-c its-stale" role="alert">
      <DIcon name="alert" />
      <p>The desk did not refresh. Showing the saved copy.{live.syncedAt != null && <small> Saved copy from {warsawDayTime(live.syncedAt)}.</small>}</p>
      <Btn verb="retry" onClick={() => { live.refresh(); recheck() }}>Try again</Btn>
    </div>
  )
  const handBox = byHand != null && (
    <div className="d-failed d-failed-c its-byhand" role="alert">
      <div style={{ flex: '1 1 auto', minWidth: 0 }}>
        <p>Could not copy. Select the text below and copy it by hand.</p>
        <textarea
          readOnly
          aria-label="The list to copy"
          value={byHand}
          rows={8}
          style={{ width: '100%', boxSizing: 'border-box', marginTop: 8, font: 'inherit', color: 'inherit', background: 'transparent' }}
          onFocus={e => e.currentTarget.select()}
        />
      </div>
      <Btn verb="dismiss" onClick={() => setByHand(null)}>Done</Btn>
    </div>
  )

  let body
  if (weekly) {
    body = <WeeklyReview />
  } else if (benchmarking) {
    body = <Benchmarks key={routeKey} initial={route.query} patch={patch} searchRef={searchRef} />
  } else if (view === 'library') {
    // The key is the address of the last real navigation: a link to other filters mounts a Library that reads them.
    body = <LibraryView key={routeKey} layout={layout} load={fetchLibrary} initial={libArgs.current} onArgs={onArgs} openId={openId} onOpen={open} searchRef={searchRef} />
  } else if (snap) {
    body = (
      <>
        <DeskView layout={layout} snap={snap} openId={openId} onOpen={open} onCopy={copy} />
      </>
    )
  } else if (live.failed) {
    body = (
      <div className="d-failed its-failed" role="alert">
        <DIcon name="alert" />
        <div>
          <p>The Intel desk did not load.</p>
          <small><a className="its-link" href={CLASSIC_HASH} onClick={toClassic}>Open the old lists</a></small>
        </div>
        <Btn verb="retry" onClick={live.refresh}>Try again</Btn>
      </div>
    )
  } else {
    body = <Skeleton lines={8} label="Reading intel" />
  }

  const pane = !standalone && openId
    ? <CardPane key={openId} id={openId} layout={layout} loadCard={loadCard} loadNote={fetchNoteBody} onClose={close} onCopy={copy} />
    : null

  return (
    <div className={`its-page its-${layout}`}>
      <AnswerRow title={standalone ? 'Intel' : snap ? deskTitle(snap) : 'Intel'} sub={!standalone && snap ? (view === 'library' ? librarySub(snap) : deskSub(snap)) || undefined : undefined} />
      {tabs}
      <div className={`its-main${pane && layout === 'desktop' ? ' its-has-pane' : ''}`}>
        <div className="its-list" onCopy={standalone ? undefined : onCopyEvent}>{!standalone && staleLine}{!standalone && handBox}{body}</div>
        {pane && layout === 'desktop' && <aside className="its-pane" aria-label="Card">{pane}</aside>}
      </div>
      {layout === 'phone' && <Sheet open={pane != null} onClose={close} title="Card" side="bottom" className="its-sheet">{pane}</Sheet>}
    </div>
  )
}
