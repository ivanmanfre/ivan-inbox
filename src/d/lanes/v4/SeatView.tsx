/* ==========================================================================
   src/d/lanes/v4/SeatView.tsx — Focused, compact, tabbed seat detail view.

   Replaces 5,000px of vertically stacked, redundant panels with:
     - Top glance block: Seat hero card (with inline Accept 3d / Posters /
       Accept 7d badges + progress bar), time-range switcher, and 4 KPI tiles.
     - 4 crisp tabs with smooth sliding indicator (only active tab mounts, so
       Spend, Cost, DateRates, Send log, and Channels NEVER waste queries on
       page load):
         1. Pulse & Supply   (Supply + 14-day Activity + Sending today + Email)
         2. Quality & Cohorts (Acceptance & Posters + Weekly Cohorts + Sources + Date compare)
         3. Ops & Controls    (Caps & Control + Inbound + Channels + Send log + Problems)
         4. Spend & Cost      (Spend trend + Provider cost allocation)
   ========================================================================== */
import { Sourcing } from './Sourcing'
import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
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
import { windowThroughToday } from '../rates'
import { isQueueEmptyClient } from '../../../lib/campaignControl'
import { useOpenSections } from '../prefs'
import { SpendTrend } from '../SpendTrend'
import { ProblemsSheet } from '../ProblemsSheet'
import { Section } from '../Section'
import { ControlCell, TodayCell } from '../seatCells'
import { supplyOf } from '../supply'
import { InterestPerformance } from './InterestPerformance'
import { AcceptShift } from './AcceptShift'
import { SeatCard, type SeatCardModel } from './SeatGroups'
import type { Slot } from '../useLanesData'
import type { SeatActivity } from '../acceptShift'
import type { InterestPerf } from '../interestReads'
import type { HarvestClientKey, HarvestLiveStatus } from '../useLanesLive'
import type { FleetTelemetry } from './FleetMatrix'
import { HarvestLogs } from './HarvestLogs'
import { SeatInsights, analyzeSeat } from './SeatInsights'
import { useLanesMotion } from './lanesMotion'

const noop = () => {}

export type SeatTab = 'pulse' | 'quality' | 'ops' | 'spend'

