/* Everything below the seat squares, for the chosen seat only (Ivan 09-28:
   "show the important things on the first side without collapsible stuff...
   the log collapsed for sure, and the recurring problems as well").
   Open: one status line, the key numbers for the window, invites sent by lane
   (today / 7 days) and lead supply beside lanes & campaigns, Ivan's Instantly email (Ivan only), the rate charts and the last 14 days.
   Folded (remembered): Caps & control · Inbound · Numbers in detail ·
   Channels · Send log · Recurring problems. A folded section does not mount,
   so it reads nothing. An open incident shows its Control cell open. */
import { SEAT_NAME, type Seat } from '../../seats'
import { InboundCell, type BandCtx } from '../bandCells'
import { ChannelsSheet } from '../ChannelsSheet'
import { ClientCost } from '../ClientCost'
import { Segmented } from '../../../ds/Segmented'
import { Numbers } from './Numbers'
import { Supply } from './Supply'
import { Sending } from './Sending'
import { Email } from './Email'
import { History, Rates } from './History'
import { ChangeRates } from '../ChangeRates'
import { ackId, useAck } from '../ack'
import { Btn } from '../../ui/Key'
import { LogSheet } from '../LogSheet'
import { Inline } from '../LSheet'
import { clientOf, controlOf, incidentLine, type Range } from '../model'
import { isQueueEmptyClient } from '../../../lib/campaignControl'
import { useOpenSections } from '../prefs'
import { SpendTrend } from '../SpendTrend'
import { ProblemsSheet } from '../ProblemsSheet'
import { Section } from '../Section'
import { ControlCell, TodayCell } from '../seatCells'
import { supplyOf } from '../supply'
import { InterestPerformance } from './InterestPerformance'
import { SeatCard, type SeatCardModel } from './SeatGroups'

const noop = () => {}


/** `sharedTenant`: grouped, the client has more than one LinkedIn seat (SwishDM: Jonathan + Zeke). Channels and the
 *  Send log read by client only, so they would mix both seats' sends: hidden on a seat's page until they read by account. */
/** `card` (grouped): the seat's own card on top, the same one its group's All shows, so today's invites against the
 *  cap are the first thing on the page (Ivan 12-01: "rise doesnt even say how many invites"). */
export function SeatView4({ seat, ctx, range, setRange, onCustom, retry, sharedTenant = false, card }: { seat: Seat; ctx: BandCtx; range: Range; setRange: (r: Range) => void; onCustom: () => void; retry: () => void; sharedTenant?: boolean; card?: SeatCardModel }) {
  const [open, toggle] = useOpenSections()
  const c = clientOf(ctx.d.cc.value, seat)
  const v = c ? controlOf(c, ctx.now) : null
  // An empty-queue "incident" is supply, not a fault: no red banner (the card says "No leads ready").
  const fault = c && !isQueueEmptyClient(c) ? v?.incident ?? null : null
  const s = supplyOf(ctx.d, seat, ctx.now)
  const [acked, ack] = useAck(fault ? ackId(fault) : null, Boolean(fault?.acknowledged))
  const probs = (ctx.d.cc.value?.recurrence?.items ?? []).filter(i => i.rank?.daily_pick).slice(0, 3).length
  const inbound = ctx.d.inbound.value?.filter(r => r.client_id === seat).reduce((a, r) => a + r.d7, 0) ?? null
  const control = (
    <div className="dl-tc">
      <div data-band="today" data-seat={seat}><TodayCell seat={seat} ctx={ctx} /></div>
      <div data-band="control" data-seat={seat}><ControlCell seat={seat} ctx={ctx} /></div>
    </div>
  )
  return (
    <div className="dl4-seat" data-seat={seat}>
      {fault && <div className="dl4-incident" data-bx-block><div><b>{fault.lead}</b><p>{incidentLine(fault)}{acked && ' Acknowledged, not recovered.'}</p></div><Btn verb="acknowledge" disabled={acked} onClick={ack}>{acked ? 'Acknowledged' : 'Acknowledge'}</Btn></div>}
      {card && <SeatCard m={card} />}
      <div className="dl4-filter"><b>{SEAT_NAME[seat]}</b><Segmented markerId="dl4-range" label="Window for the totals" value={range} options={['7d','30d','90d','custom'].map(r => ({ id:r, label:r === 'custom' ? 'Custom' : r }))} onChange={r => r === 'custom' ? onCustom() : setRange(r as Range)} /></div>
      <Numbers seat={seat} ctx={ctx} retry={retry} />
      <div className="dl4-first"><Supply seat={seat} d={ctx.d} s={s} now={ctx.now} retry={retry} />{sharedTenant ? <p className="dl-notice" data-shared-sends="">Sends by lane are read per client, not per LinkedIn seat, so they are not shown on one seat’s page.</p> : <Sending seat={seat} now={ctx.now} />}</div>
      {seat === 'ivan' && <Email now={ctx.now} />}
      <div className="dl4-below"><History seat={seat} ctx={ctx} /><InterestPerformance seat={seat} /></div>
      <ChangeRates seat={seat} />
      <Rates seat={seat} ctx={ctx} />
      <h2 className="dl4-more-head">More</h2>
      <div className="dl-folds">
        <Section id="spend" title="Spend" open={open.spend} onToggle={toggle} summary="every client, days in UTC">
          <SpendTrend />
        </Section>
          <Section id="control" title="Caps & control" open={open.control} onToggle={toggle}
            summary={v ? (v.closed ? `not sending${v.opens ? `, opens ${v.opens}` : ''}` : v.pace) : null}>
            {control}
          </Section>
        <Section id="inbound" title="Inbound" open={open.inbound} onToggle={toggle}
          summary={inbound != null ? `${inbound} decision${inbound === 1 ? '' : 's'} in 7 days` : null}>
          <InboundCell seat={seat} ctx={ctx} />
        </Section>
        <Section id="cost" title="Cost" open={open.cost} onToggle={toggle} summary="recorded allocation · partial coverage">
          <ClientCost seat={seat} />
        </Section>
        <Inline>
          {!sharedTenant && <Section id="channels" title="Channels" open={open.channels} onToggle={toggle} summary="invites, DMs and InMail, each on its own">
            <ChannelsSheet seat={seat} setSeat={noop} now={ctx.now} onClose={noop} />
          </Section>}
          {!sharedTenant && <Section id="log" title="Send log" open={open.log} onToggle={toggle} summary={`${SEAT_NAME[seat]}'s sends and blocked sends, newest first`}>
            <LogSheet seat={seat} setSeat={noop} now={ctx.now} onClose={noop} />
          </Section>}
          <Section id="problems" title="Recurring problems" open={open.problems} onToggle={toggle}
            summary={ctx.d.cc.value ? `${probs} picked today, every seat` : null}>
            <ProblemsSheet p={ctx.d.cc.value} pFailed={ctx.d.cc.failed} onClose={noop} />
          </Section>
        </Inline>
      </div>
    </div>
  )
}
