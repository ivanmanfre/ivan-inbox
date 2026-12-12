import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { JSX } from 'react'
import { DIcon } from '../ui/icons'
import { Btn } from '../ui/Key'
import { Skeleton } from '../ui/states'
import {
  OWED_BY_LABEL, STATUS_LABEL, ageLabel, confidenceNote, copyForPass, dayLabel, metaLine, proofLine, rowThumb, statusText, statusTone,
} from './deskModel'
import { clock, length, openLabel, thumbUrl, watchUrl } from './model'
import { NoteReader } from './NoteReader'
import type { CardCheck, CardDetail, CardItem, LoadCard, LoadNoteBody, NoteAsk } from './types'
import './pane.css'

// D · Intel · the card pane. In reading order: the idea, the verdict with its date and reason, what the
// source says, what to try, the quote and the proof, earlier checks, then the notes and the source link. It draws the inside of the pane only: the shell owns the aside or the Sheet.

export type CardPaneProps = {
  id: string
  layout: 'desktop' | 'phone'
  loadCard: LoadCard
  loadNote: LoadNoteBody
  onClose: () => void
  onCopy: (text: string, toast: string) => void
}

type State = { phase: 'loading' } | { phase: 'failed' } | { phase: 'ready'; card: CardDetail }
type Reading = { ask: NoteAsk; title: string }

const has = (v: string | null | undefined): v is string => typeof v === 'string' && v.trim().length > 0

/** The nearest box that scrolls: the shell's aside on Mac, the Sheet body on phone. */
function scroller(from: HTMLElement | null): HTMLElement | null {
  for (let el = from?.parentElement ?? null; el; el = el.parentElement) {
    const o = getComputedStyle(el).overflowY
    if (o === 'auto' || o === 'scroll') return el
  }
  return null
}

/** A link out is drawn only for a plain web address, never for a call card, never to the old web dashboard. */
function linkOut(item: CardItem): string | null {
  if (item.kind === 'kyle' || !has(item.url)) return null
  const u = item.url.trim()
  if (!/^https?:\/\/[^\s<>"']+$/i.test(u) || u.toLowerCase().includes('dashboard-v2')) return null
  return u
}

function checkedText(c: CardCheck): string {
  const day = dayLabel(c.checked_at)
  const byRule = c.checked_by === 'rule' || c.confidence === 'rule'
  if (byRule) return `Set by a rule on ${day}. Not checked.`
  const note = confidenceNote(c.confidence)
  return `Checked by ${c.checked_by === 'ivan' ? 'Ivan' : 'Claude'} on ${day}.${note ? ` ${note}` : ''}`
}

function Field({ label, children }: { label: string; children: string }) {
  return <p className="itp-field"><b>{label}</b> {children}</p>
}

/** A text block held to about four lines, with a More key when it runs longer. Where the box cannot be
 *  measured (no layout yet) the length of the text decides. */
function Clamp({ text, className }: { text: string; className: string }) {
  const [open, setOpen] = useState(false)
  const [over, setOver] = useState(() => text.length > 240)
  const ref = useRef<HTMLParagraphElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || open || el.clientHeight === 0) return
    setOver(el.scrollHeight > el.clientHeight + 1)
  }, [text, open])
  return (
    <div className="itp-clamp">
      <p ref={ref} className={`${className}${open ? '' : ' itp-cl'}`}>{text}</p>
      {over && <button type="button" className="itp-more" aria-expanded={open} onClick={() => setOpen(o => !o)}>{open ? 'Less' : 'More'}</button>}
    </div>
  )
}

type FoundProps = { item: CardItem; check: CardCheck | null; nInsights: number; onWriteUp: (() => void) | null }

/** The verdict word, the date and the one-line reason. With no check on file it says only what is known. */
function Found({ item, check, nInsights, onWriteUp }: FoundProps) {
  if (!check) {
    const dropped = item.eff_status === 'dropped'
    const day = item.seen_at ? dayLabel(item.seen_at) : null
    return (
      <>
        {onWriteUp && (
          <>
            <p className="itp-lead">A full write-up exists.</p>
            <button type="button" className="itp-read" onClick={onWriteUp}>Open the write-up</button>
          </>
        )}
        {dropped && <p className="itp-lead">{has(item.drop_reason) ? `Dropped by the feed: ${item.drop_reason}` : 'Dropped by the feed.'}</p>}
        {!dropped && day && onWriteUp && <p className="itp-quiet">Gone through in the pass of {day}.</p>}
        {!dropped && day && !onWriteUp && nInsights > 0 && (
          <p className="itp-lead">Gone through in the pass of {day}. {nInsights === 1 ? 'One note from the read is below.' : `${nInsights} notes from the read are below.`}</p>
        )}
        {!dropped && day && !onWriteUp && nInsights === 0 && <p className="itp-lead">Gone through in the pass of {day}. The finding was not written down then.</p>}
        {!dropped && !day && <p className={onWriteUp ? 'itp-quiet' : 'itp-lead'}>The feed kept this. No pass has looked at it.</p>}
      </>
    )
  }
  return (
    <>
      <p className="itp-vrow">
        <span className={`itp-chip is-${statusTone(item.eff_status)}`}>{statusText(item)}</span>
        <span className="itp-quiet">{checkedText(check)}</span>
      </p>
      <p className="itp-lead">{check.reason}</p>
      {has(check.finding) && <Clamp text={check.finding} className="itp-text" />}
      {has(check.owed) && <Field label={`Owed by ${check.owed_by ? OWED_BY_LABEL[check.owed_by] ?? check.owed_by : 'Claude'}:`}>{check.owed}</Field>}
      {has(check.wake_on) && <Field label="Waits on:">{check.wake_on}</Field>}
      {has(check.line) && <Field label="Line:">{`"${check.line}"`}</Field>}
      {has(check.ivan_quote) && <p className="itp-said">{`"${check.ivan_quote}"`}</p>}
      {item.eff_status === 'dropped' && has(item.drop_reason) && <p className="itp-quiet">Dropped by the feed: {item.drop_reason}</p>}
    </>
  )
}

