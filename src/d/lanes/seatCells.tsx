/* Lanes cells, part 1: the Today band and the Control band of ONE seat (Lanes 3
   draws them in the chosen seat's "Today & control" section; the seat plate
   became SeatSquares). Hooks stay at the top of every component. */
import type { ReactNode } from 'react'
import type { Seat } from '../seats'
import type { SeatKey } from '../seatGroups'
import { Key } from '../ui/Key'
import { ackId, useAck } from './ack'
import { bindingOf, clientOf, controlOf, dm, hm, todayOf } from './model'
import { isQueueEmptyClient } from '../../lib/campaignControl'
import { CHANNEL_PAUSE_KEYS } from './reads'
import type { LanesData } from './useLanesData'

export type CellCtx = { d: LanesData; now: number; openControl?: (seat: Seat) => void }

export const PERSON: Record<Seat, string> = { ivan: 'Iván Manfredi', risedtc: 'Mattan Danino', arch: 'Davorin Smit', swishdm: 'Jonathan Kiekbusch', anna: 'Anna', leah: 'Leah' }
const Sep = () => <span className="dl-sep">·</span>
/** A number or "unknown", never a made-up 0. */
export const num = (v: number | null | undefined): ReactNode =>
  v == null ? <span className="dl-unk">unknown</span> : v.toLocaleString('en-US')

function Fig({ label, v, sub }: { label: string; v: number | null | undefined; sub: ReactNode }) {
  return (
    <div>
      <small>{label}</small>
      <em className={v == null ? 'dl-q' : v ? 'dl-on' : 'dl-z'}>{v == null ? '?' : v}</em>
      <u>{sub}</u>
    </div>
  )
}

export function TodayCell({ seat, ctx }: { seat: SeatKey; ctx: CellCtx }) {
  const t = todayOf(ctx.d.cc.value, seat, ctx.now)
  // The same binding cap the seat card shows (lowest daily gate, lowered by the week budget).
  const b = bindingOf(t, seat, ctx.d.counters.value, ctx.d.budgets.value)
  const cd = ctx.d.counters.value?.find(x => x.seat === seat && x.action_type === 'dm')
  const g = ctx.d.gov.value?.find(x => x.client_id === seat)
  // The DM cap: the sender's own counter row, else the monitor's payload, else the ratified 50.
  // A second seat of a client (Zeke) has no ratified default: with neither his counter nor the monitor's cap, unknown.
  const dmCap = cd?.daily_limit ?? clientOf(ctx.d.cc.value, seat)?.dm?.capacity?.daily_cap ?? (seat === 'swishdm_zeke' ? null : 50)
  const dmSub = (ctx.d.counters.failed && !ctx.d.counters.value) || dmCap == null ? (cd ? `${cd.count} sent, cap unknown` : 'cap unknown') : cd ? `${cd.count} of ${dmCap} cap` : `cap ${dmCap}, unused`
  return (
    <>
      <div className="dl-td">
        <Fig label="Invites" v={t?.inv} sub={<>yday {num(t?.invY)}</>} />
        <Fig label="DMs" v={t?.dm} sub={dmSub} />
        <Fig label="InMail" v={t?.inmail} sub="" />
      </div>
      <div className="dl-caps">
        {t ? <>
          Invite cap <b>{num(b.sent)}</b>/{num(b.cap)} today{b.byWeek && ' (week cap)'}
          {b.wCap != null && <><Sep /><b>{num(b.wUsed)}</b>/{b.wCap} week</>}
          {b.byWeek && b.wResets ? <><Sep />week resets {dm(b.wResets)} {hm(b.wResets)}</> : t.resets && <><Sep />resets {t.resets}</>}
          {t.attempted != null && t.attempted > 0 && <><br />Tried <b>{t.attempted}</b> today, <b>{t.failed ?? 0}</b> refused</>}
        </> : <span className="dl-unk">{ctx.d.cc.failed ? 'Caps could not be read.' : 'Reading caps…'}</span>}
        <br />
        {g
          ? <>Governor <b>{g.used}</b>/{g.cap} {g.window_label === 'day' ? 'today' : `this ${g.window_label}`}<Sep />
            {g.cap > 0 && g.used >= g.cap ? 'Cap reached' : { normal: 'Normal', warm_only: 'Warm only', cold_paused: 'Cold paused' }[g.mode]}
            <Sep />accept {g.accept_rate == null ? 'no cohort yet' : `${g.accept_rate}%`}</>
          : <span className="dl-unk">Governor {ctx.d.gov.failed ? 'could not be read' : ctx.d.gov.value ? 'not set on this seat' : 'reading…'}</span>}
      </div>
    </>
  )
}

