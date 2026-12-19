/* Lanes, grouped by client (seatGroups, Ivan 2026-12-01). Four group tabs (Ivan · SwishDM · ARCH · RISE);
   inside a group with more than one seat, a chip row All | Iván | Anna | Leah. All = one card per seat,
   each with that seat's own numbers: state, invites today n/cap and the week, DMs n/cap, InMail, ramp,
   pause, replies waiting, next opening. Caps, invites and DMs are never added across seats (Zeke's 15
   and Jonathan's 40 are separate budgets). A chip opens that seat's own page.
   Read-only: nothing on this page writes. */
import { useEffect, useState } from 'react'
import { Segmented } from '../../../ds/Segmented'
import { monitorLiveness, QUEUE_EMPTY_WORD } from '../../../lib/campaignControl'
import { supabase } from '../../../lib/supabase'
import type { DmSeatCount } from '../../counts/dmDrafts'
import type { Slice } from '../../counts/useFrameCounts'
import { groupDef, type GroupDef, type SeatDef, type SeatKey, type SeatPick } from '../../seatGroups'
import type { AnnaRead } from '../anna'
import type { SeatActivity } from '../acceptShift'
import { acceptPct, arrow, posterPct, recentPct, recentShift } from '../acceptShift'
import { atBindingCap, bindingOf, clientOf, controlOf, dm, hm, seatWord, todayOf } from '../model'
import { CHANNEL_PAUSE_KEYS } from '../reads'
import { ControlCell, TodayCell } from '../seatCells'
import type { LanesData } from '../useLanesData'
import type { HarvestClientKey, HarvestLiveStatus, ReadyMeta, StudioLight } from '../useLanesLive'
import type { Seat } from '../../seats'
import { InterestPerformance } from './InterestPerformance'
import { Supply } from './Supply'
import { supplyOf } from '../supply'
import { History } from './History'
import type { BandCtx } from '../bandCells'
import type { SeatScope } from '../../../lib/sends'
import { useOpenSections } from '../prefs'
import { Inline } from '../LSheet'
import { Section } from '../Section'
import { ChannelsSheet } from '../ChannelsSheet'
import { LogSheet } from '../LogSheet'
import type { FleetTelemetry } from './FleetMatrix'
import type { InterestPerf } from '../interestReads'
import type { Slot } from '../useLanesData'
import { HarvestLogs, HarvestPill } from './HarvestLogs'
import { SeatInsights, analyzeSeat } from './SeatInsights'

const q = (v: number | null | undefined) => (v == null ? '?' : String(v))

/** A ramp config (integration_config JSON: start, weeks[], after). Null when absent or unreadable. */
export type Ramp = { start: string; weeks: number[]; after: number | null }
export function parseRamp(raw: unknown): Ramp | null {
  try {
    const o = (typeof raw === 'string' ? JSON.parse(raw) : raw) as { start?: unknown; weeks?: unknown; after?: unknown } | null
    if (!o || typeof o.start !== 'string' || !Array.isArray(o.weeks) || !o.weeks.every(n => Number.isInteger(n) && (n as number) > 0)) return null
    return { start: o.start, weeks: o.weeks as number[], after: Number.isInteger(o.after) ? (o.after as number) : null }
  } catch { return null }
}

/** "15 → 25 → 40 a day · starts 1 Dec" or "… · week 2: 25 a day". Today is the UTC calendar day here only for the step count. */
export function rampLine(r: Ramp, now: number): string {
  const steps = [...r.weeks, ...(r.after != null ? [r.after] : [])].join(' → ')
  const start = Date.parse(`${r.start}T00:00:00Z`)
  if (!Number.isFinite(start)) return `Ramp ${steps} a day`
  if (now < start) return `Ramp ${steps} a day · starts ${dm(start, 'UTC')}`
  const week = Math.floor((now - start) / (7 * 864e5))
  const daily = r.weeks[week] ?? r.after
  return `Ramp ${steps} a day · week ${week + 1}${daily != null ? `: ${daily} a day` : ''}`
}

