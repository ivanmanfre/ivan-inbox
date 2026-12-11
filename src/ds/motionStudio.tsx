/* ==========================================================================
   src/ds/motionStudio.tsx — Unified Adjustable Motion Engine & Studio
   Shared across Lanes, Sales, and Content so every section stays in sync
   (localStorage `lanes-motion-prefs-v1` + native IOS.app bridge).
   ========================================================================== */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { AnimatePresence, motion, useSpring, type Transition } from 'motion/react'
import { useMotionLevel, type MotionLevel } from './motionLevel'
import './motionStudio.css'

export type MotionPreset = 'expressive' | 'full' | 'subtle' | 'off'
export type SpringFeel = 'taut' | 'silky' | 'bouncy'

export type MotionStudioPrefs = {
  preset: MotionPreset
  /** 0.6 (cinematic) .. 1.5 (snappy), default 1.0 */
  speed: number
  feel: SpringFeel
  livePulse: boolean
  numberRoll: boolean
}

export const DEFAULT_MOTION_PREFS: MotionStudioPrefs = {
  preset: 'full',
  speed: 1,
  feel: 'silky',
  livePulse: true,
  numberRoll: true,
}

const STORAGE_KEY = 'lanes-motion-prefs-v1'
const EVENT = 'lanes:motion-prefs'

const VALID_PRESETS = new Set<MotionPreset>(['expressive', 'full', 'subtle', 'off'])
const VALID_FEELS = new Set<SpringFeel>(['taut', 'silky', 'bouncy'])

function clampSpeed(n: unknown): number {
  const v = typeof n === 'number' && Number.isFinite(n) ? n : 1
  return Math.round(Math.min(1.5, Math.max(0.6, v)) * 20) / 20
}

function readStored(): MotionStudioPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return DEFAULT_MOTION_PREFS
    const p = JSON.parse(raw) as Partial<MotionStudioPrefs> | null
    if (!p || typeof p !== 'object') return DEFAULT_MOTION_PREFS
    return {
      preset: VALID_PRESETS.has(p.preset as MotionPreset) ? (p.preset as MotionPreset) : 'full',
      speed: clampSpeed(p.speed),
      feel: VALID_FEELS.has(p.feel as SpringFeel) ? (p.feel as SpringFeel) : 'silky',
      livePulse: typeof p.livePulse === 'boolean' ? p.livePulse : true,
      numberRoll: typeof p.numberRoll === 'boolean' ? p.numberRoll : true,
    }
  } catch {
    return DEFAULT_MOTION_PREFS
  }
}

let snapshotCache: MotionStudioPrefs = typeof window === 'undefined' ? DEFAULT_MOTION_PREFS : readStored()

function getSnapshot(): MotionStudioPrefs {
  return snapshotCache
}

function subscribe(cb: () => void): () => void {
  const onChange = () => {
    snapshotCache = readStored()
    cb()
  }
  window.addEventListener(EVENT, onChange)
  window.addEventListener('storage', onChange)
  return () => {
    window.removeEventListener(EVENT, onChange)
    window.removeEventListener('storage', onChange)
  }
}

export function writeMotionPrefs(patch: Partial<MotionStudioPrefs>, fromNative = false): MotionStudioPrefs {
  const next: MotionStudioPrefs = {
    ...snapshotCache,
    ...patch,
    speed: patch.speed !== undefined ? clampSpeed(patch.speed) : snapshotCache.speed,
  }
  snapshotCache = next
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch { /* private mode */ }
  if (!fromNative) {
    try {
      const native = (window as unknown as { __brief?: { setView?: (v: { motion?: string }) => void } }).__brief
      if (patch.preset && native?.setView) {
        native.setView({ motion: patch.preset === 'off' ? 'off' : patch.preset === 'subtle' ? 'subtle' : 'full' })
      }
      const wk = (window as unknown as { webkit?: { messageHandlers?: { motionPrefs?: { postMessage: (v: MotionStudioPrefs) => void } } } }).webkit
      wk?.messageHandlers?.motionPrefs?.postMessage(next)
    } catch { /* ignore */ }
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(EVENT))
  return next
}

// Allow native IOS.app WKWebView bridge to push Motion Studio updates straight into web views.
if (typeof window !== 'undefined') {
  ;(window as unknown as { __iosMotionSet?: (p: Partial<MotionStudioPrefs>) => void }).__iosMotionSet = (p) => {
    if (p && typeof p === 'object') writeMotionPrefs(p, true)
  }
}

