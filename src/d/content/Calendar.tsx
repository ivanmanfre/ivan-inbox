import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { LANE_DEFAULT_HM, LANE_TZ, hmIn, dayIn, notPastToday, zonedToUtc } from './laneTime'
import { monthLabel, monthWeeks } from '../../lib/calendarItems'
import { clearScheduleDate, setScheduleDateAt, type DateSnapshot, type ContentDraft } from '../../lib/content'
import { supabase } from '../../lib/supabase'
import { moveConfirmCopy, movePublishesForClient } from '../../wb/content/moveConfirm'
import { WhenPopover } from './WhenEditor'
import { dHash } from '../route'
import { useDConfirm } from '../ui/confirm'
import { useToast } from '../ui/toast'
import { warsawDay, warsawDm, warsawDow } from '../ui/time'
import { useCalGestures } from './calGestures'
import { dateUncertain, MISSED_DROP, plainWhy } from './calWhy'
import { useCalFit } from './useCalFit'
import { useMotionStudio } from '../../ds/motionStudio'
import { useContentRunway } from './useContentRunway'
import { RunwayStrip } from './v2/RunwayStrip'
import {
  DOT_WORD, PICKS, PICK_KEY, calendarDays, coverOf, lanesOf, looseOf, magnetLane, monthOf, openDay,
  type Entry, type Loose, type Magnet, type Pick,
} from './calModel'
import { DAY_MS, LANE_NAME, dayLabel, scheduleLabel, removeDatePrompt, timeLine, wallDays, type Lane, type WallDay } from './model'
import type { PlanItem } from './planModel'
import { PhoneWall } from './PhoneWall'
import { Unpublish } from './Unpublish'
import { Wall } from './Wall'
import { laneOfRow } from './weekModel'
import type { ContentData } from './useContentData'
import { useXDays, XMarks, type XDays } from './xDays'
import './calendar.css'
import './phone-ox-cal.css'
import { coverageOf } from './v2/coverage'
import { otherSeatOf } from './calTags'
import { directionWords, policyOf, useDirection, type DirectionState } from './ContentBrain'
import { BufferDock, CalCard, CoverageBar, DayList, MonthCard, WallV2, type CardActs } from './v2/CalendarV2'
import { SeatAv, Seg } from './v2/ui'
import { usePanelLink } from './panelLink'

// D · CONTENT > CALENDAR. The first tab (Ivan, 30 Sep: "The calendar is the
// calendar... the most important thing"). One client or all of them; this
// month and any month ahead, paged by swipe, arrows, ← → or a trackpad; a
// Month grid with real previews and the two-week Lines wall he liked; the day
// under the grid with every post big; posts without a date and lead magnets
// waiting, in rails you can drag from. Drag (mouse) or hold-and-drag (finger)
// a post onto a day to move it: the same guarded date write as the planner's
// Move, a confirm only when the date makes a client's publisher post it, and
// Undo on every move. A post that must not move says why when lifted.

type View = 'month' | 'week' | 'lines'
/** The wall's weekdays with their weekends: whole Monday-to-Sunday weeks. */
function withWeekends(ws: WallDay[]): WallDay[] {
  if (!ws.length) return ws
  const t0 = Date.parse(`${ws[0].key}T10:00:00Z`)
  return Array.from({ length: Math.ceil(ws.length / 5) * 7 }, (_, i) => {
    const t = t0 + i * DAY_MS
    return { key: warsawDay(t), dow: warsawDow(t), dm: warsawDm(t), n: Number(warsawDm(t).split(' ')[0]) }
  })
}
const viewKey = (p: Pick) => `d-cal-view-${p}`
const store = { get: (k: string) => { try { return localStorage.getItem(k) } catch { return null } }, set: (k: string, v: string) => { try { localStorage.setItem(k, v) } catch { /* private mode */ } } }
const PICK_NAME: Record<Pick, string> = { all: 'All', ivan: 'Ivan', risedtc: 'Rise', arch: 'Arch', swishdm: 'SwishDM' }
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const NO_X: XDays = new Map()
/** The client panel opened on its calendar section (the panel reads #calendar), Ivan 2026-10-15. */
const panelCal = (u: string) => (u.includes('#') ? u : `${u}#calendar`)
/** A short window (1024 x 768): the docked No date yet strip starts folded so the month's last week shows (audit 2026-10-15). */
const shortWindow = () => typeof matchMedia === 'function' && matchMedia('(max-height: 859px)').matches

export type CalendarProps = {
  data: ContentData
  items: Record<Lane, Map<string, PlanItem[]>>
  now: number
  phone: boolean
  pick: Pick
  linkedDay?: string | null
  setPick: (p: Pick) => void
  onSelectedDay?: (pick: Pick, day: string | null) => void
  onOpen: (id: string, lane: Lane, day?: string) => void
  onMove: (id: string, lane: Lane) => void
  onArm: (id: string) => void
  onDay: (lane: Lane, keys: string[]) => void
  onChanged: () => void
  /** Brief 4 (`content.calendar`): coverage, clean cards, the buffer dock. Every hook and write below is the same either way. */
  v2?: boolean
  magnetCount?: number
}

/** A tiny spring on one number, no library: x'' = -k(x - to) - c x'. */
function spring(from: number, to: number, set: (v: number) => void, done: () => void, v0 = 0): () => void {
  let x = from, v = v0, last = performance.now(), raf = 0
  const k = 520, c = 42
  const step = (t: number) => {
    const dt = Math.min(0.032, (t - last) / 1000); last = t
    v += (-k * (x - to) - c * v) * dt
    x += v * dt
    if (Math.abs(x - to) < 0.5 && Math.abs(v) < 20) { set(to); done(); return }
    set(x); raf = requestAnimationFrame(step)
  }
  raf = requestAnimationFrame(step)
  return () => cancelAnimationFrame(raf)
}

/** The seat's posts a week from its adopted direction; null while it reads or has none (SwishDM's cadence counts only once adopted, as on the Brain). */
function weeklyOf(lane: Lane, dir: DirectionState): number | null {
  const policy = policyOf(dir)
  if (lane === 'swishdm' && policy?.status !== 'adopted') return null
  return directionWords(policy).weekly
}

