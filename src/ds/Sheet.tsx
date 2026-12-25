import { AnimatePresence, animate, motion, useMotionValue } from 'motion/react'
import { useEffect, type ReactNode } from 'react'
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

/**
 * The bottom sheet. It tracks the finger 1:1 and springs back to its snap
 * point; a flick past the threshold dismisses. The scrim fades with distance.
 */
export function Sheet({ open, onClose, title, sub, foot, grip = true, className, children }: SheetProps) {
  const y = useMotionValue(0)
  const scrimOpacity = useMotionValue(0)

  useEffect(() => {
    if (open) y.set(0)
  }, [open, y])

  return (
    <AnimatePresence>
      {open ? (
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
            dragConstraints={{ top: 0 }}
            dragElastic={{ top: 0.15, bottom: 0.2 }}
            dragMomentum={false}
            onDrag={(_, info) => {
              const dy = Math.max(0, info.offset.y)
              scrimOpacity.set(Math.max(0, 1 - dy / 320))
            }}
            onDragEnd={(_, info) => {
              if (info.offset.y > 120 || info.velocity.y > 600) {
                onClose()
              } else {
                animate(y, 0, { ...springSoft, velocity: info.velocity.y })
                animate(scrimOpacity, 1, springSoft)
              }
            }}
          >
            {grip ? <div className="ds-sheet-grip"><span /></div> : null}
            {title || sub ? (
              <div className="ds-sheet-head">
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
      ) : null}
    </AnimatePresence>
  )
}
