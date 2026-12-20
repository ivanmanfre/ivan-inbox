// D · Content read model. Pure: rows in, what the page draws out. Every rule
// here is today's (lib/content, calendarItems, moveConfirm); this file only
// arranges them into the wall, the queue and the headline.
//
// COUNTING RULE (ratified 26 Sep): scheduled = on the board and unpublished
// and dated, even while a client row is still in review; Ivan's feed = status
// scheduled, unpublished, dated. Posts, not days. Seats are never summed.
import {
  boardGroupOf, clientScheduleArmed, isStuckGenerating, localDay, stageOfLane,
  type ContentDraft, type ContentLane,
} from '../../lib/content'
import { visibleOnly } from '../../lib/hiddenClients'
import { warsawDay, warsawDayTime, warsawDm, warsawDow, warsawHm } from '../ui/time'
import { dayIn, laneTimeWord, LANE_TZ, zonedToUtc } from './laneTime'

export type Lane = ContentLane
/** The clients the content surfaces draw and the operator picks from: hidden clients (src/lib/hiddenClients.ts) left out. */
export const LANES: readonly Lane[] = visibleOnly<Lane>(['ivan', 'risedtc', 'arch', 'swishdm'])
export const LANE_NAME: Record<Lane, string> = { ivan: 'Ivan', risedtc: 'Rise', arch: 'Arch', swishdm: 'SwishDM' }
export const OWNER: Record<Lane, string> = { ivan: '', risedtc: 'Mattan', arch: 'Davorin', swishdm: 'Jonathan' }
export const POSS: Record<Lane, string> = { ivan: 'Your', risedtc: 'Mattan’s', arch: 'Davorin’s', swishdm: 'Jonathan’s' }
export const FEED: Record<Lane, string> = { ivan: 'your feed', risedtc: 'Mattan’s board', arch: 'Davorin’s board', swishdm: 'Jonathan’s board' }
export const IDEA_OWNER: Record<Lane, string> = { ivan: 'yours', risedtc: 'Mattan’s', arch: 'Davorin’s', swishdm: 'Jonathan’s' }

export const DAY_MS = 86_400_000
export const WAIT_DAYS = 14

export type WallDay = { key: string; dow: string; dm: string; n: number }

/** Is this row on the wall as a scheduled post (the counting rule)? */
export function isScheduled(r: ContentDraft, lane: Lane): boolean {
  if (lane !== 'ivan') return clientScheduleArmed(r)
  return r.status === 'scheduled' && !r.published_at && !!r.scheduled_at
}

// ---------- who may be scheduled (the hazard guard) ----------

/**
 * Today's Schedule toggle opens by default only at review or approved
 * (wb/draft/index.tsx `more`). D goes one step further, as ruled on 27 Sep:
 * Schedule is not offered at all, and the write refuses, on a draft that is
 * published, errored, generating, an idea or skipped. Re-arming a published
 * post or arming a QA-refused one would put it on LinkedIn.
 */
export const SCHEDULABLE = ['review', 'approved', 'scheduled'] as const

export function canSchedule(r: Pick<ContentDraft, 'status' | 'published_at'>): boolean {
  return (SCHEDULABLE as readonly string[]).includes(r.status ?? '') && !r.published_at
}

/** A time that has already gone by publishes on the next publisher tick, so Schedule refuses it (the database's own past_date rule). A few minutes of grace for a clock a little behind. */
export const PAST_GRACE_MS = 5 * 60_000
export function isPastSchedule(iso: string, now: number = Date.now()): boolean {
  return Date.parse(iso) < now - PAST_GRACE_MS
}

/** The receipt after Schedule. The database can snap a weekend or a taken day to another one, so say the day it stored, never the day that was asked for. */
export function armedReceipt(asked: Date, stored?: string | null): { message: string; sub: string } {
  const landed = stored && !Number.isNaN(Date.parse(stored)) ? new Date(stored) : asked
  const moved = warsawDay(landed) !== warsawDay(asked)
  return {
    message: `Armed for ${warsawDayTime(landed)} Warsaw.`,
    sub: moved ? `That day was not free, so it moved from ${warsawDayTime(asked)}. The publisher posts it then.` : 'The publisher posts it then.',
  }
}

/** Today's default: the date row is open at review or approved, folded on an armed row. */
export function scheduleOpenByDefault(r: Pick<ContentDraft, 'status'>): boolean {
  return r.status === 'review' || r.status === 'approved'
}

