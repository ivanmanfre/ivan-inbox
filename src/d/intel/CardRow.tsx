/* ==========================================================================
   src/d/intel/CardRow.tsx: the one row the desk and the library both draw.
   Keep the text outside the open button for native mouse and touch selection.
   ========================================================================== */
import type { JSX } from 'react'
import { ageLabel, chipText, dayLabel, metaLine, rowLine, rowThumb, statusTone } from './deskModel'
import { length } from './model'
import type { IntelRow } from './types'
import './row.css'

export type CardRowProps = {
  row: IntelRow
  focused?: boolean
  /** older new cards: show dayLabel(created_at) in place of the age */
  showDate?: boolean
  onOpen: (id: string) => void
}

function rowMeta(r: IntelRow): string {
  const parts = [metaLine(r)]
  if (r.n_notes > 0) parts.push(r.n_notes === 1 ? '1 note' : `${r.n_notes} notes`)
  if (r.check?.confidence === 'rule') parts.push('not checked')
  return parts.filter(Boolean).join(' · ')
}

export function CardRow(p: CardRowProps): JSX.Element {
  const r = p.row
  const thumb = rowThumb(r)
  const len = thumb ? length(r.duration_sec) : null
  const when = p.showDate ? dayLabel(r.created_at) : ageLabel(r.check ? r.check.checked_at : r.created_at)
  const meta = rowMeta(r)
  return (
    <li className={`itr-row is-${statusTone(r.eff_status)}${p.focused ? ' itr-focus' : ''}${thumb ? ' itr-video' : ''}`} data-id={r.id}>
      <div className="itr-btn" onClick={e => {
        if ((e.target as Element).closest('button')) return
        const selection = window.getSelection()
        if (selection?.rangeCount && !selection.isCollapsed && selection.containsNode(e.currentTarget, true)) return
        p.onOpen(r.id)
      }}>
        {thumb && (
          <span className="itr-thumb">
            <img draggable={false} src={thumb} alt="" loading="lazy" />
            {len && <span className="itr-len">{len}</span>}
          </span>
        )}
        <span className="itr-main">
          <span className="itr-top">
            <span className="itr-chip">{chipText(r)}</span>
            <span className="itr-title">{r.title}</span>
            {when && <span className="itr-age">{when}</span>}
          </span>
          <span className="itr-line">{rowLine(r)}</span>
          {meta && <span className="itr-meta">{meta}</span>}
        </span>
        <button type="button" className="itr-open" aria-label={r.title} onClick={() => p.onOpen(r.id)}>
          <span aria-hidden="true">›</span>
        </button>
      </div>
    </li>
  )
}
