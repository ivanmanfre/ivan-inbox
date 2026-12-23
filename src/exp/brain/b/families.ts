// families.ts — candidate b's ONE map from a raw notification family key to
// everything the feed draws off it: a human label, which lane a card's "Open
// in ___" button points at, and a short bold STATE WORD pulled out of the
// body.
//
// This is the file the brief's hard constraint points at: "every family gets
// a human label in ONE map in your folder" and "no raw DB values
// (claude_turn, reply_draft_pending, dm_sent) on screen". Every export here is
// pure and covers exactly the 17 families + `chat` from
// 00-notification-families.md.
//
// THE THESIS THIS FILE SERVES: "the state word is the hero." A feed card does
// not lead with the family name or the producer — it leads with the one word
// that says what changed: HALTED, replied, booked, failed, running again. This
// file is where that word gets made, and it is made SANELY: never a raw enum
// straight off a body (seat_health's own corpus prints "OK -> PARENT_CONNECTING"
// verbatim, and that string must never reach the screen), never invented out of
// nothing (an outreach line that says nothing about halting must not print
// "Halted").

import type { Job } from '../../v2c/layout'
import type { Notification, NotificationSeverity } from '../../../lib/turns'
import { isAutoQueuedDraft } from '../../../lib/alertKinds'

export type FamilyKey =
  | 'reply_draft_pending' | 'system_infra_alarm' | 'outreach_engine_ops'
  | 'post_generation_failed' | 'content_board_activity' | 'health_reminder'
  | 'content_sourcing_pipeline' | 'system_watchdog_digest' | 'inbound_reply_notice'
  | 'reporting_digest' | 'scan_quality_alert' | 'comment_engagement_notice'
  | 'booking_notice' | 'arch_build_progress' | 'seat_health'
  | 'draft_generation_error' | 'send_failed_alert' | 'chat'
  // Not one of the 17 measured WhatsApp families: `claude_turn` is a row this
  // app writes about ITSELF. inbox-turn-run raises one whenever a turn finishes
  // while the phone was away or after 20 s (supabase/functions/inbox-turn-run/
  // index.ts:196). It is the single highest-volume family on the live feed, so
  // leaving it out of this map is what made a real feed print "Notification".
  | 'claude_turn'
  // db/065, D5. The TICK's own push row — one open row at a time, superseded
  // rather than accumulated, and never read by the tick itself
  // (MUTED_FAMILIES, Seat A). Distinct from `claude_turn`, which is raised for
  // any turn (operator or bot) that finishes while the phone is away: `bot` is
  // raised only for a bot turn that actually carries a pill worth surfacing.
  | 'bot'
  // Run 39: brain drafts waiting for Ivan's Keep or Drop. Its kind resolves to
  // 'needs_you' through alert-kinds' name fallback ("pending"), no shared edit.
  | 'brain_drafts_pending'
  // 2026-11-05: a SwishDM AI search report request (DB trigger on
  // swishdm_lm_requests, then the swishdm-report-check edge fn edits the same
  // row with the brand check). Its media carries fit / check_state.
  | 'lead_request_notice'
  // 2026-11-12: the day's one post card (db/20261112_content_daily_card), 11:00 Warsaw, Ivan's seat.
  | 'content_card'
  // 2026-11-12: his results (db/20261112c_content_result_alerts), 15:10 UTC daily: a post that passed 5x his usual
  // views, and a good-fit person (icp_score 7+) who reacted to or commented on one of his posts.
  | 'content_result'
  | 'prospect_engaged'
  // 2026-12-23: a scheduled job that fails without saying so (business/notice.py on Ivan Cloud): a source that went
  // quiet, a list read only in part. It never rings.
  | 'quiet_fault_alarm'

