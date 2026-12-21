import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { fetchPlan, planDay, type PlanRead, type PlanWarning } from '../../../lib/contentPlan'
import { useMotionLevel } from '../../../ds/motionLevel'
import { dHash } from '../../route'
import { useFrameMaybe } from '../../shell/frame'
import { Count } from '../../ui/Count'
import { Failed, Skeleton } from '../../ui/states'
import type { SavedVerdict } from '../../../lib/verdicts'
import { BestPosts, DirectionView, NicheIdeas, RecentDecisions, useDirection, usePostAudience } from '../ContentBrain'
import { OutcomeRead } from '../OutcomeRead'
import { LANES, LANE_NAME, type Lane } from '../model'
import { Seg, SeatAv } from '../v2/ui'
import { BrainStrip, IdeaStockPopover } from './BrainStrip'
import { PlanList, useEntered } from './PlanList'
import { PlanPanel } from './PlanPanel'
import { usePlanMoveLocks } from './usePlanMoves'
import { CalendarChipsProvider, CalendarPanel, useCalendarPanel } from './CalendarPanel'
import { PlanWeeks, type ArchFillMeter, type PolandMeter } from './PlanWeeks'
import { FillUnsure, commitArchFill, fetchArchFill, undoArchFill, type ArchFillRead } from '../../../lib/archFill'
import { fillPairs, type FillPair } from './archFill'
import { useToast } from '../../ui/toast'
import { slotWords } from '../weekVerbs'
import type { ContentDraft } from '../../../lib/content'
import { fetchPoland, type PolandRead } from '../../../lib/poland'
import { isBrainPost } from '../../../lib/brainDraft'
import { HOLD_MS, holdDecision, undoDecision, usePendingDecisions } from '../decisions'
import { seatSlotOf } from '../model'
import { useApproveSchedule, useReservedSlots } from '../weekVerbs'
import { polandPicks } from './poland'
import { answerOf, itemsOf, lateRun, tzOf, upcoming, warningOf, type PlanItem } from './planBrain'
import './plan2.css'

// CONTENT > PLAN, Oxygen (spec 2026-10-12 §3, R2.1, R4; skin section `content.plan`). The head (seat switch,
// Weeks | List on the desktop, the planner line only when it is late), one answer line, the warnings with their
// fix links, then the plan. Nothing here publishes a post; the Weeks drag and the panel's Move day are the tab's writes.
// Weeks is the desktop default (PlanWeeks, with the hover card); List is the desktop option and the phone's only
// view. A card or "Why, in full" opens PlanPanel (the seven questions; its Move day is the tab's one write, and a
// move re-reads the plan with the panel kept open). Closing it puts focus back on the card that opened it.
// The plan leads; the full brain strip and performance sections sit in a named disclosure after it.
// A client seat's "Out of ideas" chip opens the idea stock popover under the warnings.

type View = 'weeks' | 'list'
const VIEW_KEY = 'pl2-view'
const STAGGER_MS = 30
const STAGGER_CAP_MS = 400

function savedView(): View {
  try { return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'weeks' } catch { return 'weeks' }
}

/** "Mon 12 Oct, 07:20 Warsaw" in the account's own zone. */
function ranAt(read: PlanRead): string {
  const t = Date.parse(read.last_run?.ran_at ?? '')
  if (Number.isNaN(t)) return ''
  const tz = tzOf(read)
  try {
    const d = new Date(t)
    const day = d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: tz.name }).replace(',', '')
    const hm = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: tz.name })
    return `${day}, ${hm} ${tz.label}`
  } catch { return '' }
}

/** A warning's fix link: Ideas, Lead magnets, or the failed draft in Review. No photo library page exists yet. */
function fixHref(sub: string, lane: Lane, items: PlanItem[]): string {
  if (sub === 'now') {
    const failed = items.find(i => i.st === 'failed' && i.draftId)
    return failed ? dHash('content', 'now', { draft: failed.draftId!, lane }) : dHash('content', 'now', { lane })
  }
  return dHash('content', sub, { lane })
}

const WAIT_SHOWN = 5
/** A dated post says its day; a planned slot has no day yet (it takes the first free weekday of its week on approval), so it says its week. */
const whenWord = (it: PlanItem) => !it.suggested && it.day ? planDay(it.day) : `Week of ${planDay(it.week).replace(/^\w+ /, '')}`

