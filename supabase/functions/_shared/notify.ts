// notify.ts — the one notification feed's single write path.
//
// Everything that wants Ivan's attention (a finished Claude turn, an n8n workflow
// that died, a client reply) ends up as one row in inbox_notifications and, when
// it is worth waking a phone for, one web push. The logic lives here rather than
// in the HTTP handler so inbox-turn-run can call it in-process: an edge function
// that HTTP-hops to its neighbour pays a cold start and, worse, can lose the
// notification while the row that caused it is already written.
//
// Fails closed on shape: a producer that gets a field wrong gets a named 400, not
// a row that later reads as a lie.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { sendPush } from './push-send.ts'
import { presentPush } from './alert-kinds.ts'
import { fallbackIncidentKey, isImportantWorkflowFamily, isMutedNotificationFamily } from './notification-lifecycle.ts'

const FAMILY_RE = /^[a-z][a-z0-9_]{1,39}$/
const SEVERITIES = ['info', 'attention', 'error'] as const
export type Severity = (typeof SEVERITIES)[number]

/** Repeats fold into one row for this long. Matches the partial index on dedupe_key. */
const DEDUPE_WINDOW_MS = 24 * 60 * 60 * 1000
const PUSH_BODY_CHARS = 140

/**
 * Push-vs-feed default, per family (BALLOT row 3, applied 2026-09-05).
 *
 * Before this map the only rule was `severity !== 'info'`, which pushed every
 * 'attention' row: 17 draft-pending and 12.5 engine-health notices a day each
 * bought a buzz, so the phone taught him to ignore it. A family key is the
 * honest unit for that decision because volume and worth are properties of the
 * producer, not of one row's severity.
 *
 * `true`  interrupt the phone.
 * `false` wait in the feed, whatever severity the row carries - these are the
 *         families measured as routine chatter (heartbeats, no-op health
 *         checks, digests, publish confirmations).
 * absent  fall through to severity: only a hard 'error' (critical) wakes the
 *         phone; 'attention' (warn) and 'info' wait in the feed.
 *
 * A producer may override defaults, except for Ivan's muted technical families.
 */
export const PUSH_DEFAULT: Record<string, boolean> = {
  // --- interrupt --------------------------------------------------------
  claude_turn: true,          // an answer (or a failed turn) he is waiting on
  // inbound_reply_notice is deliberately NOT here. The DB trigger on
  // outreach_messages (db/002, db/054) already pushes every inbound DM through
  // inbox-push with the prospect's name and the message text, so a push here
  // was the same reply ringing twice, 20 s apart (Ivan 2026-09-08: "1 is the dm,
  // and next i get a new inbound reply notif again"). The row stays in the feed;
  // the phone hears the DM itself. See the feed-only block below.
  booking_notice: true,       // a lead booked; the money event
  reminder: true,             // reminders he set himself
  night_brief: true,          // the night brief
  thursday_brief: true,       // the Thursday brief
  content_plan: true,         // plan_ready only: one alert per account-week (db/265); the Monday plan line is written by SQL and never pushes
  content_card: true,         // the day's one post card at 11:00 Warsaw (db/20261112_content_daily_card), one per day
  content_result: true,       // a post of his passed 5x his usual views, one a day at most (db/20261112c_content_result_alerts)
  prospect_engaged: true,     // a good-fit person reacted or commented on his post, 2 a day at most (same migration)
  member_question: true,      // the member asked a question; she waits on his answer (supabase/functions/inbox-member)

  // Generic infrastructure failures stay recorded for diagnostics. Failed
  // prospect sends still interrupt because an actual message did not go out.
  system_infra_alarm: false,  // generic workflow errors stay in technical history
  send_failed_alert: true,    // a message to a prospect did not go out
  // Ivan 2026-09-06: "alerts of low supply from mattan, arch or ivan lane are very
  // important.... Also if daily sends on any seat are below 20 its also a disaster".
  // A starving lane is the one failure that costs money while looking like silence,
  // so it rings. Pace/heartbeat wording stays in outreach_engine_ops (feed-only).
  lane_supply_alarm: true,    // lane halted, under floor, pool empty, output down/collapse

  // --- feed only --------------------------------------------------------
  outreach_engine_ops: false,       // engine heartbeats / pace
  system_watchdog_digest: false,    // health + liveness no-ops
  seat_health: false,               // seat liveness
  health_reminder: false,           // personal, never a work interrupt
  content_sourcing_pipeline: false, // Dreaming / sourcing digests, call-topic mining
  reporting_digest: false,          // daily-journal + recap digests
  content_board_activity: false,    // publish confirmations, schedule taps
  chat: false,                      // a live conversation, not a notification
  // Explicit `false` rather than left to the severity fall-through: these are
  // genuine errors, but self-healing or already visible where he works, and at
  // 4+/day they would be the new wallpaper (the 08-20 lesson).
  post_generation_failed: false,    // the drainer retries; the board shows it
  draft_generation_error: false,    // same, per-lead retries
  scan_quality_alert: false,        // eyeball-before-send nudges
  comment_engagement_notice: false, // handled in the DMs tab
  inbound_reply_notice: false,      // the DM push (inbox-push, DB trigger) already rang
  arch_build_progress: false,       // deck/audit build narration
  ops_other: false,                 // unclassified: never interrupt on a guess
}

