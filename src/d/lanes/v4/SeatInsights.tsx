/* ==========================================================================
   src/d/lanes/v4/SeatInsights.tsx — Individual Per-Seat Improvement Analysis.

   Pure, deterministic, 100% data-grounded diagnostic panel tailored to EACH
   individual LinkedIn seat (Iván, Anna, Leah, Jonathan, Zeke, Mattan).
   Never fabricates metrics or averages; every callout cites exact live counts
   and points to the concrete operational or targeting lever for THAT seat.
   ========================================================================== */
import { motion } from 'motion/react'
import type { SeatActivity } from '../acceptShift'
import { acceptPct, posterPct, recentPct, recentShift } from '../acceptShift'
import type { HarvestLiveStatus } from '../useLanesLive'
import { useLanesMotion } from './lanesMotion'

export type InsightTone = 'urgent' | 'warn' | 'opportunity' | 'good'

export type SeatInsightItem = {
  id: string
  tone: InsightTone
  tag: string
  title: string
  detail: string
}

export type SeatAnalysisInput = {
  seatKey: string
  name: string
  isStudio?: boolean
  stateWord?: string
  pauseReason?: string | null
  enabled?: boolean
  invSent: number | null
  invCap: number | null
  weekUsed?: number | null
  weekCap?: number | null
  dmSent?: number | null
  dmCap?: number | null
  inmailSent?: number | null
  inmailCap?: number | null
  ready: number | null
  runwayDays?: number | null
  refill?: number | null
  sharedQueue?: boolean
  awaitingRelease?: number | null
  rampNote?: string | null
  waiting?: number | null
  /** Studio seat lifetime/rolling totals (Anna & Leah). */
  pending?: number | null
  accepted?: number | null
  replied?: number | null
  /** Client-level 72h reply % if available on single-seat tenants. */
  replyRate72h?: number | null
  messaged72h?: number | null
  activity?: SeatActivity | null
  harvest?: HarvestLiveStatus | null
}

export type SeatAnalysis = {
  headline: string
  tone: InsightTone
  items: SeatInsightItem[]
}

const TONE_RANK: Record<InsightTone, number> = { urgent: 0, warn: 1, opportunity: 2, good: 3 }