/** The ramp configs the monitor names (capacity.ramp.key), read once per key from integration_config. */
function useRamps(keys: string[]): Record<string, Ramp | null> {
  const [out, setOut] = useState<Record<string, Ramp | null>>({})
  const want = keys.filter(Boolean).sort().join(',')
  useEffect(() => {
    if (!want) return
    let live = true
    void supabase.from('integration_config').select('key, value').in('key', want.split(',')).then(({ data, error }) => {
      if (!live || error) return
      setOut(Object.fromEntries(((data ?? []) as Array<{ key: string; value: string }>).map(r => [r.key, parseRamp(r.value)])))
    })
    return () => { live = false }
  }, [want])
  return out
}

type RampCap = { key?: string; stage?: string; daily?: number; start?: string }
const rampOf = (d: LanesData, k: SeatKey): RampCap | null =>
  ((clientOf(d.cc.value, k)?.invitation?.capacity ?? null) as { ramp?: RampCap } | null)?.ramp ?? null

export type SeatCardModel = {
  key: SeatKey; name: string; full: string
  state: { word: string; tone: string; time: string | null }
  /** The group tab's line for this seat, count first: "Mattan 7/40 today · 0 ready". */
  tab: string
  /** "7/40": invites today over the cap, null when there is no current count (the phone tab shows only this). */
  count: string | null
  lines: string[]
  warn: string[]
  waiting: number | null
  /** Optional structured progress ratio (0..100) for the hero meter bar. */
  progressPct?: number | null
  /** True during cold initial load before the first live answer lands. */
  loading?: boolean
}

/** One seat's numbers, every one from that seat's own source: the monitor's entry for its account
 *  (cc03 client_id = seat key), its own counters and pause keys; Anna and Leah from their own lane read. */
