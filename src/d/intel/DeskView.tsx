import { useMemo, useState, type ClipboardEvent, type JSX, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { dHash } from '../route'
import { useFrameMaybe } from '../shell/frame'
import { Btn } from '../ui/Key'
import { CardRow } from './CardRow'
import { cardCount, copiedToast, copyForPass, groupRows, isOpen, passDate, passRows } from './deskModel'
import type { DeskSnap, IntelRow } from './types'
import './desk.css'

// D · INTEL, THE DESK. Waiting on Ivan first, then what the daily check picked for him (with a clear link
// when new cards are still waiting for a check), then lines to hand off, then collapsed folds for the agent
// backlog, the last manual pass, and closed history. Newest first, no rank, no pick, no write.
// A group or a fold with nothing in it is not drawn, and no count on this page ever reads 0.
// The groups and their rows come from intel_desk_v1 as they are (deskModel.groupRows); nothing is re-sorted here.
// "Waiting on you" is drawn only when a recorded check names Ivan (group yours has rows).

export type DeskViewProps = {
  layout: 'desktop' | 'phone'
  snap: DeskSnap
  openId: string | null
  onOpen: (id: string) => void
  onCopy: (text: string, toast: string) => void
}

type RowsProps = { rows: IntelRow[]; openId: string | null; onOpen: (id: string) => void; showDate?: boolean }

function Rows({ rows, openId, onOpen, showDate }: RowsProps): JSX.Element | null {
  if (rows.length === 0) return null
  return (
    <ol className="itd-rows">
      {rows.map(r => <CardRow key={r.id} row={r} focused={openId === r.id} showDate={showDate} onOpen={onOpen} />)}
    </ol>
  )
}

function Head({ title, n, sub }: { title: string; n?: number; sub?: string }): JSX.Element {
  return (
    <header className="itd-h">
      <h2>{title}</h2>
      {n != null && <i>{n}</i>}
      {sub && <p>{sub}</p>}
    </header>
  )
}

/** Secondary sections start folded. Their rows are drawn only while open. */
function Fold({ label, inner, children }: { label: string; inner?: boolean; children: ReactNode }): JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <div className={`itd-fold${inner ? ' itd-fold-in' : ''}${open ? ' itd-open' : ''}`}>
      <button type="button" className="itd-foldk" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <span>{label}</span>
        <i aria-hidden="true">{open ? 'Hide' : 'Show'}</i>
      </button>
      {open && <div className="itd-foldb">{children}</div>}
    </div>
  )
}

