import { supabase } from './supabase'
import { currentUserId } from './swr'
import { DO_NOT_SEND_SQL, isIntentionalStopReason, isNotAFailureReason, isUnreachableSend, NOT_A_FAILURE_SQL, UNREACHABLE_MARKS } from './inbox'

export type SendRow = {
  client_id: string
  message_type: 'connection_note' | 'dm' | 'inmail' | 'email'
  channel: string
  sent_total: number
  sent_24h: number
  sent_7d: number
  sent_30d: number
  blocked: number
  last_sent: string | null
}

export type DailyRow = {
  client_id: string
  message_type: 'connection_note' | 'dm' | 'inmail' | 'email'
  day: string
  sent: number
}

export type LaneKey = 'connection_note' | 'dm' | 'inmail' | 'email'

export type Lane = {
  key: LaneKey
  label: string
  blurb: string
  client_id: string
  sent_24h: number
  sent_7d: number
  sent_30d: number
  sent_total: number
  blocked: number
  last_sent: string | null
  daily: number[] // 14 values oldest -> newest, shares an x-axis with all lanes
  status: 'live' | 'slowing' | 'stale'
}

// `email` is gone from the order, not from the type: Smartlead was cancelled 2026-08-13 and
// cold email is dead, so the lane rendered a permanent 1-in-7d ghost row (Ivan, 2026-08-23:
// "u can delete email from there we dont use email"). The LaneKey union and the views keep
// the value, so the historical rows are still queryable and nothing had to be migrated.
const LANE_ORDER: LaneKey[] = ['connection_note', 'dm', 'inmail']
const LANE_LABEL: Record<LaneKey, string> = {
  connection_note: 'Connections',
  dm: 'DMs',
  inmail: 'InMails',
  email: 'Emails',
}

// One-line truth per lane, per client (Ivan 2026-08-29: "all lanes explained on
// leads and outreach"). Client-specific line when one client is selected, the
// 'all' line otherwise. Canonical definitions live in memory
// (arch-lead-logic-contract-2026-08-28); edits here must match there.
/* Lane blurbs. These are the LIVE rules as Run 01 froze them, read out of
   `campaign-control-01/examples/rules-manifest.json` (per-workflow `gate_facts`,
   categories `triggers` / `capacity`), not from memory: the previous strings
   said RISE sent "09:00-01:00 UTC" and ARCH was "born-dead until launch", and
   both had been false for weeks. Windows, timezones and caps below cite the
   workflow that enforces them. `email` keeps its tombstone — the lane is dead
   and the row exists so nobody goes looking for it. */