export function seatCardModel(
  s: SeatDef,
  d: LanesData,
  now: number,
  studio: AnnaRead | undefined,
  waiting: Slice<DmSeatCount> | undefined,
  ramps: Record<string, Ramp | null>,
  sharedQueue = false,
  studioLight?: StudioLight | null,
): SeatCardModel {
  const base = { key: s.key, name: s.name, full: s.full, waiting: waiting?.value?.needs ?? null }
  if (s.key === 'anna' || s.key === 'leah') {
    const v = studio?.value ?? studioLight ?? null
    const err = studio?.error && !v ? studio.error : null
    const loading = !v && !err
    const word = err ? 'Unverified' : !v ? 'Syncing' : !v.enabled ? 'Paused' : v.pause_reason ? 'On hold' : 'Enabled'
    const progressPct = v && v.daily_cap > 0 ? Math.min(100, Math.round((v.sent_today / v.daily_cap) * 100)) : null
    return {
      ...base,
      loading,
      progressPct,
      state: { word, tone: err || v?.pause_reason ? 'warn' : loading || !v?.enabled ? 'dim' : 'live', time: null },
      ...tabOf(s.name, v ? v.sent_today : null, v ? v.daily_cap : null, v?.enabled && !v.pause_reason && v.queued === 0 ? '0 queued' : word),
      lines: v
        ? [`Invites ${v.sent_today}/${v.daily_cap} today · ${v.pending} awaiting acceptance`, `${v.accepted} accepted · ${v.replied} replied · ${v.queued} queued`]
        : [err ? 'Current counts unavailable' : 'Syncing…'],
      warn: v?.pause_reason ? [v.pause_reason.replaceAll('_', ' ')] : [],
    }
  }
  const p = d.cc.value
  if (!p && !d.cc.failed) {
    return {
      ...base,
      loading: true,
      progressPct: null,
      state: { word: 'Syncing', tone: 'dim', time: null },
      ...tabOf(s.name, null, null, 'Syncing'),
      lines: ['Reading live lane status…'],
      warn: [],
    }
  }
  const c = clientOf(p, s.key)
  const live = p ? monitorLiveness(p, now) : 'unknown'
  const w0 = seatWord(c, live)
  const t = todayOf(p, s.key, now)
  const bnd = bindingOf(t, s.key, d.counters.value, d.budgets.value)
  const v = c ? controlOf(c, now) : null
  const cd = d.counters.value?.find(x => x.seat === s.key && x.action_type === 'dm')
  const dmCap = cd?.daily_limit ?? c?.dm?.capacity?.daily_cap ?? null
  const inCap = c?.inmail?.capacity?.daily_cap ?? null
  const ramp = rampOf(d, s.key)
  const rampCfg = ramp?.key ? ramps[ramp.key] ?? null : null
  const lines: string[] = []
  if (!p) lines.push(d.cc.failed ? 'The send monitor could not be read.' : 'Reading the send monitor…')
  else if (!c) lines.push('Not on the send monitor yet.')
  else {
    lines.push(`Invites ${q(bnd.sent)}/${q(bnd.cap)} today${bnd.byWeek ? ' (week cap)' : ''}${bnd.wCap != null ? ` · ${q(bnd.wUsed)}/${bnd.wCap} this week` : ''}`)
    lines.push(`DMs ${q(t?.dm)}/${q(dmCap)} today · ${c.inmail ? `InMail ${q(t?.inmail)}${inCap != null ? `/${inCap}` : ''}` : 'no InMail on this seat'}`)
    if (rampCfg) lines.push(rampLine(rampCfg, now))
    else if (ramp?.stage) lines.push(`Ramp: ${ramp.stage.replaceAll('_', ' ')}`)
    if (v?.closed && v.opens) lines.push(`Not sending now · opens ${v.opens}`)
  }
  let ready: number | null = null
  if (d.ready.value) {
    const su = supplyOf(d, s.tenant, now)
    ready = su.ready
    if (su.ready != null) lines.push(`Leads ready ${su.ready}${sharedQueue ? ' in the shared queue' : ''}${su.runwayDays != null ? ` · ${su.runwayDays} day${su.runwayDays === 1 ? '' : 's'} at this pace` : ''}`)
  }
  const warn: string[] = []
  const pause = d.pauses.value?.[s.key]
  if (pause && Date.parse(pause) > now) warn.push(`Invites paused until ${dm(pause)} ${hm(pause)}`)
  for (const k of CHANNEL_PAUSE_KEYS[s.key] ?? []) {
    const until = d.pauses.value?.byKey?.[k.key]
    if (until && Date.parse(until) > now) warn.push(`${k.label} until ${dm(until)} ${hm(until)}`)
  }
  const atCap = atBindingCap(bnd)
  // Reconcile queue-empty incident against verified fresh ready stock so a card never says "No leads ready" while showing Ready > 0.
  const queueEmpty = (w0.word === QUEUE_EMPTY_WORD && (ready == null || ready === 0)) || (ready === 0 && w0.word === 'Healthy')
  const recoveredLow = w0.word === QUEUE_EMPTY_WORD && ready != null && ready > 0
  const w = queueEmpty ? { word: 'No leads ready', tone: 'warn' }
    : atCap && (w0.word === 'Healthy' || recoveredLow) ? { word: bnd.byWeek ? 'Week cap reached' : 'Capacity reached', tone: 'warn' }
    : recoveredLow ? (ready! <= 5 ? { word: 'Low stock', tone: 'warn' } : { word: 'Healthy', tone: 'live' })
    : w0
  const fresh = Boolean(c) && live !== 'stale'
  const progressPct = fresh && bnd.sent != null && bnd.cap != null && bnd.cap > 0
    ? Math.min(100, Math.round((bnd.sent / bnd.cap) * 100))
    : null
  return {
    ...base,
    loading: false,
    progressPct,
    state: { word: w.word, tone: w.tone, time: null },
    ...tabOf(s.name, fresh ? bnd.sent : null, fresh ? bnd.cap : null, w.word === 'No leads ready' ? '0 ready' : w.word),
    lines,
    warn,
  }
}

