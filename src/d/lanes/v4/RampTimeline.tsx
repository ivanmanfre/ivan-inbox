/* ==========================================================================
   src/d/lanes/v4/RampTimeline.tsx — uistacks #3 Seat Ramp & Send-Window Timeline.

   Strictly per-seat (never sums caps or invites across seats). Shows each
   active seat's daily send window against a live Warsaw-time "Now" marker,
   or toggles to its 7d ramp & weekly cap progression. Clicking any seat row
   drills straight into that seat.
   ========================================================================== */
import { useState } from 'react'
import type { GroupDef, SeatKey } from '../../seatGroups'
import type { FleetTelemetry } from './FleetMatrix'
import type { SeatCardModel } from './SeatGroups'

type Mode = 'window' | 'ramp'

const START_H = 7
const END_H = 22
const SPAN_H = END_H - START_H
const HOUR_TICKS = [8, 11, 14, 17, 20]

function warsawHourFloat(ms: number): number {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Warsaw',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date(ms))
    const h = Number(parts.find(p => p.type === 'hour')?.value ?? '12')
    const m = Number(parts.find(p => p.type === 'minute')?.value ?? '0')
    return h + m / 60
  } catch {
    const d = new Date(ms)
    return d.getUTCHours() + d.getUTCMinutes() / 60
  }
}

function pctOf(used: number | null | undefined, cap: number | null | undefined): number {
  if (used == null || cap == null || cap <= 0) return 0
  return Math.max(0, Math.min(100, Math.round((used / cap) * 100)))
}

function parseWindowSpan(windowNote: string | null | undefined): { startPct: number; widthPct: number } {
  // Parse notes like "Window 09:00–18:00" or "08:00-17:00"; default to active 08:30–19:00 workday.
  if (windowNote) {
    const m = windowNote.match(/(\d{1,2})(?::(\d{2}))?\s*[–—-]\s*(\d{1,2})(?::(\d{2}))?/)
    if (m) {
      const s = Number(m[1]) + Number(m[2] ?? '0') / 60
      const e = Number(m[3]) + Number(m[4] ?? '0') / 60
      if (e > s) {
        const left = Math.max(0, Math.min(94, ((s - START_H) / SPAN_H) * 100))
        const right = Math.max(left + 6, Math.min(100, ((e - START_H) / SPAN_H) * 100))
        return { startPct: left, widthPct: right - left }
      }
    }
  }
  const left = ((8.5 - START_H) / SPAN_H) * 100
  const width = ((18.5 - 8.5) / SPAN_H) * 100
  return { startPct: left, widthPct: width }
}

function parseRampSteps(rampNote: string | null | undefined, cap: number | null | undefined): number[] {
  if (rampNote) {
    const nums = [...rampNote.matchAll(/\b(\d{1,3})\b/g)].map(m => Number(m[1])).filter(n => n > 0 && n <= 200)
    if (nums.length >= 2) return nums.slice(0, 5)
  }
  return cap != null && cap > 0 ? [cap] : []
}

function barTone(tone: string | undefined, word: string | undefined): 'live' | 'warn' | 'urgent' | 'dim' {
  const w = (word ?? '').toLowerCase()
  if (w.includes('rate limit') || w.includes('incident') || w.includes('no leads')) return 'urgent'
  if (tone === 'warn' || w.includes('cap') || w.includes('hold')) return 'warn'
  if (tone === 'live') return 'live'
  return 'dim'
}