/** The posts the headline counts, right under it (Ivan 2026-10-15: they sat at the very bottom of the page). A tap opens the panel. */
function Waiting({ items, onOpen }: { items: PlanItem[]; onOpen: (it: PlanItem) => void }) {
  if (!items.length) return null
  const rest = items.length - WAIT_SHOWN
  return <ul className="pl2-waitl" aria-label="Waiting for your OK">
    {items.slice(0, WAIT_SHOWN).map(it => <li key={it.key}>
      <button type="button" data-verb="plan-wait-open" onClick={() => onOpen(it)}>
        <span>{whenWord(it)}</span><b>{it.title || 'Untitled draft'}</b>
      </button>
    </li>)}
    {rest > 0 && <li className="pl2-waitl-more">{rest} more in the plan below</li>}
  </ul>
}

type WarnRow = { w: PlanWarning; x: ReturnType<typeof warningOf> }

/** The warnings with their fix links. Keyed by account, so the entry fade plays once per seat. A client seat's "Out of ideas" text opens the idea stock. */
function Warnings({ rows, lane, items, still, stock, stockOpen, onStock }: { rows: WarnRow[]; lane: Lane; items: PlanItem[]; still: boolean; stock: boolean; stockOpen: boolean; onStock: (el: HTMLElement) => void }) {
  const entered = useEntered()
  return <ul className="pl2-warns" aria-label="Warnings" data-entered={entered || undefined}>
    {rows.map(({ w, x }, i) => <li key={`${w.code}:${i}`} className="pl2-warn" data-code={w.code}
      style={{ '--pl2-d': `${still ? 0 : Math.min(i * STAGGER_MS, STAGGER_CAP_MS)}ms` } as CSSProperties}>
      {stock && w.code === 'empty_topic_area'
        ? <button type="button" className="pl2-warn-b" data-verb="plan-stock" data-stock-trigger aria-haspopup="dialog" aria-expanded={stockOpen} onClick={e => onStock(e.currentTarget)}>{x.text}</button>
        : <span>{x.text}</span>}
      {x.link && <a href={fixHref(x.link.sub, lane, items)} data-verb={`plan-fix-${w.code}`}>{x.link.label}</a>}
    </li>)}
  </ul>
}

function PlanDirection({ lane, weeklyTarget }: { lane: Lane; weeklyTarget?: number | null }) {
  return <div className="pl2-direction"><DirectionView lane={lane} st={useDirection(lane)} weeklyTarget={weeklyTarget} /></div>
}

function PlanInsights({ lane, read, failed, verdicts, onIdeaStock, onChanged }: { lane: Lane; read: PlanRead | null; failed: boolean; verdicts: Map<string, SavedVerdict>; onIdeaStock: () => void; onChanged: () => void }) {
  const own = usePostAudience(lane)
  return <div className="pl2-insights-body">
    {read ? <BrainStrip key={`strip:${read.account}`} strip={read.brain_strip} acct={lane} today={read.today} onIdeaStock={onIdeaStock} onChanged={onChanged} />
      : <p className="pl2-insights-unavailable">{failed ? <>Plan rules, forecasts and results could not load. <button type="button" onClick={onChanged}>Retry plan insights</button></> : 'Reading plan rules, forecasts and results…'}</p>}
    <div className="cv2-brain-old">
      <NicheIdeas lane={lane} />
      <BestPosts lane={lane} own={own} />
      <OutcomeRead lane={lane} />
      <RecentDecisions lane={lane} verdicts={verdicts} />
    </div>
  </div>
}

/** A plan identifies a number of missing slots, not a required weekday. Offer the earliest
 * unused weekday in the requested week, keeping every actual or proposed date reserved. */
export function firstOpenDay(read: PlanRead, requested?: string | null): string | null {
  const relevant = read.weeks.filter(w => !requested || (requested >= w.start && requested < offsetDay(w.start, 7)))
  const occupied = new Set([...read.done.map(x => x.day), ...read.weeks.flatMap(w => [...w.posts, ...w.planned].map(x => x.day))])
  for (const week of relevant) {
    if (!(week.open > 0) || week.planned.some(p => !p.day)) continue
    for (let i = 0; i < 5; i++) {
      const day = offsetDay(week.start, i)
      if (day >= read.today && !occupied.has(day)) return day
    }
  }
  return null
}