const LANE_BLURB: Record<string, Partial<Record<LaneKey, string>>> = {
  all: {
    connection_note: 'LinkedIn invites that the provider confirmed — refused and blocked attempts are not counted here. Each seat sends inside its own clock: Ivan New York, Mattan Los Angeles 05:00-17:59, Davorin Berlin 08:00-20:59.',
    dm: 'Messages after an accepted invite. One drafter every 30 minutes, one dispatcher every 2 minutes, per-seat DM cap of 50 a day.',
    inmail: 'Paid second knock where armed, plus free open-profile sends, each on its own daily and monthly cap.',
    email: 'Cold email is DEAD (Smartlead cancelled 08-13); email-preferred rows wall out of every picker.',
  },
  ivan: {
    connection_note: 'Invites to ICP leads, warm first. Confirmed sends only — refused attempts are not counted. Seat clock America/New_York, Saturday view-only, Sunday sends; daily and weekly caps come from integration_config (40/280 at Run 01’s freeze) and the rollback rule can lower the weekly one without asking.',
    dm: 'DM ladder after accept plus profile-view openers, 5 per run on this seat; price asks mirror his own sent replies.',
    inmail: 'Audit InMail runs hourly 13:00-19:00 UTC against a monthly cap of 150; open-profile messages ride the same channel on their own cap of 5 a day.',
  },
  risedtc: {
    connection_note: 'Invites to DTC brand owners, warm engagers first. Confirmed sends only — refused attempts are not counted. Seat window 05:00-17:59 America/Los_Angeles, Saturday view-only, Sunday sends; 9 per run in the 05:00-09:59 burst and 2 after it; daily and weekly caps come from integration_config (40/280 at Run 01’s freeze).',
    dm: 'Mattan-seat DMs: warm ladder plus profile-view openers, 2 per run with a reserved slot for the third rung and one for a follow-up.',
    inmail: 'RISE InMail runs hourly on a daily cap of 2 and a monthly cap of 30, with a reserved partner slice; open-profile sends have their own cap of 5.',
  },
  arch: {
    connection_note: 'Lanes: game studios, apps, sponsors (EU or US note by eu_logic), engagers. Confirmed sends only — refused attempts are not counted. Seat window 08:00-20:59 Europe/Berlin, Saturday off, Sunday on. The daily cap is a ramp, not a flat number: day one 10, +5 per elapsed weekday, ceiling 40. Cold is capped at about a third of each run.',
    dm: 'Davorin-seat ladders: main dm1-3, sponsor sp_eu/sp_us dm1-3, drafted every 30 minutes and dispatched under the shared seat cap of 50.',
    inmail: 'Second knock on invites ignored 7+ days, 3 paid sends a day at 10:00/13:00/16:00 Berlin on weekdays, under a monthly cap; free open-profile sends have their own cap of 10.',
  },
}

export async function fetchSends(): Promise<SendRow[]> {
  const { data, error } = await supabase.from('inbox_sends_v').select('*')
  if (error) throw error
  return (data ?? []) as SendRow[]
}

export async function fetchSendsDaily(): Promise<DailyRow[]> {
  const { data, error } = await supabase.from('inbox_sends_daily_v').select('*')
  if (error) throw error
  return (data ?? []) as DailyRow[]
}

export type RecentSend = {
  id: string
  prospect_id: string
  prospect_name: string
  message_text: string
  sent_at: string
  client_id: string
}

export type SendLogItem = {
  id: string
  prospect_id: string
  prospect_name: string
  client_id: string
  message_type: string
  ai_model: string | null
  message_text: string
  event_at: string
  /** 'undelivered': LinkedIn will not deliver to this person (blocked us, or cannot receive messages). Kept for the
   *  record as a muted "Not delivered" entry, never a failure (Ivan 10-21). */
  kind: 'sent' | 'failed' | 'undelivered'
  reason: string | null
}

/** PostgREST filter for blocked rows that count as failed sends: discards, owner holds and a recipient LinkedIn
 *  will not deliver to (UNREACHABLE_MARKS, the same words isUnreachableRecipient matches) are not failures.
 *  NULL-reason rows stay in: a bare not.in would silently drop them. */
const NOT_A_FAILURE = 'discarded_in_inbox,owner_confirmation,owner_confirmation_superseded,reply_retry_pending,awaiting_client_review'
// Send audit 2: replaced, expired, invite-instead, they-replied and stopped-on-purpose rows are not failures either
// (Ivan's seat counted 241 blocked, 95 of them superseded / stale). Same regex as isNotAFailureReason.
const NOT_STOPPED = `send_blocked_reason.not.match."${NOT_A_FAILURE_SQL}",send_blocked_reason.not.imatch."${DO_NOT_SEND_SQL}"`
export const FAILED_SEND_FILTER = `send_blocked_reason.is.null,and(send_blocked_reason.not.in.(${NOT_A_FAILURE}),${NOT_STOPPED},${UNREACHABLE_MARKS.map(k => `send_blocked_reason.not.like.*${k}*`).join(',')})`
/** The same, keeping the unreachable rows: the log shows them, muted. */
export const LOGGED_BLOCK_FILTER = `send_blocked_reason.is.null,and(send_blocked_reason.not.in.(${NOT_A_FAILURE}),${NOT_STOPPED})`