/** Deterministic per-seat improvement analysis computed strictly from live seat metrics. */
export function analyzeSeat(input: SeatAnalysisInput): SeatAnalysis {
  const items: SeatInsightItem[] = []
  const wordLow = (input.stateWord ?? '').toLowerCase()
  const act = input.activity ?? null
  const acc3d = act ? recentPct(act) : null
  const acc3dShift = act ? recentShift(act) : 0
  const acc7d = act ? acceptPct(act) : null
  const posters = act ? posterPct(act) : null
  const h = input.harvest ?? null

  // 1. Paused / Rate-limited / Fault checks
  if (input.isStudio && input.enabled === false) {
    items.push({
      id: 'paused',
      tone: 'warn',
      tag: 'Paused',
      title: `${input.name}’s lane is currently paused`,
      detail: input.ready != null && input.ready > 0
        ? `${input.ready} qualified leads are waiting in the queue. Resume when ready to restart daily sends.`
        : 'Resume the lane when you want automated invitations to restart.',
    })
  } else if (input.pauseReason || wordLow.includes('rate limit') || wordLow.includes('refus') || wordLow.includes('incident')) {
    items.push({
      id: 'throttle',
      tone: 'urgent',
      tag: 'Bottleneck',
      title: input.pauseReason ? `On hold: ${input.pauseReason.replaceAll('_', ' ')}` : `LinkedIn throttle (${input.stateWord})`,
      detail: 'Let the cooldown clear before pushing more invites; focus on replying to active conversations and warm DMs in the meantime.',
    })
  }

  // 2. Studio enabled with 0 sent today while qualified queue has stock (e.g. Leah 0/25 with 21 queued)
  if (input.isStudio && input.enabled && !input.pauseReason && input.invSent === 0 && input.invCap && input.invCap > 0 && (input.ready ?? 0) > 0) {
    items.push({
      id: 'studio-idle',
      tone: 'urgent',
      tag: 'Pacing',
      title: `0/${input.invCap} sent today with ${input.ready} qualified leads queued`,
      detail: `Lane is enabled and has stock ready. Check ${input.name}’s sender window, LinkedIn session sync, or recent invitation errors below.`,
    })
  }

  // 3. Weekly invite budget ceiling
  if (!input.isStudio && input.weekCap != null && input.weekUsed != null && input.weekCap > 0) {
    const left = Math.max(0, input.weekCap - input.weekUsed)
    if (left <= Math.max(5, Math.round(input.weekCap * 0.1))) {
      items.push({
        id: 'weekly-cap',
        tone: 'warn',
        tag: 'Budget',
        title: `Weekly invite budget nearly spent (${input.weekUsed}/${input.weekCap})`,
        detail: left === 0
          ? 'Weekly limit reached — new invites will resume on the weekly reset. Lean on DMs and InMail today.'
          : `Only ${left} invite${left === 1 ? '' : 's'} left this week. Shift focus to DMs, InMail, and warm follow-ups until reset.`,
      })
    }
  }

  // 4. Supply, queue runway & live harvesting awareness
  if (!input.isStudio && input.ready != null) {
    if (input.ready === 0 && (h?.active || h?.feeding)) {
      items.push({
        id: 'supply-feeding',
        tone: 'warn',
        tag: 'Supply',
        title: `0 ready reserve — live harvesting is feeding invites`,
        detail: `${h.active ? `${h.active_label ?? 'Harvester running now'}. ` : ''}Leads are going out as soon as they qualify (${h.qualified_24h > 0 ? `+${h.qualified_24h} qualified in 24h` : 'active feed'}). Expand Harvest logs below to watch incoming leads.`,
      })
    } else if (input.ready === 0) {
      items.push({
        id: 'supply-empty',
        tone: 'urgent',
        tag: 'Supply',
        title: 'Lead queue is empty (0 ready)',
        detail: 'No verified ready leads left to send. Check harvest runs below or widen anchor/topic sources so daily sends do not stall.',
      })
    } else if (input.ready <= 5) {
      const awaitTxt = input.awaitingRelease && input.awaitingRelease > 0 ? ` (+${input.awaitingRelease} awaiting release)` : ''
      items.push({
        id: 'supply-low',
        tone: 'warn',
        tag: 'Supply',
        title: `Tight ${input.sharedQueue ? 'shared ' : ''}queue (${input.ready} ready${awaitTxt})`,
        detail: input.sharedQueue
          ? `Shared queue has less than 1 day of buffer across seats.${h?.active ? ' Harvesting is actively replenishing now.' : ' Keep harvesting active to prevent mid-day stalls.'}`
          : `Under 1 day of verified lead buffer remaining.${h?.active ? ' Harvester is running now.' : ''}`,
      })
    } else if (input.runwayDays != null && input.runwayDays >= 3 && (input.refill == null || input.refill >= 1.2)) {
      items.push({
        id: 'supply-strong',
        tone: 'good',
        tag: 'Supply',
        title: `Healthy queue buffer (${input.ready} ready · ${input.runwayDays}d runway)`,
        detail: input.refill != null
          ? `Refill ratio is ${input.refill.toFixed(2)}× over 7 days — sourcing outpaces sends, giving room to tighten ICP/poster filters.`
          : 'Sourcing buffer comfortably covers upcoming daily caps.',
      })
    }
  } else if (input.isStudio && input.ready != null && input.invCap) {
    if (input.ready === 0) {
      items.push({
        id: 'studio-empty',
        tone: 'urgent',
        tag: 'Supply',
        title: '0 qualified leads queued',
        detail: `${input.name} has no qualified prospects queued for upcoming sends. Keep Ivan-lane harvesting feeding new qualified leads.`,
      })
    } else if (input.ready < input.invCap) {
      items.push({
        id: 'studio-low',
        tone: 'warn',
        tag: 'Supply',
        title: `Queue under 1 day (${input.ready} qualified vs ${input.invCap}/day cap)`,
        detail: 'Tomorrow’s send cap will outstrip the current queue unless fresh qualified leads are added from the shared intake.',
      })
    }
  }

  // 5. Acceptance & Poster Targeting Leverage (the highest-signal quality lever)
  if (acc3d != null || acc7d != null) {
    const primaryAcc = acc3d ?? acc7d!
    const accLabel = acc3d != null ? `3d acceptance (${acc3d}%)` : `7d acceptance (${acc7d}%)`

    if (primaryAcc < 14 && posters != null && posters < 35) {
      items.push({
        id: 'poster-gap',
        tone: 'opportunity',
        tag: 'Targeting',
        title: `Low ${accLabel} tied to low poster share (${posters}%)`,
        detail: `Only ${posters}% of recent invitees posted in the last 30 days. Prioritizing active LinkedIn posters is the fastest lever to lift ${input.name}’s acceptance rate.`,
      })
    } else if (primaryAcc < 14 && posters != null && posters >= 55) {
      items.push({
        id: 'copy-lever',
        tone: 'opportunity',
        tag: 'Conversion',
        title: `Strong poster share (${posters}%), but low ${accLabel}`,
        detail: `Invitees are active on LinkedIn, so sourcing isn’t the main drag. Audit ${input.name}’s invite note angle, profile headline, or connection context.`,
      })
    } else if (acc3d != null && acc3dShift < 0) {
      items.push({
        id: 'accept-dip',
        tone: 'warn',
        tag: 'Acceptance',
        title: `3-day acceptance dipping (${acc3d}% ↓ vs usual)`,
        detail: posters != null
          ? `Poster share sits at ${posters}%${acc7d != null ? ` (7d matured ${acc7d}%)` : ''}. Check if recent anchor batches diluted audience fit.`
          : `Recent 1–4d invites are trailing ${input.name}’s baseline. Review recent anchors and targeting.`,
      })
    } else if (primaryAcc >= 20) {
      items.push({
        id: 'accept-strong',
        tone: 'good',
        tag: 'Acceptance',
        title: `Strong ${accLabel}${posters != null ? ` on ${posters}% posters` : ''}`,
        detail: acc7d != null && acc3d != null
          ? `Recent pace matches well against 7d matured acceptance (${acc7d}%). Current targeting and framing are working.`
          : 'Targeting and invite framing are resonating well with this audience.',
      })
    } else if (posters != null && posters < 35) {
      items.push({
        id: 'poster-lift',
        tone: 'opportunity',
        tag: 'Targeting',
        title: `Poster share is light (${posters}%)`,
        detail: `Shifting more sends toward people who posted in the last 30 days typically lifts acceptance above ${primaryAcc}%.`,
      })
    }
  }

  // 6. Reply conversion & DM follow-up headroom
  if (input.isStudio && input.accepted != null && input.replied != null && input.accepted >= 10) {
    const rate = Math.round((input.replied / input.accepted) * 100)
    if (rate >= 28) {
      items.push({
        id: 'studio-reply-good',
        tone: 'good',
        tag: 'Replies',
        title: `Strong accepted→reply rate (${rate}% · ${input.replied}/${input.accepted})`,
        detail: `${input.name}’s post-accept conversations are converting cleanly. Keep daily invite consistency high to scale volume.`,
      })
    } else if (rate < 20) {
      items.push({
        id: 'studio-reply-lift',
        tone: 'opportunity',
        tag: 'Replies',
        title: `Accepted→reply rate at ${rate}% (${input.replied}/${input.accepted})`,
        detail: 'Room to improve first-message conversion after acceptance — review DM1 opener timing and relevance.',
      })
    }
  } else if (!input.isStudio && input.replyRate72h != null && (input.messaged72h ?? 0) >= 10) {
    if (input.replyRate72h >= 22) {
      items.push({
        id: 'dm-reply-good',
        tone: 'good',
        tag: 'Replies',
        title: `High ≤72h reply rate (${input.replyRate72h.toFixed(1)}%)`,
        detail: 'DM sequence is converting accepted leads strongly — maintaining steady invite inflow is the main growth multiplier.',
      })
    } else if (input.replyRate72h < 12) {
      items.push({
        id: 'dm-reply-lift',
        tone: 'opportunity',
        tag: 'Replies',
        title: `≤72h reply rate is soft (${input.replyRate72h.toFixed(1)}%)`,
        detail: 'Accepted prospects are responding below target — test a tighter DM1 hook tied to the post they engaged with.',
      })
    }
  }

  if (!input.isStudio && input.dmCap != null && input.dmSent != null && input.dmCap >= 30 && input.dmSent <= 3 && (input.invSent ?? 0) >= 10) {
    items.push({
      id: 'dm-headroom',
      tone: 'opportunity',
      tag: 'Follow-ups',
      title: `Light DM activity today (${input.dmSent}/${input.dmCap})`,
      detail: 'Plenty of DM capacity unused today — make sure newly accepted connections are entering the follow-up sequence cleanly.',
    })
  }

  // 7. Ramp awareness (e.g. Zeke week 2)
  if (input.rampNote && items.length < 4) {
    items.push({
      id: 'ramp',
      tone: 'good',
      tag: 'Ramp',
      title: input.rampNote,
      detail: 'Warm-up ramp is protecting account trust while stepping daily volume upward.',
    })
  }

  // 8. Daily cap hit (positive pacing confirmation if not already crowded)
  if (input.invCap != null && input.invSent != null && input.invCap > 0 && input.invSent >= input.invCap && items.length < 4) {
    items.push({
      id: 'daily-done',
      tone: 'good',
      tag: 'Pacing',
      title: `Daily invite target complete (${input.invSent}/${input.invCap})`,
      detail: 'Today’s invite allocation is fully used.',
    })
  }

  // Sort by severity and cap at 4 concise high-signal items.
  items.sort((a, b) => TONE_RANK[a.tone] - TONE_RANK[b.tone])
  const top = items.slice(0, 4)

  if (top.length === 0) {
    top.push({
      id: 'steady',
      tone: 'good',
      tag: 'Status',
      title: `${input.name} is running steadily`,
      detail: 'No acute bottlenecks detected on pacing, supply, or acceptance right now.',
    })
  }

  const lead = top[0]
  const waitingSuffix = input.waiting && input.waiting > 0 ? ` · ${input.waiting} DM${input.waiting === 1 ? '' : 's'} waiting` : ''
  return {
    headline: `${lead.title}${waitingSuffix}`,
    tone: lead.tone,
    items: top,
  }
}