/** Structured per-seat telemetry for FleetMatrix, using the exact same binding/supply math as seatCardModel. */
export function fleetTelemetryOf(
  s: SeatDef,
  d: LanesData,
  now: number,
  studio: AnnaRead | undefined,
  ramps: Record<string, Ramp | null>,
  sharedQueue = false,
  studioLight?: StudioLight | null,
): FleetTelemetry {
  if (s.key === 'anna' || s.key === 'leah') {
    const v = studio?.value ?? studioLight ?? null
    return {
      invSent: v?.sent_today ?? null,
      invCap: v?.daily_cap ?? null,
      byWeek: false,
      weekUsed: null,
      weekCap: null,
      dmSent: null,
      dmCap: null,
      inmailSent: null,
      inmailCap: null,
      hasInmail: false,
      ready: v?.queued ?? null,
      runwayDays: null,
      sharedQueue: false,
      rampNote: null,
      windowNote: null,
      isStudio: true,
      studio: v,
    }
  }
  const p = d.cc.value
  const c = clientOf(p, s.key)
  const live = p ? monitorLiveness(p, now) : 'unknown'
  const fresh = Boolean(c) && live !== 'stale'
  const t = todayOf(p, s.key, now)
  const bnd = bindingOf(t, s.key, d.counters.value, d.budgets.value)
  const v = c ? controlOf(c, now) : null
  const cd = d.counters.value?.find(x => x.seat === s.key && x.action_type === 'dm')
  const dmSent = cd ? Math.max(t?.dm ?? 0, cd.count) : (t?.dm ?? null)
  const dmCap = cd?.daily_limit ?? c?.dm?.capacity?.daily_cap ?? null
  const inCap = c?.inmail?.capacity?.daily_cap ?? null
  const ramp = rampOf(d, s.key)
  const rampCfg = ramp?.key ? ramps[ramp.key] ?? null : null
  const su = d.ready.value ? supplyOf(d, s.tenant, now) : null

  return {
    invSent: fresh ? bnd.sent : null,
    invCap: fresh ? bnd.cap : null,
    byWeek: bnd.byWeek,
    weekUsed: bnd.wUsed,
    weekCap: bnd.wCap,
    dmSent: fresh ? dmSent : null,
    dmCap,
    inmailSent: fresh ? (t?.inmail ?? null) : null,
    inmailCap: inCap,
    hasInmail: Boolean(c?.inmail),
    ready: su?.ready ?? null,
    runwayDays: su?.runwayDays ?? null,
    sharedQueue,
    rampNote: rampCfg ? rampLine(rampCfg, now) : ramp?.stage ? `Ramp: ${ramp.stage.replaceAll('_', ' ')}` : null,
    windowNote: v?.closed && v.opens ? `Opens ${v.opens}` : null,
    isStudio: false,
  }
}

/** "Mattan 7/40 today · 0 ready"; the count is left out only when the seat has none to show. */
export function tabOf(name: string, sent: number | null, cap: number | null, word: string): { tab: string; count: string | null } {
  const count = sent == null && cap == null ? null : `${q(sent)}/${q(cap)}`
  return { tab: `${name}${count ? ` ${count} today` : ''} · ${word.toLowerCase()}`, count }
}