// ---------------------------------------------------------------------------
// 1. The human label. What "family" printed on screen actually says.
// ---------------------------------------------------------------------------
export const FAMILY_LABEL: Record<FamilyKey, string> = {
  reply_draft_pending: 'Reply waiting on you',
  system_infra_alarm: 'Something broke',
  outreach_engine_ops: 'Outreach engine',
  post_generation_failed: 'Post generation failed',
  content_board_activity: 'Content board activity',
  health_reminder: 'Reminder',
  content_sourcing_pipeline: 'New material sourced',
  system_watchdog_digest: 'System check',
  inbound_reply_notice: 'New reply',
  reporting_digest: 'Report ready',
  scan_quality_alert: 'Scan needs a look',
  comment_engagement_notice: 'New comment',
  booking_notice: 'Booking',
  arch_build_progress: 'Build progress',
  seat_health: 'Seat health',
  draft_generation_error: 'Drafter failed',
  send_failed_alert: 'Send failed',
  chat: 'Conversation',
  claude_turn: 'Claude answered',
  bot: 'Claude needs you',
  brain_drafts_pending: 'Brain drafts',
  lead_request_notice: 'Report request',
  content_card: 'Post for today',
  content_result: 'Post result',
  prospect_engaged: 'Good fit on your post',
  quiet_fault_alarm: 'Quiet fault',
}

/** Any string, mapped to its human label; an unknown key falls back rather than throwing. */
export function familyLabel(family: string): string {
  return FAMILY_LABEL[family as FamilyKey] ?? 'Notification'
}

// ---------------------------------------------------------------------------
// 2. Which lane a card's "Open in ___" points at (00-notification-families.md
//    §2 "Lane (reason)" column, transcribed). `null` = no lane worth naming
//    (health_reminder is not a work notification; chat is a live thread, not
//    a card at all).
// ---------------------------------------------------------------------------
export const FAMILY_LANE: Record<FamilyKey, Job | null> = {
  reply_draft_pending: 'dms',
  system_infra_alarm: null, // "claude" in the source doc, no Job for it here, see below
  outreach_engine_ops: 'sends',
  post_generation_failed: 'content',
  content_board_activity: 'content',
  health_reminder: null,
  content_sourcing_pipeline: 'content',
  system_watchdog_digest: null,
  inbound_reply_notice: 'dms',
  // Rebuild 2026-09-26: the digest lives in the bell, seat health on Lanes.
  reporting_digest: null,
  scan_quality_alert: 'ops',
  comment_engagement_notice: 'dms',
  booking_notice: 'ops',
  arch_build_progress: 'ops',
  seat_health: 'sends',
  draft_generation_error: 'dms',
  send_failed_alert: 'sends',
  chat: null,
  // No lane button: the row's own `url` names the exact thread and turn, and
  // Ask is where it lands. A lane button would be a worse version of the tap
  // the whole card already is.
  claude_turn: null,
  // Same reason as claude_turn: the row's own url already carries
  // `?thread=<bot thread>&turn=<id>`, so the tap goes straight to the answer.
  bot: null,
  // The drafts to judge live in Review.
  brain_drafts_pending: 'content',
  // No lane holds report requests; the card itself carries the facts.
  lead_request_notice: null,
  // The row's own url opens the card.
  content_card: 'content',
  // The row's own url opens Performance.
  content_result: 'content',
  // The row's own url opens their DM thread, else their LinkedIn profile.
  prospect_engaged: 'dms',
  // The card says which job. No lane shows it.
  quiet_fault_alarm: null,
}

// ---------------------------------------------------------------------------
// 3. Severity as a drawn mark SHAPE. Colour reinforces; shape carries the
//    meaning, so a reader who cannot see colour still reads severity.
//    square = needs you · bar = error · dot = info.
// ---------------------------------------------------------------------------
export type MarkShape = 'square' | 'bar' | 'dot'

export function severityShape(sev: NotificationSeverity): MarkShape {
  if (sev === 'error') return 'bar'
  if (sev === 'attention') return 'square'
  return 'dot'
}

// ---------------------------------------------------------------------------
// 4. THE STATE WORD.
//
// Every extractor below is a NARROW regex against the verbatim examples in
// 00-notification-families.md §3, and every branch has a SAFE fallback that a
// reader would accept even if the regex missed. The one rule every branch
// obeys: never print an ALL_CAPS_WITH_UNDERSCORES token straight out of a
// body (seat_health prints "PARENT_CONNECTING" verbatim in its own corpus —
// that is the exact defect this function exists to prevent) and never invent
// a word the text does not support.
// ---------------------------------------------------------------------------