/** Where the card came from: the source title and the one link out. A video shows its thumbnail. */
function Source({ item }: { item: CardItem }) {
  const href = linkOut(item)
  const isVideo = item.kind === 'youtube'
  const thumb = isVideo && href ? thumbUrl(href) ?? rowThumb(item) : null
  const from = item.watch_from_sec && item.watch_from_sec > 0 ? item.watch_from_sec : null
  const len = isVideo ? length(item.duration_sec) : null
  const label = isVideo && from ? `Watch from ${clock(from)}` : openLabel(item.kind)
  const named = has(item.source_title) && item.source_title !== item.title
  if (!href && !named) return null
  return (
    <section className="itp-sec" aria-label="Source">
      <h3>Source</h3>
      {named && <p className="itp-quiet">{item.source_title}</p>}
      {href && isVideo && (
        <a className="itp-watch" href={watchUrl(href, from)} target="_blank" rel="noreferrer">
          {thumb && <span className="itp-thumb"><img src={thumb} alt="" loading="lazy" /></span>}
          <span className="itp-watch-t"><span className="itp-watch-l">{label}</span>{len && <i>{len}</i>}</span>
        </a>
      )}
      {href && !isVideo && <a className="itp-open" href={href} target="_blank" rel="noreferrer">{openLabel(item.kind)}</a>}
    </section>
  )
}

function PaneFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="d-failed itp-failed" role="alert">
      <DIcon name="alert" />
      <div><p>This card did not load.</p></div>
      <Btn onClick={onRetry} verb="retry">Try again</Btn>
    </div>
  )
}

