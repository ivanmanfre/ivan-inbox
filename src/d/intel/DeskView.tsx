import { useMemo, useState, type JSX, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useFrameMaybe } from '../shell/frame'
import { Btn } from '../ui/Key'
import { CardRow } from './CardRow'
import { cardCount, copiedToast, copyForPass, deskLead, groupRows, passDate, passRows } from './deskModel'
import type { DeskSnap, IntelRow } from './types'
import './desk.css'

// D · INTEL, THE DESK. What the feed kept since the last pass, then what that pass found, then two folds:
// what Claude still owes and what was checked and closed this week. Newest first, no rank, no pick, no write.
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

/** A fold: one button line, shut at first. Its rows are drawn only while it is open. */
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
  // The one action: every not-checked card (new, then older), then the open checks. See deskModel.passRows.
  const toCopy = useMemo(() => passRows(snap.rows), [snap.rows])

  const c = snap.counts
  const date = passDate(snap)
  const lead = deskLead(snap)
  const yours = [...g.yours.fresh, ...g.yours.stale]
  const last = [...g.last.fresh, ...g.last.stale]
  const lines = [...g.lines.fresh, ...g.lines.stale]
  const closed = [...g.closed.fresh, ...g.closed.stale]
  // A count from the read can be behind the rows it came with (the rows are capped, the counts are not): take the larger.
  const nOlder = Math.max(c.new_older, g.new.stale.length)
  const nYours = Math.max(c.yours + c.yours_stale, yours.length)
  const nOwedStale = Math.max(c.owed_stale, g.owed.stale.length)
  const nOwed = Math.max(c.owed + c.owed_stale, g.owed.fresh.length + g.owed.stale.length)
  const nClosed = Math.max(c.closed_7d, closed.length)
  const nBuilt = Math.max(snap.closed_by_status?.built ?? 0, closed.filter(r => r.eff_status === 'built').length)
  const nPass = snap.last_pass?.n_cards ?? 0

  const groupNew = (
    <section key="new" className="itd-g itd-g-new" aria-label={date ? `New since the pass of ${date}` : 'New, not checked'}>
      <Head title={date ? `New since the pass of ${date}` : 'New, not checked'} n={c.new > 0 ? c.new : undefined} sub={g.new.fresh.length > 0 ? 'The feed kept these. Nobody has checked them yet.' : undefined} />
      {g.new.fresh.length > 0
        ? <Rows rows={g.new.fresh} openId={openId} onOpen={onOpen} />
        : <p className="itd-none">No new cards since the last pass.</p>}
      {nOlder > 0 && (
        <Fold label={`${nOlder} older, never checked`}>
          <Rows rows={g.new.stale} openId={openId} onOpen={onOpen} showDate />
        </Fold>
      )}
    </section>
  )

  // No pass yet: there is no last pass to draw, and the New group alone carries the empty line.
  const groupLast = snap.last_pass && (
    <section key="last" className="itd-g itd-g-last" aria-label="From the last pass">
      <Head title="From the last pass" sub={nPass > 0 ? `${date}: ${cardCount(nPass)} checked.` : `${date}.`} />
      {last.length > 0
        ? <Rows rows={last} openId={openId} onOpen={onOpen} />
        : <p className="itd-none">The last pass left nothing open and built nothing.</p>}
    </section>
  )

  // The one action. Mac: in the frame's answer row, left of the bell (the house place for a page's tools).
  // Phone, or no frame slot: one full-width key at the top of the list.
  const copyKey = <Btn verb="intel-copy" disabled={toCopy.length === 0} onClick={() => onCopy(copyForPass(toCopy), copiedToast(toCopy.length))}>Copy for Claude</Btn>
  const toolsSlot = layout === 'desktop' ? frame?.toolsSlot ?? null : null

  return (
    <div className={`itd itd-${layout}`}>
      {toolsSlot ? createPortal(copyKey, toolsSlot) : <div className="itd-tools">{copyKey}</div>}

      {yours.length > 0 && (
        <section className="itd-g itd-g-yours" aria-label="Waiting on you">
          <Head title="Waiting on you" n={nYours} sub="A check names you. Say it in chat." />
          <Rows rows={yours} openId={openId} onOpen={onOpen} />
        </section>
      )}

      {lead === 'new' ? [groupNew, groupLast] : [groupLast, groupNew]}

      {nOwed > 0 && (
        <Fold label={`Claude owes ${nOwed}`}>
          <Rows rows={g.owed.fresh} openId={openId} onOpen={onOpen} />
          {nOwedStale > 0 && (
            <Fold inner label={`${nOwedStale} older than 14 days`}>
              <Rows rows={g.owed.stale} openId={openId} onOpen={onOpen} />
            </Fold>
          )}
        </Fold>
      )}

      {lines.length > 0 && (
        <section className="itd-g itd-g-lines" aria-label="Lines to hand off">
          <Head title="Lines to hand off" n={Math.max(c.lines, lines.length)} />
          <Rows rows={lines} openId={openId} onOpen={onOpen} />
        </section>
      )}

      {nClosed > 0 && (
        <Fold label={`Checked and closed this week: ${nClosed}.${nBuilt > 0 ? ` ${nBuilt} built.` : ''}`}>
          <Rows rows={closed} openId={openId} onOpen={onOpen} />
        </Fold>
      )}
    </div>
  )
}