export function ControlCell({ seat, ctx }: { seat: SeatKey; ctx: CellCtx }) {
  const c = clientOf(ctx.d.cc.value, seat)
  const v = c ? controlOf(c, ctx.now) : null
  // An empty queue (every open incident is no_eligible_prospects) is not a fault: no incident block, no Acknowledge,
  // one plain line (Ivan 2026-09-21; Zeke 12-01). A real fault beside it keeps the incident.
  const queueEmpty = Boolean(c && isQueueEmptyClient(c))
  const inc = queueEmpty ? null : v?.incident ?? null
  const [acked, ack] = useAck(inc ? ackId(inc) : null, Boolean(inc?.acknowledged))
  const pause = ctx.d.pauses.value?.[seat]
  const kill = ctx.d.pauses.value?.all
  const pausedUntil = inc?.pausedUntil ?? (pause && Date.parse(pause) > ctx.now ? hm(pause) : null)
  // A pause with no incident still stops the seat: say so (seat key, or the manual stop for every seat).
  const bare = !inc && pause && Date.parse(pause) > ctx.now ? `Paused until ${dm(pause)} ${hm(pause)} (this seat's pause after refused invites).` : null
  const stop = kill && Date.parse(kill) > ctx.now ? `Manual stop on every seat until ${dm(kill)} ${hm(kill)}.` : null
  // SwishDM's DM and InMail senders each have their own pause key: a live one is said here too.
  const channel = (CHANNEL_PAUSE_KEYS[seat] ?? []).flatMap(k => {
    const v = ctx.d.pauses.value?.byKey?.[k.key]
    return v && Date.parse(v) > ctx.now ? [`${k.label} until ${dm(v)} ${hm(v)}.`] : []
  }).join(' ') || null
  if (!v) return <div className="dl-ct"><p className="dl-unk">{ctx.d.cc.failed ? `The send monitor could not be read: ${ctx.d.cc.failed}` : 'Reading the send monitor…'}</p></div>
  return (
    <div className="dl-ct">
      {inc ? (
        <div className="dl-inc">
          <p className="dl-lead dl-clamp" title={inc.lead}>{inc.lead}</p>
          <div className="dl-ir">
            <div className="dl-im">
              {inc.observed_failures != null && <><b>{inc.observed_failures.toLocaleString('en-US')}</b> refusals{inc.opened_at ? ` since ${dm(inc.opened_at, 'UTC')}` : ''}{inc.observed_distinct_prospects != null ? `, ${inc.observed_distinct_prospects} people` : ''}. </>}
              Paused until <b>{pausedUntil ?? 'not set'}</b>{inc.check ? `, next check ${inc.check}` : ''}.
              {acked && <span className="dl-acked"> Acknowledged, not recovered.</span>}
            </div>
            <Key size="small" verb="acknowledge" disabled={acked} onClick={ack} aria-label={acked ? 'Acknowledged' : 'Acknowledge this incident'}>{acked ? 'Acknowledged' : 'Acknowledge'}</Key>
          </div>
        </div>
      ) : null}
      {/* With an incident open, the monitor's own reading of it is the same fact: said once (tooltip keeps it). */}
      {queueEmpty && <p className="dl-lead" data-queue-empty="">0 ready: nobody passes this seat’s picking rules right now. An empty queue, not a LinkedIn refusal.</p>}
      {!inc && !queueEmpty && <p className="dl-lead dl-clamp" title={v.lead}>{v.lead}</p>}
      {(bare || stop || channel) && <p className="dl-kv dl-al">{[stop, bare, channel].filter(Boolean).join(' ')}</p>}
      {v.blockers.length > 0 && <p className="dl-kv dl-al">Cannot send right now: {v.blockers.join('; ')}.</p>}
      <div className="dl-kv"><span className="dl-k">Window</span> {v.window}<Sep />
        {v.closed ? <>opens <b>{v.opens ?? 'not scheduled'}</b></> : <>{v.pct ?? '?'}% gone<Sep />{v.pace}{v.planned != null ? ` (${v.sent} of ${v.planned})` : ''}</>}
      </div>
      {v.next && <div className="dl-kv dl-clamp1" title={v.next}><span className="dl-k">Next</span> {v.next}</div>}
      {ctx.openControl && seat !== 'swishdm_zeke' && <button type="button" className="dl-more" data-open="control" title="Session, pauses, lanes, governor, incidents" onClick={() => ctx.openControl!(seat as Seat)}>Detail ›</button>}
    </div>
  )
}
