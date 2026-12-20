// The Content Desk: one conversation with the content partner (OUT/CONTRACT.md).
// Painted from the saved copy in the first frame, kept current by realtime, and a
// send shows Ivan's bubble and a reserved answer bubble at once, so nothing jumps
// when the answer lands. Phone: a full-bleed layer over the frame; desktop: the page.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Markdown } from '../claude/Markdown'
import { dHash } from '../route'
import { useFrameMaybe } from '../shell/frame'
import { handOffToClaude } from '../ui/claudeHandoff'
import { selectionSubject } from '../../exp/v2c/chat/paneContext'
import { LANE_NAME, type Lane } from '../content/model'
import { warsawDayWord, warsawDm, warsawDow, warsawHm } from '../ui/time'
import { DeskComposer } from './Composer'
import { useDesk, type DeskHandle } from './useDesk'
import { useKeyboardInset } from './useKeyboardInset'
import { actionStore } from './actionGuards'
import { heldSeenStore, heldSeenTabBack, reportHeldSeen } from './heldSeen'
import {
  T3_LABEL, T3_LIVE, cleanLabel, labelRef,
  type DeskAction, type DeskDraftCard, type DeskMessage, type T3Job,
} from './model'
import '../claude/claude.css'
import './desk.css'

/** Questions, never commands: a starter only asks, so it can never write anything. */
const STARTERS = [
  "What's going out this week?",
  'What should I post next?',
  'Any post ideas from my recent calls?',
  'How did my last post do?',
]
// The starter row shows above the composer on a young desk, and again once it has been quiet this long.
const QUIET_MS = 2 * 60 * 60 * 1000

const ORIGIN_NOTE: Partial<Record<DeskMessage['origin'], string>> = { proactive: 'wrote first', t3: 'from T3' }

function Mark() {
  return <span className="dk-mark" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M8 1.8l1.55 4.65L14.2 8l-4.65 1.55L8 14.2l-1.55-4.65L1.8 8l4.65-1.55z" /></svg></span>
}

const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

/** Desk cards are Ivan's own posts. Never relabel a card with the page's client. A linked
 * draft carries its explicit lane. Opening Assistant attaches only identifiers and status. */
function DraftContext({ messages }: { messages: DeskMessage[] }) {
  const frame = useFrameMaybe()
  const query = frame?.route.query
  const asked = query?.get('draft')
  const client = query?.get('lane')
  const lane: Lane = client && Object.hasOwn(LANE_NAME, client) ? client as Lane : 'ivan'
  const cards = messages.slice().reverse().flatMap(m => m.meta.drafts ?? []).filter(card => !!card.id)
  const [picked, setPicked] = useState('')
  const choices = [...new Map(cards.map(d => [d.id!, d] as const)).values()]
  const active = asked ?? (lane === 'ivan' ? choices.find(d => d.id === picked)?.id ?? choices[0]?.id : undefined)
  const card = lane === 'ivan' ? choices.find(d => d.id === active) : null
  if (!frame || !active) return null
  const draft = dHash('content', 'now', { lane, draft: active })
  const title = card?.first_line || 'Draft ' + active.slice(0, 8)
  const attach = () => {
    const subject = selectionSubject([{ id: active, kind: 'draft', lane: LANE_NAME[lane], label: card?.handle || 'Linked draft' }])
    if (!subject) return
    handOffToClaude({ subject, intent: 'ask' })
    frame.setClaudeOpen(true)
  }
  return <details key={active} style={{ marginInline: 14, fontSize: 14, flex: 'none' }}>
    <summary style={{ cursor: 'pointer', paddingBlock: 10, overflowWrap: 'anywhere' }}>
      {LANE_NAME[lane]} · {asked || picked ? 'Selected draft' : 'Latest draft'} · {title.slice(0, 64)}{title.length > 64 ? '…' : ''}
    </summary>
    {!asked && choices.length > 1 && <select aria-label="Select a draft" value={active} onChange={e => setPicked(e.target.value)} style={{ maxWidth: '100%' }}>
      {choices.map(d => <option key={d.id} value={d.id}>{d.first_line}</option>)}
    </select>}
    <p style={{ overflowWrap: 'anywhere' }}>{asked ? 'Content link' : 'Desk conversation'} · {LANE_NAME[lane]} · {title}</p>
    <a className="dk-pill" href={draft}>Open draft</a>{' '}
    <button className="dk-pill" type="button" onClick={attach}>Attach reference in Assistant</button>
    <small style={{ display: 'block' }}>Only the draft reference and client are attached. You decide what to send.</small>
  </details>
}