export default function CardPane(p: CardPaneProps): JSX.Element {
  const { id, layout, loadCard, loadNote, onClose, onCopy } = p
  const [state, setState] = useState<State>({ phase: 'loading' })
  const [reading, setReading] = useState<Reading | null>(null)
  const [tick, setTick] = useState(0)
  const root = useRef<HTMLDivElement>(null)
  const place = useRef(0)

  useEffect(() => {
    let live = true
    setState({ phase: 'loading' })
    setReading(null)
    place.current = 0
    loadCard(id).then(
      card => { if (live) setState(card && Array.isArray(card.checks) ? { phase: 'ready', card } : { phase: 'failed' }) },
      () => { if (live) setState({ phase: 'failed' }) },
    )
    return () => { live = false }
  }, [id, loadCard, tick])

  // The note reader swaps the pane body. Coming back lands on the same scroll place.
  const isReading = reading !== null
  useLayoutEffect(() => {
    const box = scroller(root.current)
    if (box) box.scrollTop = isReading ? 0 : place.current
  }, [isReading])

  // Escape shuts the note reader first, and only then the pane (the shell's or the Sheet's own key).
  useEffect(() => {
    if (!isReading) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      e.stopImmediatePropagation()
      setReading(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [isReading])

  const openNote = (r: Reading) => {
    place.current = scroller(root.current)?.scrollTop ?? 0
    setReading(r)
  }

  const cls = `itp itp-${layout}`
  if (state.phase === 'loading') {
    return (
      <div ref={root} className={cls} data-card={id}>
        <div className="itp-head"><span className="itp-grow" /><button type="button" className="itp-close" onClick={onClose}>Close</button></div>
        <Skeleton lines={7} label="Loading the card" />
      </div>
    )
  }
  if (state.phase === 'failed') {
    return (
      <div ref={root} className={cls} data-card={id}>
        <div className="itp-head"><span className="itp-grow" /><button type="button" className="itp-close" onClick={onClose}>Close</button></div>
        <PaneFailed onRetry={() => setTick(t => t + 1)} />
      </div>
    )
  }
  const { card } = state
  const item = card.item
  if (!item) {
    return (
      <div ref={root} className={cls} data-card={id}>
        <p className="itp-lead itp-gone">This card is not in the feed any more.</p>
        <button type="button" className="itp-close" onClick={onClose}>Close</button>
      </div>
    )
  }
  if (reading) {
    return (
      <div ref={root} className={cls} data-card={id}>
        <NoteReader ask={reading.ask} title={reading.title} load={loadNote} onBack={() => setReading(null)} />
      </div>
    )
  }

  const check = card.checks[0] ?? null
  const earlier = card.checks.slice(1)
  const notes = card.notes ?? []
  const memory = card.memory ?? []
  const segments = (item.segments ?? []).filter(s => s && (s.at || s.who || s.detail || s.call))
  const age = ageLabel(check ? check.checked_at : item.created_at)
  const meta = [metaLine(item), age].filter(Boolean).join(' · ')
  const proof = check ? proofLine(check.proof) : null
  // The first full write-up on file: a stored deep read, or else a linked memory note.
  const deep = notes.find(n => n.kind !== 'insight')
  const writeUp: Reading | null = deep
    ? { ask: { noteId: deep.id }, title: deep.title }
    : memory[0] ? { ask: { memoryPath: memory[0].path }, title: memory[0].title } : null
  const nInsights = notes.filter(n => n.kind === 'insight').length
  const foundHead = check ? 'What the pass found' : item.eff_status === 'dropped' ? 'Dropped' : item.seen_at ? 'The pass' : 'Not checked yet'

  return (
    <div ref={root} className={cls} data-card={id}>
      <header className="itp-head">
        <div className="itp-grow">
          <h2 className="itp-title">{item.title}</h2>
          {meta && <p className="itp-meta">{meta}</p>}
        </div>
        <button type="button" className="itp-close" onClick={onClose}>Close</button>
      </header>

      <section className="itp-sec" aria-label={foundHead}>
        <h3>{foundHead}</h3>
        <Found item={item} check={check} nInsights={nInsights} onWriteUp={!check && writeUp ? () => openNote(writeUp) : null} />
      </section>

      {has(item.what_new) && (
        <section className="itp-sec" aria-label="What it says">
          <h3>What it says</h3>
          <Clamp text={item.what_new} className="itp-idea" />
        </section>
      )}

      {(has(item.try_this) || has(item.applies_to)) && (
        <section className="itp-sec" aria-label="Try">
          <h3>Try</h3>
          {has(item.try_this) && <Clamp text={item.try_this} className="itp-idea" />}
          {has(item.applies_to) && <Field label="Applies to:">{item.applies_to}</Field>}
        </section>
      )}

      {(has(item.quote) || proof) && (
        <section className="itp-sec itp-sec-quiet" aria-label="Quote and proof">
          {has(item.quote) && <p className="itp-said">{`"${item.quote}"`}</p>}
          {proof && <Field label="Proof:">{proof}</Field>}
        </section>
      )}

      {earlier.length > 0 && (
        <section className="itp-sec" aria-label="Earlier checks">
          <h3>Earlier checks <i>{earlier.length}</i></h3>
          <ul className="itp-checks">
            {earlier.map(c => (
              <li key={c.id}>
                <p><span className="itp-at">{dayLabel(c.checked_at)}</span> <b>{STATUS_LABEL[c.status] ?? c.status}</b> {c.reason}</p>
                {has(c.owed) && <p className="itp-quiet">Owed by {c.owed_by ? OWED_BY_LABEL[c.owed_by] ?? c.owed_by : 'Claude'}: {c.owed}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {segments.length > 0 && (
        <section className="itp-sec" aria-label="Moments weighed">
          <h3>Moments weighed</h3>
          <ul className="itp-checks">
            {segments.map((s, i) => (
              <li key={i}>
                <p>
                  {has(s.at) && <span className="itp-at">{s.at}</span>} {has(s.who) && <b>{s.who}</b>} {s.detail}
                </p>
                {has(s.call) && <p className="itp-quiet">{s.call}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {notes.length + memory.length > 0 && (
        <section className="itp-sec" aria-label="Notes">
          <h3>Notes <i>{notes.length + memory.length}</i></h3>
          <ul className="itp-notes">
            {notes.map(n => n.kind === 'insight' ? (
              <li key={n.id}>
                <p className="itp-note-top">
                  {has(n.at_label) && <span className="itp-at">{n.at_label}</span>}
                  {n.tag && <span className="itp-tag">{n.tag}</span>}
                  <b>{n.title}</b>
                </p>
                {has(n.body) && <Clamp text={n.body} className="itp-text" />}
                {has(n.why) && <p className="itp-quiet">{n.why}</p>}
              </li>
            ) : (
              <li key={n.id}>
                <p className="itp-note-top"><b>{n.title}</b><span className="itp-at">about {Math.max(1, Math.round(n.chars / 1000))} min read</span></p>
                <button type="button" className="itp-read" onClick={() => openNote({ ask: { noteId: n.id }, title: n.title })}>Read the full write-up</button>
              </li>
            ))}
            {memory.map(m => (
              <li key={m.path}>
                <p className="itp-note-top"><b>{m.title}</b></p>
                <button type="button" className="itp-read" onClick={() => openNote({ ask: { memoryPath: m.path }, title: m.title })}>Read the full write-up</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <Source item={item} />

      <footer className="itp-foot">
        <Btn onClick={() => onCopy(copyForPass([item]), 'Copied 1 card.')} verb="copy">Copy for Claude</Btn>
      </footer>
    </div>
  )
}
