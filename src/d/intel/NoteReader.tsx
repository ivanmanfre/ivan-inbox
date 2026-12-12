import { useEffect, useMemo, useState } from 'react'
import type { JSX, ReactNode } from 'react'
import { DIcon } from '../ui/icons'
import { Btn } from '../ui/Key'
import { Skeleton } from '../ui/states'
import type { LoadNoteBody, NoteAsk, NoteBody } from './types'
import './pane.css'

// D · Intel · the note reader. A stored write-up or a linked memory note, as text.
// No markdown library and no raw HTML: the text is cut into headings, lists, rules, quotes, boxed blocks
// and paragraphs by hand, and every piece is a plain React node. Code fences, tables and drawn diagrams keep
// their own spacing in a box that scrolls sideways by itself. Anything else stays as it was written.

export type NoteReaderProps = { ask: NoteAsk; title: string; load: LoadNoteBody; onBack: () => void }

type Block =
  | { t: 'h'; level: 2 | 3 | 4; text: string }
  | { t: 'ul' | 'ol'; items: string[] }
  | { t: 'pre'; text: string }
  | { t: 'quote'; text: string }
  | { t: 'hr' }
  | { t: 'p'; text: string }

/** A first render draws about this much text. The rest waits for one key, so a very long note opens at once. */
const FIRST_CHARS = 24_000

/** Only a plain web address becomes a link. Nothing else can reach an href. */
function safeHref(url: string): string | null {
  const u = url.trim()
  if (!/^https?:\/\/[^\s<>"']+$/i.test(u)) return null
  if (u.toLowerCase().includes('dashboard-v2')) return null
  return u
}

const same = (a: string, b: string) => a.replace(/[*_`#]/g, '').trim().toLowerCase() === b.replace(/[*_`#]/g, '').trim().toLowerCase()
/** A table row, or a line of a drawn diagram (box-drawing characters, or +---+ borders). Kept in its own spacing. */
const isBoxed = (line: string) => /^\s*\|.*\|\s*$/.test(line) || /[─-╿←-⇿]{2}|[─-╿].*[─-╿]/.test(line) || /^\s*\+[-=+]{3,}\+?\s*$/.test(line)

/** Cuts note text into blocks. Never throws. */
function noteBlocks(body: string, title: string): Block[] {
  let text = body.replace(/\r\n?/g, '\n')
  // A memory note can open with a front matter block (key: value lines between two rules). It is file plumbing,
  // not the note. A note that merely opens with a rule keeps all of its text.
  const fm = text.match(/^---\n([\s\S]*?)\n---\n?/)
  if (fm && /^[\w-]+:/.test(fm[1])) text = text.slice(fm[0].length)
  const out: Block[] = []
  const lines = text.split('\n')
  let para: string[] = []
  const flush = () => { if (para.length) { out.push({ t: 'p', text: para.join('\n') }); para = [] } }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (/^\s*(```|~~~)/.test(line)) {
      flush()
      const buf: string[] = []
      i++
      while (i < lines.length && !/^\s*(```|~~~)/.test(lines[i])) { buf.push(lines[i]); i++ }
      out.push({ t: 'pre', text: boxed(buf, false) })
      continue
    }
    if (isBoxed(line)) {
      flush()
      const buf: string[] = [line]
      while (i + 1 < lines.length && isBoxed(lines[i + 1])) { i++; buf.push(lines[i]) }
      out.push({ t: 'pre', text: boxed(buf, /^\s*\|/.test(line)) })
      continue
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); out.push({ t: 'hr' }); continue }
    const h = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/)
    if (h) {
      flush()
      // The note's own first heading often repeats the title drawn above it.
      if (out.length === 0 && same(h[2], title)) continue
      out.push({ t: 'h', level: h[1].length <= 1 ? 2 : h[1].length === 2 ? 3 : 4, text: h[2] })
      continue
    }
    const li = line.match(/^\s*(?:([-*+])|(\d{1,3})[.)])\s+(.+)$/)
    if (li) {
      flush()
      const t = li[1] ? 'ul' : 'ol'
      const last = out[out.length - 1]
      if (last && last.t === t) last.items.push(li[3])
      else out.push({ t, items: [li[3]] })
      continue
    }
    const q = line.match(/^\s*>\s?(.*)$/)
    if (q) {
      flush()
      const last = out[out.length - 1]
      if (last && last.t === 'quote') last.text += `\n${q[1]}`
      else out.push({ t: 'quote', text: q[1] })
      continue
    }
    if (!line.trim()) { flush(); continue }
    para.push(line)
  }
  flush()
  return out
}

/** A boxed block as it is drawn: the shared indent goes (a block nested in a list), and a table loses the bold and
 *  code marks that only add noise between its pipes. A fenced block is never reworded. */