export function Desk({ layout, onBack }: { layout: 'phone' | 'desktop'; onBack?: () => void }) {
  const desk = useDesk()
  const root = useRef<HTMLElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  useKeyboardInset(root)
  // Desktop: the desk fills the page from under the tab row to the frame's bottom edge, measured, so the
  // conversation scrolls and the composer (with Send) is always inside the window, however short it is.
  useLayoutEffect(() => {
    const el = root.current
    if (layout !== 'desktop' || !el) return
    const fit = () => { el.style.height = `${Math.max(200, window.innerHeight - el.getBoundingClientRect().top - 12)}px` }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [layout])
  // Phone: the layer covers the app, so the app behind it is inert while it is open, the focus starts on its
  // title, and it goes back to what opened the desk on the way out.
  useEffect(() => {
    if (layout !== 'phone') return
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const app = document.getElementById('root')
    const host = root.current
    const covers = !!app && !!host && !app.contains(host)
    if (covers) app.setAttribute('inert', '')
    title.current?.focus({ preventScroll: true })
    return () => {
      if (covers) app.removeAttribute('inert')
      // The opener may have unmounted on the way in (the Chats page): after the page behind has mounted again,
      // the opener (or its remounted twin) takes the focus back, never the bare body.
      requestAnimationFrame(() => {
        const live = opener && opener !== document.body && opener.isConnected ? opener : null
        const back = live ?? document.querySelector<HTMLElement>('[data-verb="open-desk"]')
        back?.focus({ preventScroll: true })
      })
    }
  }, [layout])
  // One turn at a time: a photo still uploading counts as a turn, so a chip, a starter or a retry waits for it.
  const [uploading, setUploading] = useState(false)
  const locked = desk.busy || uploading
  const last = desk.messages[desk.messages.length - 1]
  const quiet = !!last && !locked && !last.meta.chips?.length && !last.meta.actions?.some(a => a.state === 'held')
    && (desk.messages.length < 6 || Date.now() - Date.parse(last.created_at) > QUIET_MS)
  const savedShown = desk.messages.some(m => !m.local && !m.answers)
  const status = desk.readFailed ? (savedShown ? 'Offline, showing the saved copy' : 'Offline') : desk.fromCache ? 'Saved copy, checking for new' : desk.busy ? 'Answering' : 'Knows your week, drafts and calls'
  return (
    <section ref={root} className={`dk dk-${layout}`} data-desk aria-labelledby="dk-title">
      <header className="dk-head">
        {onBack && <button type="button" className="dk-back" aria-label="Back" onClick={onBack}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
        </button>}
        <Mark />
        <div className="dk-title">
          <h1 id="dk-title" ref={title} tabIndex={-1}>Content desk</h1>
          <small className={desk.readFailed ? 'dk-off' : desk.busy ? 'dk-on' : undefined}><i aria-hidden="true" />{status}</small>
        </div>
        <a className="dk-headkey" href={dHash('content', 'calendar')} aria-label="Open the calendar">
          <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5.5" width="16" height="14" rx="3" /><path d="M4 10h16M9 3.5v4M15 3.5v4" /></svg>
        </a>
      </header>
      {/* Desktop has no head (the page names it), so a stale or offline read says so above the conversation. */}
      {layout === 'desktop' && (desk.readFailed || desk.fromCache) && <div className={`dk-status${desk.readFailed ? ' dk-status-off' : ''}`} role="status">{status}</div>}
      <DeskList desk={desk} locked={locked} />
      <DraftContext messages={desk.messages} />
      <DeskComposer suggestLabels={['Check week', 'Plan next', 'Find ideas', 'See results']} busy={locked} onSend={desk.send} prefill={desk.prefill} suggest={quiet ? STARTERS : undefined}
        autoFocus={layout === 'desktop'} onUploading={setUploading} streaming={desk.streaming} stopping={desk.stopping} onStop={desk.stop} />
    </section>
  )
}

function DeskList({ desk, locked }: { desk: DeskHandle; locked: boolean }) {
  const list = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const [away, setAway] = useState(false)
  const { messages } = desk
  const last = messages[messages.length - 1]
  // Ivan's own send brings him down to it once, wherever he was reading; after that, the stream follows him
  // only while he stays at the bottom (a chunk never yanks him out of the history).
  const sentKey = [...messages].reverse().find(m => m.role === 'user' && m.local === 'sending')?.client_key
  const followed = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    const el = list.current
    if (sentKey && followed.current !== sentKey) { followed.current = sentKey; pinned.current = true; setAway(false) }
    if (el && pinned.current) el.scrollTop = el.scrollHeight
    else { keepAnchor(); takeAnchor() }
  }, [messages.length, last?.body, last?.status, last?.meta, sentKey]) // eslint-disable-line react-hooks/exhaustive-deps
  // Anything that changes the height (the keyboard, the composer growing, a T3 card finishing, a photo loading)
  // keeps the newest line in view while Ivan is at the bottom (Sol desk-ui r1 #8; polish review: content too).
  useEffect(() => {
    const el = list.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => { if (pinned.current) el.scrollTop = el.scrollHeight; else { keepAnchor(); takeAnchor() } })
    ro.observe(el)
    if (content.current) ro.observe(content.current)
    return () => ro.disconnect()
  }, [])
  // Reading back: the first row in view and its offset are kept, so growth above it (a card finishing, an image
  // loading, an older answer opening) never moves what Ivan is reading. Safari has no scroll anchoring of its own.
  // The offset is kept relative to the scroller's own top, so the whole layer moving (the keyboard panning it)
  // is not taken for content moving inside it.
  const anchor = useRef<{ el: Element; off: number } | null>(null)
  const keepAnchor = () => {
    const el = list.current, a = anchor.current
    if (!el || pinned.current || !a || !a.el.isConnected) return
    const moved = (a.el.getBoundingClientRect().top - el.getBoundingClientRect().top) - a.off
    if (Math.abs(moved) >= 1) el.scrollTop += moved
  }
  const takeAnchor = () => {
    const el = list.current
    if (!el || pinned.current) { anchor.current = null; return }
    const top = el.getBoundingClientRect().top
    const row = [...el.querySelectorAll('[data-msg]')].find(r => r.getBoundingClientRect().bottom > top + 1)
    anchor.current = row ? { el: row, off: row.getBoundingClientRect().top - top } : null
  }
  const onScroll = () => {
    const el = list.current
    if (!el) return
    pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
    takeAnchor()
    const far = el.scrollHeight - el.scrollTop - el.clientHeight > 400
    if (far !== away) setAway(far)
  }
  const toLatest = () => {
    const el = list.current
    if (!el) return
    pinned.current = true
    setAway(false)
    el.scrollTo({ top: el.scrollHeight, behavior: reducedMotion() ? 'auto' : 'smooth' })
  }
  // Each NEW stored reply is announced once (the log itself stays quiet while it streams, so no partial chunk is
  // read); what was already there on opening is not. The line is cleared and set again, so two replies in the
  // same minute are both announced.
  const [said, setSaid] = useState('')
  const seenReplies = useRef<Set<string> | null>(null)
  // History is what the first SUCCESSFUL read shows (no clocks: a failed read sets nothing). An answer to a
  // message sent from this tab is always announced, even when it lands inside that first read.
  const sentHere = useRef(new Set<string>())
  for (const m of messages) if (m.role === 'user' && m.local && m.client_key) sentHere.current.add(m.client_key)
  // Replies waiting to be announced: kept until the line is actually published, so a second finish before the
  // next frame joins the same announcement instead of cancelling the first.
  const queued = useRef<DeskMessage[]>([])
  const frame = useRef(0)
  // One pending frame across history updates; only leaving the desk cancels it.
  useEffect(() => () => cancelAnimationFrame(frame.current), [])
  const doneKey = messages.filter(m => m.role === 'assistant' && !m.answers && m.status === 'done').map(m => m.id).join(',')
  useEffect(() => {
    if (!desk.loaded) return
    const done = messages.filter(m => m.role === 'assistant' && !m.answers && m.status === 'done')
    const mine = (m: DeskMessage) => !!m.meta.client_key && sentHere.current.has(m.meta.client_key)
    if (!seenReplies.current) {
      if (desk.readFailed || desk.fromCache) return
      seenReplies.current = new Set(done.filter(m => !mine(m)).map(m => m.id))
    }
    // Every reply that is new since the last announcement, even when several land in one update.
    const fresh = done.filter(m => !seenReplies.current!.has(m.id))
    if (!fresh.length) return
    fresh.forEach(m => seenReplies.current!.add(m.id))
    queued.current.push(...fresh)
    if (frame.current) return
    setSaid('')
    frame.current = requestAnimationFrame(() => {
      frame.current = 0
      const all = queued.current.splice(0)
      if (!all.length) return
      const one = all[0]
      setSaid(all.length > 1 ? `${all.length} new messages from the desk.`
        : one.origin === 'proactive' ? 'The desk wrote first.' : one.origin === 't3' ? 'A result came back from T3.' : 'The desk answered.')
    })
  }, [doneKey, desk.loaded, desk.readFailed, desk.fromCache]) // eslint-disable-line react-hooks/exhaustive-deps
  let day = ''
  let prevRole: DeskMessage['role'] | null = null
  // Ask again's question row is not shown again (its new answer says "Asked again"); a failed one is, with its Retry.
  const shown = messages.filter(m => !(m.role === 'user' && m.meta.regen_of && (!m.local || m.local === 'sending')))
  return (
    <div className="dk-body">
      <div ref={list} className="dk-list" data-desk-list onScroll={onScroll} role="log" aria-live="off" aria-label="Conversation with the desk">
        <div ref={content} className="dk-flow">
          {messages.length === 0 && (desk.loaded
            ? desk.readFailed
              // A failed first read with nothing saved is never shown as a fresh, empty desk.
              ? <div className="dk-empty dk-empty-off" role="alert"><p>Could not read the desk. Your messages are safe on the server.</p><button type="button" className="dk-pill" onClick={desk.reload}>Try again</button></div>
              : <Hero busy={locked} onPick={t => desk.send(t)} />
            : <div className="dk-empty" aria-busy="true"><span className="dk-typing"><i /><i /><i /></span>Reading the desk</div>)}
          {shown.map((m, i) => {
            const d = warsawDayWord(m.created_at)
            const head = d !== day ? <div className="dk-day" key={`d-${d}`}><span>{d}</span></div> : null
            const fresh = !!head || prevRole !== m.role
            day = d
            prevRole = m.role
            return [head, <Row key={m.answers ? `a-${m.answers}` : m.id} m={m} desk={desk} fresh={fresh} locked={locked}
              recent={i >= shown.length - 4} />]
          })}
        </div>
      </div>
      <div className="dk-sr" role="status" aria-live="polite">{said}</div>
      {/* In its own lane under the conversation, never over it: nothing it covers can be a held change's Undo. */}
      {away && <div className="dk-jumpbar"><button type="button" className="dk-jump" onClick={toLatest}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M6 13l6 6 6-6" /></svg>Latest
      </button></div>}
    </div>
  )
}