export function SeatInsights({
  analysis,
  seatName,
}: {
  analysis: SeatAnalysis
  seatName: string
}) {
  const motionEngine = useLanesMotion()
  return (
    <motion.section
      className={`dl4-panel dl5-insights dl5-insights-${analysis.tone}`}
      data-seat-insights=""
      aria-label={`${seatName} improvement analysis`}
      initial={motionEngine.effective === 'off' ? false : { opacity: 0, y: motionEngine.travel * 0.5 }}
      animate={{ opacity: 1, y: 0 }}
      transition={motionEngine.fade}
    >
      <header className="dl5-insights-head">
        <div className="dl5-insights-title">
          <span className="dl5-insights-kicker">Improvement analysis · {seatName}</span>
          <h3>{analysis.headline}</h3>
        </div>
        <span className={`dl5-insights-badge dl5-ib-${analysis.tone}`}>
          {analysis.tone === 'urgent' ? 'Action needed' : analysis.tone === 'warn' ? 'Watch closely' : analysis.tone === 'opportunity' ? 'Lever found' : 'On track'}
        </span>
      </header>
      <div className="dl5-insights-grid">
        {analysis.items.map((item, idx) => (
          <motion.div
            key={item.id}
            className={`dl5-insight-card dl5-ic-${item.tone}`}
            initial={motionEngine.effective === 'off' ? false : { opacity: 0, y: motionEngine.travel * 0.35 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ ...motionEngine.spring, delay: motionEngine.stagger(idx) }}
          >
            <div className="dl5-ic-top">
              <span className={`dl5-ic-tag dl5-tag-${item.tone}`}>{item.tag}</span>
              <b>{item.title}</b>
            </div>
            <p>{item.detail}</p>
          </motion.div>
        ))}
      </div>
    </motion.section>
  )
}