function boxed(lines: string[], table: boolean): string {
  const pad = Math.min(...lines.filter(l => l.trim()).map(l => l.match(/^[ \t]*/)?.[0].length ?? 0), 99)
  const cut = lines.map(l => l.slice(Math.min(pad, l.length)))
  return (table ? cut.map(l => l.replace(/\*\*|`/g, '')) : cut).join('\n')
}

const blockChars = (b: Block): number => ('items' in b ? b.items.reduce((n, x) => n + x.length, 0) : 'text' in b ? b.text.length : 1)

// One pass over the text: `code`, **bold**, [label](address), a bare web address, *emphasis*. Each part is bounded by its
// own closing mark on the same line, so the match never runs away on a long note.
const MARK = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>"')\]]+)|\*([^*\s](?:[^*\n]*[^*\s])?)\*/g

/** Text with its marks turned into nodes. A mark that is not safe or not closed stays as the text it was. */
function inline(text: string, key = 'i'): ReactNode[] {
  const out: ReactNode[] = []
  let at = 0
  let n = 0
  for (const m of text.matchAll(MARK)) {
    const start = m.index ?? 0
    const k = `${key}${n++}`
    let node: ReactNode
    let trail = ''
    if (m[1] !== undefined) node = <code key={k}>{m[1]}</code>
    else if (m[2] !== undefined) node = <strong key={k}>{inline(m[2], `${k}-`)}</strong>
    else if (m[6] !== undefined) node = <em key={k}>{inline(m[6], `${k}-`)}</em>
    else {
      const raw = m[4] ?? m[5] ?? ''
      // A full stop or comma after a bare address belongs to the sentence, not to the address.
      trail = m[5] ? (raw.match(/[.,;:!?]+$/)?.[0] ?? '') : ''
      const href = safeHref(trail ? raw.slice(0, -trail.length) : raw)
      if (!href) continue
      node = <a key={k} href={href} target="_blank" rel="noreferrer">{m[3] ?? href}</a>
    }
    if (start > at) out.push(text.slice(at, start))
    out.push(node)
    if (trail) out.push(trail)
    at = start + m[0].length
  }
  if (at < text.length) out.push(text.slice(at))
  return out
}

function NoteFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="d-failed itp-failed" role="alert">
      <DIcon name="alert" />
      <div><p>The note did not load.</p></div>
      <Btn onClick={onRetry} verb="retry">Try again</Btn>
    </div>
  )
}

export function NoteReader(p: NoteReaderProps): JSX.Element {
  const { ask, load, onBack, title } = p
  const noteId = 'noteId' in ask ? ask.noteId : null
  const memoryPath = 'memoryPath' in ask ? ask.memoryPath : null
  const [state, setState] = useState<{ phase: 'loading' | 'failed' | 'missing' } | { phase: 'ready'; note: NoteBody }>({ phase: 'loading' })
  const [tick, setTick] = useState(0)
  const [all, setAll] = useState(false)

  useEffect(() => {
    let live = true
    setState({ phase: 'loading' })
    setAll(false)
    const what: NoteAsk = noteId !== null ? { noteId } : { memoryPath: memoryPath ?? '' }
    load(what).then(
      note => {
        if (!live) return
        // A note that is not on file is said to be missing. It is never drawn as an empty note, and reading
        // again cannot bring it back, so it gets no Try again key.
        setState(!note ? { phase: 'failed' } : note.found ? { phase: 'ready', note } : { phase: 'missing' })
      },
      () => { if (live) setState({ phase: 'failed' }) },
    )
    return () => { live = false }
  }, [load, noteId, memoryPath, tick])

  const body = state.phase === 'ready' ? (state.note.body ?? '') : ''
  const blocks = useMemo(() => noteBlocks(body, title), [body, title])
  // How many blocks the first render draws: up to FIRST_CHARS of text.
  const first = useMemo(() => {
    let chars = 0
    for (let i = 0; i < blocks.length; i++) {
      chars += blockChars(blocks[i])
      if (chars > FIRST_CHARS) return i + 1
    }
    return blocks.length
  }, [blocks])
  const shown = all ? blocks : blocks.slice(0, first)
  const restMin = Math.max(1, Math.round(blocks.slice(first).reduce((n, b) => n + blockChars(b), 0) / 1000))

  return (
    <article className="itp-note" aria-label={title}>
      <div className="itp-note-head">
        <button type="button" className="itp-back" onClick={onBack}>Back to the card</button>
      </div>
      <h2 className="itp-note-title">{title}</h2>
      {state.phase === 'loading' && <Skeleton lines={8} title={false} label="Loading the note" />}
      {state.phase === 'failed' && <NoteFailed onRetry={() => setTick(t => t + 1)} />}
      {state.phase === 'missing' && <p className="itp-quiet" role="alert">This note is not on file any more.</p>}
      {state.phase === 'ready' && blocks.length === 0 && <p className="itp-quiet">This note has no text.</p>}
      {state.phase === 'ready' && blocks.length > 0 && (
        <div className="itp-note-body">
          {shown.map((b, i) => {
            if (b.t === 'h') {
              const H = b.level === 2 ? 'h3' : b.level === 3 ? 'h4' : 'h5'
              return <H key={i} className={`itp-nh itp-nh${b.level}`}>{inline(b.text)}</H>
            }
            if ('items' in b) {
              const List = b.t
              return <List key={i}>{b.items.map((x, j) => <li key={j}>{inline(x)}</li>)}</List>
            }
            if (b.t === 'pre') return <pre key={i} tabIndex={0}>{b.text}</pre>
            if (b.t === 'hr') return <hr key={i} />
            if (b.t === 'quote') return <blockquote key={i}>{inline(b.text)}</blockquote>
            return <p key={i}>{inline(b.text)}</p>
          })}
          {!all && first < blocks.length && (
            <button type="button" className="itp-read itp-rest" onClick={() => setAll(true)}>Show the rest <i>about {restMin} min more</i></button>
          )}
        </div>
      )}
    </article>
  )
}