function Hero({ busy, onPick }: { busy: boolean; onPick: (t: string) => void }) {
  return (
    <div className="dk-hero" data-desk-hero>
      <Mark />
      <h2>What are we posting?</h2>
      <p>I know your week, your drafts and your calls. Ask anything. A change to a post waits for your tap.</p>
      <div className="dk-starters">
        {STARTERS.map(t => <button key={t} type="button" disabled={busy} onClick={() => onPick(t)}>{t}</button>)}
      </div>
    </div>
  )
}

/** Long answers outside the last few messages show a preview: their first paragraphs (whole, readable, focusable)
 *  up to about FOLD_AT characters, then Show all. The key is a real disclosure (aria-expanded) and an opened answer
 *  stays open. */
const FOLD_AT = 720
const opened = new Set<string>()
/** Markdown blocks: split on blank lines, except inside a ``` or ~~~ fence. */
function blocks(text: string): string[] {
  const out: string[] = []
  let cur: string[] = [], fence: string | null = null
  for (const line of text.split('\n')) {
    const f = /^\s*(```|~~~)/.exec(line)?.[1]
    if (f) fence = fence === f ? null : fence ?? f
    if (!fence && !f && !line.trim()) { if (cur.length) out.push(cur.join('\n')); cur = []; continue }
    cur.push(line)
  }
  if (cur.length) out.push(cur.join('\n'))
  return out
}
function preview(text: string): { text: string; more: boolean } {
  const all = blocks(text)
  const kept: string[] = []
  let n = 0
  for (const b of all) {
    if (kept.length && n + b.length > FOLD_AT * 0.6) break
    kept.push(b); n += b.length
  }
  return { text: kept.join('\n\n'), more: kept.length < all.length }
}
function Body({ id, text, recent }: { id: string; text: string; recent: boolean }) {
  const [open, setOpen] = useState(() => opened.has(id))
  const pre = !recent && text.length > FOLD_AT ? preview(text) : null
  const long = !!pre?.more
  const fold = long && !open
  const toggle = () => { const next = !open; if (next) opened.add(id); else opened.delete(id); setOpen(next) }
  return (
    <div className="dk-text-w">
      <div className={`dk-text${fold ? ' dk-fold' : ''}`} id={`dk-t-${id}`}>
        <Markdown text={fold && pre ? pre.text : text} />
      </div>
      {long && <button type="button" className="dk-more" aria-expanded={open} aria-controls={`dk-t-${id}`} onClick={toggle}>{open ? 'Show less' : 'Show all'}</button>}
    </div>
  )
}

/** Copy the answer's text (the markdown as written), with a moment of "Copied". */
/** Under an answer: Copy for an answer worth copying, and Ask again on the newest plain answer. */
function AnsKeys({ copy, again, locked }: { copy: string | null; again: (() => void) | null; locked: boolean }) {
  return (
    <div className="dk-ans-keys">
      {copy && <CopyKey text={copy} />}
      {again && <button type="button" className="dk-copy" disabled={locked} onClick={again} aria-label="Ask the same question again">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3" /><path d="M19.5 4.5v4h-4" /></svg>
        <span>Ask again</span>
      </button>}
    </div>
  )
}

function CopyKey({ text }: { text: string }) {
  const [done, setDone] = useState<'ok' | 'no' | null>(null)
  useEffect(() => {
    if (!done) return
    const t = window.setTimeout(() => setDone(null), 1600)
    return () => window.clearTimeout(t)
  }, [done])
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setDone('ok') } catch { setDone('no') }
  }
  return (
    <button type="button" className="dk-copy" onClick={() => void copy()} aria-label={done === 'ok' ? 'Copied' : 'Copy the answer'}>
      {done === 'ok'
        ? <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
        : <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8.5" y="8.5" width="11" height="11" rx="2.5" /><path d="M15.5 5.5h-8a2 2 0 0 0-2 2v8" /></svg>}
      <span>{done === 'ok' ? 'Copied' : done === 'no' ? 'Could not copy' : 'Copy'}</span>
    </button>
  )
}

function Byline({ m, live, again }: { m: DeskMessage; live?: boolean; again?: boolean }) {
  const note = again ? 'Asked again' : ORIGIN_NOTE[m.origin]
  return (
    <div className={`dk-by${live ? ' dk-by-live' : ''}`}>
      <Mark /><b>Desk</b>{note && <span>{note}</span>}{!live && <time>{warsawHm(m.created_at)}</time>}
    </div>
  )
}

/** A turn with change cards: the cards say their own part, live. Beside them the app shows only the server's
 *  notes (meta.notes: the lines that are no card, such as a post it could not match or a could-not-save notice).
 *  A row from before notes existed shows its cards alone: its body is the cards' old receipts, which go stale
 *  when a card later changes (every such row is a test row). */
function bodyBesideCards(m: DeskMessage): string {
  if (!m.meta.actions?.length) return m.body
  return Array.isArray(m.meta.notes) ? m.meta.notes.filter(n => typeof n === 'string' && n.trim()).join('\n\n') : ''
}

export function DraftCard({ d }: { d: DeskDraftCard }) {
  const when = d.scheduled_at
  const status = /sched|queue/i.test(d.status) ? 'Scheduled' : /post|publish/i.test(d.status) ? 'Posted' : /review/i.test(d.status) ? 'In review'
    : /approved/i.test(d.status) ? 'Approved' : /error/i.test(d.status) ? 'Needs a look' : d.status
  const inner = <>
      <div className={`dk-date${when ? '' : ' dk-date-none'}`} aria-hidden="true">
        {when ? <><small>{warsawDow(when)}</small><b>{warsawDm(when).split(' ')[0]}</b></> : <small>No date</small>}
      </div>
      <div className="dk-card-t">
        <b>{d.first_line}</b>
        <small><span className={`dk-st dk-st-${status.toLowerCase().replace(/\s+/g, '-')}`}>{status}</span>{when ? ` ${warsawDm(when)}, ${warsawHm(when)}` : ''}</small>
      </div>
    </>
  // A card with the draft's id opens it in Content (the post window); an older card without one only shows it.
  return d.id
    ? <a className="dk-card dk-card-go" data-draft={d.id} href={dHash('content', 'now', { draft: d.id, lane: 'ivan' })} aria-label={`Open the post: ${d.first_line}`}>
        {inner}<svg className="dk-card-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
      </a>
    : <div className="dk-card" data-draft={d.handle}>{inner}</div>
}

/** A sent photo: tap opens it whole in a new tab; a photo that does not load says so. */
function SentPhoto({ url }: { url: string }) {
  const [bad, setBad] = useState(false)
  if (bad) return <span className="dk-photo dk-photo-bad">Photo did not load</span>
  return (
    <a className="dk-photo-a" href={url} target="_blank" rel="noreferrer" aria-label="Open the photo you sent">
      <img className="dk-photo" src={url} alt="" width={160} height={160} onError={() => setBad(true)} />
    </a>
  )
}

// A long list of choices shows this many first, then "Show N more".
const CHIPS_SHOWN = 6
function Chips({ chips, locked, onPick }: { chips: { send: string }[]; locked: boolean; onPick: (t: string) => void }) {
  const [all, setAll] = useState(false)
  const shown = all ? chips : chips.slice(0, CHIPS_SHOWN)
  return (
    <div className="dk-chips">
      {shown.map(c => <button key={c.send} type="button" className="dk-pill dk-chip" disabled={locked} onClick={() => onPick(c.send)}>{c.send}</button>)}
      {chips.length > CHIPS_SHOWN && !all && <button type="button" className="dk-pill dk-quiet" onClick={() => setAll(true)}>Show {chips.length - CHIPS_SHOWN} more</button>}
    </div>
  )
}

function Row({ m, desk, fresh, locked, recent }: {
  m: DeskMessage; desk: DeskHandle; fresh: boolean; locked: boolean; recent: boolean
}) {
  if (m.role === 'user') {
    // Stored, but its answer has not arrived: Check again and a same-key Retry stay until it does.
    const waiting = desk.awaitingAnswer(m)
    const trouble = m.local === 'failed' || m.local === 'unconfirmed' || waiting || m.mismatch
    return (
      <div className={`dk-me${m.local === 'failed' ? ' dk-failed' : ''}${fresh ? ' dk-fresh' : ''}`} data-msg={m.id}>
        {m.meta.attachments?.filter(a => a.kind === 'photo').map(a => <SentPhoto key={a.url} url={a.url} />)}
        {m.body && <div className="dk-me-t">{m.body}</div>}
        <small className={trouble ? 'dk-warn' : undefined}>
          {m.meta.voice ? 'Voice · ' : ''}{m.local === 'sending' ? 'Sending' : m.local === 'failed' ? (m.error ?? 'Not sent') : m.local === 'unconfirmed' ? (m.error ?? 'Not confirmed: the app could not check.') : waiting ? 'No answer yet.' : warsawHm(m.created_at)}
        </small>
        {trouble && <div className="dk-me-keys">
          {(m.local === 'unconfirmed' || waiting || m.mismatch) && <button type="button" className="dk-pill" onClick={desk.reload}>Check again</button>}
          {/* Retry always resends under the ORIGINAL client_key: the server answers a known key idempotently
              (its stored answer, still working, or key_mismatch), so a send can never run twice (Sol desk-ui
              r3 #4, r4 #2, r6 #2). A refused key (key_mismatch) is never resent: Edit and send only. */}
          {(m.local === 'failed' || m.local === 'unconfirmed' || waiting) && !m.mismatch && <button type="button" className="dk-pill" disabled={locked} onClick={() => desk.retry(m)}>Retry</button>}
          {m.mismatch && <button type="button" className="dk-pill" onClick={() => desk.editAndSend(m)}>Edit and send</button>}
        </div>}
      </div>
    )
  }
  if (m.answers) {
    // The reserved answer bubble: it exists at its minimum height before a token lands.
    if (m.status === 'error') return <FailedAnswer m={m} text={m.error ?? 'The desk did not answer.'} desk={desk} />
    return (
      <div className="dk-ans dk-streaming" data-msg={m.id} data-streaming aria-busy="true">
        <Byline m={m} live again={!!desk.messages.find(x => x.role === 'user' && x.client_key === m.answers)?.meta.regen_of} />
        {m.body
          ? <div className="dk-text"><Markdown text={m.body} caret /></div>
          : <span className="dk-typing" aria-label="The desk is answering"><i /><i /><i /><em>Reading your week</em></span>}
      </div>
    )
  }
  if (m.status === 'error') return <FailedAnswer m={m} text={m.body || 'The desk could not answer just now.'} desk={desk} />
  const again = !!m.meta.regen_of
  const byline = fresh || again || m.origin !== 'desk'
  const body = bodyBesideCards(m)
  // Copy is for answers worth copying: not a one-line note that sits on a change card.
  const copy = !!body && body.length >= 60 && !m.meta.actions?.length ? body : null
  const askAgain = desk.canAskAgain(m) ? () => desk.askAgain(m) : null
  return (
    <div className={`dk-ans${m.origin === 'proactive' ? ' dk-pro' : ''}${byline ? '' : ' dk-cont'}`} data-msg={m.id}>
      {byline && <Byline m={m} again={again} />}
      {!!body && <Body id={m.id} text={body} recent={recent} />}
      {m.meta.stopped && <small className="dk-ans-note">Stopped. Nothing was changed.</small>}
      {!!m.meta.drafts?.length && <div className="dk-cards">{m.meta.drafts.map(d => <DraftCard key={d.id ?? d.handle} d={d} />)}</div>}
      {m.meta.actions?.map(a => <ActionRow key={a.id} a={a} at={m.created_at} desk={desk} />)}
      {m.meta.t3_job && <T3Card job={desk.jobs[m.meta.t3_job.id]} fallback={m.meta.t3_job} />}
      {(copy || askAgain) && <AnsKeys copy={copy} again={askAgain} locked={locked} />}
      {!!m.meta.chips?.length && <Chips chips={m.meta.chips} locked={locked} onPick={t => desk.send(t, { chip: true })} />}
    </div>
  )
}


const SETTLED_NOTE: Record<string, string> = {
  hold_expired: 'Too late to do it from here. Ask again if you still want it.',
}
// A refusal with no sentence from the server (an older function): plain words, never a raw code.
const OP_NOTE: Record<string, string> = {
  changed_since: 'It was changed again since, so I left it as it is.',
  in_queue: 'It is in the queue now. Move it in the calendar.',
  too_late: 'Its old time is under 15 minutes away or past, so I left the post as it is now.',
  slot_taken: 'Its old slot is not free any more, so I left the post as it is now.',
  undo_failed: 'The undo did not go through, so I left it as it is.',
  busy: 'It is running right now. Check again in a minute.',
}
// After the countdown the server commits within about half a second; the row says so for this long
// before it offers "Do it now" (the server's answer normally lands by realtime first).
const FINISH_GRACE_MS = 4000

/**
 * A failed answer, stored or live, whatever its side_effects: the note says what the server recorded,
 * and the only actions are Check again (a re-read) and Edit and send (the question's text goes into
 * the composer; only Ivan's own Send makes a new message with a new key). Nothing here ever sends
 * (Sol desk-ui r6 #2/#3).
 */
function FailedAnswer({ m, text, desk }: { m: DeskMessage; text: string; desk: DeskHandle }) {
  return (
    <div className="dk-ans dk-ans-err" data-msg={m.id} role="alert">
      <div className="dk-err-t"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5.5M12 16.2v.3" /></svg><p>{text}</p></div>
      <small>{m.meta.side_effects === 'none' ? 'Nothing was changed.' : 'Check Review before repeating.'}</small>
      <div className="dk-me-keys">
        <button type="button" className="dk-pill" onClick={desk.reload}>Check again</button>
        {desk.canRetry(m) && <button type="button" className="dk-pill" onClick={() => desk.editAndSend(m)}>Edit and send</button>}
      </div>
    </div>
  )
}

/** Nothing covers or clips the button: a grid of points every 4 px over the whole pill (inside its rounded ends)
 *  all hit it (or a child of it), so even a small cover between the old sample points counts as not visible. */
function undoUncovered(b: HTMLElement): boolean {
  const r = b.getBoundingClientRect()
  if (r.width <= 2 || r.height <= 2) return false
  const rad = Math.min(r.height / 2, parseFloat(getComputedStyle(b).borderTopLeftRadius) || 0)
  const STEP = 4
  for (let y = r.top + 1; y <= r.bottom - 1; y += STEP) {
    // Inside the rounded ends: how far in from each side the pill's edge sits on this row.
    const dy = Math.max(0, Math.abs(y - (r.top + r.height / 2)) - (r.height / 2 - rad))
    const inset = rad - Math.sqrt(Math.max(0, rad * rad - dy * dy)) + 1
    for (let x = r.left + inset; x <= r.right - inset; x += STEP) {
      const hit = document.elementFromPoint(x, y)
      if (!hit || (hit !== b && !b.contains(hit))) return false
    }
  }
  return true
}

export function ActionRow({ a, desk }: { a: DeskAction; at: string; desk: Pick<DeskHandle, 'act' | 'refresh'> }) {
  useSyncExternalStore(actionStore.subscribe, actionStore.version, actionStore.version)
  useSyncExternalStore(heldSeenStore.subscribe, heldSeenStore.version, heldSeenStore.version)
  const isHeld = a.state === 'held'
  // held_seen (Sol desk-ui r5 U1): the hold is reported seen only when its Undo button ITSELF is fully
  // visible (IntersectionObserver threshold 1.0), not covered (every corner and the centre hit the
  // button), enabled, and the tab is visible. The server arms the commit timer from that moment.
  // Without the means to verify it (no IntersectionObserver or elementFromPoint), held_seen is never
  // sent: the hold stays manual, with Undo and "Do it now" and no countdown.
  const [undoEl, setUndoEl] = useState<HTMLButtonElement | null>(null)
  const tapped = actionStore.undoTapped(a.id)
  useEffect(() => {
    const known = heldSeenStore.get(a.id)
    // A pending report still installs the observer (the store dedupes; a later failure then has a retry).
    if (!isHeld || !undoEl || tapped || (known && known.state !== 'failed' && known.state !== 'pending')) return
    if (typeof IntersectionObserver === 'undefined' || typeof document.elementFromPoint !== 'function') return
    let full = false
    const tryReport = () => {
      if (full && document.visibilityState === 'visible' && !actionStore.undoTapped(a.id) && undoEl.isConnected && !undoEl.disabled && undoUncovered(undoEl)) reportHeldSeen(a.id)
    }
    const io = new IntersectionObserver(entries => {
      const e = entries[entries.length - 1]
      full = !!e && e.isIntersecting && e.intersectionRatio >= 1
      tryReport()
    }, { threshold: 1 })
    io.observe(undoEl)
    // A tab return never trusts the last observation (layout may have moved while hidden): it drops it,
    // discards any entry still queued for the callback (takeRecords), and re-observes, so only a FRESH
    // entry with ratio 1 can report (Sol desk-ui r6 #4, r7 P2).
    const onVis = () => {
      full = false
      if (document.visibilityState !== 'visible') return
      heldSeenTabBack()
      io.takeRecords()
      io.unobserve(undoEl)
      io.observe(undoEl)
    }
    document.addEventListener('visibilitychange', onVis)
    // A cover that goes away (a sheet closing, the keyboard dropping) changes no intersection, so while the
    // button is fully in view the check runs again every 600 ms, through a slow request, until the sighting is
    // recorded. A failed report is sent again only after a growing pause (heldSeen.ts: 2 s up to a minute).
    const again = window.setInterval(() => {
      const st = heldSeenStore.get(a.id)?.state
      if (st === 'armed' || st === 'manual' || st === 'settled') { window.clearInterval(again); return }
      if (full && st !== 'pending') tryReport()
    }, 600)
    return () => { io.disconnect(); window.clearInterval(again); document.removeEventListener('visibilitychange', onVis) }
  }, [isHeld, a.id, undoEl, tapped])
  const seen = heldSeenStore.get(a.id)
  // The countdown is display only and runs to the server's hold_until: the SERVER commits then, unless
  // Undo wins first. Without a deadline from the server there is no countdown, only the buttons.
  const until = seen?.state === 'armed' ? seen.until : null
  const settledOnServer = seen?.state === 'settled'
  // Read the row back once when the server says it is no longer held (refresh is a stable callback).
  const refresh = desk.refresh
  useEffect(() => { if (settledOnServer && isHeld) void refresh() }, [settledOnServer, isHeld, refresh])
  const [now, setNow] = useState(() => Date.now())
  // The clock restarts when the server's deadline arrives, so the first frame never shows a stale count.
  useEffect(() => { if (until !== null) setNow(Date.now()) }, [until])
  const busy = actionStore.inFlight(a.id)
  // A failed op's note shows only while the row is still in the state that op applies to: once the
  // read-back shows the server settled it, the stored state speaks for itself.
  const lastFail = actionStore.failed(a.id)
  const failed = lastFail && (lastFail.op === 'undo' ? a.state === 'done' : a.state === 'held') ? lastFail : undefined
  const held = a.state === 'held'
  const counting = held && until !== null && !busy && !failed && !tapped && now < until
  const finishing = held && until !== null && !busy && !failed && !tapped && !counting && now < until + FINISH_GRACE_MS
  useEffect(() => {
    if (!(counting || finishing)) return
    const t = window.setInterval(() => setNow(Date.now()), 250)
    return () => window.clearInterval(t)
  }, [counting, finishing])
  const left = counting ? Math.max(1, Math.ceil(((until ?? now) - now) / 1000)) : 0
  const go = async (kind: 'undo' | 'commit' | 'cancel') => {
    if (actionStore.inFlight(a.id)) return
    // Undo on a held action: recorded BEFORE the request, so no held_seen can follow it (r6 #1).
    if (kind === 'cancel') actionStore.markUndoTapped(a.id)
    if (!actionStore.start(a.id, kind)) return
    // A rejected call counts as a failed one: the in-flight state is always cleared (Sol desk-ui r4 #3).
    const r = await desk.act(kind, a.id).catch((): { ok: false; error: string; detail?: string } => ({ ok: false, error: 'No connection.' }))
    // A lost race ('not_held' / 'nothing_to_undo') means the server already settled it: the row is read
    // back and shows that state, never an error. Any other failure (or a 15 s timeout) clears the
    // in-flight state and offers the action again AT ONCE ("Try Undo again"), while the row is read back
    // in the background: a repeat cancel is safe, the server's compare-and-set decides (Sol desk-ui r5 U2).
    const settled = r.ok || r.error === 'not_held' || r.error === 'nothing_to_undo'
    if (settled) { actionStore.finish(a.id); return }
    const error = r.error === 'timeout' ? 'No answer from the desk.' : r.detail ?? SETTLED_NOTE[r.error ?? ''] ?? OP_NOTE[r.error ?? '']
      ?? (r.error && /\s/.test(r.error) ? r.error : 'That did not go through.')
    actionStore.finish(a.id, { op: kind, error })
    void desk.refresh()
  }
  const waiting = held && !counting && !finishing && !busy
  const expired = failed?.error === SETTLED_NOTE.hold_expired
  // The server's sentence, cleaned; the eyebrow already names the state, so a stated label gets no prefix.
  const clean = cleanLabel(a.label, a.target)
  const shown = clean.text
  const say = (word: string) => (clean.stated ? clean.text : `${word}: ${clean.text}`)
  const stateWord = a.state === 'done' ? 'Done' : held ? (counting ? 'Doing it soon' : finishing || busy === 'commit' ? 'Doing it' : busy === 'cancel' ? 'Cancelling' : 'Waiting for your tap')
    : a.state === 'committing' ? 'Doing it' : a.state === 'undoing' ? 'Undoing' : a.state === 'undone' ? 'Undone' : a.state === 'cancelled' ? 'Cancelled'
    : a.state === 'failed' ? 'Failed' : 'Not confirmed'
  return (
    <div className={`dk-act dk-act-${a.state}${counting ? ' dk-act-counting' : ''}`} data-action={a.id} data-state={a.state} data-seen={seen?.state}>
      <div className="dk-act-eye"><i aria-hidden="true" />{counting ? <>Doing it in <b className="dk-count">{left}s</b></> : stateWord}</div>
      <span className="dk-act-t">
        <span className="dk-act-l">
          {held && busy === 'commit' && <>Doing it: {shown}</>}
          {held && busy === 'cancel' && <>Cancelling: {shown}</>}
          {(counting || waiting) && <>{shown}</>}
          {finishing && <>Doing it: {shown}</>}
          {a.state === 'committing' && <>Doing it: {shown}</>}
          {a.state === 'undoing' && <>Undoing: {shown}</>}
          {a.state === 'done' && <>{say('Done')}</>}
          {a.state === 'undone' && <>{say('Undone')}</>}
          {a.state === 'cancelled' && <>{say('Cancelled')}</>}
          {a.state === 'failed' && <>{say('Failed')}{a.detail ? `. ${a.detail}` : ''}</>}
          {a.state === 'unconfirmed' && <>{say('Not confirmed')}. The writer may be running, check Review in a few minutes.</>}
        </span>
        {/* The post this card changes. While it waits for the tap: the whole opener and the server's own reference,
            so two look-alike posts can never be told apart only by a clipped line. */}
        {a.target && <small className={`dk-act-post${held ? ' dk-act-post-full' : ''}`}>
          {(labelRef(a.label) || (a.target.handle && a.target.handle !== '#target')) && <span className="dk-h">{labelRef(a.label) ? `ref ${labelRef(a.label)}` : a.target.handle}</span>}{' '}{a.target.first_line}
        </small>}
        {/* The server's note on this change (a duplicate, a write it could not record): on the card, every state. */}
        {a.detail && a.state !== 'failed' && !/^[a-z_]+$/.test(a.detail) && <small className="dk-act-note">{a.detail}</small>}
        {failed && <small className="dk-warn" role="alert">{failed.error}</small>}
      </span>
      {(a.state === 'done' && a.undo) || (held && !busy) ? <div className="dk-act-keys">
        {/* "Do it now" first and filled: it is the one tap that makes a held change happen. */}
        {held && !busy && !expired && <button type="button" className="dk-pill dk-go" onClick={() => go('commit')}>Do it now</button>}
        {/* Undo on EVERY idle held row: during the countdown, while the server commits, and on a held row
            seen later (a reopened desk). The server's compare-and-set decides who wins (Sol desk-ui r4 #1). */}
        {held && !busy && <button ref={setUndoEl} type="button" className="dk-pill" onClick={() => go('cancel')}>{failed?.op === 'cancel' || tapped ? 'Try Undo again' : 'Undo'}</button>}
        {a.state === 'done' && a.undo && <button type="button" className="dk-pill dk-quiet" disabled={!!busy} onClick={() => go('undo')}>{failed?.op === 'undo' ? 'Try Undo again' : 'Undo'}</button>}
      </div> : null}
    </div>
  )
}

function T3Card({ job, fallback }: { job?: T3Job; fallback: { id: string; status: T3Job['status']; title: string; link?: string | null } }) {
  const status = job?.status ?? fallback.status
  const link = job?.t3_link ?? fallback.link ?? null
  const liveNow = T3_LIVE.has(status)
  return (
    <div className={`dk-t3${liveNow ? ' dk-live' : ''}${status === 'failed' || status === 'stalled' ? ' dk-t3-bad' : ''}`} data-t3={fallback.id} data-status={status}>
      <div className="dk-t3-top">
        <span className="dk-t3-s">{liveNow && <i aria-hidden="true" />}{T3_LABEL[status]}</span>
        <span className="dk-t3-k">T3 cloud</span>
      </div>
      <b>{job?.title ?? fallback.title}</b>
      {job?.result_summary && status === 'done' && <small>{job.result_summary}</small>}
      {link && <a className="dk-pill" href={link} target="_blank" rel="noreferrer">Open in T3</a>}
    </div>
  )
}
