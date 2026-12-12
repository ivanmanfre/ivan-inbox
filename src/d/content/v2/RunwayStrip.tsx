/* ==========================================================================
   src/d/content/v2/RunwayStrip.tsx — First-Glance All-Lanes Content Runway
   Command Strip (Ivan · Rise · SwishDM). Shows next-week fill progress,
   runway date, review & lead-magnet counts across all active lanes at once;
   clicking any lane switches the calendar immediately with spring motion.
   ========================================================================== */
import { motion } from 'motion/react'
import { SpringNumber, type MotionStudioEngine } from '../../../ds/motionStudio'
import type { ContentRunwaySnapshot, LaneRunway } from '../useContentRunway'
import type { Lane } from '../model'
import type { Pick } from '../calModel'
import type { Coverage } from './coverage'

function fmtRunway(iso: string | null): string {
  if (!iso) return 'No runway'
  try {
    const d = new Date(`${iso}T12:00:00Z`)
    return new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }).format(d)
  } catch { return iso }
}

function laneTone(l: Lane): 'ivan' | 'rise' | 'swish' {
  if (l === 'risedtc') return 'rise'
  if (l === 'swishdm') return 'swish'
  return 'ivan'
}

export function RunwayStrip({
  snap,
  cov,
  activePick,
  onPick,
  motionEngine,
  replayKey,
}: {
  snap: ContentRunwaySnapshot | null
  cov: Coverage
  activePick: Pick
  onPick: (p: Pick) => void
  motionEngine: MotionStudioEngine
  replayKey: number
}) {
  // Always render from live RPC snapshot when available, or gracefully fall back to local coverage counts.
  const rows: LaneRunway[] = snap?.lanes?.length
    ? snap.lanes
    : (['ivan', 'risedtc', 'swishdm'] as Lane[]).map(lane => {
        const s = cov.seats[lane]
        return {
          lane,
          label: lane === 'risedtc' ? 'Rise' : lane === 'swishdm' ? 'SwishDM' : 'Ivan',
          target_week: s?.target ?? 3,
          review_waiting: 0,
          on_board_review: 0,
          this_week: 0,
          next_week: s?.set ?? 0,
          next_week_gap: s?.short ?? 0,
          runway_until: null,
          undated_posts: 0,
          undated_lm_promos: 0,
          lm_waiting: 0,
        }
      })

  return (
    <section className="cv5-runway-wrap" aria-label="All-lanes content runway" key={`rw-${replayKey}`}>
      <div className="cv5-runway-grid">
        {rows.map((r, i) => {
          const tone = laneTone(r.lane)
          const active = activePick === r.lane
          const target = Math.max(1, r.target_week)
          const pct = Math.min(100, Math.round((r.next_week / target) * 100))
          const hasGap = r.next_week_gap > 0
          return (
            <motion.button
              key={r.lane}
              type="button"
              className={`cv5-rw-card cv5-tone-${tone}${active ? ' cv5-rw-active' : ''}${hasGap ? ' cv5-rw-gap' : ''}`}
              onClick={() => onPick(r.lane)}
              aria-pressed={active}
              initial={motionEngine.effective === 'off' ? false : { opacity: 0, y: motionEngine.travel }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ ...motionEngine.spring, delay: motionEngine.stagger(i) }}
            >
              <div className="cv5-rw-top">
                <span className="cv5-rw-id">
                  <i className={`cv5-dot cv5-dot-${tone}`} aria-hidden="true" />
                  <b>{r.label}</b>
                </span>
                <span className={`cv5-rw-pill${hasGap ? ' cv5-rw-pill-warn' : ' cv5-rw-pill-ok'}`}>
                  <SpringNumber value={r.next_week} rollOn={motionEngine.rollOn} speed={motionEngine.prefs.speed} />/{target} next wk
                  {hasGap ? ` · ${r.next_week_gap} gap` : ' · Full'}
                </span>
              </div>
              <div className="cv5-rw-track" aria-hidden="true">
                <motion.div
                  className={`cv5-rw-fill cv5-fill-${tone}${hasGap ? ' cv5-fill-warn' : ''}`}
                  initial={false}
                  animate={{ width: `${Math.max(6, pct)}%` }}
                  transition={motionEngine.spring}
                />
              </div>
              <div className="cv5-rw-meta">
                <span>{r.runway_until ? `Until ${fmtRunway(r.runway_until)}` : 'Check runway'}</span>
                <span className="cv5-rw-counts">
                  {r.review_waiting > 0 && <em>{r.review_waiting} review</em>}
                  {r.lm_waiting > 0 && <em>{r.lm_waiting} LM</em>}
                  {r.on_board_review > 0 && <em>{r.on_board_review} on board</em>}
                  {(r.other_seat_next_week ?? 0) > 0 && (
                    <em title={`${r.other_seat_next_week} more next week go out on ${r.other_seat_label ?? 'another seat'}'s profile. Not counted in ${r.label}'s ${target} a week.`}>
                      +{r.other_seat_next_week} {r.other_seat_label ?? 'other seat'}
                    </em>
                  )}
                </span>
              </div>
            </motion.button>
          )
        })}
      </div>
    </section>
  )
}
