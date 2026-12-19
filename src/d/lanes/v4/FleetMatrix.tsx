/* ==========================================================================
   src/d/lanes/v4/FleetMatrix.tsx — The At-a-Glance All-Lanes Command Center.

   Shows EVERY active client and EVERY active LinkedIn seat (Ivan: Iván, Anna,
   Leah · SwishDM: Jonathan, Zeke · RISE: Mattan) on ONE compact, scannable,
   zero-scroll screen. Never sums caps/invites across seats. Click any seat
   card to glide straight into its focused detail workspace; click a waiting
   reply count to jump straight to that seat's DMs.
   ========================================================================== */
import { motion } from 'motion/react'
import { dHash } from '../../route'
import type { GroupDef, SeatDef, SeatKey } from '../../seatGroups'
import type { SeatActivity } from '../acceptShift'
import { acceptPct, arrow, posterPct, recentPct, recentShift } from '../acceptShift'
import type { HarvestClientKey, HarvestStatusMap, ReadyMeta, StudioLight } from '../useLanesLive'
import { HarvestPill } from './HarvestLogs'
import { SpringNumber, type LanesMotionEngine } from './lanesMotion'
import { RampTimeline } from './RampTimeline'
import type { SeatCardModel } from './SeatGroups'

export type FleetTelemetry = {
  invSent: number | null
  invCap: number | null
  byWeek: boolean
  weekUsed: number | null
  weekCap: number | null
  dmSent: number | null
  dmCap: number | null
  inmailSent: number | null
  inmailCap: number | null
  hasInmail: boolean
  ready: number | null
  runwayDays: number | null
  sharedQueue: boolean
  rampNote: string | null
  windowNote: string | null
  isStudio: boolean
  studio?: StudioLight | null
}

function pct(used: number | null, cap: number | null): number {
  if (used == null || cap == null || cap <= 0) return 0
  return Math.max(0, Math.min(100, Math.round((used / cap) * 100)))
}

function toneClass(tone: string, word: string): 'live' | 'warn' | 'urgent' | 'dim' {
  const w = word.toLowerCase()
  if (w.includes('rate limit') || w.includes('incident') || w.includes('no leads')) return 'urgent'
  if (tone === 'warn' || w.includes('cap') || w.includes('hold')) return 'warn'
  if (tone === 'live') return 'live'
  return 'dim'
}

type AttentionItem = {
  seatKey: SeatKey
  groupKey: GroupDef['key']
  name: string
  reason: string
  severity: 'urgent' | 'warn'
}