export type MotionStudioEngine = {
  prefs: MotionStudioPrefs
  effective: MotionPreset
  dsLevel: MotionLevel
  spring: Transition
  fade: Transition
  stagger: (i: number) => number
  pulseOn: boolean
  rollOn: boolean
  travel: number
  cssSpeed: number
  update: (patch: Partial<MotionStudioPrefs>) => void
  reset: () => void
}

const FEEL_PARAMS: Record<SpringFeel, { stiffness: number; damping: number; mass: number }> = {
  taut: { stiffness: 520, damping: 38, mass: 0.9 },
  silky: { stiffness: 360, damping: 30, mass: 0.95 },
  bouncy: { stiffness: 420, damping: 21, mass: 0.85 },
}

export function useMotionStudio(): MotionStudioEngine {
  const sysLevel = useMotionLevel()
  const prefs = useSyncExternalStore(subscribe, getSnapshot, () => DEFAULT_MOTION_PREFS)

  const effective: MotionPreset =
    sysLevel === 'off' || prefs.preset === 'off'
      ? 'off'
      : sysLevel === 'subtle' && prefs.preset !== 'subtle'
        ? 'subtle'
        : prefs.preset

  const dsLevel: MotionLevel = effective === 'off' ? 'off' : effective === 'subtle' ? 'subtle' : 'full'
  const speed = prefs.speed
  const baseFeel = FEEL_PARAMS[prefs.feel]
  const scale = effective === 'expressive' ? 1.05 : effective === 'subtle' ? 1.25 : 1

  const spring: Transition =
    effective === 'off'
      ? { duration: 0 }
      : {
          type: 'spring',
          stiffness: Math.round(baseFeel.stiffness * speed * scale),
          damping: Math.round(baseFeel.damping * Math.sqrt(speed) * (effective === 'subtle' ? 1.2 : 1)),
          mass: baseFeel.mass,
        }

  const fade: Transition =
    effective === 'off'
      ? { duration: 0 }
      : {
          duration: Math.max(0.08, (effective === 'subtle' ? 0.14 : 0.2) / speed),
          ease: [0.16, 1, 0.3, 1],
        }

  const staggerStep = effective === 'off' ? 0 : effective === 'subtle' ? 0.015 / speed : effective === 'expressive' ? 0.045 / speed : 0.028 / speed

  return {
    prefs,
    effective,
    dsLevel,
    spring,
    fade,
    stagger: (i: number) => Math.min(0.32, i * staggerStep),
    pulseOn: effective !== 'off' && effective !== 'subtle' && prefs.livePulse,
    rollOn: effective !== 'off' && prefs.numberRoll,
    travel: effective === 'off' ? 0 : effective === 'subtle' ? 4 : effective === 'expressive' ? 14 : 8,
    cssSpeed: effective === 'off' ? 0 : speed,
    update: (patch) => { writeMotionPrefs(patch) },
    reset: () => { writeMotionPrefs(DEFAULT_MOTION_PREFS) },
  }
}

/** Spring-interpolated numeric counter that respects MotionStudioEngine.rollOn. */
export function SpringNumber({
  value,
  decimals = 0,
  suffix = '',
  className,
  rollOn = true,
  speed = 1,
}: {
  value: number
  decimals?: number
  suffix?: string
  className?: string
  rollOn?: boolean
  speed?: number
}) {
  const spring = useSpring(value, {
    stiffness: Math.round(210 * speed),
    damping: Math.round(28 * Math.sqrt(speed)),
    mass: 0.7,
  })
  const [shown, setShown] = useState(value)
  const prevRef = useRef(value)

  useEffect(() => {
    if (!rollOn) {
      spring.jump(value)
      setShown(value)
      prevRef.current = value
      return
    }
    if (prevRef.current !== value) {
      spring.set(value)
      prevRef.current = value
    }
  }, [value, rollOn, spring])

  useEffect(() => {
    if (!rollOn) return
    return spring.on('change', v => {
      const factor = 10 ** decimals
      const rounded = Math.round(v * factor) / factor
      setShown(rounded)
    })
  }, [spring, decimals, rollOn])

  const formatted = decimals > 0
    ? shown.toFixed(decimals)
    : Math.round(shown).toLocaleString('en-US')

  return <span className={className} style={{ fontVariantNumeric: 'tabular-nums' }}>{formatted}{suffix}</span>
}

