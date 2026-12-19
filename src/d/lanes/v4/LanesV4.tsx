/* ==========================================================================
   src/d/lanes/v4/LanesV4.tsx — Next-Level Live Lanes Command Center.

   Features:
     - Single-roundtrip live data engine (useLanesLive): 1 fast bundle RPC +
       Supabase Realtime + 25s lightweight delta tick (~250ms, 3KB). Zero
       28-query storms, zero 10,000-row browser downloads, zero timeouts.
     - First-glance FleetMatrix ("All lanes"): EVERY active seat across
       Ivan, SwishDM, and RISE visible on ONE zero-scroll screen.
     - Focused tabbed drill-down for any client or seat, preserving every
       deep link (?seat=, ?group=, ?range=, ?sheet=, ?setup=) and every
       tenant-isolation invariant.
     - Live Motion Studio right in the header to dial animation intensity,
       speed, spring feel, live pulse, and rolling numbers in real time.
   ========================================================================== */
import { Sourcing } from './Sourcing'
import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { useLanes } from '../../../hooks/useLanes'
import { monitorLiveness } from '../../../lib/campaignControl'
import type { PlaceProps } from '../../places'
import { dHash } from '../../route'
import { SEATS, STUDIO_NAME, isStudioSeat, outreachSeats, type Seat, type StudioSeat } from '../../seats'
import { useReportFailed } from '../../shell/health'
import { AnswerRow } from '../../ui/AnswerRow'
import { DIcon } from '../../ui/icons'
import { Failed, Offline } from '../../ui/states'
import { useOnline } from '../../ui/useOnline'
import type { BandCtx } from '../bandCells'
import { ChannelsSheet } from '../ChannelsSheet'
import { ControlSheet } from '../ControlSheet'
import { monitorLine } from '../foot'
import { RangeSheet } from '../LedgerSheet'
import { answerOf, hm, RANGES, type Range } from '../model'
import { storedSeat, storeSeat } from '../prefs'
import { Strip } from './Strip'
import { SeatView4 } from './SeatView'
import { AnnaLane } from '../AnnaLane'
import { useAnnaLane } from '../anna'
import { LinkedInConnectionLane } from '../LinkedInConnectionLane'
import { LanesSheet, type SheetKind } from '../Sheets'
import type { SeatActivity } from '../acceptShift'
import { useLanesLive, type HarvestClientKey, type HarvestLiveStatus } from '../useLanesLive'
import {
  ClientTotals, GroupStrip, GroupSupply, SeatCards, SharedSeatView,
  fleetTelemetryOf, seatCardModel, type SeatCardModel,
} from './SeatGroups'
import { FleetMatrix, type FleetTelemetry } from './FleetMatrix'
import { RampTimeline } from './RampTimeline'
import { MotionStudio, useLanesMotion } from './lanesMotion'
import { groupDef, isSeatKey, isSplitTenant, pickSeats, pickToStored, resolvePick, type GroupKey, type SeatKey, type SeatPick } from '../../seatGroups'
import { useSeatGroups } from '../../useSeatGroups'
import { useFrameCounts } from '../../counts/useFrameCounts'
import '../lanes.css'
import '../lanes3.css'
import './lanes4.css'

const LANES_PICK = 'd-lanes-pick-v3'
const OVERVIEW_TOKEN = 'overview'

function readLanesPick(): string | null { try { return localStorage.getItem(LANES_PICK) } catch { return null } }
function writeLanesPick(raw: string) { try { localStorage.setItem(LANES_PICK, raw) } catch { /* private mode */ } }

const SHEETS: SheetKind[] = ['decisions', 'log', 'ledger', 'delivery', 'problems']
const isSeat = (v: string | null): v is Seat => (SEATS as readonly string[]).includes(v ?? '')

/** Isolated Studio detail wrapper so full 100-row studio RPC only fires when viewing Anna or Leah's detail page. */
function StudioDetail({
  seat,
  activity,
  harvest,
  waiting,
  now,
}: {
  seat: StudioSeat
  activity?: SeatActivity | null
  harvest?: HarvestLiveStatus | null
  waiting?: number | null
  now: number
}) {
  const studio = useAnnaLane(seat)
  return (
    <AnnaLane
      seat={seat}
      read={studio.read}
      refresh={studio.refresh}
      control={studio.control}
      activity={activity}
      harvest={harvest}
      waiting={waiting}
      now={now}
    />
  )
}