type LogRow = {
  id: string; prospect_id: string; prospect_name: string; client_id: string;
  message_type: string | null; ai_model: string | null; message_text: string;
  sent_at: string | null; send_blocked_at: string | null; send_blocked_reason: string | null;
}

// Merge sent + failed rows into one chronological feed. Pure so it's testable.
// Sent rows get the phantom-duplicate collapse; discarded drafts are Ivan's own
// action, not a pipeline event, so they stay out of the log.
export function buildSendLog(sent: LogRow[], failed: LogRow[]): SendLogItem[] {
  const seen = new Set<string>()
  const items: SendLogItem[] = []
  for (const m of sent) {
    if (!m.sent_at) continue
    const dk = `${m.prospect_id}|${m.sent_at}|${m.message_text}`
    if (seen.has(dk)) continue
    seen.add(dk)
    items.push({
      id: m.id, prospect_id: m.prospect_id, prospect_name: m.prospect_name,
      client_id: m.client_id, message_type: m.message_type ?? 'dm', ai_model: m.ai_model ?? null,
      message_text: m.message_text, event_at: m.sent_at, kind: 'sent', reason: null,
    })
  }
  for (const m of failed) {
    if (!m.send_blocked_at || m.send_blocked_reason === 'discarded_in_inbox'
      || m.send_blocked_reason === 'owner_confirmation' || m.send_blocked_reason === 'owner_confirmation_superseded' || m.send_blocked_reason === 'reply_retry_pending' || m.send_blocked_reason === 'awaiting_client_review'
      // Not sent on purpose (invite instead, they replied, excluded, replaced, expired, stopped...): not a failure either.
      || isIntentionalStopReason(m.send_blocked_reason) || isNotAFailureReason(m.send_blocked_reason)) continue
    items.push({
      id: m.id, prospect_id: m.prospect_id, prospect_name: m.prospect_name,
      client_id: m.client_id, message_type: m.message_type ?? 'dm', ai_model: m.ai_model ?? null,
      message_text: m.message_text, event_at: m.send_blocked_at,
      kind: isUnreachableSend({ ...m, direction: 'outbound' }) ? 'undelivered' : 'failed',
      reason: m.send_blocked_reason,
    })
  }
  return items.sort((a, b) => b.event_at.localeCompare(a.event_at))
}

/** One LinkedIn seat of a client with several (SwishDM: Jonathan or Zeke), by the prospect's own seat stamp
 *  (db/20261201c `sender_seat`): the default seat is the unstamped rows, any other seat its own key. */
export type SeatScope = { seatKey: string; isDefault: boolean }
// The computed field sender_seat (db/20261201c) is filterable like a column; the default seat is its NULL.
type Filterable = { is: (c: string, v: null) => Filterable; eq: (c: string, v: string) => Filterable }
function scoped<Q>(q: Q, scope?: SeatScope): Q {
  if (!scope) return q
  const f = q as unknown as Filterable
  return (scope.isDefault ? f.is('sender_seat', null) : f.eq('sender_seat', scope.seatKey)) as unknown as Q
}

export async function fetchSendLog(
  client: 'all' | 'ivan' | 'risedtc' | 'arch' | 'swishdm' | 'anna' | 'leah',
  limit = 120,
  scope?: SeatScope,
): Promise<SendLogItem[]> {
  const cols = 'id, prospect_id, prospect_name, client_id, message_type, ai_model, message_text, sent_at, send_blocked_at, send_blocked_reason'
  let sentQ = supabase.from('inbox_messages_v').select(cols)
    .eq('direction', 'outbound').not('sent_at', 'is', null)
    .order('sent_at', { ascending: false }).limit(limit * 3) // wide for dedupe headroom
  let failQ = supabase.from('inbox_messages_v').select(cols)
    .eq('direction', 'outbound').not('send_blocked_at', 'is', null).is('sent_at', null)
    .or(LOGGED_BLOCK_FILTER)
    .order('send_blocked_at', { ascending: false }).limit(60)
  if (client !== 'all') { sentQ = sentQ.eq('client_id', client); failQ = failQ.eq('client_id', client) }
  if (scope && client === 'all') throw new Error('A seat scope needs its client.')
  sentQ = scoped(sentQ, scope); failQ = scoped(failQ, scope)
  const [sent, fail] = await Promise.all([sentQ, failQ])
  if (sent.error) throw sent.error
  if (fail.error) throw fail.error
  return buildSendLog(
    (sent.data ?? []) as LogRow[],
    (fail.data ?? []) as LogRow[],
  ).slice(0, limit)
}

