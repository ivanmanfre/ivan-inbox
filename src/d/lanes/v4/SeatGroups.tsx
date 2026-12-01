/* Lanes, grouped by client (seatGroups, Ivan 2026-12-01). Four group tabs (Ivan · SwishDM · ARCH · RISE);
   inside a group with more than one seat, a chip row All | Iván | Anna | Leah. All = one card per seat,
   each with that seat's own numbers: state, invites today n/cap and the week, DMs n/cap, InMail, ramp,
   pause, replies waiting, next opening. Caps, invites and DMs are never added across seats (Zeke's 15
   and Jonathan's 40 are separate budgets). A chip opens that seat's own page.
   Read-only: nothing on this page writes. */
import { useEffect, useState } from 'react'
import { Segmented } from '../../../ds/Segmented'
import { monitorLiveness } from '../../../lib/campaignControl'
import { supabase } from '../../../lib/supabase'
import type { DmSeatCount } from '../../counts/dmDrafts'
import type { Slice } from '../../counts/useFrameCounts'
import { groupDef, type GroupDef, type SeatDef, type SeatKey, type SeatPick } from '../../seatGroups'
import type { AnnaRead } from '../anna'
import { bindingOf, clientOf, controlOf, dm, hm, seatWord, todayOf } from '../model'
import { QUEUE_EMPTY_WORD } from '../../../lib/campaignControl'
import { CHANNEL_PAUSE_KEYS } from '../reads'
import { ControlCell, TodayCell } from '../seatCells'
import type { LanesData } from '../useLanesData'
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
  /** The group tab's line for this seat, count first: "Mattan 7/40 today · 0 ready" (Ivan 12-01: "rise doesnt even
   *  say how many invites"). The same invites/cap pair as the card's first line. */
  tab: string
  /** "7/40": invites today over the cap, null when there is no current count (the phone tab shows only this). */
  count: string | null
  lines: string[]
  warn: string[]
  waiting: number | null
}

/** One seat's numbers, every one from that seat's own source: the monitor's entry for its account
 *  (cc03 client_id = seat key), its own counters and pause keys; Anna and Leah from their own lane read. */
export function seatCardModel(s: SeatDef, d: LanesData, now: number, studio: AnnaRead | undefined, waiting: Slice<DmSeatCount> | undefined, ramps: Record<string, Ramp | null>, sharedQueue = false): SeatCardModel {
  const base = { key: s.key, name: s.name, full: s.full, waiting: waiting?.value?.needs ?? null }
  if (s.key === 'anna' || s.key === 'leah') {
    const v = studio?.value
    const word = studio?.error ? 'Unverified' : !v ? 'Reading' : !v.enabled ? 'Paused' : v.pause_reason ? 'On hold' : 'Enabled'
    return { ...base, state: { word, tone: studio?.error || v?.pause_reason ? 'warn' : !v?.enabled && v ? 'dim' : 'live', time: null },
      ...tabOf(s.name, v ? v.sent_today : null, v ? v.daily_cap : null, v?.enabled && !v.pause_reason && v.queued === 0 ? '0 queued' : word),
      lines: v ? [`Invites ${v.sent_today}/${v.daily_cap} today · ${v.pending} awaiting acceptance`, `${v.accepted} accepted · ${v.replied} replied · ${v.queued} queued`] : [studio?.error ? 'Current counts unavailable' : 'Reading…'],
      warn: v?.pause_reason ? [v.pause_reason.replaceAll('_', ' ')] : [] }
  }
  const p = d.cc.value
  const c = clientOf(p, s.key)
  const live = p ? monitorLiveness(p, now) : 'unknown'
  const w0 = seatWord(c, live)
  const t = todayOf(p, s.key, now)
  // The cap that stops the seat today: the lowest daily gate, lowered by the week budget (model.ts bindingOf).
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
    // The cap counts the sender's own counter (capUsed), the same pair the Today cell prints.
    lines.push(`Invites ${q(bnd.sent)}/${q(bnd.cap)} today${bnd.byWeek ? ' (week cap)' : ''}${bnd.wCap != null ? ` · ${q(bnd.wUsed)}/${bnd.wCap} this week` : ''}`)
    lines.push(`DMs ${q(t?.dm)}/${q(dmCap)} today · ${c.inmail ? `InMail ${q(t?.inmail)}${inCap != null ? `/${inCap}` : ''}` : 'no InMail on this seat'}`)
    if (rampCfg) lines.push(rampLine(rampCfg, now))
    else if (ramp?.stage) lines.push(`Ramp: ${ramp.stage.replaceAll('_', ' ')}`)
    if (v?.closed && v.opens) lines.push(`Not sending now · opens ${v.opens}`)
  }
  // Lead stock (Ivan 12-01: "i want to see the lead stock available... like before"). A split client's seats send
  // from one queue, so the same number is said as the shared queue on each card, never added up.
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
  // "Healthy" with nobody ready to invite reads as all fine while the seat is about to stop: said as it is.
  // Said as it is: a seat with nobody to invite (an empty-queue incident, or healthy with 0 ready) is "No leads ready",
  // never "Healthy" or "Incident"; a healthy seat at its binding cap is at capacity. Real faults keep the monitor's word.
  const atCap = bnd.sent != null && bnd.cap != null && bnd.sent >= bnd.cap
  const w = w0.word === QUEUE_EMPTY_WORD || (ready === 0 && w0.word === 'Healthy') ? { word: 'No leads ready', tone: 'warn' }
    : atCap && w0.word === 'Healthy' ? { word: bnd.byWeek ? 'Week cap reached' : 'Capacity reached', tone: 'warn' } : w0
  // A silent monitor's counter may be from before midnight: no count on the tab then, only "unknown, unverified".
  const fresh = Boolean(c) && live !== 'stale'
  return { ...base, state: { word: w.word, tone: w.tone, time: null },
    ...tabOf(s.name, fresh ? bnd.sent : null, fresh ? bnd.cap : null, w.word === 'No leads ready' ? '0 ready' : w.word), lines, warn }
}