/** An Ivan row that holds a date but nothing will publish it until it is armed. */
export function isPlanned(r: ContentDraft, lane: Lane): boolean {
  return lane === 'ivan' && !r.published_at && !!r.scheduled_at
    && (r.status === 'review' || r.status === 'approved')
}

/**
 * Ten weekdays, Warsaw days. On a weekday the wall opens on this week's
 * Monday; on a weekend it opens on the coming Monday (the mock's "Week of 28 Sep"
 * read on Sun 27 Sep).
 */
export function wallDays(now: number = Date.now()): WallDay[] {
  const noonUtc = (t: number) => { const x = new Date(t); x.setUTCHours(10, 0, 0, 0); return x.getTime() }
  let t = noonUtc(now)
  const dow = warsawDow(t)
  const back: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: -2, Sun: -1 }
  t -= (back[dow] ?? 0) * DAY_MS
  const out: WallDay[] = []
  for (let i = 0; out.length < 10 && i < 20; i++) {
    const x = t + i * DAY_MS
    const w = warsawDow(x)
    if (w === 'Sat' || w === 'Sun') continue
    out.push({ key: warsawDay(x), dow: w, dm: warsawDm(x), n: Number(warsawDm(x).split(' ')[0]) })
  }
  return out
}

/** "This week" when the wall opens on the current week, else "Next week". */
export function weekWord(now: number = Date.now()): 'This week' | 'Next week' {
  const w = warsawDow(now)
  return w === 'Sat' || w === 'Sun' ? 'Next week' : 'This week'
}

/** The post a seat has on a Warsaw day (scheduled first, then a planned Ivan row). */
export function postOn(rows: ContentDraft[], lane: Lane, key: string): ContentDraft | null {
  const on = rows.filter(r => r.scheduled_at && warsawDay(r.scheduled_at) === key)
  return on.find(r => isScheduled(r, lane)) ?? on.find(r => isPlanned(r, lane)) ?? null
}

export function scheduledIn(rows: ContentDraft[], lane: Lane, days: ReadonlyArray<Pick<WallDay, 'key'>>): number {
  const keys = new Set(days.map(d => d.key))
  return rows.filter(r => isScheduled(r, lane) && keys.has(warsawDay(r.scheduled_at as string))).length
}

/** Next scheduled post from now, for the seat plate. */
export function nextScheduled(rows: ContentDraft[], lane: Lane, now: number = Date.now()): ContentDraft | null {
  return rows.filter(r => isScheduled(r, lane) && Date.parse(r.scheduled_at as string) >= now)
    .sort((a, b) => Date.parse(a.scheduled_at as string) - Date.parse(b.scheduled_at as string))[0] ?? null
}

export function publishedCount(rows: ContentDraft[]): number {
  return rows.filter(r => r.status === 'published').length
}

/** Rise schedules on Pacific time: "07:00 PT" beside the Warsaw time. */
const PT = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit', hourCycle: 'h23' })
export function ptOf(iso: string): string { return `${PT.format(new Date(iso))} PT` }

/** "09:00" (Warsaw) or, on Rise, "16:00 7:00 PT" (Warsaw, then Pacific). */
export function timeLine(iso: string, lane: Lane): string {
  return lane === 'risedtc' ? `${warsawHm(iso)} ${ptOf(iso)}` : warsawHm(iso)
}

// ---------- the review queue ----------

/** Waiting on Ivan: status review, not on a client board (the frame's count). */
export function waitingRows(rows: ContentDraft[], now: number = Date.now()): { fresh: ContentDraft[]; older: ContentDraft[] } {
  const all = rows.filter(r => r.status === 'review' && r.board_visible !== true)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
  const cut = now - WAIT_DAYS * DAY_MS
  return { fresh: all.filter(r => Date.parse(r.created_at) > cut), older: all.filter(r => Date.parse(r.created_at) <= cut) }
}

export function errorRows(rows: ContentDraft[], lane: Lane, now: number = Date.now()): ContentDraft[] {
  return rows.filter(r => { const s = stageOfLane(r, lane, now); return s === 'error' || s === 'stuck' })
}

/**
 * The Errors count and list as today's Errors tab has them: errored and stuck
 * rows, plus (Ivan) every unpublished post the publisher STOPPED, which is
 * written on the queue row only (applyPublishBlocks).
 */