// The log's own denominator.
//
// fetchSendLog above pulls the newest 360 sent and the newest 60 blocked and
// renders 120 of them. Stating "120 sends" over that is a misrepresentation:
// PostgREST caps a SELECT silently, so rows.length is the size of a WINDOW, not
// the size of a fact. These are `Prefer: count=exact` HEAD probes (the same
// convention as fetchLaneProbe in lib/content.ts) and they are the only honest
// source for the denominator the log prints. They fetch no rows at all.
export type SendLogTotals = { sent: number; blocked: number }

export async function fetchSendLogTotals(
  client: 'all' | 'ivan' | 'risedtc' | 'arch' | 'swishdm' | 'anna' | 'leah',
  scope?: SeatScope,
): Promise<SendLogTotals> {
  if (scope && client === 'all') throw new Error('A seat scope needs its client.')
  const base = () => {
    const q = supabase.from('inbox_messages_v')
      .select('id', { count: 'exact', head: true })
      .eq('direction', 'outbound')
    return scoped(client === 'all' ? q : q.eq('client_id', client), scope)
  }
  const [sent, blocked] = await Promise.all([
    base().not('sent_at', 'is', null),
    // Internal confirmation decisions, discards and unreachable recipients are not send failures.
    base().not('send_blocked_at', 'is', null).is('sent_at', null).or(FAILED_SEND_FILTER),
  ])
  if (sent.error) throw sent.error
  if (blocked.error) throw blocked.error
  // No exact count in the answer = the total is not known (the sheet says so), never a verified 0.
  if (sent.count == null || blocked.count == null) throw new Error('The send totals came back without a count.')
  return { sent: sent.count, blocked: blocked.count }
}

// The most recent actually-sent rows for one lane — powers the drill-in so you
// can see WHAT went out, not just that the count moved. A historical insert
// loop duplicated some DMs hundreds of times (identical text + timestamp), so
// pull a wide window, collapse exact duplicates, then take the newest few —
// otherwise one phantom burst would fill the whole list.
export async function fetchLaneRecent(
  key: LaneKey,
  client: 'all' | 'ivan' | 'risedtc' | 'arch' | 'swishdm' | 'anna' | 'leah',
  limit = 25,
  scope?: SeatScope,
): Promise<RecentSend[]> {
  if (scope && client === 'all') throw new Error('A seat scope needs its client.')
  let q = supabase.from('inbox_messages_v')
    .select('id, prospect_id, prospect_name, message_text, sent_at, client_id')
    .eq('message_type', key)
    .eq('direction', 'outbound')
    .not('sent_at', 'is', null)
    .order('sent_at', { ascending: false })
    .limit(400)
  if (client !== 'all') q = q.eq('client_id', client)
  q = scoped(q, scope)
  const { data, error } = await q
  if (error) throw error

  const seen = new Set<string>()
  const out: RecentSend[] = []
  for (const m of (data ?? []) as RecentSend[]) {
    const dk = `${m.prospect_id}|${m.sent_at}|${m.message_text}`
    if (seen.has(dk)) continue
    seen.add(dk)
    out.push(m)
    if (out.length >= limit) break
  }
  return out
}

// The newest sends of ONE campaign, every kind (invite note, DM, InMail,
// email), for the Lanes campaign sheet. Same wide-window dedupe as above.
export type CampaignRecentSend = RecentSend & { message_type: string; channel: string }