export function SeatCard({ m, onOpen, activity, harvest, now }: {
  m: SeatCardModel
  onOpen?: () => void
  activity?: SeatActivity | null
  harvest?: HarvestLiveStatus | null
  now?: number
}) {
  const acc3d = activity ? recentPct(activity) : null
  const acc3dShift = activity ? recentShift(activity) : 0
  const acc7d = activity ? acceptPct(activity) : null
  const posters = activity ? posterPct(activity) : null

  return (
    <section className="dl4-panel dl4-seatcard" data-seat-key={m.key} aria-label={`${m.full}: lane`}>
      <header>
        <span className="dl4-avatar" aria-hidden="true">{m.name[0]}</span>
        <b>{m.full}</b>
        <div className="dl5-seatcard-pills">
          {harvest && (harvest.active || harvest.feeding) && (
            <HarvestPill status={harvest} now={now ?? Date.now()} compact />
          )}
          <span className={`dl4-pill dl4-${m.state.tone}`}>{m.state.word}</span>
        </div>
      </header>
      {m.progressPct != null && (
        <div className="dl5-card-bar-wrap" aria-hidden="true">
          <div className="dl5-ticks" data-pct={m.progressPct}>
            {Array.from({ length: 20 }, (_, idx) => {
              const filled = m.progressPct! > 0 && idx < Math.max(1, Math.round((m.progressPct! / 100) * 20))
              const tone = m.state.tone === 'live' ? 'live' : m.state.tone === 'warn' ? 'warn' : 'dim'
              return <i key={idx} className={filled ? `dl5-tick dl5-tick-${tone}` : 'dl5-tick'} />
            })}
          </div>
        </div>
      )}
      <div className="dl5-seatcard-body">
        <div className="dl5-seatcard-lines">
          {m.lines.map((l, i) => <p key={i} data-line={i}>{l}</p>)}
          <p data-line="waiting">Replies waiting <b>{m.waiting ?? '?'}</b></p>
        </div>
        {activity && (acc3d != null || acc7d != null || posters != null) && (
          <div className="dl5-inline-acc" aria-label="Acceptance and posters snapshot">
            <div className="dl5-inline-acc-cell" title="Accepted within 24h of invites sent 1–4 days ago">
              <small>Accept 3d</small>
              <b className={acc3dShift < 0 ? 'dl4-acc-down' : acc3dShift > 0 ? 'dl4-acc-up' : undefined}>
                {acc3d == null ? '—' : `${acc3d}%`}{acc3dShift !== 0 ? ` ${arrow(acc3dShift)}` : ''}
              </b>
            </div>
            <div className="dl5-inline-acc-cell" title="Share of recent invitees who posted in the 30 days before the invite">
              <small>Posters</small>
              <b>{posters == null ? '—' : `${posters}%`}</b>
            </div>
            <div className="dl5-inline-acc-cell" title="Accepted within 72h on matured invites (3–10 days old)">
              <small>Accept 7d</small>
              <b>{acc7d == null ? '—' : `${acc7d}%`}</b>
            </div>
          </div>
        )}
      </div>
      {m.warn.length > 0 && <p className="dl4-warn" data-seat-warning="">{m.warn.join(' · ')}</p>}
      {onOpen && <button type="button" className="dl-more" data-open-seat={m.key} onClick={onOpen}>Open {m.name} ›</button>}
    </section>
  )
}

