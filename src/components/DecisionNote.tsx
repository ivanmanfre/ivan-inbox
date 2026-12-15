import type { ReactNode } from 'react'
import './DecisionNote.css'

export type DecisionRow = readonly [label: string, value: string | null | undefined]
export type Decision = { rows: DecisionRow[]; change: string; caution?: boolean; sourcePost?: string }

/** Only display fields from the caller's explicit projection. Never render a raw evidence object. */
export function DecisionBody({ decision }: { decision: Decision }) {
  return <div className="decision-body">
    {decision.rows.map(([label, value]) => typeof value === 'string' && value.trim() ? <div key={label}>
      <strong>{label}</strong><span>{value}</span>
    </div> : null)}
    {decision.sourcePost && <a href={decision.sourcePost} target="_blank" rel="noopener noreferrer">Open the recorded LinkedIn post ↗</a>}
    <div className="decision-change"><strong>What would change this</strong><span>{decision.change}</span></div>
  </div>
}

export function DecisionNote({ title, decision, children, onOpenChange }: {
  title: string; decision?: Decision; children?: ReactNode; onOpenChange?: (open: boolean) => void
}) {
  return <details className="decision-note" data-caution={decision?.caution || undefined}
    onClick={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}
    onToggle={e => onOpenChange?.(e.currentTarget.open)}>
    <summary>{title}</summary>
    {decision && <DecisionBody decision={decision} />}
    {children}
  </details>
}