export function FleetMatrix({
  groups,
  models,
  telemetry,
  activity,
  readyMeta,
  harvest,
  now = Date.now(),
  groupWaiting,
  syncing = false,
  motionEngine,
  replayKey,
  onOpenSeat,
  onOpenGroup,
}: {
  groups: readonly GroupDef[]
  models: Partial<Record<SeatKey, SeatCardModel>>
  telemetry: Partial<Record<SeatKey, FleetTelemetry>>
  activity: SeatActivity[] | null
  readyMeta: ReadyMeta | null
  harvest?: HarvestStatusMap
  now?: number
  groupWaiting?: Partial<Record<GroupDef['key'], number | null>>
  syncing?: boolean
  motionEngine: LanesMotionEngine
  replayKey: number
  onOpenSeat: (group: GroupDef['key'], seat: SeatKey) => void
  onOpenGroup: (group: GroupDef['key']) => void
}) {
  const actMap = new Map((activity ?? []).map(a => [a.seat_key, a]))
  const anyLoading = groups.some(g => g.seats.some(s => models[s.key]?.loading))
  const activeHarvestClients = groups.filter(g => Boolean(harvest?.[g.key as HarvestClientKey]?.active))

  // Build actionable attention pills (urgent faults, rate limits, 0-stock, tight stock).
  const alerts: AttentionItem[] = []
  if (!anyLoading) {
    for (const g of groups) {
      const gh = harvest?.[g.key as HarvestClientKey]
      for (const s of g.seats) {
        const m = models[s.key]
        const t = telemetry[s.key]
        if (!m || m.loading) continue
        const feedingZero = !t?.isStudio && t?.ready === 0 && Boolean(gh?.active || gh?.feeding)
        const cls = feedingZero ? 'warn' : toneClass(m.state.tone, m.state.word)
        if (feedingZero) {
          alerts.push({ seatKey: s.key, groupKey: g.key, name: s.name, reason: gh?.active ? '0 ready · harvesting' : '0 ready · feeding', severity: 'warn' })
        } else if (cls === 'urgent') {
          alerts.push({ seatKey: s.key, groupKey: g.key, name: s.name, reason: m.state.word, severity: 'urgent' })
        } else if (m.warn.length > 0) {
          alerts.push({ seatKey: s.key, groupKey: g.key, name: s.name, reason: m.warn[0], severity: 'warn' })
        } else if (!t?.isStudio && t?.ready != null && t.ready <= 5 && t.ready > 0) {
          // Only add one shared-queue alert per split tenant to avoid duplicate pills.
          if (!t.sharedQueue || s.isDefault) {
            alerts.push({ seatKey: s.key, groupKey: g.key, name: t.sharedQueue ? g.label : s.name, reason: `${t.ready} ready left`, severity: 'warn' })
          }
        }
      }
    }
  }

  const allSeatsCount = groups.reduce((acc, g) => acc + g.seats.length, 0)
  let cardIndex = 0

  return (
    <div className="dl5-fleet" data-band="fleet-matrix" key={replayKey}>
      {/* Compact Fleet Alert / Health Summary Ribbon */}
      <motion.div
        className="dl5-ribbon"
        initial={motionEngine.effective === 'off' ? false : { opacity: 0, y: -motionEngine.travel * 0.5 }}
        animate={{ opacity: 1, y: 0 }}
        transition={motionEngine.fade}
      >
        <div className="dl5-ribbon-left">
          <span className="dl5-ribbon-title">All active lanes</span>
          <span className="dl5-ribbon-count">{allSeatsCount} seats across {groups.length} clients</span>
        </div>
        <div className="dl5-ribbon-alerts" role="list" aria-label="Attention items">
          {activeHarvestClients.length > 0 && (
            <span
              className="dl5-hpill dl5-hpill-active"
              data-fleet-harvesting={activeHarvestClients.length}
              title={`Actively harvesting leads for ${activeHarvestClients.map(g => g.label).join(', ')}`}
            >
              <span className={`dl5-hspin${motionEngine.pulseOn ? '' : ' dl5-hspin-still'}`} aria-hidden="true" />
              <b>
                {activeHarvestClients.length === 1
                  ? `Harvesting ${activeHarvestClients[0].label}`
                  : `${activeHarvestClients.length} lanes harvesting`}
              </b>
            </span>
          )}
          {anyLoading || (syncing && alerts.length === 0 && !activity) ? (
            <span className="dl5-chip-sync">
              <i className="dl5-dot" />
              Syncing live telemetry…
            </span>
          ) : alerts.length === 0 ? (
            <span className="dl5-chip-ok">
              <i className={`dl5-dot dl5-dot-live${motionEngine.pulseOn ? ' dl5-dot-pulse' : ''}`} />
              All lanes clear
            </span>
          ) : (
            alerts.map(a => (
              <button
                key={`${a.seatKey}:${a.reason}`}
                type="button"
                role="listitem"
                className={`dl5-alert-pill dl5-alert-${a.severity}`}
                onClick={() => onOpenSeat(a.groupKey, a.seatKey)}
              >
                <i className="dl5-dot" />
                <b>{a.name}</b>
                <span>{a.reason}</span>
              </button>
            ))
          )}
        </div>
      </motion.div>

      {/* Client Swimlanes */}
      <div className="dl5-groups-stack">
        {groups.map(g => {
          const isSplit = g.seats.length > 1 && g.seats.every(s => s.tenant === g.seats[0].tenant)
          const sharedT = isSplit ? telemetry[g.seats[0].key] : undefined
          const swishAwaiting = g.key === 'swishdm' ? readyMeta?.swishdm_awaiting_release : undefined
          const gh = harvest?.[g.key as HarvestClientKey] ?? null

          return (
            <section key={g.key} className="dl5-client-group" data-fleet-group={g.key} aria-label={`${g.label} lanes`}>
              <header className="dl5-client-head">
                <button
                  type="button"
                  className="dl5-client-title"
                  onClick={() => onOpenGroup(g.key)}
                  title={`Open ${g.label} overview`}
                >
                  <span className={`dl5-client-mark dl5-mark-${g.key}`}>{g.label[0]}</span>
                  <h2>{g.label}</h2>
                  <span className="dl5-client-meta">{g.seats.length} {g.seats.length === 1 ? 'seat' : 'seats'}</span>
                  <span className="dl5-client-arrow" aria-hidden="true">›</span>
                </button>
                <div className="dl5-client-badges">
                  <HarvestPill status={gh} now={now} pulseOn={motionEngine.pulseOn} />
                  {isSplit && (groupWaiting?.[g.key] ?? 0) > 0 && (
                    <a
                      href={dHash('dms', null, { group: g.key })}
                      className="dl5-shared-dm-badge"
                      title={`Open ${g.label}'s waiting DMs`}
                    >
                      <b>{groupWaiting![g.key]}</b> DM waiting ›
                    </a>
                  )}
                  {isSplit && sharedT?.ready != null && (
                    <span className={`dl5-shared-badge${sharedT.ready <= 5 ? ' dl5-shared-low' : ''}`}>
                      Shared queue: <b>{sharedT.ready}</b> ready
                      {swishAwaiting != null && swishAwaiting > 0 ? ` · ${swishAwaiting} awaiting release` : ''}
                    </span>
                  )}
                </div>
              </header>

              <div className={`dl5-seat-grid dl5-seat-grid-${Math.min(3, g.seats.length)}`}>
                {g.seats.map((s: SeatDef) => {
                  const idx = cardIndex++
                  const m = models[s.key]
                  const t = telemetry[s.key]
                  const act = actMap.get(s.key)
                  const loading = Boolean(m?.loading)
                  const feedingZero = !loading && !t?.isStudio && t?.ready === 0 && Boolean(gh?.active || gh?.feeding)
                  const rawWord = m?.state.word ?? 'Syncing'
                  const word = feedingZero && rawWord === 'No leads ready'
                    ? (gh?.active ? 'Harvesting' : 'Feeding live')
                    : rawWord
                  const cls = loading ? 'dim' : feedingZero ? 'live' : toneClass(m?.state.tone ?? 'dim', rawWord)
                  const invPct = pct(t?.invSent ?? null, t?.invCap ?? null)
                  const wkPct = pct(t?.weekUsed ?? null, t?.weekCap ?? null)
                  const activelySending = !loading && cls === 'live' && (t?.invCap ?? 0) > 0 && (t?.invSent ?? 0) < (t?.invCap ?? 0)
                  const acc3d = act ? recentPct(act) : null
                  const acc3dShift = act ? recentShift(act) : 0
                  const acc7d = act ? acceptPct(act) : null
                  const postP = act ? posterPct(act) : null
                  const waiting = m?.waiting ?? null
                  const readyLow = !loading && t?.ready != null && (t.ready === 0 || (!t.isStudio && t.ready <= 5))

                  return (
                    <motion.article
                      key={s.key}
                      className={`dl5-card dl5-card-${cls}${loading ? ' dl5-card-loading' : ''}`}
                      data-fleet-seat={s.key}
                      initial={motionEngine.effective === 'off' ? false : { opacity: 0, y: motionEngine.travel, scale: 0.99 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      transition={{ ...motionEngine.spring, delay: motionEngine.stagger(idx) }}
                      whileHover={motionEngine.effective === 'off' ? undefined : { y: -2, transition: { duration: 0.14 } }}
                      onClick={() => onOpenSeat(g.key, s.key)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={e => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          onOpenSeat(g.key, s.key)
                        }
                      }}
                      aria-label={`${s.full}, ${word}. Open lane details`}
                    >
                      {/* Top identity + status pill */}
                      <div className="dl5-card-top">
                        <div className="dl5-card-id">
                          <span className={`dl5-avatar dl5-av-${g.key}`} aria-hidden="true">{s.name[0]}</span>
                          <div className="dl5-card-names">
                            <b>{s.full}</b>
                            <small>{t?.isStudio ? 'SDR LinkedIn' : t?.rampNote ? t.rampNote : t?.windowNote ? t.windowNote : `${g.label} seat`}</small>
                          </div>
                        </div>
                        <span className={`dl5-status dl5-status-${feedingZero && gh?.active ? 'harvest' : cls}`}>
                          {feedingZero && gh?.active ? (
                            <span className={`dl5-hspin dl5-hspin-sm${motionEngine.pulseOn ? '' : ' dl5-hspin-still'}`} aria-hidden="true" />
                          ) : (
                            <i className={`dl5-dot${activelySending && motionEngine.pulseOn ? ' dl5-dot-pulse' : ''}`} />
                          )}
                          {word}
                        </span>
                      </div>

                      {/* Hero Invites Progress Meter */}
                      <div className="dl5-hero-meter">
                        <div className="dl5-meter-head">
                          <span className="dl5-meter-label">Invites today</span>
                          <div className="dl5-meter-val">
                            {loading ? (
                              <span className="dl5-skel dl5-skel-num" aria-label="Loading invites" />
                            ) : (
                              <>
                                {t?.invSent != null ? (
                                  <SpringNumber value={t.invSent} rollOn={motionEngine.rollOn} speed={motionEngine.prefs.speed} className="dl5-big-num" />
                                ) : (
                                  <span className="dl5-big-num">?</span>
                                )}
                                <span className="dl5-cap-den">/{t?.invCap ?? '?'}</span>
                                {t?.byWeek && <span className="dl5-micro-tag dl5-tag-warn">wk cap</span>}
                              </>
                            )}
                          </div>
                        </div>
                        <div className="dl5-track" aria-hidden="true">
                          <motion.div
                            className={`dl5-fill dl5-fill-${cls}${activelySending && motionEngine.pulseOn ? ' dl5-fill-shimmer' : ''}`}
                            initial={motionEngine.effective === 'off' ? false : { width: 0 }}
                            animate={{ width: `${invPct}%` }}
                            transition={{ ...motionEngine.spring, delay: motionEngine.stagger(idx) + 0.04 }}
                          />
                        </div>
                        <div className="dl5-meter-foot">
                          {t?.isStudio && t.studio ? (
                            <span>
                              <b>{t.studio.pending}</b> pending · <b>{t.studio.accepted}</b> accepted · <b>{t.studio.replied}</b> replied
                            </span>
                          ) : t?.weekCap != null ? (
                            <span className="dl5-week-line">
                              <span>Week <b>{t.weekUsed ?? '?'}</b>/{t.weekCap}</span>
                              <span className="dl5-week-mini" aria-hidden="true"><i style={{ width: `${wkPct}%` }} /></span>
                            </span>
                          ) : (
                            <span>{t?.windowNote ?? 'Daily invite budget'}</span>
                          )}
                          <span className="dl5-pct-num">{t?.invCap ? `${invPct}%` : ''}</span>
                        </div>
                      </div>

                      {/* 4-Column Compact Telemetry Micro-Grid */}
                      <div className="dl5-telemetry">
                        <div className="dl5-cell">
                          <small>{t?.isStudio ? 'Replied' : 'DMs'}</small>
                          {loading ? (
                            <span className="dl5-skel dl5-skel-sm" />
                          ) : t?.isStudio ? (
                            <strong>{t.studio ? <SpringNumber value={t.studio.replied} rollOn={motionEngine.rollOn} speed={motionEngine.prefs.speed} /> : '—'}</strong>
                          ) : (
                            <strong>
                              {t?.dmSent != null ? <SpringNumber value={t.dmSent} rollOn={motionEngine.rollOn} speed={motionEngine.prefs.speed} /> : '—'}
                              {t?.dmCap != null && <em>/{t.dmCap}</em>}
                            </strong>
                          )}
                          {!loading && t?.hasInmail && (
                            <span className="dl5-sub-cell">InMail {t.inmailSent ?? '?'}{t.inmailCap != null ? `/${t.inmailCap}` : ''}</span>
                          )}
                        </div>

                        <div className={`dl5-cell${readyLow && !feedingZero ? ' dl5-cell-warn' : feedingZero ? ' dl5-cell-feed' : ''}`}>
                          <small>{t?.isStudio ? 'Queued' : 'Ready'}</small>
                          <strong>
                            {t?.ready != null ? <SpringNumber value={t.ready} rollOn={motionEngine.rollOn} speed={motionEngine.prefs.speed} /> : '—'}
                          </strong>
                          <span className="dl5-sub-cell">
                            {t?.isStudio
                              ? 'qualified'
                              : feedingZero
                                ? (gh?.active ? 'harvesting…' : 'feeding live')
                                : t?.runwayDays != null
                                  ? `${t.runwayDays}d runway`
                                  : t?.sharedQueue
                                    ? 'shared'
                                    : t?.ready === 0
                                      ? 'empty'
                                      : 'in queue'}
                          </span>
                        </div>

                        <div className="dl5-cell">
                          <small>Accept</small>
                          <strong>
                            {acc3d != null ? (
                              <span className={acc3dShift < 0 ? 'dl5-down' : acc3dShift > 0 ? 'dl5-up' : undefined}>
                                {acc3d}%{acc3dShift !== 0 ? ` ${arrow(acc3dShift)}` : ''}
                              </span>
                            ) : acc7d != null ? (
                              <span>{acc7d}%</span>
                            ) : (
                              '—'
                            )}
                          </strong>
                          <span className="dl5-sub-cell">
                            {postP != null ? `${postP}% posters` : acc7d != null && acc3d != null ? `7d ${acc7d}%` : '3d / 7d'}
                          </span>
                        </div>

                        <div className="dl5-cell">
                          <small>Waiting</small>
                          {waiting != null && waiting > 0 ? (
                            <a
                              href={dHash('dms', null, { seat: s.key })}
                              className="dl5-wait-link"
                              onClick={e => e.stopPropagation()}
                              title={`Open ${s.name}'s ${waiting} waiting DM${waiting === 1 ? '' : 's'}`}
                            >
                              <SpringNumber value={waiting} rollOn={motionEngine.rollOn} speed={motionEngine.prefs.speed} />
                              <span>DMs ›</span>
                            </a>
                          ) : (
                            <strong className="dl5-muted">{waiting ?? '—'}</strong>
                          )}
                          <span className="dl5-sub-cell">{waiting === 0 ? 'inbox clear' : waiting != null ? 'needs reply' : ''}</span>
                        </div>
                      </div>

                      {/* Conditional inline warning footer — zero noise when healthy */}
                      {m && m.warn.length > 0 && (
                        <div className="dl5-card-warn" data-seat-warning="">
                          {m.warn.join(' · ')}
                        </div>
                      )}
                    </motion.article>
                  )
                })}
              </div>
            </section>
          )
        })}
      </div>

      {/* uistacks #3: Compact Per-Seat Send-Window & 7d Ramp Timeline */}
      <RampTimeline
        groups={groups}
        models={models}
        telemetry={telemetry}
        now={now}
        onOpenSeat={onOpenSeat}
      />
    </div>
  )
}