/** The group tabs (plus optional All-lanes Overview switch) and, for a group with several seats, its chips. */
export function GroupStrip({ groups, pick, setPick, models, inOverview, onOverview }: {
  groups: readonly GroupDef[]
  pick: SeatPick
  setPick: (p: SeatPick) => void
  models: Partial<Record<SeatKey, SeatCardModel>>
  inOverview?: boolean
  onOverview?: () => void
}) {
  const g = groupDef(groups, pick.group)
  const segValue = inOverview ? '__overview__' : pick.group
  const options = [
    ...(onOverview ? [{
      id: '__overview__',
      label: (
        <span className="dl4-tab dl5-tab-overview" data-group="overview">
          <span className="dl4-tab-head">
            <span className="dl4-avatar dl5-av-all" aria-hidden="true">◎</span>
            <b>All lanes</b>
          </span>
          <span className="dl4-tab-line">{groups.reduce((a, x) => a + x.seats.length, 0)} seats live</span>
          <span className="dl4-tab-counts" aria-hidden="true">Overview</span>
        </span>
      ),
    }] : []),
    ...groups.map(x => ({
      id: x.key,
      label: (
        <span className="dl4-tab" data-group={x.key}>
          <span className="dl4-tab-head"><span className="dl4-avatar">{x.label[0]}</span><b>{x.label}</b></span>
          {x.seats.map(s => {
            const m = models[s.key]
            return <span key={s.key} className="dl4-tab-line" data-tab-seat={s.key} title={m?.tab ?? s.full}>{m ? m.tab : `${s.name} …`}</span>
          })}
          <span className="dl4-tab-counts" data-tab-counts={x.key} aria-hidden="true">{(() => {
            const n = x.seats.map(s => models[s.key]?.count ?? '?')
            return n.length === 1 ? `${n[0]} today` : n.join(' · ')
          })()}</span>
        </span>
      ),
    })),
  ]

  return <div className="dl4-strip dl4-groups" data-bx-block data-groups={groups.map(x => x.key).join(' ')}>
    <Segmented
      block
      markerId="dl4-group"
      label="Clients"
      value={segValue}
      onChange={id => {
        if (id === '__overview__') { onOverview?.(); return }
        setPick({ group: id as SeatPick['group'], seat: 'all' })
      }}
      options={options}
    />
    {!inOverview && g && g.seats.length > 1 && <div className="dl4-chips" role="tablist" aria-label={`${g.label} seats`} data-group={g.key}>
      {(['all', ...g.seats.map(s => s.key)] as Array<SeatKey | 'all'>).map(id => {
        const s = id === 'all' ? null : g.seats.find(x => x.key === id)!
        return <button key={id} type="button" role="tab" aria-selected={pick.seat === id} data-chip={id} className={`dl4-chip${pick.seat === id ? ' dl4-chip-on' : ''}`}
          onClick={() => setPick({ group: g.key, seat: id })}>{s ? s.name : 'All'}</button>
      })}
    </div>}
  </div>
}

/** All: one card per seat of the group. */
export function SeatCards({ seats, models, open, activity }: { seats: SeatDef[]; models: Partial<Record<SeatKey, SeatCardModel>>; open: (k: SeatKey) => void; activity?: SeatActivity[] | null }) {
  const actMap = new Map((activity ?? []).map(a => [a.seat_key, a]))
  return <div className="dl4-seatcards">{seats.map(s => models[s.key] ? <SeatCard key={s.key} m={models[s.key]!} activity={actMap.get(s.key) ?? null} onOpen={() => open(s.key)} /> : null)}</div>
}