/**
 * The default push decision for a family that passed no explicit `push` flag.
 * Kept as a function (not an inline lookup) so the fall-through rule has one
 * definition and the tests can name it.
 */
export function pushDefault(family: string, severity: Severity): boolean {
  if (isMutedNotificationFamily(family)) return false
  const explicit = PUSH_DEFAULT[family]
  if (typeof explicit === 'boolean') return explicit
  return severity === 'error'
}

export interface NotifyInput {
  family: string
  source?: string | null
  dedupe_key?: string | null
  incident_key?: string | null
  severity?: string | null
  title: string
  body?: string | null
  url?: string | null
  media?: Record<string, unknown> | null
  group_key?: string | null
  tenant?: string | null
  push?: boolean | null
}

export interface NotifyResult {
  id: string
  pushed: boolean
  deduped: boolean
  subs: number
  results: string[]
}

/** A refusal with a machine-readable code. Never carries a stack out to a caller. */
export class NotifyError extends Error {
  readonly code: string
  readonly status: number
  constructor(status: number, code: string, detail?: string) {
    super(detail ?? code)
    this.code = code
    this.status = status
  }
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : null
}

/**
 * Validate the producer's body into the row shape. Split out so the HTTP wrapper
 * and inbox-turn-run's in-process call are held to exactly the same rules.
 */
export function validateNotify(raw: unknown): Required<Pick<NotifyInput, 'family' | 'title'>> & NotifyInput {
  if (!raw || typeof raw !== 'object') throw new NotifyError(400, 'bad_body')
  const b = raw as Record<string, unknown>

  const family = str(b.family)
  if (!family) throw new NotifyError(400, 'family_required')
  if (!FAMILY_RE.test(family)) {
    throw new NotifyError(400, 'bad_family', 'family must match ^[a-z][a-z0-9_]{1,39}$')
  }

  const title = str(b.title)
  if (!title) throw new NotifyError(400, 'title_required')
  if (title.length > 200) throw new NotifyError(400, 'title_too_long')

  const body = typeof b.body === 'string' ? b.body : null
  if (body && body.length > 4000) throw new NotifyError(400, 'body_too_long')

  const severity = str(b.severity) ?? 'info'
  if (!(SEVERITIES as readonly string[]).includes(severity)) {
    throw new NotifyError(400, 'bad_severity', `severity must be one of ${SEVERITIES.join(', ')}`)
  }

  // Relative or https, nothing else. A push payload's url is handed straight to
  // the service worker; an http:// or javascript: url there is somebody else's
  // navigation on Ivan's phone.
  const url = str(b.url)
  if (url && !(url.startsWith('./') || url.startsWith('https://'))) {
    throw new NotifyError(400, 'bad_url', "url must start with './' or 'https://'")
  }

  const tenant = str(b.tenant)
  if (tenant && tenant.length > 40) throw new NotifyError(400, 'bad_tenant')

  const media = b.media == null ? null : (typeof b.media === 'object' ? b.media as Record<string, unknown> : null)
  if (b.media != null && media === null) throw new NotifyError(400, 'bad_media', 'media must be an object')

  const push = typeof b.push === 'boolean' ? b.push : null
  const incidentKey = str(b.incident_key)
  if (b.incident_key != null && (!incidentKey || incidentKey.length > 1000 ||
    !/^[a-zA-Z0-9:_./-]+$/.test(incidentKey) || incidentKey.split(':').length < 4)) {
    throw new NotifyError(400, 'bad_incident_key')
  }

  return {
    family,
    title,
    body,
    severity,
    url,
    media,
    push,
    source: str(b.source),
    dedupe_key: str(b.dedupe_key),
    incident_key: incidentKey,
    group_key: str(b.group_key),
    tenant,
  }
}