/** Floating Motion Studio popover usable in Lanes, Sales, and Content headers. */
export function MotionStudio({
  engine,
  onReplay,
  title = 'Adjust animations',
}: {
  engine: MotionStudioEngine
  onReplay: () => void
  title?: string
}) {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const speedWord = engine.prefs.speed <= 0.75 ? 'Cinematic' : engine.prefs.speed >= 1.25 ? 'Snappy' : 'Balanced'
  const presetLabel: Record<MotionPreset, string> = { expressive: 'Expressive', full: 'Full', subtle: 'Subtle', off: 'Off' }

  return (
    <div className="ms-wrap dl5-motion-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`ms-pill dl5-tool-pill${open ? ' ms-pill-on dl5-tool-pill-on' : ''}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`Motion settings: ${presetLabel[engine.prefs.preset]}`}
        title={title}
        onClick={() => setOpen(v => !v)}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9L12 3z" />
          <path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z" />
        </svg>
        <span className="ms-pill-label dl5-tool-pill-label">{presetLabel[engine.prefs.preset]}</span>
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            role="dialog"
            aria-label="Animation settings"
            className="ms-pop dl5-motion-pop"
            initial={engine.effective === 'off' ? false : { opacity: 0, y: -6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={engine.effective === 'off' ? undefined : { opacity: 0, y: -4, scale: 0.98 }}
            transition={engine.spring}
          >
            <div className="ms-head dl5-motion-head">
              <b>Motion Studio</b>
              <div className="ms-actions dl5-motion-actions">
                <button type="button" className="ms-mini-btn dl5-mini-btn" onClick={onReplay} title="Replay entrance choreography">Replay</button>
                <button type="button" className="ms-mini-btn dl5-mini-btn" onClick={engine.reset} title="Reset motion to defaults">Reset</button>
              </div>
            </div>

            <div className="ms-row dl5-motion-row">
              <span>Intensity</span>
              <div className="ms-pills dl5-motion-pills" role="radiogroup" aria-label="Animation intensity">
                {(['expressive', 'full', 'subtle', 'off'] as MotionPreset[]).map(p => (
                  <button
                    key={p}
                    type="button"
                    role="radio"
                    aria-checked={engine.prefs.preset === p}
                    className={`ms-mpill dl5-mpill${engine.prefs.preset === p ? ' ms-mpill-on dl5-mpill-on' : ''}`}
                    onClick={() => engine.update({ preset: p })}
                  >
                    {presetLabel[p]}
                  </button>
                ))}
              </div>
            </div>

            <div className="ms-row dl5-motion-row">
              <span>Speed <small>{engine.prefs.speed.toFixed(2)}× · {speedWord}</small></span>
              <input
                type="range"
                min={0.6}
                max={1.5}
                step={0.05}
                value={engine.prefs.speed}
                disabled={engine.prefs.preset === 'off'}
                aria-label="Animation speed"
                onChange={e => engine.update({ speed: Number(e.target.value) })}
              />
            </div>

            <div className="ms-row dl5-motion-row">
              <span>Spring feel</span>
              <div className="ms-pills dl5-motion-pills" role="radiogroup" aria-label="Spring feel">
                {(['taut', 'silky', 'bouncy'] as SpringFeel[]).map(f => (
                  <button
                    key={f}
                    type="button"
                    role="radio"
                    aria-checked={engine.prefs.feel === f}
                    disabled={engine.prefs.preset === 'off'}
                    className={`ms-mpill dl5-mpill${engine.prefs.feel === f ? ' ms-mpill-on dl5-mpill-on' : ''}`}
                    onClick={() => engine.update({ feel: f })}
                  >
                    {f[0].toUpperCase() + f.slice(1)}
                  </button>
                ))}
              </div>
            </div>

            <div className="ms-toggles dl5-motion-toggles">
              <label className="ms-toggle dl5-toggle">
                <input
                  type="checkbox"
                  checked={engine.prefs.livePulse}
                  disabled={engine.prefs.preset === 'off'}
                  onChange={e => engine.update({ livePulse: e.target.checked })}
                />
                <span>Live pulse & shimmer</span>
              </label>
              <label className="ms-toggle dl5-toggle">
                <input
                  type="checkbox"
                  checked={engine.prefs.numberRoll}
                  disabled={engine.prefs.preset === 'off'}
                  onChange={e => engine.update({ numberRoll: e.target.checked })}
                />
                <span>Rolling numbers</span>
              </label>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

export function LiveBadge({
  label,
  syncing = false,
  error = false,
  pulseOn = true,
  speed = 1,
}: {
  label: string
  syncing?: boolean
  error?: boolean
  pulseOn?: boolean
  speed?: number
}) {
  return (
    <span className="ms-live-pill" style={{ ['--ms-speed' as string]: String(Math.max(0.5, speed)) }}>
      <span
        className={`ms-live-dot${error ? ' ms-live-dot-err' : syncing ? ' ms-live-dot-sync' : ''}${pulseOn && !error ? ' ms-live-dot-pulse' : ''}`}
        aria-hidden="true"
      />
      <span>{label}</span>
    </span>
  )
}
