import { useId, useRef } from 'react'
import { Button } from '../../ds'

/** Keep removal out of the review controls. The existing danger confirmation still follows this choice. */
export function DraftRemovalMenu({ title, label, disabled, reason, onChoose }: {
  title: string; label: string; disabled?: boolean; reason?: string; onChoose: () => void
}) {
  const panel = useRef<HTMLDialogElement>(null)
  const id = useId()
  const close = () => panel.current?.close()
  return <span onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
    <Button size="sm" variant="quiet" aria-label="More draft actions" aria-haspopup="dialog" aria-controls={id}
      onClick={() => panel.current?.showModal()}>•••</Button>
    <dialog id={id} ref={panel} aria-labelledby={id + '-title'}
      style={{ color: 'var(--ds-text, CanvasText)', background: 'var(--ds-canvas, Canvas)', margin: 'auto', maxWidth: 'min(24rem, 90vw)', border: '1px solid var(--ds-hairline-strong, #8886)', borderRadius: 16, padding: 18 }}
      onClick={e => { if (e.target === panel.current) close() }}>
      <div>
        <strong id={id + '-title'}>{title}</strong>
        {reason && <p className="a-ct-sub">{reason}</p>}
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginTop: 16 }}>
          <Button variant="quiet" onClick={close}>Cancel</Button>
          <Button variant="danger" disabled={disabled} onClick={() => { close(); onChoose() }}>{label}</Button>
        </div>
      </div>
    </dialog>
  </span>
}
