/* ==========================================================================
   src/d/lanes/v4/lanesMotion.tsx — Adjustable motion engine & micro-animations
   for the Lanes Command Center.

   Respects OS prefers-reduced-motion and native Daily Brief View Options
   (useMotionLevel), while letting Ivan dial animation intensity, speed, spring
   feel, live heartbeat pulses, and rolling number counters live from the Lanes
   header (persisted per device in localStorage `lanes-motion-prefs-v1`).
   ========================================================================== */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { AnimatePresence, motion, useSpring, type Transition } from 'motion/react'
import { useMotionLevel, type MotionLevel } from '../../../ds/motionLevel'

export type LanesMotionPreset = 'expressive' | 'full' | 'subtle' | 'off'
export type SpringFeel = 'taut' | 'silky' | 'bouncy'

export type LanesMotionPrefs = {
  preset: LanesMotionPreset
  /** 0.6 (cinematic) .. 1.5 (snappy), default 1.0 */
  speed: number
  feel: SpringFeel
  livePulse: boolean
  numberRoll: boolean
}

export const DEFAULT_MOTION_PREFS: LanesMotionPrefs = {
  preset: 'full',
  speed: 1,
  feel: 'silky',
  livePulse: true,
  numberRoll: true,
}

const STORAGE_KEY = 'lanes-motion-prefs-v1'
const EVENT = 'lanes:motion-prefs'

const VALID_PRESETS = new Set<LanesMotionPreset>(['expressive', 'full', 'subtle', 'off'])
const VALID_FEELS = new Set<SpringFeel>(['taut', 'silky', 'bouncy'])

function clampSpeed(n: unknown): number {
  const v = typeof n === 'number' && Number.isFinite(n) ? n : 1
  return Math.round(Math.min(1.5, Math.max(0.6, v)) * 20) / 20
}

function readStored(): LanesMotionPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return DEFAULT_MOTION_PREFS
    const p = JSON.parse(raw) as Partial<LanesMotionPrefs> | null
    if (!p || typeof p !== 'object') return DEFAULT_MOTION_PREFS
    return {
      preset: VALID_PRESETS.has(p.preset as LanesMotionPreset) ? (p.preset as LanesMotionPreset) : 'full',
      speed: clampSpeed(p.speed),
      feel: VALID_FEELS.has(p.feel as SpringFeel) ? (p.feel as SpringFeel) : 'silky',
      livePulse: typeof p.livePulse === 'boolean' ? p.livePulse : true,
      numberRoll: typeof p.numberRoll === 'boolean' ? p.numberRoll : true,
    }
  } catch {
    return DEFAULT_MOTION_PREFS
  }
}

let snapshotCache: LanesMotionPrefs = typeof window === 'undefined' ? DEFAULT_MOTION_PREFS : readStored()

function getSnapshot(): LanesMotionPrefs {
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

export function writeLanesMotionPrefs(patch: Partial<LanesMotionPrefs>): LanesMotionPrefs {
  const next: LanesMotionPrefs = {
    ...snapshotCache,
    ...patch,
    speed: patch.speed !== undefined ? clampSpeed(patch.speed) : snapshotCache.speed,
  }
  snapshotCache = next
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch { /* private mode */ }
  // Sync coarse preset with native Daily Brief view bridge when available.
  try {
    const native = (window as unknown as { __brief?: { setView?: (v: { motion?: string }) => void } }).__brief
    if (patch.preset && native?.setView) {
      native.setView({ motion: patch.preset === 'off' ? 'off' : patch.preset === 'subtle' ? 'subtle' : 'full' })
    }
  } catch { /* ignore */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(EVENT))
  return next
}

export type LanesMotionEngine = {
  prefs: LanesMotionPrefs
  /** Effective motion tier after combining user prefs with OS reduced-motion & page visibility. */
  effective: LanesMotionPreset
  /** Coarse design-system MotionLevel for data-motion attribute. */
  dsLevel: MotionLevel
  /** Scaled spring transition for cards, bars, layout pills. */
  spring: Transition
  /** Scaled fast tween for opacity/color fades. */
  fade: Transition
  /** Stagger delay in seconds per index. */
  stagger: (i: number) => number
  /** Whether live pulsing dots and shimmer sweeps should animate. */
  pulseOn: boolean
  /** Whether numbers should roll smoothly via spring physics. */
  rollOn: boolean
  /** Vertical entrance travel in px (0 when off). */
  travel: number
  /** CSS multiplier string for --dl-speed. */
  cssSpeed: number
  update: (patch: Partial<LanesMotionPrefs>) => void
  reset: () => void
}

const FEEL_PARAMS: Record<SpringFeel, { stiffness: number; damping: number; mass: number }> = {
  taut: { stiffness: 520, damping: 38, mass: 0.9 },
  silky: { stiffness: 360, damping: 30, mass: 0.95 },
  bouncy: { stiffness: 420, damping: 21, mass: 0.85 },
}

export function useLanesMotion(): LanesMotionEngine {
  const sysLevel = useMotionLevel()
  const prefs = useSyncExternalStore(subscribe, getSnapshot, () => DEFAULT_MOTION_PREFS)

  // System 'off' (Reduce Motion or hidden tab or native Off) always wins.
  const effective: LanesMotionPreset =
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
    update: (patch) => { writeLanesMotionPrefs(patch) },
    reset: () => { writeLanesMotionPrefs(DEFAULT_MOTION_PREFS) },
  }
}