export function errorRowsWithBlocks(rows: ContentDraft[], lane: Lane, now: number = Date.now(), blocks?: Map<string, string> | null): ContentDraft[] {
  const base = errorRows(rows, lane, now)
  if (lane !== 'ivan' || !blocks?.size) return base
  const ids = new Set(base.map(r => r.id))
  return [...rows.filter(r => blocks.has(r.id) && !r.published_at && !ids.has(r.id)), ...base]
}

/** In flight (generating or planned), and how many of those ran past the stall threshold. */
export function generatingOf(rows: ContentDraft[], lane: Lane, now: number = Date.now()): { n: number; stalled: number } {
  const g = rows.filter(r => stageOfLane(r, lane, now) === 'generating')
  return { n: g.length, stalled: g.filter(r => isStuckGenerating(r, now)).length }
}

/**
 * The tab the Errors sub opens on, in today's per-lane vocabulary: Ivan's
 * stage tabs ('error', 'stuck', 'generating'), a client's group_stage tabs
 * ('internal_error', 'board_stuck', ...). The first one that holds rows wins.
 */
export function errorsLanding(rows: ContentDraft[], lane: Lane, now: number = Date.now(), blocks?: Map<string, string> | null, want: 'errors' | 'generating' = 'errors'): string {
  if (lane === 'ivan') {
    if (want === 'generating') return 'generating'
    const errs = errorRowsWithBlocks(rows, lane, now, blocks)
    return errs.some(r => (blocks?.has(r.id) ?? false) || stageOfLane(r, lane, now) === 'error') ? 'error'
      : errs.length ? 'stuck' : 'error'
  }
  const stages = want === 'generating' ? ['generating'] : ['error', 'stuck']
  const order = stages.flatMap(s => [`internal_${s}`, `board_${s}`])
  const held = new Set(rows.map(r => `${boardGroupOf(r)}_${stageOfLane(r, lane, now)}`))
  return order.find(k => held.has(k)) ?? order[0]
}

export function age(iso: string, now: number = Date.now()): string {
  const m = Math.max(0, (now - Date.parse(iso)) / 60_000)
  return m < 60 ? `${Math.round(m)}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`
}

export function titleOf(r: Pick<ContentDraft, 'title' | 'topic' | 'post_body'>): string {
  const t = (r.title || r.topic || '').replace(/^Video: /, '').trim()
  if (t) return t
  const first = (r.post_body ?? '').split('\n').map(s => s.trim()).find(Boolean)
  return first || 'Untitled'
}

// A leading "[tag]" some generators stamp on a title ("[X outlier @thekevinjon] Warsaw…",
// "[new voice test] Why…"). It is provenance, not headline: the queue reads it off the title
// and shows it with the source (Ivan 29 Sep: "no image preview, no source no nothing").
export function splitTitleTag(t: string): { tag: string | null; text: string } {
  const m = t.match(/^\s*\[([^\]]{1,80})\]\s*(.+)$/s)
  return m ? { tag: m[1].trim(), text: m[2].trim() } : { tag: null, text: t }
}

// Where a queue row came from, in one short line, linked when the row carries a real URL.
// X outliers stamp a long source_label ("X outlier by @x (tracked account; 73 likes vs own
// median 22), light adaptation, …"); that becomes "X outlier · @x · 73 likes, 3.3× median".
// Call-sourced editorial drafts carry "Call with …, 18 Sep 2026" (db/220). Anything else
// falls back to the label as written, then to the taxonomy source slug.
export function queueSourceOf(r: Pick<ContentDraft, 'source_label' | 'source_ref' | 'taxonomy'>,
  slugLabel: (s: string) => string = s => s): { text: string; href: string | null } | null {
  const href = typeof r.source_ref === 'string' && /^https?:\/\//i.test(r.source_ref) ? r.source_ref : null
  const sl = (r.source_label ?? '').trim()
  const x = sl.match(/^X outlier by (@[\w.]+)(?:.*?(\d[\d,]*) likes vs own median ([\d.]+))?/i)
  if (x) {
    const likes = x[2] ? Number(x[2].replace(/,/g, '')) : null
    const med = x[3] ? Number(x[3]) : null
    const lift = likes != null && med ? `, ${Math.round((likes / med) * 10) / 10}× median` : ''
    return { text: `X outlier · ${x[1]}${likes != null ? ` · ${likes} likes${lift}` : ''}`, href }
  }
  if (sl) return { text: sl.length > 90 ? `${sl.slice(0, 89).trimEnd()}…` : sl, href }
  const tax = r.taxonomy && typeof r.taxonomy === 'object' ? (r.taxonomy as Record<string, unknown>).source : null
  if (typeof tax === 'string' && tax.trim()) return { text: slugLabel(tax.trim()), href }
  return href ? { text: 'Source', href } : null
}