export function RampTimeline({
  groups,
  models,
  telemetry,
  now,
  onOpenSeat,
}: {
  groups: readonly GroupDef[]
  models: Partial<Record<SeatKey, SeatCardModel>>
  telemetry: Partial<Record<SeatKey, FleetTelemetry>>
  now: number
  onOpenSeat: (group: GroupDef['key'], seat: SeatKey) => void
}) {
  const [mode, setMode] = useState<Mode>('window')
  const rows = groups.flatMap(g => g.seats.map(s => ({ group: g, seat: s, m: models[s.key], t: telemetry[s.key] })))
  if (!rows.length) return null

  const nowH = warsawHourFloat(now)
  const nowPct = Math.max(0, Math.min(100, ((nowH - START_H) / SPAN_H) * 100))
  const nowVisible = nowH >= START_H && nowH <= END_H
  const nowLabel = `${String(Math.floor(nowH)).padStart(2, '0')}:${String(Math.floor((nowH % 1) * 60)).padStart(2, '0')} CET`

  return (
    <section className="dl4-panel dl5-tl" data-band="ramp-timeline" aria-label="Seat send windows and ramp timeline">
      <header className="dl5-tl-head">
        <div className="dl5-tl-title">
          <h2>Send schedule &amp; ramp</h2>
          <small>Per-seat daily window &amp; cap pace · never summed</small>
        </div>
        <div className="dl5-tl-seg" role="tablist" aria-label="Timeline mode">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'window'}
            className={mode === 'window' ? 'on' : ''}
            onClick={() => setMode('window')}
          >
            Today window
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'ramp'}
            className={mode === 'ramp' ? 'on' : ''}
            onClick={() => setMode('ramp')}
          >
            7d Ramp
          </button>
        </div>
      </header>

      {mode === 'window' && (
        <div className="dl5-tl-axis" aria-hidden="true">
          <span />
          <div className="dl5-tl-axis-track">
            {HOUR_TICKS.map(h => (
              <span key={h} style={{ left: `${((h - START_H) / SPAN_H) * 100}%` }}>{String(h).padStart(2, '0')}:00</span>
            ))}
            {nowVisible && (
              <em className="dl5-tl-now-tag" style={{ left: `${nowPct}%` }}>Now · {nowLabel}</em>
            )}
          </div>
          <span />
        </div>
      )}

      <div className="dl5-tl-body">
        {rows.map(({ group, seat, m, t }) => {
          const cls = barTone(m?.state.tone, m?.state.word)
          const invPct = pctOf(t?.invSent, t?.invCap)
          const wkPct = pctOf(t?.weekUsed, t?.weekCap)
          const span = parseWindowSpan(t?.windowNote)
          const steps = parseRampSteps(t?.rampNote, t?.invCap)
          const maxStep = Math.max(1, ...steps, t?.invCap ?? 1)

          return (
            <button
              key={seat.key}
              type="button"
              className="dl5-tl-row"
              data-tl-seat={seat.key}
              onClick={() => onOpenSeat(group.key, seat.key)}
            >
              <span className="dl5-tl-seat">
                <span className={`dl5-tl-mark dl5-mark-${group.key}`} aria-hidden="true">{seat.name[0]}</span>
                <span className="dl5-tl-seat-text">
                  <b>{seat.name}</b>
                  <small>{group.label}</small>
                </span>
              </span>

              {mode === 'window' ? (
                <span className="dl5-tl-lane" aria-hidden="true">
                  <span
                    className={`dl5-tl-win dl5-tl-win-${cls}`}
                    style={{ left: `${span.startPct}%`, width: `${span.widthPct}%` }}
                  >
                    <i className={`dl5-tl-fill dl5-tl-fill-${cls}`} style={{ width: `${invPct}%` }} />
                    <span className="dl5-tl-win-lbl">
                      {t?.windowNote ? t.windowNote : `${t?.invSent ?? '?'}/${t?.invCap ?? '?'} invites`}
                    </span>
                  </span>
                  {nowVisible && <i className="dl5-tl-now-line" style={{ left: `${nowPct}%` }} />}
                </span>
              ) : (
                <span className="dl5-tl-ramp">
                  {steps.length > 1 ? (
                    <span className="dl5-tl-steps" aria-label={`Ramp steps ${steps.join(' to ')}`}>
                      {steps.map((v, idx) => (
                        <span key={idx} className={`dl5-tl-step${idx === 0 ? ' dl5-tl-step-now' : ''}`}>
                          <i style={{ width: `${Math.max(18, Math.round((v / maxStep) * 100))}%` }} />
                          <b>{v}/d</b>
                        </span>
                      ))}
                    </span>
                  ) : (
                    <span className="dl5-tl-wktrack" aria-hidden="true">
                      <i className={`dl5-tl-fill dl5-tl-fill-${cls}`} style={{ width: `${t?.weekCap ? wkPct : invPct}%` }} />
                      <span className="dl5-tl-win-lbl">
                        {t?.weekCap != null ? `${t.weekUsed ?? '?'}/${t.weekCap} this week` : `Steady cap ${t?.invCap ?? '?'}/d`}
                      </span>
                    </span>
                  )}
                </span>
              )}

              <span className="dl5-tl-meta">
                <b>{t?.invSent ?? '?'}/{t?.invCap ?? '?'}</b>
                <small className={`dl5-tl-state dl5-tl-state-${cls}`}>{m?.state.word ?? 'Syncing'}</small>
              </span>
            </button>
          )
        })}
      </div>
    </section>
  )
}