function offsetDay(day: string, n: number) {
  const date = new Date(day + 'T12:00:00Z')
  date.setUTCDate(date.getUTCDate() + n)
  return date.toISOString().slice(0, 10)
}

function PreviousPlan({ read, at, requested }: { read: PlanRead; at: number; requested?: string | null }) {
  const weeks = read.weeks.filter(w => !requested || (requested >= w.start && requested < offsetDay(w.start, 7)))
  const minutes = Math.max(0, Math.floor((Date.now() - at) / 60000))
  return <section className="pl2-ans" aria-label="Last successful plan">
    <strong>Last plan · {minutes < 1 ? 'just now' : minutes + ' min ago'} · read only</strong>
    {weeks.map(w => <details key={w.start} open={!!requested}>
      <summary style={{ paddingBlock: 10 }}>Week of {planDay(w.start)} · {w.filled} planned · {w.open} open</summary>
      {w.posts.map(p => <p key={p.draft_id || p.queue_id || p.at}>{planDay(p.day)} · {p.title}</p>)}
      {w.planned.map(p => <p key={p.slot_id}>{p.day ? planDay(p.day) : 'No date'} · {p.topic}</p>)}
    </details>)}
    {!weeks.length && <p>This week was outside the last plan.</p>}
  </section>
}

