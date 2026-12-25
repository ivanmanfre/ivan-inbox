import { AnimatePresence, animate, motion, useDragControls, useMotionValue } from 'motion/react'
import type { PointerEvent, ReactNode } from 'react'
import { springSoft, fadeT } from './motion'
import { IconButton } from './IconButton'
import { cx } from './util'

export interface SheetProps {
  open: boolean
  onClose: () => void
  title?: ReactNode
  sub?: ReactNode
  /** The action row pinned under the scroll. */
  foot?: ReactNode
  /** Draw the drag grip. A sheet that tracks a finger says so. */
  grip?: boolean
  className?: string
  children?: ReactNode
}

function SheetInner({ onClose, title, sub, foot, grip = true, className, children }: Omit<SheetProps, 'open'>) {
  const y = useMotionValue(0)
  const scrimOpacity = useMotionValue(0)
  const dragControls = useDragControls()

  const startDrag = (e: PointerEvent) => {
    if ((e.target as HTMLElement | null)?.closest('button,a,input,textarea,select,[role="button"]')) return
    if (e.pointerType === 'mouse' && e.button === 0) e.preventDefault()
    dragControls.start(e)
  }

  return (
    <>
      <motion.div
        className="ds-scrim"
        style={{ opacity: scrimOpacity }}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={fadeT}
        onClick={onClose}
      />
      <motion.div
        data-ds="Sheet"
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === 'string' ? title : 'Sheet'}
        className={cx('ds-sheet', className)}
        style={{ y }}
        initial={{ y: '100%' }}
        animate={{ y: 0 }}
        exit={{ y: '100%' }}
        transition={springSoft}
        drag="y"
        dragListener={false}
        dragControls={dragControls}
        dragConstraints={{ top: 0 }}
        dragElastic={{ top: 0.15 }}
        dragSnapToOrigin
        dragMomentum={false}
        onDrag={() => {
          const dy = Math.max(0, y.get())
          scrimOpacity.jump(Math.max(0, 1 - dy / 320))
        }}
        onDragEnd={(event, info) => {
          if (event.type !== 'pointercancel' && (y.get() > 120 || info.velocity.y > 600)) {
            onClose()
          }
          // Restores scrim if the sheet stays open (below threshold or guarded onClose);
          // if onClose unmounts the sheet, AnimatePresence's exit overrides this immediately.
          animate(scrimOpacity, 1, springSoft)
        }}
      >
        {grip ? <div className="ds-sheet-grip" onPointerDown={startDrag}><span /></div> : null}
        {title || sub ? (
          <div className="ds-sheet-head" onPointerDown={startDrag}>
            <div className="ds-sheet-head-main">
              {title ? <div className="ds-t-title">{title}</div> : null}
              {sub ? <div className="ds-t-meta">{sub}</div> : null}
            </div>
            <IconButton icon="close" label="Close" onClick={onClose} />
          </div>
        ) : null}
        <div className="ds-sheet-body">{children}</div>
        {foot ? <div className="ds-sheet-foot">{foot}</div> : null}
      </motion.div>
    </>
  )
}

/**
 * The bottom sheet. It tracks the finger 1:1 from its grip/header and springs
 * back to its snap point; a flick past the threshold dismisses. The scrim fades
 * with drag distance.
 */
export function Sheet({ open, ...rest }: SheetProps) {
  return (
    <AnimatePresence>
      {open ? <SheetInner key="sheet" {...rest} /> : null}
    </AnimatePresence>
  )
}