/** Isolated setup viewer for connection-setup deep links (?setup=...). */
function SetupDetail({ setupKey }: { setupKey: string }) {
  const anna = useAnnaLane('anna')
  const setup = anna.read.value?.setups.find(s => s.key === setupKey)
  return <LinkedInConnectionLane setup={setup} read={anna.read} refresh={anna.refresh} />
}

function relativeSync(at: number | null, now: number): string {
  if (at == null) return 'Syncing…'
  const sec = Math.max(0, Math.round((now - at) / 1000))
  if (sec < 5) return 'Just now'
  if (sec < 60) return `${sec}s ago`
  const min = Math.round(sec / 60)
  return `${min}m ago`
}

export default function LanesPage({ layout, route, navigate }: PlaceProps) {
  const motionEngine = useLanesMotion()
  const live = useLanesLive()
  const { data, at, refresh, ramps, studioLight, seatActivity, interestPerf, readyMeta, harvest, syncing, status, coreFailed, loadInboundExtras } = live
  const reg = useLanes()
  const online = useOnline()

  const [now, setNow] = useState(() => at ?? Date.now())
  const [replayKey, setReplayKey] = useState(0)
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => { setNow(at ?? Date.now()) }, [at])
  // Keep relative sync clock fresh every 10s without triggering any network reads.
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 10_000)
    return () => window.clearInterval(t)
  }, [])

  useReportFailed('lanes', coreFailed)

  const q = route.query
  const setupSeat = isStudioSeat(q.get('setup')) ? q.get('setup') as StudioSeat : null
  const setupKey = setupSeat ? null : q.get('setup')
  const seats: Seat[] = outreachSeats(reg.lanes)
  const cols = seats.length ? seats : [...SEATS]
  const [kept, setKept] = useState<Seat>(storedSeat)

  const sg = useSeatGroups()
  const counts = useFrameCounts()
  const grouped = sg.on && !setupKey
  const [keptPick, setKeptPick] = useState<string | null>(readLanesPick)

  const hasExplicitRouteTarget = Boolean(setupSeat || q.get('seat') || q.get('group') || q.get('sheet'))
  // Default landing view with no explicit ?group/?seat is the All-Lanes Command Center ('overview').
  const inOverview = grouped && !hasExplicitRouteTarget && (keptPick === OVERVIEW_TOKEN || keptPick == null)

  const gpick: SeatPick = resolvePick(sg.groups, setupSeat ?? q.get('seat'), q.get('group'), keptPick === OVERVIEW_TOKEN ? null : keptPick, 'ivan')
  const shown = pickSeats(sg.groups, gpick)
  const one = gpick.seat === 'all' ? null : shown[0] ?? null
  const seat: Seat = grouped
    ? (one && one.key !== 'swishdm_zeke' ? one.tenant : one?.tenant ?? 'ivan')
    : setupSeat ?? (isSeat(q.get('seat')) ? (q.get('seat') as Seat) : cols.includes(kept) ? kept : cols[0])
  const groupAll = grouped && !inOverview && !one
  const sharedSeat = grouped && !inOverview && one && isSplitTenant(sg.groups, one.tenant) ? one : null

  const range = (RANGES as string[]).includes(q.get('range') ?? '') ? (q.get('range') as Range) : '7d'
  const sheet = q.get('sheet')
  const go = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(q)
    for (const [k, v] of Object.entries(patch)) { if (v == null) next.delete(k); else next.set(k, v) }
    navigate(dHash('lanes', null, next))
  }
  const pick = (s: Seat) => { storeSeat(s); setKept(s); go({ seat: s, setup: null, sheet: null, for: null, c: null }) }
  const setGPick = (p: SeatPick) => {
    const token = pickToStored(p)
    writeLanesPick(token)
    setKeptPick(token)
    go({ seat: null, group: null, setup: null, sheet: null, for: null, c: null })
  }
  const openOverview = () => {
    writeLanesPick(OVERVIEW_TOKEN)
    setKeptPick(OVERVIEW_TOKEN)
    go({ seat: null, group: null, setup: null, sheet: null, for: null, c: null })
  }
  const openFleetSeat = (group: GroupKey, seatKey: SeatKey) => {
    setGPick({ group, seat: seatKey })
  }
  const openFleetGroup = (group: GroupKey) => {
    const g = groupDef(sg.groups, group)
    setGPick({ group, seat: g && g.seats.length === 1 ? g.seats[0].key : 'all' })
  }

  const allSeats = sg.groups.flatMap(g => g.seats)
  const models: Partial<Record<SeatKey, SeatCardModel>> = Object.fromEntries(
    allSeats.map(x => [
      x.key,
      seatCardModel(
        x, data, now, undefined, counts.dmsKey[x.key], ramps,
        isSplitTenant(sg.groups, x.tenant),
        x.key === 'anna' ? studioLight.anna : x.key === 'leah' ? studioLight.leah : undefined,
      ),
    ]),
  )
  const telemetry: Partial<Record<SeatKey, FleetTelemetry>> = Object.fromEntries(
    allSeats.map(x => [
      x.key,
      fleetTelemetryOf(
        x, data, now, undefined, ramps,
        isSplitTenant(sg.groups, x.tenant),
        x.key === 'anna' ? studioLight.anna : x.key === 'leah' ? studioLight.leah : undefined,
      ),
    ]),
  )

  const ctx: BandCtx = {
    d: data, now, range, selected: sheet === 'campaign' ? q.get('c') : null,
    openCampaign: id => go({ sheet: 'campaign', c: id }),
    openSheet: (kind, s) => go({ sheet: kind, c: null, for: s ?? null }),
    openControl: s => go({ sheet: 'control', c: null, for: s }),
  }
  const setRange = (r: Range) => go({ range: r === '7d' ? null : r })
  const close = () => go({ sheet: null, c: null, for: null })

  const ans = answerOf(data.cc.value, cols, now, null)
  const forSeat = isSeat(q.get('for')) ? (q.get('for') as Seat) : null
  const gTenants = groupDef(sg.groups, gpick.group)?.seats.map(x => x.tenant).filter((t, i, a) => a.indexOf(t) === i) ?? []
  const sheetTenant: Seat | null = forSeat ?? (one ? one.tenant : gTenants.length === 1 ? gTenants[0] : null)
  const seatBound = sheet != null && sheet !== 'range' && sheet !== 'problems' && sheet !== 'campaign'
  const seatScope = grouped && one && isSplitTenant(sg.groups, one.tenant) && (sheet === 'channels' || sheet === 'log') && (forSeat == null || forSeat === one.tenant)
    ? { seatKey: one.key, isDefault: one.isDefault } : undefined
  const tenantWideSheet = grouped && seatBound && !seatScope && (sheetTenant == null || isSplitTenant(sg.groups, sheetTenant) || (forSeat != null && !gTenants.includes(forSeat)))
  const noSheet = (Boolean(sharedSeat) && sheet !== 'range' && !seatScope) || tenantWideSheet || (q.get('for') != null && !forSeat && isSeatKey(q.get('for')))
  const rangeSeats: Seat[] | undefined = grouped ? (sharedSeat ? [sharedSeat.tenant] : sheetTenant ? [sheetTenant] : gTenants) : undefined
  const sheetSeat: Seat = grouped && sheetTenant ? sheetTenant : forSeat ?? seat
  const sheetKey = `${sheet}:${grouped ? sheetSeat : 'legacy'}:${seatScope?.seatKey ?? ''}`

  const otherFailed = coreFailed - (data.cc.failed && !data.cc.value ? 1 : 0)
  const p = data.cc.value
  const staleMin = p && monitorLiveness(p, now) === 'stale' && p.monitor.last_tick_at
    ? Math.max(1, Math.round((now - Date.parse(p.monitor.last_tick_at)) / 6e4))
    : null

  const liveLabel = !online ? 'Offline' : status === 'syncing' ? 'Syncing' : status === 'degraded' ? 'Partial' : 'Live'
  const tools = (
    <div className="dl5-tools">
      <span
        className={`dl5-live-pill dl5-live-${!online ? 'off' : status}`}
        title={at ? `Live sync ${relativeSync(at, now)} · ${monitorLine(data, now)}` : 'Connecting to live lanes feed'}
      >
        <i className={`dl5-dot${status === 'live' && online && motionEngine.pulseOn ? ' dl5-dot-pulse' : ''}`} />
        <span>{liveLabel}</span>
        {at != null && online && <small className="dl5-live-age">{relativeSync(at, now)}</small>}
      </span>
      <MotionStudio engine={motionEngine} onReplay={() => setReplayKey(k => k + 1)} />
      <button
        type="button"
        className={`d-ib dl-refresh dl-refresh-${layout}${syncing ? ' dl5-spinning' : ''}`}
        data-verb="refresh"
        onClick={refresh}
        title={setupKey ? 'Refresh connection record' : isStudioSeat(seat) && !inOverview ? `Refresh ${STUDIO_NAME[seat]}’s lane` : `Read everything again · ${monitorLine(data, now)}`}
        aria-label="Refresh"
      >
        <DIcon name="retry" />
      </button>
    </div>
  )

  const activeViewKey = setupKey
    ? `setup:${setupKey}`
    : inOverview
      ? `overview:${replayKey}`
      : groupAll
        ? `group:${gpick.group}:${replayKey}`
        : sharedSeat
          ? `shared:${sharedSeat.key}:${replayKey}`
          : `seat:${seat}:${replayKey}`

  // Reset scroll smoothly to top when switching between Overview, clients, or seats.
  const navScopeKey = setupKey ? `setup:${setupKey}` : inOverview ? 'overview' : `${gpick.group}:${gpick.seat}`
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }, [navScopeKey])

  const groupWaiting: Partial<Record<GroupKey, number | null>> = Object.fromEntries(
    sg.groups.map(g => {
      const tenants = [...new Set(g.seats.map(s => s.tenant))]
      const vals = tenants.map(t => counts.dms[t]?.value?.needs)
      return [g.key, vals.every(v => v != null) ? vals.reduce((a, v) => a + (v ?? 0), 0) : null]
    }),
  )

  return (
    <div
      data-motion={motionEngine.dsLevel}
      data-lanes-motion={motionEngine.effective}
      className={`dl-root dl4 dl5 dl4-${layout}`}
      data-layout-v4="lanes"
      data-seat-groups={grouped ? sg.state : 'off'}
      style={{ '--dl5-speed': String(motionEngine.cssSpeed || 1) } as React.CSSProperties}
    >
      <AnswerRow
        title="Lanes"
        sub={setupKey || (isStudioSeat(seat) && !inOverview) ? null : staleMin != null ? `Monitor silent ${staleMin} min: numbers unverified.` : p ? ans.alert : null}
        tools={tools}
      />
      <div className="dl4-scroll" data-d-scroll ref={scrollRef}>
        {!online && <Offline since={at ? hm(at) : null} />}
        {!setupKey && !(isStudioSeat(seat) && !inOverview) && data.cc.failed && !data.cc.value && (
          <Failed what="the send monitor" detail={data.cc.failed} onRetry={refresh} />
        )}
        {!setupKey && !(isStudioSeat(seat) && !inOverview) && otherFailed > 0 && (
          <Failed what={otherFailed === 1 ? 'one of the reads on this page' : `${otherFailed} of the reads on this page`} onRetry={refresh} />
        )}
        {!setupKey && !(isStudioSeat(seat) && !inOverview) && p?.coverage.degraded && (
          <p className="dl-notice">Coverage degraded{p.coverage.degraded_reasons.length ? `: ${p.coverage.degraded_reasons.join(' · ')}` : '.'}</p>
        )}

        {grouped ? (
          <GroupStrip
            groups={sg.groups}
            pick={gpick}
            setPick={setGPick}
            models={models}
            inOverview={inOverview}
            onOverview={openOverview}
          />
        ) : (
          <Strip
            setupKey={setupKey}
            pickSetup={key => go({ setup: key, sheet: null, for: null, c: null })}
            anna={{ value: studioLight.anna ? { ...studioLight.anna, qualified_queued: studioLight.anna.queued, setups: [], events: [] } : null, error: null, busy: false }}
            leah={{ value: studioLight.leah ? { ...studioLight.leah, qualified_queued: studioLight.leah.queued, setups: [], events: [] } : null, error: null, busy: false }}
            seats={cols}
            seat={seat}
            pick={pick}
            d={data}
            now={now}
            phone={layout === 'phone'}
          />
        )}

        {!setupKey && (inOverview || groupAll || sharedSeat || isStudioSeat(seat)) && gpick.group !== 'arch' &&
          <Sourcing scope={inOverview ? 'all' : grouped ? gpick.group : 'ivan'} />}

        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={activeViewKey}
            initial={motionEngine.effective === 'off' ? false : { opacity: 0, y: motionEngine.travel * 0.6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={motionEngine.effective === 'off' ? undefined : { opacity: 0, y: -motionEngine.travel * 0.4 }}
            transition={motionEngine.fade}
          >
            {setupKey ? (
              <SetupDetail setupKey={setupKey} />
            ) : inOverview ? (
              <FleetMatrix
                groups={sg.groups}
                models={models}
                telemetry={telemetry}
                activity={seatActivity.value}
                readyMeta={readyMeta}
                harvest={harvest}
                now={now}
                groupWaiting={groupWaiting}
                syncing={syncing}
                motionEngine={motionEngine}
                replayKey={replayKey}
                onOpenSeat={openFleetSeat}
                onOpenGroup={openFleetGroup}
              />
            ) : groupAll ? (
              <>
                <SeatCards seats={shown} models={models} activity={seatActivity.value} open={k => setGPick({ group: gpick.group, seat: k })} />
                {(() => {
                  const g = groupDef(sg.groups, gpick.group)
                  return g ? (
                    <RampTimeline
                      groups={[g]}
                      models={models}
                      telemetry={telemetry}
                      now={now}
                      onOpenSeat={openFleetSeat}
                    />
                  ) : null
                })()}
                {gTenants.filter(t => !isStudioSeat(t)).map(t => (
                  <GroupSupply
                    key={t}
                    seat={t}
                    d={data}
                    now={now}
                    retry={refresh}
                    harvest={harvest[t as HarvestClientKey] ?? null}
                    shared={isSplitTenant(sg.groups, t) ? shown.filter(x => x.tenant === t).map(x => x.name).join(' and ') : null}
                  />
                ))}
                {gTenants.length === 1 && isSplitTenant(sg.groups, gTenants[0]) && (
                  <ClientTotals
                    seat={gTenants[0]}
                    label={groupDef(sg.groups, gpick.group)?.label ?? ''}
                    names={shown.map(x => x.name)}
                    interestPerf={interestPerf}
                    onRetry={refresh}
                  />
                )}
              </>
            ) : sharedSeat ? (
              <SharedSeatView
                key={sharedSeat.key}
                s={sharedSeat}
                m={models[sharedSeat.key]}
                telemetry={telemetry[sharedSeat.key]}
                readyMeta={readyMeta}
                harvest={harvest[sharedSeat.tenant as HarvestClientKey] ?? null}
                activity={seatActivity.value?.find(a => a.seat_key === sharedSeat.key) ?? null}
                ctx={ctx}
                defaultName={groupDef(sg.groups, gpick.group)?.seats.find(x => x.isDefault)?.name ?? 'the main seat'}
                openDefault={() => setGPick({ group: gpick.group, seat: 'all' })}
              />
            ) : isStudioSeat(seat) ? (
              <StudioDetail
                key={seat}
                seat={seat}
                activity={seatActivity.value?.find(a => a.seat_key === seat) ?? null}
                harvest={harvest.ivan ?? null}
                waiting={counts.dmsKey[seat]?.value?.needs ?? null}
                now={now}
              />
            ) : (
              <SeatView4
                key={seat}
                seat={seat}
                ctx={ctx}
                range={range}
                setRange={setRange}
                retry={refresh}
                onCustom={() => go({ sheet: 'range', c: null })}
                sharedTenant={grouped && isSplitTenant(sg.groups, seat)}
                card={grouped && one ? models[one.key] : undefined}
                telemetry={telemetry[seat]}
                seatActivity={seatActivity}
                interestPerf={interestPerf}
                harvest={harvest[seat as HarvestClientKey] ?? null}
                onLoadInboundExtras={loadInboundExtras}
              />
            )}
          </motion.div>
        </AnimatePresence>
      </div>

      {!noSheet && !setupKey && !isStudioSeat(seat) && !isStudioSeat(forSeat) && sheet === 'range' && (
        <RangeSheet key={sheetKey} seats={rangeSeats} from={q.get('from')} to={q.get('to')} setRange={(from, to) => go({ from, to })} onClose={() => go({ sheet: null, from: null, to: null })} />
      )}
      {!noSheet && !setupKey && !isStudioSeat(seat) && !isStudioSeat(forSeat) && sheet === 'channels' && (
        <ChannelsSheet key={sheetKey} scope={seatScope} seat={sheetSeat} setSeat={s => go({ for: s })} now={now} onClose={close} />
      )}
      {!noSheet && !setupKey && !isStudioSeat(seat) && !isStudioSeat(forSeat) && sheet === 'control' && (
        <ControlSheet
          key={sheetKey}
          seat={sheetSeat}
          p={data.cc.value}
          pFailed={data.cc.failed}
          gov={data.gov.value?.find(x => x.client_id === sheetSeat) ?? null}
          pauses={data.pauses.value}
          pausesFailed={data.pauses.failed}
          now={now}
          onClose={close}
        />
      )}
      {!noSheet && !setupKey && !isStudioSeat(seat) && !isStudioSeat(forSeat) && sheet && (SHEETS as string[]).includes(sheet) && (
        <LanesSheet
          key={sheetKey}
          kind={sheet as SheetKind}
          seatScope={seatScope}
          seat={forSeat}
          scope={grouped && sheetTenant ? sheetTenant : undefined}
          p={data.cc.value}
          pFailed={data.cc.failed}
          range={range}
          now={now}
          setSeat={s => go({ for: s })}
          onClose={close}
        />
      )}
    </div>
  )
}