/** Spring-interpolated numeric counter that respects LanesMotionEngine.rollOn. */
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

/** Floating Motion Studio popover right in the Lanes header. */
export function MotionStudio({
  engine,
  onReplay,
}: {
  engine: LanesMotionEngine
  onReplay: () => void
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
  const presetLabel: Record<LanesMotionPreset, string> = { expressive: 'Expressive', full: 'Full', subtle: 'Subtle', off: 'Off' }

  return (
    <div className="dl5-motion-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`dl5-tool-pill${open ? ' dl5-tool-pill-on' : ''}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`Motion settings: ${presetLabel[engine.prefs.preset]}`}
        title="Adjust Lanes animations"
        onClick={() => setOpen(v => !v)}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9L12 3z" />
          <path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z" />
        </svg>
        <span className="dl5-tool-pill-label">{presetLabel[engine.prefs.preset]}</span>
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            role="dialog"
            aria-label="Animation settings"
            className="dl5-motion-pop"
            initial={engine.effective === 'off' ? false : { opacity: 0, y: -6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={engine.effective === 'off' ? undefined : { opacity: 0, y: -4, scale: 0.98 }}
            transition={engine.spring}
          >
            <div className="dl5-motion-head">
              <b>Motion Studio</b>
              <div className="dl5-motion-actions">
                <button type="button" className="dl5-mini-btn" onClick={onReplay} title="Replay entrance choreography">Replay</button>
                <button type="button" className="dl5-mini-btn" onClick={engine.reset} title="Reset motion to defaults">Reset</button>
              </div>
            </div>

            <div className="dl5-motion-row">
              <span>Intensity</span>
              <div className="dl5-motion-pills" role="radiogroup" aria-label="Animation intensity">
                {(['expressive', 'full', 'subtle', 'off'] as LanesMotionPreset[]).map(p => (
                  <button
                    key={p}
                    type="button"
                    role="radio"
                    aria-checked={engine.prefs.preset === p}
                    className={`dl5-mpill${engine.prefs.preset === p ? ' dl5-mpill-on' : ''}`}
                    onClick={() => engine.update({ preset: p })}
                  >
                    {presetLabel[p]}
                  </button>
                ))}
              </div>
            </div>

            <div className="dl5-motion-row">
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

            <div className="dl5-motion-row">
              <span>Spring feel</span>
              <div className="dl5-motion-pills" role="radiogroup" aria-label="Spring feel">
                {(['taut', 'silky', 'bouncy'] as SpringFeel[]).map(f => (
                  <button
                    key={f}
                    type="button"
                    role="radio"
                    aria-checked={engine.prefs.feel === f}
                    disabled={engine.prefs.preset === 'off'}
                    className={`dl5-mpill${engine.prefs.feel === f ? ' dl5-mpill-on' : ''}`}
                    onClick={() => engine.update({ feel: f })}
                  >
                    {f[0].toUpperCase() + f.slice(1)}
                  </button>
                ))}
              </div>
            </div>

            <div className="dl5-motion-toggles">
              <label className="dl5-toggle">
                <input
                  type="checkbox"
                  checked={engine.prefs.livePulse}
                  disabled={engine.prefs.preset === 'off'}
                  onChange={e => engine.update({ livePulse: e.target.checked })}
                />
                <span>Live pulse & shimmer</span>
              </label>
              <label className="dl5-toggle">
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