/** "Mattan 7/40 today · 0 ready"; the count is left out only when the seat has none to show. */
export function tabOf(name: string, sent: number | null, cap: number | null, word: string): { tab: string; count: string | null } {
  const count = sent == null && cap == null ? null : `${q(sent)}/${q(cap)}`
  return { tab: `${name}${count ? ` ${count} today` : ''} · ${word.toLowerCase()}`, count }
}

export function SeatCard({ m, onOpen }: { m: SeatCardModel; onOpen?: () => void }) {
  return (
    <section className="dl4-panel dl4-seatcard" data-seat-key={m.key} aria-label={`${m.full}: lane`}>
      <header>
        <span className="dl4-avatar" aria-hidden="true">{m.name[0]}</span>
        <b>{m.full}</b>
        <span className={`dl4-pill dl4-${m.state.tone}`}>{m.state.word}</span>
      </header>
      {m.lines.map((l, i) => <p key={i} data-line={i}>{l}</p>)}
      <p data-line="waiting">Replies waiting <b>{m.waiting ?? '?'}</b></p>
      {m.warn.length > 0 && <p className="dl4-warn" data-seat-warning="">{m.warn.join(' · ')}</p>}
      {onOpen && <button type="button" className="dl-more" data-open-seat={m.key} onClick={onOpen}>Open {m.name} ›</button>}
    </section>
  )
}

/** The four group tabs and, for a group with several seats, its chips. */
export function GroupStrip({ groups, pick, setPick, models }: {
  groups: readonly GroupDef[]; pick: SeatPick; setPick: (p: SeatPick) => void; models: Partial<Record<SeatKey, SeatCardModel>>
}) {
  const g = groupDef(groups, pick.group)
  return <div className="dl4-strip dl4-groups" data-bx-block data-groups={groups.map(x => x.key).join(' ')}>
    <Segmented block markerId="dl4-group" label="Clients" value={pick.group} onChange={id => setPick({ group: id as SeatPick['group'], seat: 'all' })}
      options={groups.map(x => ({
        id: x.key, label: <span className="dl4-tab" data-group={x.key}>
          <span className="dl4-tab-head"><span className="dl4-avatar">{x.label[0]}</span><b>{x.label}</b></span>
          {x.seats.map(s => {
            const m = models[s.key]
            return <span key={s.key} className="dl4-tab-line" data-tab-seat={s.key} title={m?.tab ?? s.full}>{m ? m.tab : `${s.name} …`}</span>
          })}
          {/* The phone tab is a name only: under it, the invites today of each seat, in chip order. */}
          <span className="dl4-tab-counts" data-tab-counts={x.key} aria-hidden="true">{(() => {
            const n = x.seats.map(s => models[s.key]?.count ?? '?')
            return n.length === 1 ? `${n[0]} today` : n.join(' · ')
          })()}</span>
        </span>,
      }))} />
    {g && g.seats.length > 1 && <div className="dl4-chips" role="tablist" aria-label={`${g.label} seats`} data-group={g.key}>
      {(['all', ...g.seats.map(s => s.key)] as Array<SeatKey | 'all'>).map(id => {
        const s = id === 'all' ? null : g.seats.find(x => x.key === id)!
        return <button key={id} type="button" role="tab" aria-selected={pick.seat === id} data-chip={id} className={`dl4-chip${pick.seat === id ? ' dl4-chip-on' : ''}`}
          onClick={() => setPick({ group: g.key, seat: id })}>{s ? s.name : 'All'}</button>
      })}
    </div>}
  </div>
}