export function PlanV2({ lane, setLane, verdicts, showInsights = false, ivanRows, onRowsChanged }: {
  lane: Lane; setLane: (l: Lane) => void; verdicts?: Map<string, SavedVerdict>; showInsights?: boolean
  /** Ivan's seat rows (the Poland meter's waiting drafts); none on client seats. */
  ivanRows?: readonly ContentDraft[]
  /** The page's rows changed (a Poland draft was approved and scheduled from here). */
  onRowsChanged?: () => void
}) {
  const f = useFrameMaybe()
  const phone = f?.layout === 'phone'
  const level = useMotionLevel()
  const [read, setRead] = useState<PlanRead | null>(null)
  const [readAt, setReadAt] = useState(0)
  const wanted = f?.route?.query.get('day') || f?.route?.query.get('week')
  const requested = wanted && /^\d{4}-\d{2}-\d{2}$/.test(wanted) && Number.isFinite(Date.parse(wanted)) ? wanted : null
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const [view, setViewState] = useState<View>(savedView)
  const [open, setOpen] = useState<PlanItem | null>(null)
  const [now] = useState(() => new Date())
  const opener = useRef<string | null>(null)
  const [stockOpen, setStockOpen] = useState(false)
  const [insightsOpen, setInsightsOpen] = useState(showInsights)
  const stockTrigger = useRef<HTMLElement | null>(null)
  const moveLocks = usePlanMoveLocks()
  const retry = useCallback(() => setTick(t => t + 1), [])
  const openItem = useCallback((it: PlanItem) => { opener.current = it.key; setOpen(it) }, [])
  const closePanel = useCallback(() => setOpen(null), [])
  const toggleStock = useCallback((el?: HTMLElement | null) => { stockTrigger.current = el ?? stockTrigger.current; setStockOpen(o => !o) }, [])
  const closeStock = useCallback(() => {
    const a = document.activeElement
    setStockOpen(false)
    if (!a || a === document.body || a.closest('.pl2-pop')) stockTrigger.current?.focus()
  }, [])
  const setView = useCallback((v: string) => {
    const next: View = v === 'list' ? 'list' : 'weeks'
    setViewState(next)
    try { localStorage.setItem(VIEW_KEY, next) } catch { /* private mode */ }
  }, [])
  // A seat switch closes the panel; a re-read (Retry, a move) keeps it open on the fresh data.
  useEffect(() => { setOpen(null); opener.current = null; setStockOpen(false); stockTrigger.current = null }, [lane])
  useEffect(() => { if (showInsights) setInsightsOpen(true) }, [showInsights])
  // The panel closed: focus goes back to the card (or row) that opened it. Its hover card stays shut (the hover
  // hook is quiet until the pointer moves or a Tab / arrow key moves on).
  useEffect(() => {
    if (open || !opener.current) return
    const k = opener.current
    opener.current = null
    const el = [...document.querySelectorAll<HTMLElement>('[data-plan-key]')].find(e => e.getAttribute('data-plan-key') === k)
    const target = el && (el.matches('button') ? el : el.querySelector<HTMLElement>('button'))
    target?.focus()
  }, [open])
  useEffect(() => {
    let live = true
    const c = new AbortController()
    setError(null)
    setRead(r => (r?.account === lane ? r : null))
    void fetchPlan(lane, c.signal)
      .then(r => { if (live && r.account === lane) { setRead(r); setReadAt(Date.now()) } })
      .catch(e => { if (live) setError(e instanceof Error ? e.message : 'The plan could not load.') })
    return () => { live = false; c.abort() }
  }, [lane, tick])
  // Ivan's seat only: belief and vehicle on each post, the week strip, the profile check, the measurement panel.
  const panel = useCalendarPanel(lane === 'ivan', tick)
  // A read from another seat never paints under this one.
  const r = read?.account === lane ? read : null
  const gap = r && !error && r.state !== 'awaiting_cadence' ? firstOpenDay(r, requested) : null
  const calendar = (day: string) => dHash('content', 'calendar', { lane, who: lane, day })
  const all = useMemo(() => (r ? itemsOf(r) : []), [r])
  const items = useMemo(() => (r ? upcoming(all, r.today) : []), [r, all])
  const answer = useMemo(() => (r ? answerOf(r) : null), [r])
  // The same posts answerOf counts, soonest first (no day yet last).
  const waiting = useMemo(() => items.filter(i => i.st === 'review').sort((a, b) => (a.day ?? '~').localeCompare(b.day ?? '~')), [items])
  // Never offer a move from a card that has disappeared since the user opened it.
  const shown = useMemo(() => (open ? all.find(i => i.key === open.key) ?? null : null), [open, all])
  useEffect(() => { if (open && !shown) setOpen(null) }, [open, shown])
  const hasStock = !!(r && Array.isArray(r.brain_strip?.idea_stock) && r.brain_strip!.idea_stock.length)
  const warnings = useMemo(() => (r ? (Array.isArray(r.warnings) ? r.warnings : []).map(w => ({ w, x: warningOf(w) })).filter(v => v.x.text) : []), [r])

  // THE POLAND METER (Ivan's seat): the reasoned Poland read for every post on the three weeks and every review
  // draft that could fill a short week (review 2026-11-06 #31).
  const ivanOn = lane === 'ivan' && !!ivanRows
  const [pol, setPol] = useState<{ reads: Map<string, PolandRead> | null; failed: boolean }>({ reads: null, failed: false })
  const reviewIds = useMemo(() => (ivanRows ?? []).filter(x => x.status === 'review' && !x.scheduled_at).map(x => x.id), [ivanRows])
  const polKey = ivanOn ? [...new Set([...all.map(i => i.draftId).filter((x): x is string => !!x), ...reviewIds])].sort().join(',') : ''
  // Re-read when a draft's text changes (its read is per body: an edit drops the old answer), on every plan re-read,
  // and every 5 minutes while some draft is still unread (the reader runs twice an hour). Cross-review 2026-11-06.
  const bodyStamp = useMemo(() => (ivanRows ?? []).map(x => `${x.id}:${x.updated_at ?? ''}`).sort().join(','), [ivanRows])
  const [poll, setPoll] = useState(0)
  const unread = !!pol.reads && polKey.split(',').some(id => id && pol.reads!.get(id)?.poland == null)
  useEffect(() => {
    if (!unread && !pol.failed) return
    const t = window.setInterval(() => setPoll(n => n + 1), pol.failed ? 60_000 : 5 * 60_000)
    return () => window.clearInterval(t)
  }, [unread, pol.failed])
  // A draft whose text changed since its answer was read loses that answer at once (cross-review r2): it is never
  // offered on an old reading while the re-read is in flight or failing.
  const readStamp = useRef<Map<string, string>>(new Map())
  useEffect(() => {
    const now = new Map((ivanRows ?? []).map(x => [x.id, x.updated_at ?? ''] as const))
    const changed = [...now].filter(([id, st]) => readStamp.current.has(id) && readStamp.current.get(id) !== st).map(([id]) => id)
    if (changed.length) setPol(p => {
      if (!p.reads) return p
      const m = new Map(p.reads); for (const id of changed) m.delete(id)
      return { ...p, reads: m }
    })
  }, [bodyStamp]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!polKey) return
    const c = new AbortController()
    let live = true
    const asked = new Map((ivanRows ?? []).map(x => [x.id, x.updated_at ?? ''] as const))
    void fetchPoland(polKey.split(','), c.signal)
      .then(m => { if (live) { readStamp.current = asked; setPol({ reads: m, failed: false }) } })
      // A failed re-read keeps what is still valid and retries every minute.
      .catch(() => { if (live) setPol(p => ({ reads: p.reads, failed: true })) })
    return () => { live = false; c.abort() }
  }, [polKey, bodyStamp, tick, poll]) // eslint-disable-line react-hooks/exhaustive-deps
  const held = usePendingDecisions()
  const reserved = useReservedSlots()
  const take = useApproveSchedule(useCallback(() => { retry(); onRowsChanged?.() }, [retry, onRowsChanged]))
  const meter: PolandMeter | null = useMemo(() => {
    if (!ivanOn || !r) return null
    const onPlan = new Set(all.map(i => i.draftId).filter((x): x is string => !!x))
    const skip = new Set([...onPlan, ...held.keys()])
    const picks = pol.reads ? polandPicks(ivanRows ?? [], pol.reads, skip, now.getTime()) : []
    return {
      reads: pol.reads, failed: pol.failed, picks, hm: seatSlotOf(ivanRows ?? [], now.getTime()), reserved,
      onTake: (d, at) => { void take({ id: d.id, status: d.status, reviewed: d, viaVerdict: isBrainPost(d) && !verdicts?.has(d.id), poland: true }, at) },
    }
  }, [ivanOn, r, all, held, reserved, pol, ivanRows, now, take, verdicts])

  // ARCH "FILL NEXT WEEK" (review 2026-11-06 #25; Ivan 27 Oct). Read on the ARCH seat with every plan re-read. The
  // tap is held for the 8 s Undo (nothing written), then one all-or-nothing commit carrying a batch id made here and
  // each body's hash (the database refuses a post that changed since it was shown). Its receipt carries an Undo
  // (arch_fill_undo). The key stays off from the tap until a fresh read lands, so old pairs never come back.
  // Only repurposed posts at 0.40 overlap or less are offered.
  const toast = useToast()
  const archOn = lane === 'arch'
  const [af, setAf] = useState<{ read: ArchFillRead | null; failed: boolean }>({ read: null, failed: false })
  const [afHeld, setAfHeld] = useState<{ pairs: readonly FillPair[]; stale: ArchFillRead | null } | null>(null)
  useEffect(() => {
    if (!archOn) return
    const c = new AbortController()
    let live = true
    void fetchArchFill(c.signal)
      .then(x => { if (live) setAf({ read: x, failed: false }) })
      .catch(() => { if (live) setAf(p => ({ read: p.read, failed: true })) })
    return () => { live = false; c.abort() }
  }, [archOn, tick])
  // A tap stays held until the read after it lands (afHeld.stale = the read it was made from).
  useEffect(() => { setAfHeld(h => (h && h.stale && af.read !== h.stale ? null : h)) }, [af.read])
  const nextWeek = r?.weeks.find(w => w.which === 'next') ?? null
  const afPairs = useMemo(() => {
    // A plan and a fill read for different weeks (a tab left open over Monday) offer nothing until both re-read.
    if (!archOn || !af.read || !nextWeek || af.read.week.start !== nextWeek.start) return []
    const busy = all.map(i => i.at).filter((x): x is string => !!x)
    return fillPairs({ offered: af.read.offered, week: af.read.week, busy, slotHm: af.read.slot_hm, tz: af.read.tz, now: Date.now() })
  }, [archOn, af.read, nextWeek, all])
  const fillKey = nextWeek ? `arch-fill:${nextWeek.start}` : 'arch-fill'
  const fillBusy = !!afHeld || held.has(fillKey)
  const fillNow = useCallback((pairs: readonly FillPair[]) => {
    if (!pairs.length || fillBusy) return
    const key = fillKey
    const when = pairs.map(p => slotWords(new Date(p.at))).join(', ')
    const batch = crypto.randomUUID()
    const items = pairs.map(p => ({ id: p.offer.id, at: p.at, body_sha256: p.offer.body_sha256 }))
    const reread = () => { retry(); onRowsChanged?.() }
    const undo = () => {
      void undoArchFill(batch)
        .then(u => toast.show({
          id: `${key}:undo`, message: u.undone ? `Taken back: ${u.undone} post${u.undone === 1 ? '' : 's'}.` : 'Nothing was taken back.',
          sub: [u.posted ? `${u.posted} already posted.` : '', u.tooLate ? `${u.tooLate} posts within 15 minutes, so it stays.` : '', u.changed ? `${u.changed} changed since the fill, so it stays.` : ''].filter(Boolean).join(' ') || 'They are back in Review with no date.',
        }))
        .catch(e => toast.show({ id: `${key}:undo`, tone: 'failed', message: e instanceof Error ? e.message : 'The undo did not go through.' }))
        .finally(reread)
    }
    setAfHeld({ pairs, stale: null })
    holdDecision(key, 'approve', {
      write: async () => {
        // One retry on an unclear answer: the batch id makes it safe (the RPC returns what it already wrote).
        try { await commitArchFill(batch, items) }
        catch (e) { if (e instanceof FillUnsure) await commitArchFill(batch, items); else throw e }
      },
      onCommitted: () => {
        setAfHeld({ pairs, stale: af.read }); reread()
        toast.show({
          id: `${key}:done`, ms: 20_000, message: `${pairs.length === 1 ? 'Set' : `${pairs.length} posts set`}: ${when}.`, sub: 'They show on Davorin’s board and post on LinkedIn then.',
          action: { label: 'Undo', verb: 'plan-arch-fill-undo', run: undo },
        })
      },
      onFailed: e => {
        setAfHeld({ pairs, stale: af.read }); reread()
        toast.show(e instanceof FillUnsure
          ? { id: `${key}:done`, ms: 20_000, tone: 'failed', message: 'No clear answer from the database.', sub: 'It may have been set. Undo takes back anything it set.', action: { label: 'Undo', verb: 'plan-arch-fill-undo', run: undo } }
          : { id: `${key}:done`, tone: 'failed', message: e instanceof Error ? e.message : 'The fill did not go through.', sub: 'Nothing was set.' })
      },
    })
    toast.show({
      id: key, ms: HOLD_MS, message: `Filling next week: ${when}.`, sub: 'Repurposed posts only. Each goes out on LinkedIn at its time.',
      action: { label: 'Undo', verb: 'undo-decision', run: () => { if (undoDecision(key)) setAfHeld(null); else toast.show({ id: key, message: 'Too late to undo here: use Undo on the next note.' }) } },
    })
  }, [af.read, fillBusy, fillKey, onRowsChanged, retry, toast])
  const fillMeter: ArchFillMeter | null = useMemo(() => (!archOn || !nextWeek ? null : {
    read: af.read, failed: af.failed, week: nextWeek.start, pairs: afHeld?.pairs ?? afPairs, busy: fillBusy, onFill: () => fillNow(afPairs),
  }), [archOn, nextWeek, af, afHeld, afPairs, fillBusy, fillNow])

  const seats = <Seg label="Account" value={lane} onChange={id => setLane(id as Lane)} verb="plan-seat"
    options={LANES.map(l => ({ id: l, label: <><SeatAv lane={l} />{LANE_NAME[l]}</> }))} />
  const late = r && r.state !== 'awaiting_cadence' && lateRun(r, now) ? (ranAt(r) ? `The planner has not run since ${ranAt(r)}.` : 'The planner has not run yet.') : null

  // Weeks gets every item of the three weeks (past days of this week keep their posts); List starts from today.
  const body = !r ? null
    : view === 'weeks' && !phone ? <PlanWeeks locks={moveLocks} key={`weeks:${r.account}`} read={r} items={all} today={r.today} onOpen={openItem} onChanged={retry} hover={!open} poland={meter} archFill={fillMeter} />
      : <PlanList key={`list:${r.account}`} read={r} items={items} phone={phone} onOpen={openItem} />

  return <div className={`cv2 pl2${phone ? ' pl2-phone' : ''}`} data-motion={level} data-open={open?.key}>
    <div className="pl2-head">
      {seats}
      {!phone && <Seg label="View" size="sm" value={view} onChange={setView} verb="plan-view" options={[{ id: 'weeks', label: 'Weeks' }, { id: 'list', label: 'List' }]} />}
      {late && <span className="pl2-late">{late}</span>}
    </div>
    {r && <PlanDirection lane={lane} weeklyTarget={r.state === 'awaiting_cadence' ? null : r.target} />}
    {requested && <a className="pl2-review-link" href={calendar(requested)}>Requested date · {planDay(requested)} · {LANE_NAME[lane]} →</a>}
    {error ? <><Failed what="the plan" detail={error} onRetry={retry} />
      {r && <PreviousPlan read={r} at={readAt} requested={requested} />}</>
      : !r || !answer ? <Skeleton lines={6} label="Reading the plan" />
        : r.state === 'awaiting_cadence' ? <section className="pl2-ans" aria-label="SwishDM plan setup">
          <h2>Planning cadence awaits confirmation</h2>
          <p className="pl2-parts">No posts are scheduled or queued for publication.</p>
          <h3>Held in Review · {r.held_drafts?.length ?? 0}</h3>
          {(r.held_drafts?.length ?? 0) === 0 ? <p>No held drafts yet.</p> : <ul className="pl2-held" aria-label="Held drafts">
            {(r.held_drafts ?? []).map(d => <li key={d.id}><a href={dHash('content', 'now', { draft: d.id, lane })}><b>{d.title}</b><span>Open in Review</span></a></li>)}
          </ul>}
        </section>
        : <>
          <div className="pl2-ans">
            <h2 aria-label={answer.need > 0 ? answer.title : 'No planned posts need approval'}>
              {answer.need > 0
                ? <><span className="pl2-need"><Count value={answer.need} /></span> {answer.need > 1 ? 'planned posts wait' : 'planned post waits'} for your OK</>
                : 'No planned posts need approval'}
            </h2>
            {answer.parts.length > 0 && <p className="pl2-parts">{answer.parts.join(' · ')}</p>}
          </div>
          {gap && <a className="pl2-review-link" href={calendar(gap)}>Open first available weekday · {planDay(gap)} · {LANE_NAME[lane]} →</a>}
          <Waiting key={`wait:${r.account}`} items={waiting} onOpen={openItem} />
          <a className="pl2-review-link" href={dHash('content', 'now', { lane })}>Open Review for all drafts →</a>
          {(warnings.length > 0 || stockOpen) && <div className="pl2-warnw">
            {warnings.length > 0 && <Warnings key={`warn:${r.account}`} rows={warnings} lane={lane} items={all} still={level === 'off'}
              stock={lane !== 'ivan' && hasStock} stockOpen={stockOpen} onStock={toggleStock} />}
            {stockOpen && <IdeaStockPopover strip={r.brain_strip} onClose={closeStock} />}
          </div>}
          <CalendarChipsProvider panel={lane === 'ivan' ? panel.panel : null}>
            {lane === 'ivan' && <CalendarPanel state={panel} />}
            {body}
          </CalendarChipsProvider>
          {shown && <PlanPanel locks={moveLocks} key={shown.key} item={shown} read={r} lane={lane} onClose={closePanel} onChanged={retry} />}
        </>}
    <section className="pl2-insights" aria-label="Content Brain insights">
      <button type="button" className="pl2-insights-toggle" aria-expanded={insightsOpen} aria-controls="pl2-insights-body" onClick={() => setInsightsOpen(x => !x)}>Content Brain insights <span aria-hidden="true">{insightsOpen ? '⌃' : '⌄'}</span></button>
      {insightsOpen && <div id="pl2-insights-body"><PlanInsights key={lane} lane={lane} read={r} failed={!!error} verdicts={verdicts ?? new Map()} onIdeaStock={() => toggleStock(null)} onChanged={retry} /></div>}
    </section>
  </div>
}