export function Calendar({ data, items, now, phone, pick, linkedDay, setPick, onSelectedDay, onOpen, onMove, onArm, onDay, onChanged, v2 = false }: CalendarProps) {
  const allX = useXDays()
  // Ivan's X articles (x_calendar reads only his) mark only a calendar that shows his seat: never Rise's or Arch's (audit 2026-10-15).
  const xDays = lanesOf(pick).includes('ivan') ? allX : NO_X
  const confirm = useDConfirm()
  const toast = useToast()
  // Desktop "All" opens on the lines wall; a single client, and every phone, opens on the month.
  const firstView = (p: Pick): View => {
    const saved = store.get(viewKey(p)) as View | null
    const valid = saved && (saved !== 'week' || (v2 && !phone)) ? saved : null
    return valid ?? (p === 'all' && !phone ? 'lines' : 'month')
  }
  const panel = usePanelLink()
  const [view, setViewState] = useState<View>(() => firstView(pick))
  const jumpRequested = useRef(false)
  useEffect(() => {
    if (!jumpRequested.current) setViewState(firstView(pick))
    jumpRequested.current = false
  }, [pick]) // eslint-disable-line react-hooks/exhaustive-deps
  const setView = (v: View) => { store.set(viewKey(pick), v); setViewState(v); setOff(0); setSel(null) }
  const choose = (p: Pick) => { store.set(PICK_KEY, p); if (p !== pick) setSel(null); setPick(p) }
  const [off, setOff] = useState(0)
  const [sel, setSel] = useState<string | null>(null)
  useEffect(() => { onSelectedDay?.(pick, sel) }, [onSelectedDay, pick, sel])
  const [moved, setMoved] = useState<Map<string, string>>(() => new Map())
  const [magnets, setMagnets] = useState<Magnet[] | null>(null)
  const movedRef = useRef(moved)
  movedRef.current = moved
  // Brief 4 desktop: date and time edited beside the card (WhenPopover), never off-screen.
  const [when, setWhen] = useState<{ id: string; lane: Lane; anchor: DOMRect; day?: string; focus: 'time' | 'day' } | null>(null)
  const motionEngine = useMotionStudio()
  const motion = motionEngine.dsLevel
  const reduced = motion === 'off'
  const runway = useContentRunway()
  const [showWeekends, setShowWeekends] = useState(false)
  const [sideTab, setSideTab] = useState<'queue' | 'day'>('queue')
  const rows = useMemo(() => ({ ivan: data.seats.ivan.rows, risedtc: data.seats.risedtc.rows, arch: data.seats.arch.rows , swishdm: data.seats.swishdm.rows}), [data.seats])

  // An optimistic day holds only until the re-read agrees (or the row is gone).
  useEffect(() => {
    if (!moved.size) return
    const next = new Map(moved)
    for (const [id, day] of moved) {
      const r = rows.ivan.find(x => x.id === id) ?? rows.risedtc.find(x => x.id === id) ?? rows.arch.find(x => x.id === id) ?? rows.swishdm.find(x => x.id === id)
      const has = r?.scheduled_at ? warsawDay(r.scheduled_at) : ''
      if (!r || has === day) next.delete(id)
    }
    if (next.size !== moved.size) setMoved(next)
  }, [rows, moved])

  useEffect(() => {
    let live = true
    void supabase.from('lm_drafts_v2').select('id, client_id, status, topic, slug, cover_url, covers')
      .in('status', ['review', 'lm_review', 'approved']).order('updated_at', { ascending: false }).limit(60)
      .then(({ data: d, error }) => {
        if (!live) return
        if (error) { setMagnets([]); return }
        setMagnets(((d ?? []) as { id: string; client_id: string | null; status: string; topic: string | null; slug: string | null; cover_url: string | null; covers: unknown }[])
          .flatMap(m => { const lane = magnetLane(m.client_id); const cover = coverOf(m.cover_url, m.covers); return lane && (m.topic || m.slug || cover) ? [{ id: m.id, lane, status: m.status, title: (m.topic || m.slug || 'Lead magnet').slice(0, 90), cover }] : [] }))
      })
    return () => { live = false }
  }, [])

  const days = useMemo(() => calendarDays(items, rows, pick, moved), [items, rows, pick, moved])
  // Queue cards name their underlying draft. Undated tiles have no calendar entry.
  const openPost = (id: string, lane: Lane) => {
    const entry = [...days.values()].flat().find(e => e.lane === lane && e.it.id === id)
    const row = entry ? entry.r : rows[lane].find(r => r.id === id)
    if (!row || row.client_id === undefined || laneOfRow(row) !== lane) return
    if (entry) onOpen(row.id, lane, entry.it.day)
    else onOpen(row.id, lane)
  }
  const loose = useMemo(() => looseOf(rows, pick, moved), [rows, pick, moved])
  const lms = useMemo(() => (magnets ?? []).filter(m => lanesOf(pick).includes(m.lane)), [magnets, pick])
  const todayKey = warsawDay(now)

  // ---- the page: a month, or two weeks of lines ---------------------------
  const ym = monthOf(now, off)
  const weeks = useMemo(() => monthWeeks(ym.year, ym.month), [ym.year, ym.month])
  const keys = useMemo(() => weeks.flat(), [weeks])
  const inMonth = useMemo(() => new Set(keys.filter(k => Number(k.slice(5, 7)) - 1 === ym.month)), [keys, ym.month])
  const lineDays = useMemo(() => {
    const ws = wallDays(now + off * 14 * DAY_MS)
    // Brief 4 desktop wall: Saturday and Sunday are columns too, so a post can be dragged onto a weekend (2026-10-09).
    return v2 && !phone ? withWeekends(ws) : ws
  }, [now, off, v2, phone])
  // Desktop 2 weeks (Ivan 2026-10-15: one client at a time, cards big enough to read): the same
  // grid as the month, two Sunday-first week rows, filling the window. At every desktop width: a
  // small window used to get one Monday-first week under a "2 weeks" button (audit 2026-10-15).
  const grid2 = v2 && !phone && view === 'lines'
  const grid2Keys = useMemo(() => {
    if (!grid2) return [] as string[]
    const first = new Date(`${lineDays[0].key}T12:00:00Z`)
    const start = first.getTime() - first.getUTCDay() * DAY_MS
    return Array.from({ length: 14 }, (_, i) => new Date(start + i * DAY_MS).toISOString().slice(0, 10))
  }, [grid2, lineDays])
  // Focused 7-day Week column board (uistacks #2): Monday-first week with full vertical cards & drag-to-reschedule.
  const isWeek = v2 && !phone && view === 'week'
  const weekKeys = useMemo(() => {
    if (!isWeek) return [] as string[]
    const anchor = new Date(`${warsawDay(now + off * 7 * DAY_MS)}T12:00:00Z`)
    const dowMon = (anchor.getUTCDay() + 6) % 7
    const start = anchor.getTime() - dowMon * DAY_MS
    return Array.from({ length: 7 }, (_, i) => new Date(start + i * DAY_MS).toISOString().slice(0, 10))
  }, [isWeek, now, off])
  // Each seat's own weekly target, from its direction (the Content Brain reads the same): never a made-up 3.
  // Skip churned arch from live direction reads.
  const ivanDir = useDirection('ivan')
  const riseDir = useDirection('risedtc')
  const swishDir = useDirection('swishdm')
  // The live runway's target wins when it is in (db/20261212c: the plan's own posts a week, SwishDM 3):
  // the direction still said 5 for Rise after Ivan set 4, and has no adopted count for SwishDM.
  const liveTarget = (l: Lane) => { const t = runway.snap?.lanes?.find(x => x.lane === l)?.target_week; return typeof t === 'number' && t > 0 ? t : null }
  const targets = {
    ivan: liveTarget('ivan') ?? weeklyOf('ivan', ivanDir), risedtc: liveTarget('risedtc') ?? weeklyOf('risedtc', riseDir),
    arch: null, swishdm: liveTarget('swishdm') ?? weeklyOf('swishdm', swishDir),
  }
  // Another seat's posts (Zeke's under SwishDM) stay on the wall with their tag, out of the lane's count.
  const otherSeatIds = useMemo(() => {
    const out = new Set<string>()
    for (const l of ['risedtc', 'swishdm'] as Lane[]) for (const r of rows[l]) if (otherSeatOf(r, l)) out.add(r.id)
    return out
  }, [rows])
  const cov = useMemo(() => coverageOf(items, now, targets, it => otherSeatIds.has(it.source === 'draft' ? it.id : it.draftId ?? '')), [items, now, targets.ivan, targets.risedtc, targets.arch, targets.swishdm, otherSeatIds]) // eslint-disable-line react-hooks/exhaustive-deps
  const firstGap = (lane: Lane) => {
    const seat = data.seats[lane]
    if (!seat.loadedAt || seat.error) return null
    const rw = runway.snap?.lanes.find(x => x.lane === lane)
    if (!rw) return cov.seats[lane].known ? cov.seats[lane].gaps[0] ?? null : null
    if (rw.next_week_gap <= 0) return null
    // A calendar gap must be a day without a qualifying date, including board reviews.
    const dated = new Set(seat.rows.filter(r => !otherSeatIds.has(r.id) && r.scheduled_at && !r.published_at
      && ['scheduled', 'approved', 'review'].includes(r.status) && (lane === 'ivan' || r.board_visible))
      .map(r => warsawDay(r.scheduled_at!)))
    return cov.days.find(k => !dated.has(k)) ?? null
  }
  const label = view === 'month' ? monthLabel(ym.year, ym.month)
    : isWeek ? `${dayLabel(weekKeys[0])} – ${dayLabel(weekKeys[6])}`
    : grid2 ? `${dayLabel(grid2Keys[0])} – ${dayLabel(grid2Keys[13])}`
    : `${dayLabel(lineDays[0].key)} – ${dayLabel(lineDays[lineDays.length - 1].key)}`
  const day = sel ?? (view === 'month' ? openDay(keys, inMonth, days, todayKey)
    : isWeek ? (weekKeys.includes(todayKey) ? todayKey : weekKeys[0])
    : (lineDays.some(d => d.key === todayKey) ? todayKey : lineDays[0].key))

  // ---- motion: the track follows the finger, then springs ------------------
  const track = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const root = useRef<HTMLElement>(null)
  const bodyEl = useRef<HTMLDivElement>(null)
  const anim = useRef<() => void>(() => {})
  const enter = useRef<number | null>(null)
  const setX = (x: number) => { if (track.current) track.current.style.transform = x ? `translate3d(${x}px,0,0)` : '' }
  const page = useCallback((dir: -1 | 1, fromX = 0) => {
    anim.current()
    const w = stage.current?.clientWidth ?? 600
    if (reduced) { setX(0); setOff(o => o + dir); setSel(null); return }
    anim.current = spring(fromX, -dir * w * 0.6, setX, () => { enter.current = dir * w * 0.6; setOff(o => o + dir); setSel(null) })
  }, [reduced])
  useLayoutEffect(() => {
    if (enter.current == null) return
    const from = enter.current
    enter.current = null
    setX(from)
    anim.current = spring(from, 0, setX, () => {})
  }, [off])
  const today = () => { anim.current(); setX(0); setOff(0); setSel(null) }

  const drop = useCallback(async (id: string, laneS: string, to: string) => {
    const lane = laneS as Lane
    const r = rows[lane].find(x => x.id === id)
    if (!r) { toast.show({ id: 'cal-drop', message: 'Not moved: this post is no longer in the list (it changed meanwhile). Refresh and try again.', tone: 'failed' }); return }
    const prev = r.scheduled_at
    if ((prev ? dayIn(prev, LANE_TZ[lane]) : null) === to) return
    // The time of day is kept in the lane's own clock (RISE in PT), so a clock change never shifts it.
    const tz = LANE_TZ[lane]
    const kept = zonedToUtc(to, prev ? hmIn(prev, tz) : LANE_DEFAULT_HM[lane], tz)
    const when = notPastToday(kept, tz)
    if (movePublishesForClient(r)) {
      // Desktop opens the date and time card. Only the explicit schedule button can confirm publishing.
      const cell = v2 && !phone ? root.current?.querySelector<HTMLElement>(`[data-cal-day="${to}"][data-cal-lane="${lane}"], .cal-day[data-cal-day="${to}"]`) : null
      if (cell) { setWhen({ id, lane, anchor: cell.getBoundingClientRect(), day: to, focus: 'time' }); return }
      const label = scheduleLabel(when, lane)
      const copy = moveConfirmCopy(r, label.day, label.time)
      if (!await confirm({ title: copy.title, message: copy.message, confirmText: copy.confirmText, verb: 'confirm' })) return
    }
    setMoved(m => new Map(m).set(id, to))
    setSel(to)
    try {
      let receipt: DateSnapshot | undefined
      const stored = await setScheduleDateAt(id, when, { draft: r, lane, onReceipt: row => { receipt = row } })
      const landed = warsawDay(stored)
      if (landed !== to) setMoved(m => new Map(m).set(id, landed))
      toast.show({
        message: `Moved to ${scheduleLabel(stored, lane).label}.`,
        sub: Date.parse(stored) !== Date.parse(when) ? 'Showing the saved date and time.'
          : when !== kept ? `${hmIn(kept, tz)} already went by today, so it posts in an hour.` : LANE_NAME[lane],
        action: !receipt ? undefined : { label: 'Undo', verb: 'undo', run: () => { void undo(r, lane, receipt!) } },
        ...(v2 && !phone ? { also: { label: 'Change time', verb: 'change-time', run: () => openWhen(id, lane, 'time', dayIn(stored, tz)) } } : {}),
      })
      onChanged()
    } catch (e) {
      setMoved(m => { const n = new Map(m); n.delete(id); return n })
      if (dateUncertain(e)) onChanged()
      toast.show({ id: 'cal-drop', message: dateUncertain(e) ? 'Couldn’t confirm the date.' : `Not moved to ${dayLabel(to)}.`, sub: plainWhy(e), tone: 'failed' })
    }
  }, [rows, confirm, toast, onChanged, v2, phone]) // eslint-disable-line react-hooks/exhaustive-deps

  const undo = async (draft: ContentDraft, lane: Lane, after: DateSnapshot) => {
    const { id, scheduled_at: prev } = draft
    const guard = { draft: after, lane }
    setMoved(m => new Map(m).set(id, prev ? warsawDay(prev) : ''))
    try {
      if (prev) await setScheduleDateAt(id, prev, guard)
      else await clearScheduleDate(id, guard)
      toast.show({ message: prev ? `Put back on ${scheduleLabel(prev, lane).label}.` : 'Put back with no date.', sub: LANE_NAME[lane] })
    } catch (e) {
      // The put-back was refused: the post is still on the day it was moved to, so let go of the held day.
      setMoved(m => { const n = new Map(m); n.delete(id); return n })
      toast.show({ message: dateUncertain(e) ? 'Couldn’t confirm Undo.' : 'Could not put it back.', sub: plainWhy(e), tone: 'failed' })
    }
    onChanged()
  }

  /** Remove date (a card's quick act): back to No date yet, Undo on the receipt. Same write as the editor's. */
  const removeDate = async (id: string, lane: Lane) => {
    const r = rows[lane].find(x => x.id === id)
    if (!r?.scheduled_at || r.published_at) return
    const prompt = removeDatePrompt(r, lane)
    if (prompt && !await confirm(prompt)) return
    setMoved(m => new Map(m).set(id, ''))
    try {
      let receipt: DateSnapshot | undefined
      const out = await clearScheduleDate(id, { draft: r, lane, onReceipt: row => { receipt = row } })
      // One of his own scheduled posts is pulled: back in Review, so a put-back date would not queue it again (no Undo).
      if (out?.pulled) toast.show({ id: `when-${id}`, message: 'Taken off the schedule.', sub: 'Nothing of it is queued now. It is back in Review with no date.' })
      else toast.show({ id: `when-${id}`, message: 'Date removed.', sub: `${LANE_NAME[lane]} · it waits under No date yet`, action: !receipt ? undefined : { label: 'Undo', verb: 'undo', run: () => { void undo(r, lane, receipt!) } } })
      onChanged()
    } catch (e) {
      setMoved(m => { const n = new Map(m); n.delete(id); return n })
      if (dateUncertain(e)) onChanged()
      toast.show({ id: `when-${id}`, message: dateUncertain(e) ? 'Couldn’t confirm removal.' : 'The date was not removed.', sub: plainWhy(e), tone: 'failed' })
    }
  }

  /** Open the date-and-time card beside a post on screen (or the sheet on a phone / when it is not on screen). */
  const openWhen = (id: string, lane: Lane, focus: 'time' | 'day' = 'day', day?: string) => {
    const el = root.current?.querySelector<HTMLElement>(`[data-cal-id="${id}"]:not(.cal-lifted)`) ?? document.querySelector<HTMLElement>(`[data-cal-id="${id}"]`)
    if (phone || !v2 || !el) { onMove(id, lane); return }
    // A post just moved keeps its new day until the re-read lands (the row still says the old one).
    const held = day ?? movedRef.current.get(id)
    setWhen({ id, lane, anchor: el.getBoundingClientRect(), focus, ...(held ? { day: held } : {}) })
  }
  /** Light the cell the editor points at, with the day and time it will land on. */
  const preview = useCallback((lane: Lane, day: string | null, label: string | null) => {
    root.current?.querySelectorAll('.cal-preview').forEach(n => { n.classList.remove('cal-preview'); n.removeAttribute('data-cal-drop') })
    if (!day) return
    root.current?.querySelectorAll<HTMLElement>(`[data-cal-day="${day}"]`).forEach(n => {
      if (n.classList.contains('cv2-wh') || (n.dataset.calLane && n.dataset.calLane !== lane)) return
      n.classList.add('cal-preview'); if (label) n.setAttribute('data-cal-drop', label)
    })
  }, [])
  /** While dragging: the day and time it lands on (its own time kept; a time gone by today = in an hour). */
  const labelFor = (id: string, laneS: string, day: string): string | null => {
    const lane = laneS as Lane
    const r = rows[lane]?.find(x => x.id === id)
    if (!r) return null
    const tz = LANE_TZ[lane]
    // A day picked by hand holds two posts if Ivan wants (db/20261022_hand_dated_same_day.sql).
    const at = notPastToday(zonedToUtc(day, r.scheduled_at ? hmIn(r.scheduled_at, tz) : LANE_DEFAULT_HM[lane], tz), tz)
    return scheduleLabel(at, lane).label
  }

  useCalGestures(root, {
    labelFor,
    reducedMotion: reduced,
    onDrop: (id, lane, to) => { void drop(id, lane, to) },
    onRefuse: why => toast.show({ id: 'cal-refuse', message: why }),
    onMiss: () => toast.show({ id: 'cal-refuse', message: MISSED_DROP }),
    onSwipeMove: dx => { anim.current(); setX(dx) },
    onSwipeEnd: (dir, dx) => { if (dir) page(dir, dx); else { anim.current(); anim.current = spring(dx, 0, setX, () => {}) } },
    onEdgePage: dir => page(dir),
  })

  // Keys and a sideways trackpad page too.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const t = e.target instanceof Element ? e.target : null
      if (e.metaKey || e.ctrlKey || e.altKey || t?.closest('input,textarea,select,[contenteditable="true"],[role="dialog"]')) return
      if (e.key === 'ArrowLeft') { e.preventDefault(); page(-1) }
      else if (e.key === 'ArrowRight') { e.preventDefault(); page(1) }
      else if (e.key === 't' || e.key === 'T') today()
    }
    window.addEventListener('keydown', key)
    const el = stage.current
    let acc = 0, quiet = 0, lock = false
    const wheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaX) <= Math.abs(e.deltaY) || lock) return
      acc += e.deltaX
      window.clearTimeout(quiet); quiet = window.setTimeout(() => { acc = 0 }, 220)
      if (Math.abs(acc) > 90) { page(acc > 0 ? 1 : -1); acc = 0; lock = true; window.setTimeout(() => { lock = false }, 650) }
    }
    el?.addEventListener('wheel', wheel, { passive: true })
    return () => { window.removeEventListener('keydown', key); el?.removeEventListener('wheel', wheel) }
  }, [page]) // eslint-disable-line react-hooks/exhaustive-deps

  // Brief 4 keys: M / L switch the view, 1-4 pick the seat (B folds the buffer, in BufferDock). None of them write.
  useEffect(() => {
    if (!v2) return
    const key = (e: KeyboardEvent) => {
      const t = e.target instanceof Element ? e.target : null
      if (e.metaKey || e.ctrlKey || e.altKey || t?.closest('input,textarea,select,[contenteditable="true"],[role="dialog"]') || document.querySelector('.d-confirm, .d-sheet, .cv2-menu:not([hidden])')) return
      if (e.key === 'm' || e.key === 'M') setView('month')
      else if ((e.key === 'w' || e.key === 'W') && !phone) setView('week')
      else if (e.key === 'l' || e.key === 'L') setView('lines')
      else if (/^[1-4]$/.test(e.key)) choose(PICKS[Number(e.key) - 1])
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })

  // Desktop month: the grid and the side rail fill the window; the rail scrolls inside itself (useCalFit).
  // Above every return (a hook after an early return blanked a whole screen once).
  const size = useCalFit(root, bodyEl, v2 && !phone && (view === 'month' || isWeek || grid2), [view, pick, phone, isWeek, grid2])
  // A narrow calendar docks No date yet to the bottom of the window. The grid stops above the dock
  // (audit 2026-10-15, 1024 x 768: the dock covered the whole last week, a Fri 30 post with it): the
  // stage gets the room from its top to the dock's pinned top, written as --cal-stage.
  const docked = v2 && !phone && (view === 'month' || isWeek || grid2) && size === 'narrow'
  useLayoutEffect(() => {
    const el = root.current
    if (!el || !docked) { el?.style.removeProperty('--cal-stage'); return }
    let sc: HTMLElement | null = el.parentElement
    while (sc && !/auto|scroll|overlay/.test(getComputedStyle(sc).overflowY)) sc = sc.parentElement
    let raf = 0
    const measure = () => {
      raf = 0
      const st = stage.current
      if (!st) return
      const dock = el.querySelector<HTMLElement>(':scope > .cv2-buf')
      // Where the sticky dock's bottom pins: the scroller's bottom inside its padding.
      const pin = sc ? sc.getBoundingClientRect().bottom - parseFloat(getComputedStyle(sc).paddingBottom || '0') : window.innerHeight
      const top = st.getBoundingClientRect().top + (sc ? sc.scrollTop : window.scrollY)
      const h = Math.max(260, Math.round(pin - (dock ? dock.offsetHeight + 10 : 0) - top))
      if (el.style.getPropertyValue('--cal-stage') !== `${h}px`) el.style.setProperty('--cal-stage', `${h}px`)
    }
    const later = () => { if (!raf) raf = requestAnimationFrame(measure) }
    measure()
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(later)
    ro?.observe(el)
    if (sc) ro?.observe(sc)
    window.addEventListener('resize', later)
    return () => { ro?.disconnect(); window.removeEventListener('resize', later); if (raf) cancelAnimationFrame(raf) }
  }, [docked, view, pick])

  // Phone: a tapped day's posts sit under the grid, below the fold behind the bottom nav (audit
  // 2026-10-15, tapping 19 Oct showed only the heading). After a tap, the day list scrolls up into view.
  const dayTapped = useRef(false)
  const tapDay = (k: string) => { setSel(k); setSideTab('day'); if (phone) dayTapped.current = true }
  const jumpDay = (key: string) => {
    const date = new Date(`${key}T12:00:00Z`)
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== key) return
    const start = monthOf(now, 0)
    setOff((date.getUTCFullYear() - start.year) * 12 + date.getUTCMonth() - start.month)
    setViewState('month')
    tapDay(key)
  }
  useEffect(() => {
    if (linkedDay) jumpDay(linkedDay)
  }, [linkedDay]) // eslint-disable-line react-hooks/exhaustive-deps
  const pickRunway = (lane: Lane) => {
    const gap = firstGap(lane)
    choose(lane)
    if (gap) {
      jumpRequested.current = pick !== lane
      jumpDay(gap)
    }
  }
  useEffect(() => {
    if (!dayTapped.current) return
    dayTapped.current = false
    root.current?.querySelector<HTMLElement>('.cv2-day, .cal-agenda')?.scrollIntoView?.({ block: 'start', behavior: reduced ? 'auto' : 'smooth' })
  }) // every render: a tap on the day already picked scrolls too

  const agenda = days.get(day) ?? []
  const laneBound = pick === 'all' ? undefined : pick

  if (v2) {
    const acts: CardActs = { onOpen: openPost, onMove: (id, lane) => openWhen(id, lane), onTime: (id, lane) => openWhen(id, lane, 'time'), onClear: (id, lane) => { void removeDate(id, lane) }, onArm, onChanged }
    const fit = !phone && (view === 'month' || isWeek || grid2)
    const asGrid = view === 'month' || grid2
    const gridKeys = view === 'month' ? keys : grid2Keys
    const gridIn = view === 'month' ? inMonth : new Set(grid2Keys)
    // A narrow calendar (a small window, or the draft window open beside it): the buffer docks to the bottom, always on screen.
    const dockBottom = (view === 'lines' && !grid2) || phone || size === 'narrow'
    const weBusy = asGrid
      ? gridKeys.some((k, i) => (i % 7 === 0 || i % 7 === 6) && !!days.get(k)?.length)
      : isWeek
        ? weekKeys.some((k, i) => (i === 5 || i === 6) && !!days.get(k)?.length)
        : false
    const weSlim = (asGrid || isWeek) && !phone && !weBusy && !showWeekends
    const lanes = lanesOf(pick)
    const nextWeek = new Set(lanes.flatMap(l => (data.seats[l].loadedAt ? cov.seats[l].gaps : [])))
    const riseLine = (pick === 'all' || pick === 'risedtc') ? warsawDay(now + 14 * DAY_MS) : null
    const queueCount = loose.length + lms.length
    const prevLabel = view === 'month' ? 'Previous month' : isWeek ? 'Previous week' : 'Previous two weeks'
    const nextLabel = view === 'month' ? 'Next month' : isWeek ? 'Next week' : 'Next two weeks'
    return (
      <section ref={root} className={`cal cv2 cv2-cal${phone ? ' cal-phone' : ''} cal-${view}${fit ? ' cv2-fit' : ''}`} data-cal-size={phone ? undefined : size} data-motion={motion} aria-label="Content calendar" data-cv2="calendar">
        <header className="cv2-bar cv2-cal-bar">
          <Seg label="Client" verb="cal-pick" value={pick} onChange={id => choose(id as Pick)} options={PICKS.map(p => ({ id: p, label: p === 'all' ? 'All' : <><SeatAv lane={p} />{PICK_NAME[p]}</> }))} />
          <Seg label="View" verb="cal-view" size="sm" value={view} onChange={id => setView(id as View)} options={phone ? [{ id: 'month', label: 'Month', title: 'M' }, { id: 'lines', label: '2 weeks', title: 'L' }] : [{ id: 'week', label: 'Week', title: 'W' }, { id: 'lines', label: '2 weeks', title: 'L' }, { id: 'month', label: 'Month', title: 'M' }]} />
          {!phone && (asGrid || isWeek) && !weBusy && (
            <button
              type="button"
              className={`cv5-wknd-btn${showWeekends ? ' cv5-wknd-on' : ''}`}
              onClick={() => setShowWeekends(v => !v)}
              title={showWeekends ? 'Collapse empty weekend columns' : 'Expand weekend columns'}
              aria-pressed={showWeekends}
            >
              {showWeekends ? '7d' : '5d · Mon–Fri'}
            </button>
          )}
          <span className="cv2-grow" />
          {pick !== 'all' && panel(pick) && <a className="cv2-k cv2-panel" href={panelCal(panel(pick)!)} target="_blank" rel="noreferrer" data-verb="open-panel" title={`Open ${PICK_NAME[pick]}'s panel`}>{PICK_NAME[pick]} panel ↗</a>}
          <div className="cv2-calnav">
            <button type="button" data-cal-page="-1" data-verb="cal-prev" aria-label={prevLabel} onClick={() => page(-1)}>‹</button>
            <b aria-live="polite">{label}</b>
            <button type="button" data-cal-page="1" data-verb="cal-next" aria-label={nextLabel} onClick={() => page(1)}>›</button>
            <button type="button" className="cv2-today" data-verb="cal-today" disabled={off === 0} onClick={today}>Today</button>
          </div>
        </header>
        {!phone && <RunwayStrip snap={runway.snap} cov={cov} activePick={pick} onPick={pickRunway} firstGap={firstGap} loaded={l => !!data.seats[l].loadedAt && !data.seats[l].error} motionEngine={motionEngine} replayKey={0} />}
        {phone && <CoverageBar cov={cov} lanes={lanes} phone={phone} loaded={l => !!data.seats[l].loadedAt && !data.seats[l].error} runwaySnap={runway.snap} firstGap={firstGap} onGap={jumpDay} />}
        <div ref={bodyEl} className={`cv2-cal-body cv2-cal-${asGrid || isWeek ? 'month' : view}`}>
          <div ref={stage} className="cal-stage cv2-stage">
            <div ref={track} className="cal-track">
              {asGrid ? (
                <div className={`cal-grid cv2-month${grid2 ? ' cv2-two' : ''}${weBusy ? ' cv2-we-busy' : ''}${weSlim ? ' cv5-we-slim' : ''}`} role="group" aria-label={`${PICK_NAME[pick]}, ${label}`} style={{ '--cal-weeks': grid2 ? 2 : weeks.length } as CSSProperties}>
                  {DOW.map((d, i) => <div key={d} className={`cal-wh${i === 0 || i === 6 ? ' cv2-we' : ''}`}>{phone || (weSlim && (i === 0 || i === 6)) ? d[0] : d}</div>)}
                  {gridKeys.map((k, i) => {
                    const on = days.get(k) ?? []
                    const shown = Math.min(on.length, 3)
                    const cls = ['cal-day', gridIn.has(k) ? '' : 'out', k === todayKey ? 'today' : '', k === day ? 'sel' : '', k < todayKey ? 'past' : '', !on.length && nextWeek.has(k) ? 'cv2-gapday' : '', k === riseLine ? 'cv2-riseline' : '', i % 7 === 0 || i % 7 === 6 ? 'cv2-we' : '', `cv2-n${shown}`].filter(Boolean).join(' ')
                    return (
                      <div key={k} className={cls} data-cal-day={k} data-cal-lane={laneBound} onClick={() => tapDay(k)} title={k === riseLine ? `${dayLabel(k)} · Mattan’s two-week line` : dayLabel(k)}>
                        <span className="cal-dn">{Number(k.slice(8))}<XMarks items={xDays.get(k)} time={!phone} /></span>
                        {on.slice(0, 3).map(e => (phone ? <Chip key={e.it.id} e={e} phone={phone} onOpen={openPost} /> : <MonthCard key={e.it.id} e={e} a={acts} />))}
                        {on.length > 3 && (phone ? <span className="cal-more">+{on.length - 3}</span>
                          : <button type="button" className="cal-more cv2-more-day" data-verb="day-more" onClick={ev => { ev.stopPropagation(); setSel(k); setSideTab('day') }}>+{on.length - 3} more</button>)}
                      </div>
                    )
                  })}
                </div>
              ) : isWeek ? (
                <div className={`cv5-week-grid${weSlim ? ' cv5-week-slim' : ''}`} role="group" aria-label={`${PICK_NAME[pick]}, week of ${label}`}>
                  {weekKeys.map((k, i) => {
                    const on = days.get(k) ?? []
                    const isWe = i === 5 || i === 6
                    const isTod = k === todayKey
                    const isGap = !on.length && nextWeek.has(k)
                    const dow = warsawDow(Date.parse(`${k}T12:00:00Z`))
                    const cls = ['cal-day cv5-week-col', isTod ? 'today' : '', k === day ? 'sel' : '', k < todayKey ? 'past' : '', isWe ? 'cv2-we' : '', isGap ? 'cv2-gapday' : ''].filter(Boolean).join(' ')
                    return (
                      <div key={k} className={cls} data-cal-day={k} data-cal-lane={laneBound} onClick={() => tapDay(k)} title={dayLabel(k)}>
                        <header className="cv5-week-head">
                          <span className="cv5-week-dow">{weSlim && isWe ? dow[0] : dow}</span>
                          <span className="cal-dn">{Number(k.slice(8))}</span>
                          {isTod && <em className="cv5-week-tod">Today</em>}
                          {!weSlim || !isWe ? (
                            <>
                              <XMarks items={xDays.get(k)} time />
                              {on.length > 0 && <span className="cv5-week-count">{on.length}</span>}
                            </>
                          ) : null}
                        </header>
                        <div className="cv5-week-cards">
                          {on.length === 0 ? (
                            !weSlim || !isWe ? (
                              <span className="cv5-week-empty">{isGap ? 'Open slot · drop post' : 'Drop here'}</span>
                            ) : null
                          ) : (
                            on.map(e => <CalCard key={e.it.id} e={e} a={acts} wide />)
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              ) : phone
                ? <PhoneWall xDays={xDays} data={data} items={items} days={lineDays} stuck={null} onOpen={openPost} onMove={onMove} onArm={onArm} now={now} lanes={lanes} />
                : <WallV2 xDays={xDays} data={data} items={items} days={lineDays} entryOf={(l, k) => (days.get(k) ?? []).filter(e => e.lane === l)} cov={cov} lanes={lanes} now={now} today={todayKey} a={acts} onDay={onDay} />}
            </div>
          </div>
          {(asGrid || isWeek || phone) && (
            <aside className="cv2-side cv5-side">
              {!phone && !dockBottom && (
                <div className="cv5-side-tabs" role="tablist" aria-label="Calendar sidebar view">
                  <button type="button" role="tab" aria-selected={sideTab === 'queue'} className={sideTab === 'queue' ? 'on' : ''} onClick={() => setSideTab('queue')}>
                    Unscheduled <b>{queueCount}</b>
                  </button>
                  <button type="button" role="tab" aria-selected={sideTab === 'day'} className={sideTab === 'day' ? 'on' : ''} onClick={() => setSideTab('day')}>
                    {day === todayKey ? 'Today' : dayLabel(day).split(' ').slice(0, 2).join(' ')} <b>{agenda.length}</b>
                  </button>
                </div>
              )}
              {(phone || dockBottom || sideTab === 'day') && (
                <DayList day={day} isToday={day === todayKey} entries={agenda} reading={!lanes.every(l => data.seats[l].loadedAt)} a={acts} />
              )}
              {!dockBottom && sideTab === 'queue' && <BufferDock loose={loose} lms={lms} a={acts} vertical />}
            </aside>
          )}
        </div>
        {dockBottom && <BufferDock loose={loose} lms={lms} a={acts} startOpen={phone || !shortWindow()} />}
        {when && (() => {
          const r = rows[when.lane].find(x => x.id === when.id)
          if (!r) return null
          const gap = cov.seats[when.lane].gaps.find(g => g >= todayKey) ?? null
          return <WhenPopover key={`${when.id}:${when.day ?? ''}`} anchor={when.anchor} r={r} lane={when.lane} seatRows={rows[when.lane]} initialDay={when.day} focus={when.focus} gap={gap}
            onClose={() => setWhen(null)} onDone={onChanged} onPreview={(d, l) => preview(when.lane, d, l)}
            onMoved={(id, d) => setMoved(m => { const n = new Map(m); if (d === null) n.delete(id); else n.set(id, d); return n })} />
        })()}
      </section>
    )
  }

  return (
    <section ref={root} className={`cal${phone ? ' cal-phone' : ''} cal-${view}`} aria-label="Content calendar">
      <header className="cal-bar">
        <div className="cal-seg" role="tablist" aria-label="Client">
          {PICKS.map(p => <button key={p} type="button" role="tab" aria-selected={p === pick} className={p === pick ? 'on' : ''} onClick={() => choose(p)}>{p !== 'all' && <i className={`cal-c cal-c-${p}`} />}{PICK_NAME[p]}</button>)}
        </div>
        <div className="cal-seg cal-views" role="tablist" aria-label="View">
          <button type="button" role="tab" aria-selected={view === 'month'} className={view === 'month' ? 'on' : ''} onClick={() => setView('month')}>Month</button>
          <button type="button" role="tab" aria-selected={view === 'lines'} className={view === 'lines' ? 'on' : ''} onClick={() => setView('lines')}>2 weeks</button>
        </div>
        <div className="cal-nav">
          <button type="button" data-cal-page="-1" data-verb="cal-prev" aria-label={view === 'month' ? 'Previous month' : 'Previous two weeks'} onClick={() => page(-1)}>‹</button>
          <b aria-live="polite">{label}</b>
          <button type="button" data-cal-page="1" data-verb="cal-next" aria-label={view === 'month' ? 'Next month' : 'Next two weeks'} onClick={() => page(1)}>›</button>
          {off !== 0 && <button type="button" className="cal-today" data-verb="cal-today" onClick={today}>Today</button>}
        </div>
      </header>

      <div className="cal-body">
        <div ref={stage} className="cal-stage">
          <div ref={track} className="cal-track">
            {view === 'month' ? (
              <div className="cal-grid" role="group" aria-label={`${PICK_NAME[pick]}, ${label}`}>
                {DOW.map(d => <div key={d} className="cal-wh">{phone ? d[0] : d}</div>)}
                {keys.map(k => {
                  const on = days.get(k) ?? []
                  const vis = 3
                  const cls = ['cal-day', inMonth.has(k) ? '' : 'out', k === todayKey ? 'today' : '', k === day ? 'sel' : '', k < todayKey ? 'past' : ''].filter(Boolean).join(' ')
                  return (
                    <div key={k} className={cls} data-cal-day={k} data-cal-lane={laneBound} onClick={() => tapDay(k)} title={dayLabel(k)}>
                      <span className="cal-dn">{Number(k.slice(8))}<XMarks items={xDays.get(k)} time={!phone} /></span>
                      {on.slice(0, vis).map(e => <Chip key={e.it.id} e={e} phone={phone} onOpen={openPost} />)}
                      {on.length > vis && <span className="cal-more">+{on.length - vis}</span>}
                    </div>
                  )
                })}
              </div>
            ) : phone
              ? <PhoneWall xDays={xDays} data={data} items={items} days={lineDays} stuck={null} onOpen={openPost} onMove={onMove} onArm={onArm} now={now} lanes={lanesOf(pick)} />
              : <Wall data={data} items={items} days={lineDays} stuck={null} onOpen={openPost} onMove={onMove} onArm={onArm} onDay={onDay} now={now} lanes={lanesOf(pick)} />}
          </div>
        </div>

        <aside className="cal-side">
          {(view === 'month' || phone) && (
            <section className="cal-agenda" aria-label={`Posts on ${dayLabel(day)}`}>
              <h3>{day === todayKey ? 'Today' : dayLabel(day)}</h3>
              {agenda.length === 0 && <p className="cal-dim">{data.seats.ivan.loadedAt ? 'Nothing on this day. Drag a post here.' : 'Reading…'}</p>}
              {agenda.map(e => <Card key={e.it.id} e={e} onOpen={openPost} onMove={onMove} onArm={onArm} onChanged={onChanged} />)}
            </section>
          )}
          {loose.length > 0 && (
            <section className="cal-rail" aria-label="No date yet">
              <h3>No date yet <small>hold and drag onto a day</small></h3>
              <div className="cal-strip" data-cal-noswipe>
                {loose.map(l => <LooseTile key={l.id} l={l} onOpen={openPost} onMove={onMove} />)}
              </div>
            </section>
          )}
          {lms.length > 0 && (
            <section className="cal-rail" aria-label="Lead magnets waiting">
              <h3>Lead magnets waiting</h3>
              <div className="cal-strip" data-cal-noswipe>
                {lms.map(m => (
                  <a key={m.id} className="cal-tile cal-lmtile" href={dHash('content', 'magnets', { lane: m.lane, magnet: m.id })}>
                    {m.cover && <img src={m.cover} alt="" loading="lazy" draggable={false} />}
                    <span className={`cal-tl${m.cover ? '' : ' cal-tl-only'}`}><i className={`cal-c cal-c-${m.lane}`} />{m.title}</span>
                  </a>
                ))}
              </div>
            </section>
          )}
        </aside>
      </div>
    </section>
  )
}

function Chip({ e, phone, onOpen }: { e: Entry; phone: boolean; onOpen: (id: string, lane: Lane) => void }) {
  const attrs = { 'data-cal-id': e.it.id, 'data-cal-lane': e.lane, 'data-cal-refuse': e.refuse ?? undefined, title: `${LANE_NAME[e.lane]} · ${DOT_WORD[e.dot]} · ${e.hook}` }
  const cls = `cal-chip cal-l-${e.lane} dot-${e.dot}${e.lm ? ' lm' : ''}`
  const face = <>
    {e.thumb ? <img src={e.thumb} alt="" loading="lazy" draggable={false} /> : null}
    <span className="cal-hook">{e.hook}</span>
    {e.lm && <em className="cal-lm">LM</em>}{e.brain && <em className="cal-brain">Brain</em>}
    <i className="cal-dot" aria-label={DOT_WORD[e.dot]} />
  </>
  if (phone || !e.r) return <span className={cls} {...attrs}>{face}</span>
  return <button type="button" className={cls} {...attrs} data-verb="open" onClick={ev => { ev.stopPropagation(); onOpen(e.it.id, e.lane) }}>{face}</button>
}

function Card({ e, onOpen, onMove, onArm, onChanged }: { e: Entry; onOpen: (id: string, lane: Lane) => void; onMove: (id: string, lane: Lane) => void; onArm: (id: string) => void; onChanged: () => void }) {
  const it = e.it
  return (
    <div className={`cal-card cal-l-${e.lane} dot-${e.dot}`} data-cal-id={it.id} data-cal-lane={e.lane} data-cal-refuse={e.refuse ?? undefined}>
      <button type="button" className={`cal-cardmain${e.thumb ? ' has-img' : ''}`} data-verb="open" disabled={!e.r} onClick={() => e.r && onOpen(it.id, e.lane)}>
        {e.thumb && <img src={e.thumb} alt="" loading="lazy" draggable={false} />}
        <span className="cal-cardt">
          <small><i className={`cal-c cal-c-${e.lane}`} />{LANE_NAME[e.lane]} · {timeLine(it.postedAt ?? it.at, e.lane)} · <span className="cal-dotw">{DOT_WORD[e.dot]}</span>{e.lm && <em className="cal-lm">Lead magnet</em>}</small>
          <b>{e.hook}</b>
        </span>
      </button>
      {(it.postedUrl || it.unpublishId || it.armable || (!e.refuse && e.r)) && (
        <span className="cal-acts">
          {it.postedUrl && <a href={it.postedUrl} target="_blank" rel="noreferrer">Open post</a>}
          {it.unpublishId && <Unpublish id={it.unpublishId} onDone={onChanged} />}
          {it.armable && <button type="button" data-verb="schedule" onClick={() => onArm(it.id)}>Arm it</button>}
          {!e.refuse && e.r && <button type="button" data-verb="move-day" onClick={() => onMove(it.id, e.lane)}>Move</button>}
        </span>
      )}
    </div>
  )
}

function LooseTile({ l, onOpen, onMove }: { l: Loose; onOpen: (id: string, lane: Lane) => void; onMove: (id: string, lane: Lane) => void }) {
  return (
    <div className={`cal-tile cal-l-${l.lane}`} data-cal-id={l.id} data-cal-lane={l.lane}>
      <button type="button" data-verb="open" onClick={() => onOpen(l.id, l.lane)}>
        {l.thumb && <img src={l.thumb} alt="" loading="lazy" draggable={false} />}
        <span className={`cal-tl${l.thumb ? '' : ' cal-tl-only'}`}><i className={`cal-c cal-c-${l.lane}`} />{l.lm && <em className="cal-lm">LM</em>}{l.brain && <em className="cal-brain">Brain</em>}{l.hook}</span>
      </button>
      <button type="button" className="cal-give" data-verb="give-date" onClick={() => onMove(l.id, l.lane)}>Give it a date</button>
    </div>
  )
}