/** All: one card per seat of the group. */
export function SeatCards({ seats, models, open }: { seats: SeatDef[]; models: Partial<Record<SeatKey, SeatCardModel>>; open: (k: SeatKey) => void }) {
  return <div className="dl4-seatcards">{seats.map(s => models[s.key] ? <SeatCard key={s.key} m={models[s.key]!} onOpen={() => open(s.key)} /> : null)}</div>
}

/** A seat that shares its client's lanes with the default seat (Zeke): its own card, its own today and
 *  control cells off the monitor's entry for his account. Supply, campaigns and results are the client's
 *  shared pool, so they stay on the default seat's page. */
export function SharedSeatView({ s, m, ctx, defaultName, openDefault }: { s: SeatDef; m: SeatCardModel | undefined; ctx: BandCtx; defaultName: string; openDefault: () => void }) {
  // This seat's own sends (db/20261201c: the prospect's seat stamp; the default seat = the unstamped rows).
  const scope: SeatScope = { seatKey: s.key, isDefault: s.isDefault }
  const [open, toggle] = useOpenSections()
  // Keyed by the seat (here and by the page): a seat change remounts the reads below, so no row of the previous
  // seat is ever drawn under the new one.
  return <div key={s.key} className="dl4-seat" data-seat={s.tenant} data-seat-key={s.key}>
    {m && <SeatCard m={m} />}
    <div className="dl-tc">
      {/* No "Detail" sheet here: the control sheet reads the whole client, not this seat. */}
      <div data-band="today" data-seat={s.key}><TodayCell seat={s.key} ctx={{ ...ctx, openControl: undefined }} /></div>
      <div data-band="control" data-seat={s.key}><ControlCell seat={s.key} ctx={{ ...ctx, openControl: undefined }} /></div>
    </div>
    <div className="dl4-below" data-seat-history={s.key}><History seat={s.tenant} ctx={ctx} scope={scope} /></div>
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

/** Grouped, a split client's All (SwishDM): the client-wide results, history and interest, said as both seats
 *  together. These reads are per client, not per LinkedIn seat, so they never sit on one seat's page. */
export function ClientTotals({ seat, label, names }: { seat: Seat; label: string; names: string[] }) {
  // Only what is truly read per client is shown here (interest by source). The send monitor's numbers and history are
  // per LinkedIn account, so a two-seat total would need its own rollup: until then each seat's card is the answer.
  return <section className="dl4-seat dl4-client-totals" data-client-totals={seat} aria-label={`${label}, all seats together`}>
    <h2 className="dl4-more-head">{label}, both seats together ({names.join(' + ')})</h2>
    <p className="dl-notice">Interest by source is read per client, so it covers every {label} seat. Each seat’s own sends and caps for today are on its card above; a send history per seat is not built yet.</p>
    <InterestPerformance seat={seat} />
  </section>
}

/** All: each client's lead stock under its seat cards, the same Supply panel a seat's own page shows (ready by lane,
 *  runway, refill). A split client (SwishDM) has one queue for both seats, so it is one panel, said as shared. */
export function GroupSupply({ seat, d, now, retry, shared }: { seat: Seat; d: LanesData; now: number; retry: () => void; shared: string | null }) {
  return <div className="dl4-group-supply" data-group-supply={seat}>
    {shared && <p className="dl-notice">One lead queue for {shared}: whoever sends next takes the next ready person.</p>}
    <Supply seat={seat} d={d} s={supplyOf(d, seat, now)} now={now} retry={retry} />
  </div>
}

export { useRamps }