export function SeatView4({
  seat,
  ctx,
  range,
  setRange,
  onCustom,
  retry,
  sharedTenant = false,
  card,
  telemetry,
  seatActivity,
  interestPerf,
  harvest,
  onLoadInboundExtras,
}: {
  seat: Seat
  ctx: BandCtx
  range: Range
  setRange: (r: Range) => void
  onCustom: () => void
  retry: () => void
  sharedTenant?: boolean
  card?: SeatCardModel
  telemetry?: FleetTelemetry
  seatActivity?: Slot<SeatActivity[]>
  interestPerf?: Slot<InterestPerf[]>
  harvest?: HarvestLiveStatus | null
  onLoadInboundExtras?: () => void
}) {
  const [tab, setTab] = useState<SeatTab>('pulse')
  const [open, toggle] = useOpenSections()
  const motionEngine = useLanesMotion()
  const c = clientOf(ctx.d.cc.value, seat)
  const v = c ? controlOf(c, ctx.now) : null
  const fault = c && !isQueueEmptyClient(c) ? v?.incident ?? null : null
  const s = supplyOf(ctx.d, seat, ctx.now)
  const [acked, ack] = useAck(fault ? ackId(fault) : null, Boolean(fault?.acknowledged))
  const probs = (ctx.d.cc.value?.recurrence?.items ?? []).filter(i => i.rank?.daily_pick).slice(0, 3).length
  const inbound = ctx.d.inbound.value?.filter(r => r.client_id === seat).reduce((a, r) => a + r.d7, 0) ?? null
  const myActivity = seatActivity?.value?.find(a => a.seat_key === seat) ?? null
  const win7 = windowThroughToday(ctx.d.cc.value, seat, '7d')
  const messaged72h = win7?.reply?.base ?? null
  const replyRate72h = win7?.reply?.pct ?? null
  const harvestClient: HarvestClientKey | null = seat === 'ivan' || seat === 'risedtc' || seat === 'swishdm' ? seat : null

  const analysis = analyzeSeat({
    seatKey: seat,
    name: SEAT_NAME[seat],
    isStudio: false,
    stateWord: card?.state.word,
    invSent: telemetry?.invSent ?? null,
    invCap: telemetry?.invCap ?? null,
    weekUsed: telemetry?.weekUsed ?? null,
    weekCap: telemetry?.weekCap ?? null,
    dmSent: telemetry?.dmSent ?? null,
    dmCap: telemetry?.dmCap ?? null,
    inmailSent: telemetry?.inmailSent ?? null,
    inmailCap: telemetry?.inmailCap ?? null,
    ready: s.ready,
    runwayDays: s.runwayDays,
    refill: s.refill,
    sharedQueue: sharedTenant,
    rampNote: telemetry?.rampNote ?? null,
    waiting: card?.waiting ?? null,
    replyRate72h,
    messaged72h,
    activity: myActivity,
    harvest,
  })

  // Reset to Pulse tab when switching seats.
  useEffect(() => { setTab('pulse') }, [seat])
  // Lazy-load Inbound extras (cameBack, engagers, warm, inboundDaily) ONLY when Ops tab is active.
  useEffect(() => {
    if (tab === 'ops' && open.inbound) onLoadInboundExtras?.()
  }, [tab, open.inbound, onLoadInboundExtras])

  const control = (
    <div className="dl-tc">
      <div data-band="today" data-seat={seat}><TodayCell seat={seat} ctx={ctx} /></div>
      <div data-band="control" data-seat={seat}><ControlCell seat={seat} ctx={ctx} /></div>
    </div>
  )

  const tabs: Array<{ id: SeatTab; label: string; badge?: number }> = [
    { id: 'pulse', label: 'Pulse & Supply' },
    { id: 'quality', label: 'Quality & Cohorts' },
    { id: 'ops', label: 'Ops & Controls', badge: probs > 0 ? probs : undefined },
    { id: 'spend', label: 'Spend & Cost' },
  ]

  return (
    <div className="dl4-seat" data-seat={seat}>
      {fault && (
        <div className="dl4-incident" data-bx-block>
          <div>
            <b>{fault.lead}</b>
            <p>{incidentLine(fault)}{acked && ' Acknowledged, not recovered.'}</p>
          </div>
          <Btn verb="acknowledge" disabled={acked} onClick={ack}>{acked ? 'Acknowledged' : 'Acknowledge'}</Btn>
        </div>
      )}

      {card && <SeatCard m={card} activity={myActivity} harvest={harvest} now={ctx.now} />}

      <div className="dl4-filter">
        <b>{SEAT_NAME[seat]}</b>
        <Segmented
          markerId="dl4-range"
          label="Window for the totals"
          value={range}
          options={['7d', '30d', '90d', 'custom'].map(r => ({ id: r, label: r === 'custom' ? 'Custom' : r }))}
          onChange={r => r === 'custom' ? onCustom() : setRange(r as Range)}
        />
      </div>

      <Numbers seat={seat} ctx={ctx} retry={retry} />

      {/* Compact Workspace Tab Bar */}
      <nav className="dl5-tabs" role="tablist" aria-label={`${SEAT_NAME[seat]} views`} data-seat-tabs={seat}>
        {tabs.map(t => {
          const active = tab === t.id
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-seat-tab={t.id}
              className={`dl5-tab${active ? ' dl5-tab-on' : ''}`}
              onClick={() => setTab(t.id)}
            >
              {active && (
                <motion.span
                  layoutId={`dl5-tab-pill-${seat}`}
                  className="dl5-tab-bg"
                  transition={motionEngine.spring}
                  aria-hidden="true"
                />
              )}
              <span className="dl5-tab-text">
                {t.label}
                {t.badge != null && <span className="dl5-tab-badge">{t.badge}</span>}
              </span>
            </button>
          )
        })}
      </nav>

      {/* Active Tab Content */}
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={`${seat}:${tab}`}
          role="tabpanel"
          className="dl5-tab-body"
          initial={motionEngine.effective === 'off' ? false : { opacity: 0, y: motionEngine.travel * 0.6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={motionEngine.effective === 'off' ? undefined : { opacity: 0, y: -motionEngine.travel * 0.4 }}
          transition={motionEngine.fade}
        >
          {tab === 'pulse' && (
            <>
              {harvestClient && <Sourcing scope={harvestClient} onSpend={() => setTab('spend')} />}
              <SeatInsights analysis={analysis} seatName={SEAT_NAME[seat]} />
              <div className="dl4-first">
                <Supply seat={seat} d={ctx.d} s={s} now={ctx.now} retry={retry} harvest={harvest} />
                <div className="dl5-pulse-side">
                  <History seat={seat} ctx={ctx} />
                  {sharedTenant ? (
                    <p className="dl-notice" data-shared-sends="">Sends by lane are read per client, not per LinkedIn seat, so they are not shown on one seat’s page.</p>
                  ) : (
                    <Sending seat={seat} now={ctx.now} />
                  )}
                </div>
              </div>
              {harvestClient && (
                <HarvestLogs
                  client={harvestClient}
                  status={harvest}
                  now={ctx.now}
                  title={`${SEAT_NAME[seat]} harvesting & collected leads`}
                />
              )}
              {seat === 'ivan' && <Email now={ctx.now} />}
            </>
          )}

          {tab === 'quality' && (
            <div className="dl5-quality-stack">
              <AcceptShift
                seats={[{ key: seat, name: SEAT_NAME[seat] }]}
                preloaded={seatActivity}
                onRetry={retry}
                compact
              />
              <div className="dl5-quality-grid">
                <ChangeRates seat={seat} />
                <InterestPerformance seat={seat} preloaded={interestPerf} onRetry={retry} />
              </div>
              <Rates seat={seat} ctx={ctx} />
            </div>
          )}

          {tab === 'ops' && (
            <div className="dl-folds dl5-ops-stack">
              <Section
                id="control"
                title="Caps & control"
                open={open.control || Boolean(fault)}
                onToggle={toggle}
                summary={v ? (v.closed ? `not sending${v.opens ? `, opens ${v.opens}` : ''}` : v.pace) : null}
              >
                {control}
              </Section>
              <Section
                id="inbound"
                title="Inbound"
                open={open.inbound}
                onToggle={id => { toggle(id); if (!open.inbound) onLoadInboundExtras?.() }}
                summary={inbound != null ? `${inbound} decision${inbound === 1 ? '' : 's'} in 7 days` : null}
              >
                <InboundCell seat={seat} ctx={ctx} />
              </Section>
              <Inline>
                {!sharedTenant && (
                  <Section id="channels" title="Channels" open={open.channels} onToggle={toggle} summary="invites, DMs and InMail, each on its own">
                    <ChannelsSheet seat={seat} setSeat={noop} now={ctx.now} onClose={noop} />
                  </Section>
                )}
                {!sharedTenant && (
                  <Section id="log" title="Send log" open={open.log} onToggle={toggle} summary={`${SEAT_NAME[seat]}'s sends and blocked sends, newest first`}>
                    <LogSheet seat={seat} setSeat={noop} now={ctx.now} onClose={noop} />
                  </Section>
                )}
                <Section
                  id="problems"
                  title="Recurring problems"
                  open={open.problems}
                  onToggle={toggle}
                  summary={ctx.d.cc.value ? `${probs} picked today, every seat` : null}
                >
                  <ProblemsSheet p={ctx.d.cc.value} pFailed={ctx.d.cc.failed} onClose={noop} />
                </Section>
              </Inline>
            </div>
          )}

          {tab === 'spend' && (
            <div className="dl5-spend-stack">
              <section className="dl4-panel" aria-label="Scraper spend trend">
                <h2>Spend <small>every client, days in UTC</small></h2>
                <SpendTrend />
              </section>
              <section className="dl4-panel" aria-label="Client cost allocation">
                <h2>Cost <small>recorded allocation · partial coverage</small></h2>
                <ClientCost seat={seat} />
              </section>
            </div>
          )}
        </motion.div>
      </AnimatePresence>
    </div>
  )
}