export async function fetchCampaignRecent(campaignName: string, limit = 25): Promise<CampaignRecentSend[]> {
  const { data, error } = await supabase.from('inbox_messages_v')
    .select('id, prospect_id, prospect_name, message_text, sent_at, client_id, message_type, channel')
    .eq('campaign_name', campaignName)
    .eq('direction', 'outbound')
    .not('sent_at', 'is', null)
    .order('sent_at', { ascending: false })
    .limit(400)
  if (error) throw error
  const seen = new Set<string>()
  const out: CampaignRecentSend[] = []
  for (const m of (data ?? []) as CampaignRecentSend[]) {
    const dk = `${m.prospect_id}|${m.sent_at}|${m.message_text}`
    if (seen.has(dk)) continue
    seen.add(dk)
    out.push(m)
    if (out.length >= limit) break
  }
  return out
}

export type CampaignSend = {
  campaign_id: string
  campaign_name: string
  is_active: boolean
  sent: number // all-time (sent_total in view mode)
  sent_7d?: number
  sent_30d?: number
  last_sent?: string | null
}

// Per-campaign send counts for the Overview → Campaigns block. Prefer the
// server-side aggregate view (inbox_campaign_sends_v) — it counts the FULL
// population, dodging PostgREST's 1000-row response cap that silently truncated
// the client-side count below. If the view isn't applied yet, fall back to the
// legacy by-name count so the app runs clean against both DB worlds.
export async function fetchCampaignSends(
  client: 'all' | 'ivan' | 'risedtc' | 'arch' | 'swishdm' | 'anna' | 'leah',
): Promise<CampaignSend[]> {
  const { data, error } = await supabase.from('inbox_campaign_sends_v').select('*')
  if (!error && data) {
    type ViewRow = {
      campaign_id: string; campaign_name: string; client_id: string | null
      is_active: boolean; sent_total: number; sent_7d: number; sent_30d: number
      last_sent: string | null
    }
    return (data as ViewRow[])
      .filter(c => client === 'all' || (c.client_id ?? 'ivan') === client)
      .map(c => ({
        campaign_id: c.campaign_id,
        campaign_name: c.campaign_name,
        is_active: c.is_active,
        sent: c.sent_total,
        sent_7d: c.sent_7d,
        sent_30d: c.sent_30d,
        last_sent: c.last_sent,
      }))
      .sort((a, b) => b.sent - a.sent)
  }
  return fetchCampaignSendsLegacy(client)
}

// Legacy fallback: inbox_messages_v exposes campaign_name (not a stable id), so
// count sends by name client-side — applying the same phantom-duplicate collapse
// the log/lane fetchers use — and join to outreach_campaigns (by name) to pick up
// the id + active/paused flag. Campaigns with zero sends still appear (sent: 0) so
// paused-but-empty lanes show. Truncated by PostgREST's 1000-row cap; the view
// above supersedes it once applied.
async function fetchCampaignSendsLegacy(
  client: 'all' | 'ivan' | 'risedtc' | 'arch' | 'swishdm' | 'anna' | 'leah',
): Promise<CampaignSend[]> {
  // Raw outreach_campaigns stores Ivan's client_id as NULL (only inbox_messages_v
  // coalesces it to 'ivan'), so a server-side .eq('client_id','ivan') matches
  // nothing. Fetch all campaigns and filter client-side on the coalesced value.
  const campQ = supabase.from('outreach_campaigns').select('id, name, is_active, client_id')
  let msgQ = supabase.from('inbox_messages_v')
    .select('prospect_id, campaign_name, message_text, sent_at')
    .eq('direction', 'outbound').not('sent_at', 'is', null)
    .order('sent_at', { ascending: false }).limit(4000)
  if (client !== 'all') { msgQ = msgQ.eq('client_id', client) }

  const [camp, msg] = await Promise.all([campQ, msgQ])
  if (camp.error) throw camp.error
  if (msg.error) throw msg.error

  type MsgRow = { prospect_id: string; campaign_name: string | null; message_text: string; sent_at: string | null }
  const seen = new Set<string>()
  const counts = new Map<string, number>()
  for (const m of (msg.data ?? []) as MsgRow[]) {
    if (!m.campaign_name || !m.sent_at) continue
    const dk = `${m.prospect_id}|${m.sent_at}|${m.message_text}`
    if (seen.has(dk)) continue
    seen.add(dk)
    counts.set(m.campaign_name, (counts.get(m.campaign_name) ?? 0) + 1)
  }

  type CampRow = { id: string; name: string; is_active: boolean; client_id: string | null }
  return ((camp.data ?? []) as CampRow[])
    .filter(c => client === 'all' || (c.client_id ?? 'ivan') === client)
    .map(c => ({
      campaign_id: c.id,
      campaign_name: c.name,
      is_active: c.is_active,
      sent: counts.get(c.name) ?? 0,
    }))
    .sort((a, b) => b.sent - a.sent)
}

