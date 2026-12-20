/* ==========================================================================
   src/d/sales/v4/SalesPulseStrip.tsx — First-glance cross-lane Sales &
   Bookings command strip (Ivan Studio, RISE DTC, SwishDM) with adjustable
   spring animations, rolling numbers, and expandable upcoming/opens tray.
   ========================================================================== */
import { useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { SpringNumber, type MotionStudioEngine } from '../../../ds/motionStudio'
import { dHash } from '../../route'
import type { RecentScanOpen, SalesCommandSnapshot, SalesLanePulse, UpcomingBooking } from '../useSalesLive'

function relTime(iso: string | null): string {
  if (!iso) return 'No recent open'
  const ms = Date.now() - Date.parse(iso)
  if (!Number.isFinite(ms) || ms < 0) return 'Just now'
  const min = Math.round(ms / 60_000)
  if (min < 2) return 'Just now'
  if (min < 60) return `${min}m ago`
  const h = Math.round(min / 60)
  if (h < 24) return `${h}h ago`
  return `${Math.round(h / 24)}d ago`
}

function fmtStart(iso: string): string {
  try {
    const d = new Date(iso)
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Warsaw',
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(d)
  } catch {
    return iso.slice(0, 16)
  }
}

function laneTone(id: string): 'ivan' | 'rise' | 'swish' {
  if (id === 'risedtc' || id === 'rise') return 'rise'
  if (id === 'swishdm' || id === 'swishdm_zeke') return 'swish'
  return 'ivan'
}

function laneSeat(id: string): string {
  if (id === 'risedtc' || id === 'rise') return 'risedtc'
  if (id === 'swishdm' || id === 'swishdm_zeke') return 'swishdm'
  return 'ivan'
}

function laneLabel(id: string): string {
  if (id === 'risedtc' || id === 'rise') return 'RISE'
  if (id === 'swishdm' || id === 'swishdm_zeke') return 'SwishDM'
  if (id === 'anna') return 'Anna'
  if (id === 'leah') return 'Leah'
  return 'Ivan'
}

export function SalesPulseStrip({
  snap,
  motionEngine,
  replayKey,
  navigate,
}: {
  snap: SalesCommandSnapshot | null
  motionEngine: MotionStudioEngine
  replayKey: number
  navigate: (hash: string) => void
}) {
  const [tray, setTray] = useState<'none' | 'upcoming' | 'opens'>('none')
  if (!snap || snap.lanes.length === 0) return null

  const totalUpcoming = snap.upcoming_bookings.length
  const totalHotOpens = snap.recent_opens.length

  const toggle = (next: 'upcoming' | 'opens') => setTray(cur => cur === next ? 'none' : next)

  return (
    <section className="sl5-pulse-wrap" aria-label="Cross-lane pipeline pulse">
      <div className="sl5-pulse-grid" key={`pulse-${replayKey}`}>
        {snap.lanes.map((lane: SalesLanePulse, idx: number) => {
          const tone = laneTone(lane.group_id)
          const recentOpen = lane.last_open && Date.now() - Date.parse(lane.last_open) < 4 * 3600_000
          return (
            <motion.div
              key={lane.group_id}
              className={`sl5-lane-card sl5-tone-${tone}`}
              initial={motionEngine.effective === 'off' ? false : { opacity: 0, y: motionEngine.travel }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ ...motionEngine.spring, delay: motionEngine.stagger(idx) }}
            >
              <div className="sl5-lane-head">
                <span className="sl5-lane-name">
                  <i className={`sl5-dot sl5-dot-${tone}${recentOpen && motionEngine.pulseOn ? ' sl5-dot-hot' : ''}`} aria-hidden="true" />
                  <b>{lane.label}</b>
                </span>
                <span className="sl5-lane-sub">{relTime(lane.last_open)}</span>
              </div>
              <div className="sl5-lane-kpis">
                <div className="sl5-kpi">
                  <span className="sl5-kpi-val">
                    <SpringNumber value={lane.booked_30d} rollOn={motionEngine.rollOn} speed={motionEngine.prefs.speed} />
                    {lane.booked_7d > 0 && <em className="sl5-kpi-delta">+{lane.booked_7d}</em>}
                  </span>
                  <span className="sl5-kpi-lbl" title={lane.booked_7d > 0 ? `${lane.booked_30d} booked in 30d (+${lane.booked_7d} in last 7d)` : `${lane.booked_30d} booked in 30d`}>booked 30d</span>
                </div>
                <div className="sl5-kpi">
                  <span className="sl5-kpi-val">
                    <SpringNumber value={lane.upcoming_14d} rollOn={motionEngine.rollOn} speed={motionEngine.prefs.speed} />
                  </span>
                  <span className="sl5-kpi-lbl">upcoming</span>
                </div>
                <div className="sl5-kpi">
                  <span className="sl5-kpi-val">
                    <SpringNumber value={lane.opens_7d} rollOn={motionEngine.rollOn} speed={motionEngine.prefs.speed} />
                  </span>
                  <span className="sl5-kpi-lbl">opens 7d</span>
                </div>
                <div className="sl5-kpi">
                  <span className="sl5-kpi-val">
                    <SpringNumber value={lane.scans_sent_7d} rollOn={motionEngine.rollOn} speed={motionEngine.prefs.speed} />
                  </span>
                  <span className="sl5-kpi-lbl">sent 7d</span>
                </div>
              </div>
            </motion.div>
          )
        })}

        <div className="sl5-quick-rails">
          <button
            type="button"
            className={`sl5-rail-btn${tray === 'upcoming' ? ' sl5-rail-on' : ''}`}
            onClick={() => toggle('upcoming')}
            aria-expanded={tray === 'upcoming'}
          >
            <span className="sl5-rail-n">
              <SpringNumber value={totalUpcoming} rollOn={motionEngine.rollOn} speed={motionEngine.prefs.speed} />
            </span>
            <span className="sl5-rail-t">
              <b>All lanes booked</b>
              <small>Next 14d calls</small>
            </span>
          </button>
          <button
            type="button"
            className={`sl5-rail-btn${tray === 'opens' ? ' sl5-rail-on' : ''}`}
            onClick={() => toggle('opens')}
            aria-expanded={tray === 'opens'}
          >
            <span className="sl5-rail-n">
              <SpringNumber value={totalHotOpens} rollOn={motionEngine.rollOn} speed={motionEngine.prefs.speed} />
            </span>
            <span className="sl5-rail-t">
              <b>Live opens</b>
              <small>Last 72h scans</small>
            </span>
          </button>
        </div>
      </div>

      <AnimatePresence initial={false}>
        {tray !== 'none' && (
          <motion.div
            className="sl5-tray"
            initial={motionEngine.effective === 'off' ? false : { opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={motionEngine.effective === 'off' ? undefined : { opacity: 0, height: 0 }}
            transition={motionEngine.spring}
          >
            {tray === 'upcoming' && (
              <div className="sl5-tray-inner">
                {snap.upcoming_bookings.length === 0 ? (
                  <p className="sl5-tray-empty">No upcoming attributed bookings in the next 14 days.</p>
                ) : (
                  snap.upcoming_bookings.map((b: UpcomingBooking) => {
                    const href = b.prospect_id ? dHash('dms', null, { seat: laneSeat(b.client_id), thread: b.prospect_id }) : null
                    return (
                      <div key={b.meeting_id} className="sl5-tray-row">
                        <span className={`sl5-chip sl5-chip-${laneTone(b.client_id)}`}>{laneLabel(b.client_id)}</span>
                        <span className="sl5-tray-main">
                          <b>{b.booker_name || b.title}</b>
                          <small>{fmtStart(b.starts_at)} Warsaw{b.verdict === 'engine_sourced' ? ' · Engine sourced' : ''}</small>
                        </span>
                        {href && (
                          <a href={href} className="sl5-tray-link" onClick={e => { e.preventDefault(); navigate(href) }}>Open DM ↗</a>
                        )}
                      </div>
                    )
                  })
                )}
              </div>
            )}
            {tray === 'opens' && (
              <div className="sl5-tray-inner">
                {snap.recent_opens.length === 0 ? (
                  <p className="sl5-tray-empty">No human scan opens in the last 72 hours.</p>
                ) : (
                  snap.recent_opens.map((o: RecentScanOpen) => {
                    const href = o.prospect_id ? dHash('dms', null, { seat: laneSeat(o.group_id), thread: o.prospect_id }) : null
                    return (
                      <div key={`${o.group_id}:${o.slug}`} className="sl5-tray-row">
                        <span className={`sl5-chip sl5-chip-${laneTone(o.group_id)}`}>{laneLabel(o.group_id)}</span>
                        <span className="sl5-tray-main">
                          <b>{o.label}</b>
                          <small>{o.opens_72h} {o.opens_72h === 1 ? 'open' : 'opens'} · {relTime(o.last_open_at)}</small>
                        </span>
                        {href && (
                          <a href={href} className="sl5-tray-link" onClick={e => { e.preventDefault(); navigate(href) }}>Open DM ↗</a>
                        )}
                      </div>
                    )
                  })
                )}
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  )
}
