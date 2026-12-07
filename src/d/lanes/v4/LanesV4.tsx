import { useMotionLevel } from '../../../ds/motionLevel'
/* ==========================================================================
   src/d/lanes — Lanes, direction D, one seat at a time (Lanes 3, 09-27).
   Read-only except Acknowledge (local).

   Top: three seat squares (Ivan, Rise, Arch) side by side, desktop and phone:
   state, credits, today's invites / DMs / InMail, the seat's own warning.
   Clicking one chooses the seat (remembered); below, that seat only, as
   collapsible sections (SeatView). Seats are never added together.
   Address: #exp/d/lanes[?seat=][&range=30d][&sheet=campaign&c=<id>|control&for=|range|decisions&for=]
   (the old sheet addresses — log, ledger, delivery, problems, channels — still open their sheet)
   ========================================================================== */
import { useEffect, useState } from 'react'
import { useLanes } from '../../../hooks/useLanes'
import { monitorLiveness } from '../../../lib/campaignControl'
import type { PlaceProps } from '../../places'
import { dHash } from '../../route'
import { SEATS, SEAT_NAME, STUDIO_NAME, isStudioSeat, outreachSeats, type Seat, type StudioSeat } from '../../seats'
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
import { AcceptShift } from './AcceptShift'
import { AnnaLane } from '../AnnaLane'
import { useAnnaLane } from '../anna'
import { LinkedInConnectionLane } from '../LinkedInConnectionLane'
import { LanesSheet, type SheetKind } from '../Sheets'
import { failedCount, useLanesData } from '../useLanesData'
import { ClientTotals, GroupStrip, GroupSupply, SeatCards, SharedSeatView, seatCardModel, useRamps, type SeatCardModel } from './SeatGroups'
import { groupDef, isSeatKey, isSplitTenant, pickSeats, pickToStored, resolvePick, type SeatKey, type SeatPick } from '../../seatGroups'
import { SEAT_KEY as LANES_SEAT_KEY } from '../prefs'
import { useSeatGroups } from '../../useSeatGroups'
import { useFrameCounts } from '../../counts/useFrameCounts'
import '../lanes.css'
import '../lanes3.css'
import './lanes4.css'

const LANES_PICK = 'd-lanes-pick-v2'
function readLanesPick(): string | null { try { return localStorage.getItem(LANES_PICK) } catch { return null } }
function rawStoredSeat(): string | null { try { return localStorage.getItem(LANES_SEAT_KEY) } catch { return null } }
function writeLanesPick(p: SeatPick) { try { localStorage.setItem(LANES_PICK, pickToStored(p)) } catch { /* private mode */ } }

const SHEETS: SheetKind[] = ['decisions', 'log', 'ledger', 'delivery', 'problems']
const isSeat = (v: string | null): v is Seat => (SEATS as readonly string[]).includes(v ?? '')