// A note-less connection invite writes one of two honest placeholder strings into
// message_text instead of a real note: "(blank invite - no note by design)" for the
// deliberate cold_blank_v1 / rise_cold_blank_v1 A/B arm, or a "...without note..." phrase
// for the degraded/quota bare-fallback path (sibling loggers, both patched 2026-07-28 —
// see rise-engine-repair-2026-07-28 phase3/phase3b). Before this, both collapsed into the
// generic 'connection_note' bucket and rendered with the exact same CONN chip as a normal
// noted invite, so a note-less send was technically in the log but visually
// indistinguishable from one that wasn't — split them out here so the log/lane UI can
// give each its own label and color (2026-07-28 fix).
export function sendKind(m: { message_type: string; ai_model: string | null; message_text?: string | null }): string {
  if (/openprofile/i.test(m.ai_model ?? '')) return 'open_profile'
  if (m.message_type === 'connection_note' && m.message_text) {
    if (/no note by design/i.test(m.message_text)) return 'connection_note_blank'
    if (/without note/i.test(m.message_text)) return 'connection_note_bare'
  }
  return m.message_type
}

export function laneStatus(last_sent: string | null, nowIso: string): 'live' | 'slowing' | 'stale' {
  if (!last_sent) return 'stale'
  const age = new Date(nowIso).getTime() - new Date(last_sent).getTime()
  const hours = age / 3_600_000
  if (hours <= 48) return 'live'
  if (hours <= 24 * 7) return 'slowing'
  return 'stale'
}

function maxIso(a: string | null, b: string | null): string | null {
  if (!a) return b
  if (!b) return a
  return a >= b ? a : b
}

export function buildLanes(
  rows: SendRow[],
  daily: DailyRow[],
  client: 'all' | 'ivan' | 'risedtc' | 'arch' | 'swishdm' | 'anna' | 'leah',
): Lane[] {
  const inClient = (id: string) => client === 'all' || id === client

  // Shared x-axis: distinct sorted day set across the WHOLE daily result.
  const days = [...new Set(daily.map(d => d.day))].sort()
  const axis = days.slice(-14)

  return LANE_ORDER.map(key => {
    const laneRows = rows.filter(r => r.message_type === key && inClient(r.client_id))

    let sent_24h = 0, sent_7d = 0, sent_30d = 0, sent_total = 0, blocked = 0
    let last_sent: string | null = null
    for (const r of laneRows) {
      sent_24h += r.sent_24h
      sent_7d += r.sent_7d
      sent_30d += r.sent_30d
      sent_total += r.sent_total
      blocked += r.blocked
      last_sent = maxIso(last_sent, r.last_sent)
    }

    const perDay = new Map<string, number>()
    for (const d of daily) {
      if (d.message_type !== key || !inClient(d.client_id)) continue
      perDay.set(d.day, (perDay.get(d.day) ?? 0) + d.sent)
    }
    const daily14 = axis.map(day => perDay.get(day) ?? 0)

    const nowIso = new Date().toISOString()
    return {
      key,
      label: LANE_LABEL[key],
      blurb: LANE_BLURB[client]?.[key] ?? LANE_BLURB.all[key] ?? '',
      client_id: client,
      sent_24h, sent_7d, sent_30d, sent_total, blocked,
      last_sent,
      daily: daily14,
      status: laneStatus(last_sent, nowIso),
    }
  })
}