const RAW_ENUM_RE = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/
const RAW_ENUM_RE_G = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g

// The lowercase twin. `stop=max_tokens`, `thread_busy`, `session_started_at`:
// an API field name is exactly as much of an internal name as a screaming enum
// is, and the uppercase pass above never saw one (201 of 3011 real bodies got
// through). The lookarounds keep a real path or a url out of it: a token
// preceded by a slash, a dot, a colon or a word character, or followed by one,
// belongs to something larger and is left whole.
const SNAKE_RE_G = /(?<![\w/.:-])[a-z]+(?:_[a-z]+)+(?![\w/.-])/g

/** True for a token that looks like an un-humanised DB/enum value. */
export function looksRaw(word: string): boolean {
  return RAW_ENUM_RE.test(word)
}

// Every emoji, of any kind — a card draws its own severity mark (the shaped
// bar/square/dot), so a status emoji baked into the raw body (seat_health's
// own corpus opens with one) would double it, and "no emoji as a status
// mark" is a hard constraint on everything this candidate prints.
const EMOJI_RE = /\p{Extended_Pictographic}/gu

/**
 * The one line of body text a card shows under the state word. Each pass
 * removes a WHOLE unit rather than trusting a length cut to land cleanly:
 * strip every emoji, replace the "OK -> RAW_TOKEN" transition notation
 * (seat_health's verbatim corpus) with a plain word, strip any other raw enum
 * token that slips through elsewhere in the body, and split an em dash (the
 * source corpus uses it as a clause break constantly — "RISE Warm Engager
 * HALTED — Apify MTD $120.57 >= cap $120" — and the copy rule bans it on
 * screen) into a sentence break instead. Doing all of this before the
 * 140-char slice is what guarantees the slice can never end mid-arrow: there
 * is no arrow, raw token, or dash left standing by the time it runs.
 */