/** A seat that shares its client's lanes with the default seat (Zeke or Jonathan): its own card, improvement analysis, today, control, history, harvest logs, channels, log. */
export function SharedSeatView({
  s,
  m,
  telemetry,
  readyMeta,
  harvest,
  ctx,
  defaultName,
  openDefault,
  activity,
}: {
  s: SeatDef
  m: SeatCardModel | undefined
  telemetry?: FleetTelemetry
  readyMeta?: ReadyMeta | null
  harvest?: HarvestLiveStatus | null
  ctx: BandCtx
  defaultName: string
  openDefault: () => void
  activity?: SeatActivity | null
}) {
  const scope: SeatScope = { seatKey: s.key, isDefault: s.isDefault }
  const [open, toggle] = useOpenSections()
  const harvestClient: HarvestClientKey | null = s.tenant === 'swishdm' || s.tenant === 'ivan' || s.tenant === 'risedtc' ? s.tenant : null

  const analysis = analyzeSeat({
    seatKey: s.key,
    name: s.name,
    isStudio: false,
    stateWord: m?.state.word,
    invSent: telemetry?.invSent ?? null,
    invCap: telemetry?.invCap ?? null,
    weekUsed: telemetry?.weekUsed ?? null,
    weekCap: telemetry?.weekCap ?? null,
    dmSent: telemetry?.dmSent ?? null,
    dmCap: telemetry?.dmCap ?? null,
    inmailSent: telemetry?.inmailSent ?? null,
    inmailCap: telemetry?.inmailCap ?? null,
    ready: telemetry?.ready ?? null,
    runwayDays: telemetry?.runwayDays ?? null,
    sharedQueue: true,
    awaitingRelease: s.tenant === 'swishdm' ? readyMeta?.swishdm_awaiting_release ?? null : null,
    rampNote: telemetry?.rampNote ?? null,
    waiting: m?.waiting ?? null,
    activity,
    harvest,
  })

  return <div key={s.key} className="dl4-seat" data-seat={s.tenant} data-seat-key={s.key}>
    {m && <SeatCard m={m} activity={activity} harvest={harvest} now={ctx.now} />}
    <SeatInsights analysis={analysis} seatName={s.name} />
    <div className="dl-tc">
      <div data-band="today" data-seat={s.key}><TodayCell seat={s.key} ctx={{ ...ctx, openControl: undefined }} /></div>
      <div data-band="control" data-seat={s.key}><ControlCell seat={s.key} ctx={{ ...ctx, openControl: undefined }} /></div>
    </div>
    <div className="dl4-below" data-seat-history={s.key}><History seat={s.tenant} ctx={ctx} scope={scope} /></div>
    {harvestClient && (
      <HarvestLogs
        client={harvestClient}
        status={harvest}
        now={ctx.now}
        title="SwishDM harvesting & collected leads"
        note={`Shared intake queue feeding ${s.name} and ${s.isDefault ? 'the other SwishDM seat' : defaultName}.`}
      />
    )}
    <div className="dl-folds">
      <Inline>
        <Section id="channels" title="Channels" open={open.channels} onToggle={toggle} summary={`${s.name}’s invites, DMs and InMail, each on its own`}>
          <ChannelsSheet seat={s.tenant} setSeat={() => {}} now={ctx.now} onClose={() => {}} scope={scope} />
        </Section>
        <Section id="log" title="Send log" open={open.log} onToggle={toggle} summary={`${s.name}’s sends and blocked sends, newest first`}>
          <LogSheet seat={s.tenant} setSeat={() => {}} fixed scope={scope} now={ctx.now} onClose={() => {}} />
        </Section>
      </Inline>
    </div>
    <p className="dl-notice">{s.isDefault ? `${s.name} shares SwishDM’s queue, sequence and campaigns with the other seat.` : `${s.name} sends from the same SwishDM queue, sequence and campaigns as ${defaultName}.`} Interest by source for both seats together is under <button type="button" className="dl-more" onClick={openDefault}>All ›</button></p>
  </div>
}

/** Grouped, a split client's All (SwishDM): the client-wide interest, labelled as both seats together. */
export function ClientTotals({ seat, label, names, interestPerf, onRetry }: { seat: Seat; label: string; names: string[]; interestPerf?: Slot<InterestPerf[]>; onRetry?: () => void }) {
  return <section className="dl4-seat dl4-client-totals" data-client-totals={seat} aria-label={`${label}, all seats together`}>
    <h2 className="dl4-more-head">{label}, both seats together ({names.join(' + ')})</h2>
    <p className="dl-notice">Interest by source is read per client, so it covers every {label} seat. Each seat’s own sends and caps for today are on its card above.</p>
    <InterestPerformance seat={seat} preloaded={interestPerf} onRetry={onRetry} />
  </section>
}

/** All: each client's lead stock under its seat cards. */
export function GroupSupply({ seat, d, now, retry, shared, harvest }: {
  seat: Seat
  d: LanesData
  now: number
  retry: () => void
  shared: string | null
  harvest?: HarvestLiveStatus | null
}) {
  const harvestClient: HarvestClientKey | null = seat === 'ivan' || seat === 'swishdm' || seat === 'risedtc' ? seat : null
  return <div className="dl4-group-supply" data-group-supply={seat}>
    {shared && <p className="dl-notice">One lead queue for {shared}: whoever sends next takes the next ready person.</p>}
    <Supply seat={seat} d={d} s={supplyOf(d, seat, now)} now={now} retry={retry} harvest={harvest} />
    {harvestClient && (
      <HarvestLogs
        client={harvestClient}
        status={harvest}
        now={now}
        title={shared ? `Shared harvesting & collected leads` : `Harvesting & collected leads`}
      />
    )}
  </div>
}

export { useRamps }