export default function DeskView({ layout, snap, openId, onOpen, onCopy }: DeskViewProps): JSX.Element {
  const frame = useFrameMaybe()
  const g = useMemo(() => groupRows(snap.rows), [snap.rows])
  // Copy is independent of which sections are expanded.
  const toCopy = useMemo(() => passRows(snap.rows), [snap.rows])

  const c = snap.counts
  const date = passDate(snap)
  const yours = [...g.yours.fresh, ...g.yours.stale]
  const lastAll = [...g.last.fresh, ...g.last.stale]
  const lastOpenFresh = g.last.fresh.filter(r => isOpen(r.eff_status))
  const lastOpenStale = g.last.stale.filter(r => isOpen(r.eff_status))
  const last = lastAll.filter(r => !isOpen(r.eff_status))
  const owedFresh = [...lastOpenFresh, ...g.owed.fresh]
  const owedStale = [...lastOpenStale, ...g.owed.stale]
  const lines = [...g.lines.fresh, ...g.lines.stale]
  const closed = [...g.closed.fresh, ...g.closed.stale]
  // A count from the read can be behind the rows it came with (the rows are capped, the counts are not): take the larger.
  const nOlder = Math.max(c.new_older, g.new.stale.length)
  const nYours = Math.max(c.yours + c.yours_stale, yours.length)
  const nOwedStale = Math.max(c.owed_stale, owedStale.length)
  const nOwed = Math.max(c.owed + c.owed_stale, owedFresh.length + owedStale.length)
  const nClosed = Math.max(c.closed_7d, closed.length)
  const nBuilt = Math.max(snap.closed_by_status?.built ?? 0, closed.filter(r => r.eff_status === 'built').length)
  const nPass = snap.last_pass?.n_cards ?? 0

  // A database from before db/20261223 sends no waiting count: its new cards are the ones nobody has checked.
  const daily = c.waiting !== undefined
  const newTitle = daily ? 'Checked for you' : date ? `New since the pass of ${date}` : 'New, not checked'
  const groupNew = (
    <section key="new" className="itd-g itd-g-new" aria-label={newTitle}>
      <Head title={newTitle} n={c.new > 0 ? c.new : undefined} sub={g.new.fresh.length === 0 ? undefined
        : daily ? 'The best of the new cards. Each one was looked up in our own data first.' : 'The feed kept these. Nobody has checked them yet.'} />
      {g.new.fresh.length > 0
        ? <Rows rows={g.new.fresh} openId={openId} onOpen={onOpen} />
        : !(daily && c.waiting) && <p className="itd-none">{daily ? 'No checked cards right now.' : 'No new cards since the last pass.'}</p>}
      {!!c.waiting && (
        <p className="itd-wait">
          <span>{cardCount(c.waiting)} not checked yet.</span>
          <a className="its-link" href={dHash('intel', null, { view: 'library', status: 'unchecked' })}>See them in the Library</a>
        </p>
      )}
      {nOlder > 0 && (
        <Fold label={`${nOlder} older, never checked`}>
          <Rows rows={g.new.stale} openId={openId} onOpen={onOpen} showDate />
        </Fold>
      )}
    </section>
  )

  // No pass yet: there is no last pass to draw, and the New group alone carries the empty line.
  const lastLabel = [
    date ? `Last pass · ${date}` : 'Last pass',
    nPass > 0 ? `${cardCount(nPass)} checked` : '',
  ].filter(Boolean).join(' · ')
  const groupLast = snap.last_pass && (
    <div key="last" className="itd-g-last">
      <Fold label={lastLabel}>
        {last.length > 0
          ? <Rows rows={last} openId={openId} onOpen={onOpen} />
          : <p className="itd-none">The last pass left nothing open and built nothing.</p>}
      </Fold>
    </div>
  )

  const [plain, setPlain] = useState(false)
  const [wholeDesk, setWholeDesk] = useState(false)
  const total = c.new + c.new_older + c.yours + c.yours_stale + c.owed + c.owed_stale
  const batch = plain && wholeDesk ? snap.rows : toCopy
  const expected = plain && wholeDesk ? snap.rows.length : total
  const copyKey = <Btn verb="intel-copy" disabled={!batch.length} onClick={() => onCopy(copyForPass(batch), copiedToast(batch.length))}>
    Copy {batch.length}{expected > batch.length ? ` of ${expected}` : ''} for T3
  </Btn>
  function copySelection(e: ClipboardEvent<HTMLDivElement>) {
    const selection = window.getSelection()
    if (plain || !selection?.rangeCount || selection.isCollapsed) return
    const range = selection.getRangeAt(0)
    const byId = new Map(snap.rows.map(r => [r.id, r]))
    const picked = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('.itr-row[data-id]'))
      .filter(node => range.intersectsNode(node))
      .map(node => byId.get(node.dataset.id!))
      .filter((r): r is IntelRow => !!r)
    // Keep a short excerpt within one row intact. A multi-row drag gets the complete cards.
    if (picked.length < 2) return
    e.clipboardData.setData('text/plain', copyForPass(picked))
    e.preventDefault()
    e.stopPropagation()
  }
  const toolsSlot = layout === 'desktop' ? frame?.toolsSlot ?? null : null

  const closedLabel = `Checked and closed this week: ${nClosed}.${nBuilt > 0 ? ` ${nBuilt} built.` : ''}${nClosed > closed.length ? ` Showing ${closed.length}.` : ''}`

  return (
    <div className={`itd itd-${layout}`} onCopy={copySelection}>
      {toolsSlot && createPortal(copyKey, toolsSlot)}

      {layout === 'desktop' && (
        <div className="itd-actions">
          <button type="button" aria-pressed={plain} onClick={() => setPlain(!plain)}>{plain ? 'Overview' : 'Select text'}</button>
          {plain ? <label><input type="checkbox" checked={wholeDesk} onChange={e => setWholeDesk(e.target.checked)} /> Include closed cards and lines</label>
            : <span>{toCopy.length} open · Drag across rows to copy full cards</span>}
        </div>
      )}
      {plain && layout === 'desktop' ? <textarea readOnly aria-label="Intel for T3" className="itd-text" value={copyForPass(batch)} /> : <>
        {yours.length > 0 && (
          <section className="itd-g itd-g-yours" aria-label="Waiting on you">
            <Head title="Waiting on you" n={nYours} sub="Needs your answer. Reply in chat." />
            <Rows rows={yours} openId={openId} onOpen={onOpen} />
          </section>
        )}

        {groupNew}

        {lines.length > 0 && (
          <section className="itd-g itd-g-lines" aria-label="Lines to hand off">
            <Head title="Lines to hand off" n={Math.max(c.lines, lines.length)} />
            <Rows rows={lines} openId={openId} onOpen={onOpen} />
          </section>
        )}

        {nOwed > 0 && (
          <Fold label={`Agent backlog · ${nOwed}`}>
            <Rows rows={owedFresh} openId={openId} onOpen={onOpen} />
            {nOwedStale > 0 && (
              <Fold inner label={`${nOwedStale} older than 14 days`}>
                <Rows rows={owedStale} openId={openId} onOpen={onOpen} />
              </Fold>
            )}
          </Fold>
        )}

        {groupLast}

        {nClosed > 0 && (
          <Fold label={closedLabel}>
            <Rows rows={closed} openId={openId} onOpen={onOpen} />
          </Fold>
        )}
      </>}

      {!toolsSlot && <div className="itd-tools">{copyKey}</div>}
    </div>
  )
}