export function sanitizeBody(body: string): string {
  return body
    .replace(/\bconversation_agent_owned_or_unresolved\b/g, 'conversation ownership could not be confirmed')
    .replace(EMOJI_RE, '')
    .replace(/OK\s*(?:\u2192|->)\s*[A-Z][A-Z0-9_]*/g, 'disconnected')
    .replace(RAW_ENUM_RE_G, '')
    .replace(SNAKE_RE_G, '')
    // Taking the value out of `(stop=max_tokens)` leaves `(stop=)`, which is
    // the same internal name with its noun cut off. A parenthetical whose value
    // has just been removed goes with it.
    .replace(/[ \t]*\([^()]*=\s*\)/g, '')
    .replace(/\(\s*\)/g, '')
    .replace(/\s*—\s*/g, '. ')
    .replace(/\s+/g, ' ')
    .replace(/^[^\w"'[]+/, '')
    .trim()
}

function extractOutreach(body: string): string {
  if (/HALTED/i.test(body)) return 'Halted'
  if (/UNDER[- ]?(DELIVERY|FLOOR)/i.test(body)) return 'Under floor'
  if (/\bcollapse\b/i.test(body)) return 'Collapsing'
  if (/\brejected\b|\b422\b/i.test(body)) return 'Rejected'
  if (/self[- ]?heals|now runs|fixed/i.test(body)) return 'Running again'
  if (/\berror/i.test(body)) return 'Errors'
  return 'Running'
}

function extractSeatHealth(body: string): string {
  // The corpus states transitions as "OK -> CONNECTING" / "OK -> PARENT_CONNECTING"
  // / "OK -> CREDENTIALS". Any arrow whose right side is not OK is a broken
  // seat; the raw right-hand token never reaches the word itself.
  const m = body.match(/OK\s*(?:\u2192|->)\s*([A-Z_]+)/)
  if (m) return 'Disconnected'
  if (/\u2705|OK\s*$/im.test(body)) return 'Reconnected'
  return 'Needs attention'
}

function extractWatchdog(body: string): string {
  if (/FAILED|failed/.test(body)) return 'Checks failed'
  if (/all\s+(?:checks?\s+)?clear/i.test(body)) return 'All clear'
  return 'Checked'
}

function extractScan(body: string): string {
  if (/BLOCKED|blocked/.test(body)) return 'Blocked'
  if (/degrading|LOW\b/i.test(body)) return 'Degrading'
  return 'Needs review'
}

function extractArchBuild(body: string): string {
  const m = body.match(/\b(staged|ready|queued|built|proven|failed|held)\b/i)
  if (m) return m[1][0].toUpperCase() + m[1].slice(1).toLowerCase()
  return 'Progress'
}

function extractContentBoard(body: string): string {
  const m = body.match(/(\d+)\s*taps?/i)
  if (m) return `${m[1]} today`
  return 'Board updated'
}

// One state word per family, given the row's own severity as the fallback
// signal when the body has nothing more specific to say.
const FALLBACK_BY_SEVERITY: Record<NotificationSeverity, string> = {
  error: 'Failed', attention: 'Needs you', info: 'Update',
}

/**
 * The hero word for one notification. Pure, deterministic, and total: any
 * family (even one this map has never seen) resolves to a safe fallback
 * rather than throwing or printing raw text.
 */
export function stateWord(n: Pick<Notification, 'family' | 'title' | 'body' | 'severity' | 'count'> & { media?: Notification['media'] }): string {
  const body = n.body ?? n.title ?? ''
  const family = n.family as FamilyKey
  let word: string
  switch (family) {
    case 'reply_draft_pending': word = n.severity === 'error' ? n.count > 1 ? `${n.count} failed` : 'Failed'
      : isAutoQueuedDraft(family, n.title) ? 'Queued' : n.count > 1 ? `${n.count} waiting on you` : 'Waiting on you'; break
    case 'system_infra_alarm': word = 'Broke'; break
    case 'outreach_engine_ops': word = extractOutreach(body); break
    case 'post_generation_failed': word = n.count > 1 ? `${n.count} failed` : 'Failed'; break
    case 'content_board_activity': word = extractContentBoard(body); break
    case 'health_reminder': word = 'Reminder'; break
    case 'content_sourcing_pipeline': word = 'New ideas'; break
    case 'system_watchdog_digest': word = extractWatchdog(body); break
    case 'inbound_reply_notice': word = n.count > 1 ? `${n.count} replied` : 'Replied'; break
    case 'reporting_digest': word = 'Ready'; break
    case 'scan_quality_alert': word = extractScan(body); break
    case 'comment_engagement_notice': word = n.count > 1 ? `${n.count} comments` : 'New comment'; break
    case 'booking_notice': word = n.count > 1 ? `${n.count} booked` : 'Booked'; break
    case 'arch_build_progress': word = extractArchBuild(body); break
    case 'seat_health': word = extractSeatHealth(body); break
    case 'draft_generation_error': word = 'Failed'; break
    case 'send_failed_alert': word = 'Send failed'; break
    case 'chat': word = 'Message'; break
    // The hero on a claude_turn card is the ANSWER's own first line, which the
    // card reads off `body` through `answerHeadline` rather than out of this
    // switch. This branch is the fallback for a row whose body never arrived.
    case 'claude_turn': word = n.severity === 'error' ? 'The turn failed' : 'Answered'; break
    // Same treatment as claude_turn: it is the same kind of row (a turn that
    // finished), just on the tick's own push path rather than the "phone was
    // away" one.
    case 'bot': word = n.severity === 'error' ? 'The turn failed' : 'Answered'; break
    case 'brain_drafts_pending': word = n.count > 1 ? `${n.count} to judge` : 'To judge'; break
    case 'lead_request_notice': word = leadRequestWord(n.media); break
    case 'content_card': word = 'Ready to post'; break
    case 'content_result': word = 'Took off'; break
    case 'prospect_engaged': word = n.media?.engagement === 'comment' || / commented on your post$/.test(n.title) ? 'Commented' : 'Reacted'; break
    default: word = FALLBACK_BY_SEVERITY[n.severity] ?? 'Update'
  }
  // The safety net: whatever branch ran, a raw enum token never survives to
  // the screen. This also catches a family this switch does not yet know
  // about falling through to a body that itself contains a raw token.
  if (looksRaw(word)) return FALLBACK_BY_SEVERITY[n.severity] ?? 'Update'
  return word
}

// ---------------------------------------------------------------------------
// 6. THE FOLDED GROUP'S STATE WORD.
//
// ONE number, ONE meaning, everywhere on this surface: the number a card
// carries is always HOW MANY EVENTS IT STANDS FOR. On a single card that is
// `row.count` (inbox-notify increments it when the same dedupe key fires again
// inside 24h) and it reaches the screen through `stateWord`. On a folded group
// it is the sum of its rows' counts, and it reaches the screen here. The
// expand control carries no number of its own, because "how many rows the fold
// holds" is a second meaning for the same glyph and that is exactly the defect
// the seats named.
//
// Each family gets a counted noun rather than its label pasted after a digit:
// the tournament build printed "3 new reply" off `familyLabel().toLowerCase()`.
// ---------------------------------------------------------------------------
// The brand check's verdict, written onto media by swishdm-report-check. Only
// these exact values print; anything else reads as the plain request.
function leadRequestWord(media: Notification['media'] | undefined): string {
  const fit = media?.fit
  if (fit === 'yes') return 'Good fit'
  if (fit === 'maybe') return 'Maybe a fit'
  if (fit === 'no') return 'Not a fit'
  if (media?.check_state === 'unchecked') return 'Unchecked'
  if (media?.check_state === 'pending') return 'Checking'
  return 'New request'
}

const COUNTED_NOUN: Record<FamilyKey, [one: string, many: string]> = {
  reply_draft_pending: ['draft waiting', 'drafts waiting'],
  system_infra_alarm: ['thing broke', 'things broke'],
  outreach_engine_ops: ['engine report', 'engine reports'],
  post_generation_failed: ['post failed', 'posts failed'],
  content_board_activity: ['board change', 'board changes'],
  health_reminder: ['reminder', 'reminders'],
  content_sourcing_pipeline: ['sourcing run', 'sourcing runs'],
  system_watchdog_digest: ['system check', 'system checks'],
  inbound_reply_notice: ['reply', 'replies'],
  reporting_digest: ['report', 'reports'],
  scan_quality_alert: ['scan alert', 'scan alerts'],
  comment_engagement_notice: ['comment', 'comments'],
  booking_notice: ['booking', 'bookings'],
  arch_build_progress: ['build update', 'build updates'],
  seat_health: ['seat change', 'seat changes'],
  draft_generation_error: ['drafter failure', 'drafter failures'],
  send_failed_alert: ['send failed', 'sends failed'],
  chat: ['message', 'messages'],
  claude_turn: ['answer', 'answers'],
  bot: ['answer', 'answers'],
  brain_drafts_pending: ['draft to judge', 'drafts to judge'],
  lead_request_notice: ['report request', 'report requests'],
  content_card: ['post for today', 'posts for today'],
  content_result: ['post took off', 'posts took off'],
  prospect_engaged: ['person engaged', 'people engaged'],
  quiet_fault_alarm: ['quiet fault', 'quiet faults'],
}

/** The hero line for a folded GROUP: the count and the thing it counts. */
export function groupStateWord(count: number, family: string, title = '', severity: NotificationSeverity = 'info'): string {
  if (family === 'reply_draft_pending' && severity === 'error') return `${count} failed`
  if (isAutoQueuedDraft(family, title)) return `${count} queued`
  const noun = COUNTED_NOUN[family as FamilyKey] ?? ['update', 'updates']
  return `${count} ${count === 1 ? noun[0] : noun[1]}`
}

// ---------------------------------------------------------------------------
// 5. THE `claude_turn` CARD.
//
// This family stores its two columns the other way round from every other one:
// `title` carries the PROMPT Ivan typed (inbox-turn-run fills it that way so
// the dedupe key reads well in a log), and `body` carries the ANSWER. A card
// that prints `title` as its headline therefore shows him his own question and
// hides the thing he came back to read. So the headline is the answer's first
// line and the prompt is the line under it.
//
// The answer is markdown. `**bold**`, backticks, `### headings` and list
// bullets are authoring marks, not words: printed raw they read as noise on a
// card (the tournament's candidate A shipped `**File:** \`project/ops-board…\``
// as a headline). Stripped here, in one pure function, rather than in the
// component.
// ---------------------------------------------------------------------------

/** Markdown authoring marks removed, the words kept, in place. */
export function stripMarkdown(line: string): string {
  return line
    // a fenced-code marker or a table rule is a whole line of punctuation
    .replace(/^\s*(?:```+|~~~+|\|?[-:| ]{3,}\|?)\s*$/, '')
    // leading block marks: heading hashes, quote carets, list bullets, numbers
    .replace(/^\s*#{1,6}\s+/, '')
    .replace(/^\s*>+\s*/, '')
    .replace(/^\s*(?:[-*+]|\d{1,3}[.)])\s+/, '')
    // inline marks. Links keep their text and lose their target.
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(?<![\w*])\*(?!\s)([^*]+?)(?<!\s)\*(?![\w*])/g, '$1')
    .replace(/`+([^`]*)`+/g, '$1')
    .replace(/^\s+|\s+$/g, '')
}

// How far into an answer this will look for a headline. Past that, whatever the
// answer opens with is not a summary of it, and the state word is the honest
// thing to print instead.
const HEADLINE_SCAN_LINES = 8

/**
 * The headline for a `claude_turn` card: the answer's first line of real text,
 * markdown stripped. Lines that are only marks (a lone code fence, a table
 * rule) are skipped, and so are lines carrying no letters at all: an answer
 * that opens `1\n2\n3` (the counting turn used in this run's own evidence)
 * would otherwise print a card whose headline is the character "1". A body with
 * nothing quotable in its first few lines returns null, and the card falls back
 * on the state word.
 */
export function answerHeadline(body: string | null): string | null {
  if (!body) return null
  const lines = body.split('\n').slice(0, HEADLINE_SCAN_LINES)
  for (const raw of lines) {
    const line = stripMarkdown(raw)
    if (line.length >= 3 && /[A-Za-z]/.test(line)) return line
  }
  return null
}

// ---------------------------------------------------------------------------
// 7. THE HERO AND THE LINE UNDER IT.
//
// The card leads with the state word and names the family under it. On some
// families those two are the same sentence: `send_failed_alert` computed
// "Send failed" under a family label of "Send failed", and the rubric's own
// known-bad anchor for this surface is a row printing byte-identical
// duplicates. Where one contains the other, the LONGER of the two wins the
// hero slot (it is strictly the more informative of the pair: "Post generation
// failed" beats "Failed") and the second line goes away.
// ---------------------------------------------------------------------------
const norm = (v: string): string => v.toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim()

/**
 * True when the hero line already reports that the thing did not work. The
 * family label under it is then a contradiction, not a caption: a live row
 * reading "The turn failed." was drawn with "Claude answered" under it, which
 * is the card telling him two opposite things in two lines.
 */
const HERO_FAILED_RE = /\b(fail(?:ed|s|ing|ure)?|errored|broke|broken|crashed|timed out|could ?not|couldn['\u2019]?t|cannot|can['\u2019]?t|refused|stopped|no answer)\b/i

export function heroSaysFailed(hero: string): boolean {
  return HERO_FAILED_RE.test(hero)
}

export function cardLines(word: string, label: string): { hero: string; sub: string | null } {
  const w = norm(word)
  const l = norm(label)
  if (!w || !l) return { hero: word || label, sub: null }
  if (l.includes(w)) return { hero: label, sub: null }
  if (w.includes(l)) return { hero: word, sub: null }
  return { hero: word, sub: label }
}