export function aimOf(r: Pick<ContentDraft, 'funnel_stage'>): string {
  const a = (r.funnel_stage ?? '').trim()
  return a ? a[0].toUpperCase() + a.slice(1) : ''
}

export function kindOf(type: string | null | undefined): string {
  return type === 'carousel' ? 'Carousel' : type === 'video' ? 'Video' : type === 'single_image' ? 'Image' : 'Text'
}

// ---------- the next free slot (Ivan) ----------

export const SLOT_H = 10
export const SLOT_M = 45
export const BUFFER_DAYS = 3

export type Slot = { at: Date; skipped: { day: string; why: 'weekend' | 'has a post' }[] }

/** "10:45": the seat's own posting time. */
export type SlotHm = { h: number; m: number }
export const SLOT_DEFAULT: SlotHm = { h: SLOT_H, m: SLOT_M }

/**
 * THE SEAT'S REAL SLOT (review 2026-11-06 #15): the Warsaw time of day its posts most often went out at, over the
 * last 90 days (published or scheduled), instead of one fixed SLOT_H. Ivan's history: 10:45 on 24 of ~50 posts,
 * then 13:00 (5). Ties go to the earlier time; fewer than 3 dated posts keep the fixed 10:45.
 */
export function seatSlotOf(rows: readonly Pick<ContentDraft, 'scheduled_at' | 'published_at' | 'status'>[], now: number = Date.now()): SlotHm {
  const since = now - 90 * DAY_MS
  const tally = new Map<string, number>()
  for (const r of rows) {
    const at = r.scheduled_at ?? r.published_at
    const t = at ? Date.parse(at) : NaN
    if (!Number.isFinite(t) || t < since) continue
    if (!(r.published_at || r.status === 'published' || r.status === 'scheduled')) continue
    const hm = warsawHm(t)
    tally.set(hm, (tally.get(hm) ?? 0) + 1)
  }
  const total = [...tally.values()].reduce((a, b) => a + b, 0)
  if (total < 3) return SLOT_DEFAULT
  const [best] = [...tally.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  const [h, m] = best[0].split(':').map(Number)
  return Number.isFinite(h) && Number.isFinite(m) ? { h, m } : SLOT_DEFAULT
}

/**
 * Today's nextFreeSlot (wb/draft/actions: 3 days out, at the seat's slot time, first day
 * the queue does not hold) plus the weekday guard operator_set_schedule_date
 * applies (coordinator ruling): Saturday and Sunday are skipped too.
 * `hm` is the seat's real slot (seatSlotOf); the device clock is Ivan's Warsaw clock.
 */
export function nextFreeWeekday(taken: Set<string>, now: number = Date.now(), hm: SlotHm = SLOT_DEFAULT): Slot {
  const t = new Date(now)
  t.setHours(hm.h, hm.m, 0, 0)
  t.setDate(t.getDate() + BUFFER_DAYS)
  const skipped: Slot['skipped'] = []
  for (let i = 0; i < 366; i++) {
    const we = t.getDay() === 0 || t.getDay() === 6
    const has = taken.has(localDay(t))
    if (!we && !has) break
    skipped.push({ day: `${warsawDow(t)} ${warsawDm(t)}`, why: we ? 'weekend' : 'has a post' })
    t.setDate(t.getDate() + 1)
  }
  return { at: t, skipped }
}

/** "10:45" */
export const hmText = (hm: SlotHm) => `${String(hm.h).padStart(2, '0')}:${String(hm.m).padStart(2, '0')}`

/** True when `at` keeps the database's spacing rule against every dated post (zzy_content_plan_ivan_spacing):
 *  24 h or more from each, and never the same Warsaw day. */
export function spacedFrom(busy: readonly string[], at: number): boolean {
  const day = warsawDay(at)
  return busy.every(b => { const t = Date.parse(b); return !Number.isFinite(t) || (Math.abs(t - at) >= DAY_MS && warsawDay(t) !== day) })
}

/**
 * The next free slot in Warsaw time (cross-review 2026-11-06): the first weekday from BUFFER_DAYS out, at the seat's
 * own slot (seatSlotOf), that keeps the spacing rule against every dated post (`busy`, ISO instants). Built on Warsaw
 * days with zonedToUtc, so a browser in another zone gets the same Warsaw time.
 */
export function nextSpacedSlot(busy: readonly string[], now: number = Date.now(), hm: SlotHm = SLOT_DEFAULT): Slot {
  const skipped: Slot['skipped'] = []
  const start = Date.parse(`${warsawDay(now)}T12:00:00Z`) + BUFFER_DAYS * DAY_MS
  for (let i = 0; i < 366; i++) {
    const day = warsawDay(start + i * DAY_MS)
    const noon = Date.parse(`${day}T12:00:00Z`)
    const dow = warsawDow(noon)
    const at = Date.parse(zonedToUtc(day, hmText(hm), 'Europe/Warsaw'))
    const we = dow === 'Sat' || dow === 'Sun'
    if (!we && spacedFrom(busy, at)) return { at: new Date(at), skipped }
    skipped.push({ day: `${dow} ${warsawDm(noon)}`, why: we ? 'weekend' : 'has a post' })
  }
  return { at: new Date(Date.parse(zonedToUtc(warsawDay(start), hmText(hm), 'Europe/Warsaw'))), skipped }
}

// ---------- moving a post ----------

/**
 * Where a move to `key` lands: the day itself, or (the RPC's own bump) the next
 * weekday that holds no other post of this seat. Used for the sentence only;
 * the receipt always names the day the database stored.
 */
export function landingDay(key: string, takenKeys: Set<string>): string {
  let t = Date.parse(`${key}T10:00:00Z`)
  for (let i = 0; i < 60; i++) {
    const w = warsawDow(t)
    const k = warsawDay(t)
    if (w !== 'Sat' && w !== 'Sun' && !takenKeys.has(k)) return k
    t += DAY_MS
  }
  return key
}

/** Fourteen calendar days (weekends included) from the wall's first Monday. */
export function pickDays(first: string): { key: string; dow: string; n: number; weekend: boolean }[] {
  const t0 = Date.parse(`${first}T10:00:00Z`)
  return Array.from({ length: 14 }, (_, i) => {
    const t = t0 + i * DAY_MS
    const dow = warsawDow(t)
    return { key: warsawDay(t), dow, n: Number(warsawDm(t).split(' ')[0]), weekend: dow === 'Sat' || dow === 'Sun' }
  })
}

export function scheduleLabel(iso: string, lane: Lane) {
  const local = dayIn(iso, LANE_TZ[lane])
  const home = dayIn(iso, LANE_TZ.ivan)
  const day = dayLabel(local)
  const clock = laneTimeWord(iso, lane)
  const warsaw = home !== local ? `${dayLabel(home)} · ${laneTimeWord(iso, 'ivan')}` : null
  const time = warsaw ? `${clock} (${warsaw})` : clock
  return { day, time, clock, warsaw, label: `${day} · ${time}` }
}

export function removeDatePrompt(r: ContentDraft, lane: Lane) {
  if (lane !== 'ivan' || r.status !== 'scheduled' || !r.scheduled_at) return null
  return {
    title: 'Take this post off the schedule?',
    message: `“${titleOf(r)}” is scheduled for ${scheduleLabel(r.scheduled_at, lane).label}. Removing the date cancels the queued post and returns it to Review. You’ll have to schedule it again.`,
    confirmText: 'Remove date', danger: true,
  }
}

export function dayLabel(key: string): string {
  const t = Date.parse(`${key}T10:00:00Z`)
  return `${warsawDow(t)} ${warsawDm(t)}`
}

/** First image, Drive /view links turned into a thumbnail (same rule as today's window). */
export function imgOf(urls: unknown, size = 800): string | null {
  const u = Array.isArray(urls) ? urls.find(x => typeof x === 'string' && x) as string | undefined : undefined
  if (!u) return null
  const m = u.match(/drive\.google\.com\/file\/d\/([^/]+)/)
  return m ? `https://drive.google.com/thumbnail?id=${m[1]}&sz=w${size}` : u
}