export default function LanesPage({ layout, route, navigate }: PlaceProps) {
  const motion = useMotionLevel()
  const { data, at, refresh } = useLanesData()
  const reg = useLanes()
  const anna = useAnnaLane()
  const leah = useAnnaLane('leah')
  const online = useOnline()
  // A remembered copy (useLanesData's seed) is judged as of its own read, so an old copy never reads as a silent monitor.
  const [now, setNow] = useState(() => at ?? Date.now())
  useEffect(() => { setNow(at ?? Date.now()) }, [at])
  useReportFailed('lanes', failedCount(data))

  const q = route.query
  // A setup that became a full studio lane (Leah, 2026-11-23) opens as that seat.
  const setupSeat = isStudioSeat(q.get('setup')) ? q.get('setup') as StudioSeat : null
  const setupKey = setupSeat ? null : q.get('setup')
  const setup = anna.read.value?.setups.find(s => s.key === setupKey)
  const seats: Seat[] = outreachSeats(reg.lanes)
  const cols = seats.length ? seats : [...SEATS]
  const [kept, setKept] = useState<Seat>(storedSeat)
  // Grouped (seatGroups, on by default): a group tab and All or one seat. ?seat=anna (old links) opens Anna's chip.
  const sg = useSeatGroups()
  const counts = useFrameCounts()
  const grouped = sg.on && !setupKey
  const [keptPick, setKeptPick] = useState<string | null>(readLanesPick)
  // A remembered old Lanes tab (d-lanes-seat-v1) passes straight through as its seat; nothing saved = Ivan's All.
  const gpick: SeatPick = resolvePick(sg.groups, setupSeat ?? q.get('seat'), q.get('group'), keptPick ?? rawStoredSeat(), 'ivan')
  const shown = pickSeats(sg.groups, gpick)
  const one = gpick.seat === 'all' ? null : shown[0] ?? null
  const seat: Seat = grouped ? (one && one.key !== 'swishdm_zeke' ? one.tenant : one?.tenant ?? 'ivan') : setupSeat ?? (isSeat(q.get('seat')) ? (q.get('seat') as Seat) : cols.includes(kept) ? kept : cols[0])
  const groupAll = grouped && !one
  // Every seat of a split client (SwishDM: Jonathan and Zeke) gets its own seat page: his card, today and control off
  // the monitor's entry for his account. The client-wide numbers (results, history, interest) sit under the group's
  // All, labelled as both seats together, never on one seat's page.
  const sharedSeat = grouped && one && isSplitTenant(sg.groups, one.tenant) ? one : null
  const studio = seat === 'leah' ? leah : anna
  const range = (RANGES as string[]).includes(q.get('range') ?? '') ? (q.get('range') as Range) : '7d'
  const sheet = q.get('sheet')
  const go = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(q)
    for (const [k, v] of Object.entries(patch)) { if (v == null) next.delete(k); else next.set(k, v) }
    navigate(dHash('lanes', null, next))
  }
  const pick = (s: Seat) => { storeSeat(s); setKept(s); go({ seat: s, setup: null, sheet: null, for: null, c: null }) }
  const setGPick = (p: SeatPick) => { writeLanesPick(p); setKeptPick(pickToStored(p)); go({ seat: null, group: null, setup: null, sheet: null, for: null, c: null }) }
  const ramps = useRamps(sg.groups.flatMap(g => g.seats).map(x => ((data.cc.value?.clients.find(c => c.client_id === x.key)?.invitation?.capacity ?? null) as { ramp?: { key?: string } } | null)?.ramp?.key ?? ''))
  const models: Partial<Record<SeatKey, SeatCardModel>> = Object.fromEntries(sg.groups.flatMap(g => g.seats).map(x => [x.key, seatCardModel(x, data, now, x.key === 'leah' ? leah.read : x.key === 'anna' ? anna.read : undefined, counts.dmsKey[x.key], ramps, isSplitTenant(sg.groups, x.tenant))]))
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
  // A sheet asked for a seat that has no sheets of its own (Zeke: his numbers are on his page), or opened while a
  // shared seat's page is up: withheld, never the default seat's sheet in its place.
  // Channels and the Send log read by client only: on a split client (SwishDM) they would mix both seats' sends.
  // Grouped: a sheet reads one client. Its client comes from the link's for=, else the picked seat, else a one-client
  // group. None (a multi-client group's All) or a split client = no sheet: never Ivan's sheet under SwishDM.
  const gTenants = groupDef(sg.groups, gpick.group)?.seats.map(x => x.tenant).filter((t, i, a) => a.indexOf(t) === i) ?? []
  const sheetTenant: Seat | null = forSeat ?? (one ? one.tenant : gTenants.length === 1 ? gTenants[0] : null)
  const seatBound = sheet != null && sheet !== 'range' && sheet !== 'problems' && sheet !== 'campaign'
  // A split client's Channels and Send log open for one picked seat, read for that seat only (db/20261201c).
  const seatScope = grouped && one && isSplitTenant(sg.groups, one.tenant) && (sheet === 'channels' || sheet === 'log') && (forSeat == null || forSeat === one.tenant)
    ? { seatKey: one.key, isDefault: one.isDefault } : undefined
  const tenantWideSheet = grouped && seatBound && !seatScope && (sheetTenant == null || isSplitTenant(sg.groups, sheetTenant) || (forSeat != null && !gTenants.includes(forSeat)))
  // The Custom range sheet reads no client: an old ?seat=swishdm&sheet=range link still opens it.
  const noSheet = (Boolean(sharedSeat) && sheet !== 'range' && !seatScope) || tenantWideSheet || (q.get('for') != null && !forSeat && isSeatKey(q.get('for')))
  // Custom range, grouped: only the picked client's rows (a SwishDM seat page shows SwishDM's, never another client's).
  const rangeSeats: Seat[] | undefined = grouped ? (sharedSeat ? [sharedSeat.tenant] : sheetTenant ? [sheetTenant] : gTenants) : undefined

  // The client every grouped sheet reads: the validated one, never the old fallback seat.
  const sheetSeat: Seat = grouped && sheetTenant ? sheetTenant : forSeat ?? seat
  // Every grouped sheet is keyed by its client: a client change remounts it, so no row of the previous client is drawn.
  const sheetKey = `${sheet}:${grouped ? sheetSeat : 'legacy'}:${seatScope?.seatKey ?? ''}`

  // Every read that failed or timed out (12 s) besides the monitor, said once, with Retry.
  const otherFailed = failedCount(data) - (data.cc.failed && !data.cc.value ? 1 : 0)
  const summaryTimes = [data.perf, data.outcomes, data.pipeline, data.replacement].flatMap(s => s.generatedAt != null ? [s.generatedAt] : [])
  const summaryAt = summaryTimes.length ? Math.min(...summaryTimes) : null
  const p = data.cc.value
  const staleMin = p && monitorLiveness(p, now) === 'stale' && p.monitor.last_tick_at ? Math.max(1, Math.round((now - Date.parse(p.monitor.last_tick_at)) / 6e4)) : null
  const tools = (
    <button type="button" className={`d-ib dl-refresh dl-refresh-${layout}`} data-verb="refresh" onClick={() => { refresh(); void anna.refresh(); void leah.refresh() }} title={setupKey ? 'Refresh connection record' : isStudioSeat(seat) ? `Refresh ${STUDIO_NAME[seat]}’s lane` : `Read everything again · ${monitorLine(data, now)}`} aria-label="Refresh">
      <DIcon name="retry" />
    </button>
  )
  return (
    <div data-motion={motion} className={`dl-root dl4 dl4-${layout}`} data-layout-v4="lanes" data-seat-groups={grouped ? sg.state : 'off'}>
      <AnswerRow title="Lanes" sub={setupKey || isStudioSeat(seat) ? null : staleMin != null ? `Monitor silent ${staleMin} min: numbers unverified.` : p ? ans.alert : null} tools={tools} />
      <div className="dl4-scroll" data-d-scroll>
        {!online && <Offline since={at ? hm(at) : null} />}
        {!setupKey && !isStudioSeat(seat) && data.cc.failed && !data.cc.value && <Failed what="the send monitor" detail={data.cc.failed} onRetry={refresh} />}
        {!setupKey && !isStudioSeat(seat) && otherFailed > 0 && <Failed what={otherFailed === 1 ? 'one of the reads on this page' : `${otherFailed} of the reads on this page`} onRetry={refresh} />}
        
        {!setupKey && !isStudioSeat(seat) && summaryAt != null && <p className="dl-notice">Results and supply saved at {hm(summaryAt)}. Refresh reads them again.</p>}
        {!setupKey && !isStudioSeat(seat) && p?.coverage.degraded && <p className="dl-notice">Coverage degraded{p.coverage.degraded_reasons.length ? `: ${p.coverage.degraded_reasons.join(' · ')}` : '.'}</p>}
        
        {grouped
          ? <GroupStrip groups={sg.groups} pick={gpick} setPick={setGPick} models={models} />
          : <Strip setupKey={setupKey} pickSetup={key => go({ setup: key, sheet: null, for: null, c: null })} anna={anna.read} leah={leah.read} seats={cols} seat={seat} pick={pick} d={data} now={now} phone={layout === 'phone'} />}
        {!setupKey && <AcceptShift seats={grouped ? shown.map(x => ({ key: x.key, name: x.name })) : [{ key: seat, name: SEAT_NAME[seat] }]} />}
        {setupKey ? <LinkedInConnectionLane setup={setup} read={anna.read} refresh={anna.refresh} />
          : groupAll ? <>
            <SeatCards seats={shown} models={models} open={k => setGPick({ group: gpick.group, seat: k })} />
            {gTenants.filter(t => !isStudioSeat(t)).map(t => <GroupSupply key={t} seat={t} d={data} now={now} retry={refresh}
              shared={isSplitTenant(sg.groups, t) ? shown.filter(x => x.tenant === t).map(x => x.name).join(' and ') : null} />)}
            {gTenants.length === 1 && isSplitTenant(sg.groups, gTenants[0]) && <ClientTotals seat={gTenants[0]} label={groupDef(sg.groups, gpick.group)?.label ?? ''} names={shown.map(x => x.name)} />}
          </>
          : sharedSeat ? <SharedSeatView key={sharedSeat.key} s={sharedSeat} m={models[sharedSeat.key]} ctx={ctx} defaultName={groupDef(sg.groups, gpick.group)?.seats.find(x => x.isDefault)?.name ?? 'the main seat'} openDefault={() => setGPick({ group: gpick.group, seat: 'all' })} />
          : isStudioSeat(seat) ? <AnnaLane key={seat} seat={seat} read={studio.read} refresh={studio.refresh} control={studio.control} /> : <SeatView4 key={seat} seat={seat} ctx={ctx} range={range} setRange={setRange} retry={refresh} onCustom={() => go({ sheet: 'range', c: null })} sharedTenant={grouped && isSplitTenant(sg.groups, seat)} card={grouped && one ? models[one.key] : undefined} />}
      </div>
      {!noSheet && !setupKey && !isStudioSeat(seat) && !isStudioSeat(forSeat) && sheet === 'range' && <RangeSheet key={sheetKey} seats={rangeSeats} from={q.get('from')} to={q.get('to')} setRange={(from, to) => go({ from, to })} onClose={() => go({ sheet: null, from: null, to: null })} />}
      {!noSheet && !setupKey && !isStudioSeat(seat) && !isStudioSeat(forSeat) && sheet === 'channels' && <ChannelsSheet key={sheetKey} scope={seatScope} seat={sheetSeat} setSeat={s => go({ for: s })} now={now} onClose={close} />}
      {!noSheet && !setupKey && !isStudioSeat(seat) && !isStudioSeat(forSeat) && sheet === 'control' && <ControlSheet key={sheetKey} seat={sheetSeat} p={data.cc.value} pFailed={data.cc.failed} gov={data.gov.value?.find(x => x.client_id === sheetSeat) ?? null}
        pauses={data.pauses.value} pausesFailed={data.pauses.failed} now={now} onClose={close} />}
      {!noSheet && !setupKey && !isStudioSeat(seat) && !isStudioSeat(forSeat) && sheet && (SHEETS as string[]).includes(sheet) &&<LanesSheet key={sheetKey} kind={sheet as SheetKind} seatScope={seatScope} seat={forSeat} scope={grouped && sheetTenant ? sheetTenant : undefined} p={data.cc.value} pFailed={data.cc.failed} range={range} now={now} setSeat={s => go({ for: s })} onClose={close} />}
    </div>
  )
}