/**
 * Write (or fold into) one notification row, then push if the row earns it.
 * `db` must be a service-role client: the browser has no insert path here.
 */
export async function notify(db: SupabaseClient, raw: unknown): Promise<NotifyResult> {
  const n = validateNotify(raw)

  if (isImportantWorkflowFamily(n.family)) {
    const key = n.incident_key ?? await fallbackIncidentKey(n)
    if (key.length > 1000 || !/^[a-zA-Z0-9:_./-]+$/.test(key)) {
      throw new NotifyError(400, 'bad_incident_key')
    }
    const { data: claimed, error: claimErr } = await db.rpc('claim_inbox_workflow_notification', {
      p_alert: { ...n, incident_key: key },
    })
    if (claimErr) throw new NotifyError(500, 'incident_claim_failed', claimErr.message)
    const claim = Array.isArray(claimed) ? claimed[0] : claimed
    if (!claim?.id || typeof claim.created !== 'boolean') {
      throw new NotifyError(500, 'incident_claim_empty')
    }
    if (!claim.created) return { id: claim.id, pushed: false, deduped: true, subs: 0, results: [] }
    if (await rangRecently(db, n, claim.id)) return { id: claim.id, pushed: false, deduped: false, subs: 0, results: [] }
    return pushCreatedRow(db, n, claim.id)
  }

  // ---- dedupe: same key, seen inside the window, not already dismissed -----
  if (n.dedupe_key) {
    const since = new Date(Date.now() - DEDUPE_WINDOW_MS).toISOString()
    const { data: hit, error: findErr } = await db
      .from('inbox_notifications')
      .select('id, count, read_at, group_key')
      .eq('dedupe_key', n.dedupe_key)
      .gt('last_seen_at', since)
      .is('dismissed_at', null)
      .order('last_seen_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (findErr) throw new NotifyError(500, 'dedupe_lookup_failed', findErr.message)

    if (hit) {
      // The newest telling wins the visible fields; the count is what says it
      // happened again. No push: the operator has already been told once.
      //
      // A row the BOT already read (group_key 'bot:<turn>', read_at set) comes
      // back as unread with the bot's stamp cleared, so the repeat reaches the
      // bell and the next bot message. Without this a lane alarm that fires
      // again inside the 24h window folded silently into a row nobody would
      // look at again (skeptic S1, waves/W2-skeptic.md, hole 6a). A row Ivan
      // read by hand keeps today's behaviour.
      const botFolded = typeof hit.group_key === 'string' && hit.group_key.startsWith('bot:') && hit.read_at != null
      const { error: updErr } = await db
        .from('inbox_notifications')
        .update({
          count: (hit.count ?? 1) + 1,
          last_seen_at: new Date().toISOString(),
          title: n.title,
          body: n.body,
          severity: n.severity,
          media: n.media,
          ...(botFolded ? { read_at: null, group_key: null } : {}),
        })
        .eq('id', hit.id)
      if (updErr) throw new NotifyError(500, 'dedupe_update_failed', updErr.message)
      return { id: hit.id, pushed: false, deduped: true, subs: 0, results: [] }
    }
  }

  const { data: row, error: insErr } = await db
    .from('inbox_notifications')
    .insert({
      family: n.family,
      source: n.source,
      dedupe_key: n.dedupe_key,
      severity: n.severity,
      title: n.title,
      body: n.body,
      url: n.url,
      media: n.media,
      group_key: n.group_key,
      tenant: n.tenant,
    })
    .select('id')
    .single()
  if (insErr || !row) throw new NotifyError(500, 'insert_failed', insErr?.message)

  // Muted technical families stay quiet even when a producer requests push.
  // For other families, preserve producer overrides and the family default.
  const shouldPush = !isMutedNotificationFamily(n.family) &&
    (n.push ?? pushDefault(n.family, (n.severity ?? 'info') as Severity))
  if (!shouldPush) return { id: row.id, pushed: false, deduped: false, subs: 0, results: [] }

  return pushCreatedRow(db, n, row.id)
}

/** Same alert, same producer, already on the phone inside this window. */
const RING_COOLDOWN_MS = 12 * 60 * 60 * 1000

/**
 * True when a row with this family, source and title already pushed inside the
 * cooldown. Run ids in the body made every hourly "rise-warm-engager failed on
 * the runner" a new incident, so one outage rang 12 times on 2026-10-06 (Ivan
 * 2026-10-07: "too many annoying ones"). The new row still lands in the feed.
 */
async function rangRecently(db: SupabaseClient, n: ReturnType<typeof validateNotify>, id: string): Promise<boolean> {
  let q = db
    .from('inbox_notifications')
    .select('id')
    .eq('family', n.family)
    .eq('title', n.title)
    .neq('id', id)
    .not('pushed_at', 'is', null)
    .gt('pushed_at', new Date(Date.now() - RING_COOLDOWN_MS).toISOString())
    .limit(1)
  q = n.source ? q.eq('source', n.source) : q.is('source', null)
  const { data, error } = await q
  // A failed lookup rings: a missed alarm costs more than a repeat.
  if (error) return false
  return (data ?? []).length > 0
}

const CLIENT_TAG_RE = /^\s*\[([a-z0-9_-]{2,40})\]/i

/**
 * Every client id a row names: its tenant, a leading "[CLIENT]" title tag, and
 * the word tokens of its source (e.g. "runner-lane:<client>-harvest"). Producers
 * that file a client's alarm with a null tenant still name the client in one of
 * these, so a tenant check alone would let them ring.
 */
export function rowClients(n: { tenant?: string | null; source?: string | null; title: string }): string[] {
  const out = new Set<string>()
  if (n.tenant) out.add(n.tenant.toLowerCase())
  const tag = n.title.match(CLIENT_TAG_RE)
  if (tag) out.add(tag[1].toLowerCase())
  if (n.source) for (const t of n.source.toLowerCase().split(/[^a-z0-9]+/)) if (t) out.add(t)
  return [...out]
}

/**
 * Clients Ivan muted for the phone and watch (integration_config
 * inbox_push_muted_clients, a comma list of client ids). The row still lands in
 * the feed; only the push is skipped. A failed lookup rings: a missed alarm
 * costs more than a repeat.
 */
async function isMutedClientRow(db: SupabaseClient, n: ReturnType<typeof validateNotify>): Promise<boolean> {
  const { data, error } = await db
    .from('integration_config')
    .select('value')
    .eq('key', 'inbox_push_muted_clients')
    .maybeSingle()
  if (error || !data?.value) return false
  const muted = String(data.value).replace(/["\s]/g, '').toLowerCase().split(',').filter(Boolean)
  if (!muted.length) return false
  return rowClients(n).some((c) => muted.includes(c))
}

async function pushCreatedRow(db: SupabaseClient, n: ReturnType<typeof validateNotify>, id: string): Promise<NotifyResult> {
  const shouldPush = !isMutedNotificationFamily(n.family) &&
    (n.push ?? pushDefault(n.family, (n.severity ?? 'info') as Severity))
  if (!shouldPush) return { id, pushed: false, deduped: false, subs: 0, results: [] }
  if (await isMutedClientRow(db, n)) return { id, pushed: false, deduped: false, subs: 0, results: [] }

  // The stored row keeps the producer's own n.title / n.body untouched
  // (written above). Only the push payload is reshaped, into one of a
  // handful of KINDS (glyph + label + cleaned subject) so a lock screen can
  // tell a done from a needs-you from a failed at a glance, per family
  // (supabase/functions/_shared/alert-kinds.ts).
  const presented = presentPush({
    family: n.family,
    severity: (n.severity ?? 'info') as Severity,
    title: n.title,
    body: n.body,
  })

  const out = await sendPush(db, {
    title: presented.title,
    body: presented.body.slice(0, PUSH_BODY_CHARS),
    // The service worker resolves this against its own scope, so './' is the
    // form that lands inside the app rather than at the user root.
    url: n.url ?? './',
    // Operational incidents always tag by row ID: a coarse producer group
    // must not collapse a different failure on the device. Other families
    // retain their existing group-tag behavior.
    tag: isImportantWorkflowFamily(n.family) ? id : n.group_key ?? id,
    // The worker forwards this to every open tab so a feed can refetch just its
    // own family instead of reloading everything on every push.
    family: n.family,
    notificationId: id,
  })

  // Nobody subscribed is not a delivery. Stamping pushed_at on a send that
  // reached zero devices is how a quiet phone reads as a healthy lane.
  const delivered = out.subs > 0
  await db.from('inbox_notifications')
    .update({
      ...(delivered ? { pushed_at: new Date().toISOString() } : {}),
      push_result: out,
    })
    .eq('id', id)

  return { id, pushed: delivered, deduped: false, subs: out.subs, results: out.results }
}