// ---- Lead tags for the log's expanded row --------------------------------------
// The same enrichment vocabulary the lead pages print (lane chips, sponsor EU
// routing, provenance, connection state), keyed by prospect id. The log shows a
// send with no idea WHO the lead is; these chips close that gap (Ivan 2026-08-28).
export type LeadTags = {
  lane: string | null
  eu_logic: boolean | null
  source_kind: string | null
  network_distance: string | null
  country: string | null
}

type TagRow = { id: string; country: string | null; enrichment_data: Record<string, unknown> | null }

// Pure so the field mapping sits under the same test suite as buildSendLog.
export function buildLeadTags(rows: TagRow[]): Map<string, LeadTags> {
  const map = new Map<string, LeadTags>()
  for (const r of rows) {
    const ed = (r.enrichment_data ?? {}) as Record<string, unknown>
    map.set(r.id, {
      lane: typeof ed.lane === 'string' && ed.lane ? ed.lane : null,
      eu_logic: typeof ed.eu_logic === 'boolean' ? ed.eu_logic : null,
      source_kind: typeof ed.source_kind === 'string' && ed.source_kind ? ed.source_kind : null,
      network_distance: typeof ed.network_distance === 'string' && ed.network_distance ? ed.network_distance : null,
      country: r.country ?? null,
    })
  }
  return map
}

export async function fetchLeadTags(prospectIds: string[]): Promise<Map<string, LeadTags>> {
  // in() lists die around 16KB of URL; 120 log rows of uuids is ~4.5KB, safe,
  // but dedupe anyway - repeat sends to one prospect are common.
  const ids = [...new Set(prospectIds.filter(Boolean))]
  if (ids.length === 0) return new Map()
  const { data, error } = await supabase.from('outreach_prospects')
    .select('id, country, enrichment_data').in('id', ids)
  if (error) throw error
  return buildLeadTags((data ?? []) as TagRow[])
}

/** One seat of a split client: the same rows as inbox_sends_v, inbox_sends_daily_v and inbox_day_ledger_v, for that
 *  seat only (operator_seat_send_rollups, db/20261201c). A malformed answer throws, never an empty seat. */
export type SeatRollups = { sends: SendRow[]; daily: DailyRow[]; ledger: import('./kpis').LedgerRow[] }
const rollupMemo = new Map<string, { at: number; p: Promise<SeatRollups> }>()
export function fetchSeatRollups(seatKey: string, now = Date.now()): Promise<SeatRollups> {
  // Shared only within one signed-in user: another session in the tab never gets this user's answer.
  const user = currentUserId()
  const memoKey = user ? `${user}:${seatKey}` : null
  const hit = memoKey ? rollupMemo.get(memoKey) : undefined
  if (hit && now - hit.at < 30_000) return hit.p
  const p = (async () => {
    const { data, error } = await supabase.rpc('operator_seat_send_rollups', { p_seat_key: seatKey })
    if (error) throw error
    const r = data as { sends?: unknown; daily?: unknown; ledger?: unknown } | null
    if (!r || !Array.isArray(r.sends) || !Array.isArray(r.daily) || !Array.isArray(r.ledger)) throw new Error('The seat send history came back incomplete.')
    return { sends: r.sends as SendRow[], daily: r.daily as DailyRow[], ledger: r.ledger as SeatRollups['ledger'] }
  })()
  if (memoKey) {
    p.catch(() => rollupMemo.delete(memoKey))
    rollupMemo.set(memoKey, { at: now, p })
  }
  return p
}
