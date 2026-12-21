import { Suspense, lazy, useCallback, useRef, useEffect, useMemo, useState } from 'react'
import { useClientBoardState } from '../../lib/clientBoardState'
import { useSkin } from '../../ds/useSkin'
import { TodayNotes } from '../lanes/TodayNotes'
import type { PlaceProps } from '../places'
import { dHash } from '../route'
import { useReportFailed } from '../shell/health'
import { AnswerRow } from '../ui/AnswerRow'
import { useDConfirm } from '../ui/confirm'
import { useToast } from '../ui/toast'
import { warsawDayTime } from '../ui/time'
import { useDayAnchor, useLiveNow } from './useLiveNow'
import { dateUncertain } from './calWhy'
import { scheduleGuarded } from './writes'
import { PostSearch, type PostSearchState } from './PostSearch'
import { DraftWindow } from './DraftWindow'
import { Ideas, useIdeaBanks } from './Ideas'
import { Skeleton } from '../ui/states'
import { Legacy } from './Legacy'
import { MovePanel } from './MovePanel'
import { SubNav, SUB_LABEL, contentRedirect, subOf } from './SubNav'
import { Calendar } from './Calendar'
import { isPick, savedPick, type Pick } from './calModel'
import { DayPanel } from './DayPanel'
import { byDay, seatItems } from './planModel'
import { LANES, LANE_NAME, armedReceipt, errorsLanding, isPastSchedule, titleOf, wallDays, type Lane } from './model'
import { useLanes } from '../../hooks/useLanes'
import type { ContentLane } from '../../lib/content'
import { useContentData } from './useContentData'
import { usePendingDecisions } from './decisions'
import { useWeekRead } from './useWeek'
import { useVerdicts } from './useVerdicts'
import { useJudged } from './verdictStore'
import { WeekStack } from './WeekStack'
import { buildNow, laneOfRow, reviewCounts, windowDays, dayWord, dayDate, type Show } from './weekModel'
import { useMagnetCounts } from './useMagnetCounts'
import { Results } from './Results'
import { PlanV2 } from './plan/PlanV2'
import { waitsForReview } from './ContentBrain'
import { useContentFlags } from './v2/flags'
import { useMainTier } from './v2/useMainTier'
import { useSubtabMotion } from './v2/motion'
import { reviewLanding } from './v2/reviewLanding'
import { ReviewDesk, deskModel, deskSeatOf } from './v2/ReviewDesk'
import { useSteadyRows } from './v2/steadyRows'
import { MagnetsV2 } from './v2/MagnetsV2'
import { cardLanding, isWaiting, useTodayCard } from './today/store'
import { CardDoneLine } from './today/TodayCard'
import { anyHeld, nextLanding } from './next/model'
import { useNextPosts } from './next/store'
import { useXWaiting } from '../x/useXReview'
// The Content Desk (`#exp/d/content/desk`). Static, not lazy: a lazy page waits out React's 300 ms
// Suspense reveal on first open, and the desk must paint its saved copy at once.
import DeskPage from '../desk'
import './v2/cv2.css'
import './content.css'
import './content2.css'
import './content3.css'
import './now.css'
import './phone-ox.css'
import './v2/polish.css'

const BrainArea = lazy(() => import('./BrainArea').then(m => ({ default: m.BrainArea })))
const InputsPage = lazy(() => import('./inputs/Inputs').then(m => ({ default: m.InputsPage })))
// X is a Content tab (daily-brief-trim Task 6.1): Ivan's X review, its own chunk as when it was a place.
const XReviewPage = lazy(() => import('../x'))

const isLane = (s: string | null): s is Lane => (LANES as readonly string[]).includes(s ?? '')
const SHOW_KEY = 'd-content-review-show'
const EMPTY_SEARCH: PostSearchState = { query: '', all: false, limit: 30 }
/** The longest the Ideas tab holds the other seats' reads back for the shown seat's ideas. */
const IDEAS_FIRST_MS = 12_000

export default function ContentPage({ layout, route, navigate }: PlaceProps) {
  const lanesV4 = useSkin('lanes')
  const sub = subOf(route.sub, route.query)
  const q = useMemo(() => {
    const params = new URLSearchParams(route.query)
    const who = params.get('who')
    if (!params.has('lane') && isLane(who)) params.set('lane', who)
    return params
  }, [route.query])
  // Today's post card (db/20261112_content_daily_card): while it waits, opening Content (or content/today) lands on
  // Review, Ivan's seat, the card's draft as the first row (Ivan 2026-11-13: one card alone was worse than the list).
  const today = useTodayCard()
  const land = cardLanding(route, today.loaded, today.waiting)
  // The card's read is out, or the landing is on its way to the pick: never a flash of Plan first.
  // The posts going out next (db: content_next_posts): while any of them will not go out as it stands, opening Content
  // lands on Review, Ivan's seat, where those rows are first (next/NextRows). Today's waiting card keeps its own landing.
  const next = useNextPosts()
  const heldLand = nextLanding(route, land, next.loaded, anyHeld(next.posts))
  const cardReading = land === 'wait' || land === 'card' || heldLand === 'wait' || heldLand === 'held'
  const pickCard = isWaiting(today.card) && today.card.draft.client_id == null ? today.card : null
  const pickId = pickCard?.draft.id ?? null
  // Brief 4 (SPEC-content): the frame flag and one flag per sub-tab; every hook below runs either way.
  const cv2 = useContentFlags()
  // The client panels' approvals, removals and change requests (db/243), refreshed on focus.
  const boardVersion = useClientBoardState()
  const presentation = useRef<HTMLDivElement>(null)
  useSubtabMotion(presentation, route.sub ?? 'now', cv2.frame)
  const tier = useMainTier(cv2.frame)
  const wide = tier === 't1'
  const view = q.get('view') ?? (route.sub === 'errors' ? 'posts' : route.sub === 'magnets' ? 'magnets' : null)
  const onNow = sub === 'now'
  const onCal = sub === 'calendar'
  const allPosts = onNow && view === 'posts'
  const searching = allPosts && q.get('search') === '1'
  const [search, setSearch] = useState<{ lane: Lane; state: PostSearchState } | null>(null)
  const magnetView = onNow && (view === 'magnets' || !!q.get('magnet'))
  const now = useLiveNow()
  const weekRead = useWeekRead(onNow || (sub === 'plan' && !!q.get('draft')), useDayAnchor(now))
  const onIdeas = sub === 'ideas'
  const [fullOn, setFullOn] = useState(!onNow && !onIdeas)
  useEffect(() => {
    if (fullOn || onIdeas) return
    if (!onNow || weekRead.settled) { setFullOn(true); return }
    const t = setTimeout(() => setFullOn(true), 2500)
    return () => clearTimeout(t)
  }, [fullOn, onNow, onIdeas, weekRead.settled])
  // Opening Content (its nav key, the phone's Content key) or content/today while today's post card waits lands on
  // Review focused on the card's draft; with no card, or once it is posted or skipped, it lands where it always did
  // (Plan). The landing waits for the card's read.
  useEffect(() => {
    if (land === 'wait' || heldLand === 'wait') return
    const target = land === 'card' && pickId ? dHash('content', 'now', { focus: pickId }) : heldLand === 'held' ? dHash('content', 'now', { next: '1' }) : contentRedirect(route.sub, route.query)
    if (target) navigate(target)
  }, [navigate, route.sub, route.query, land, pickId, heldLand])
  const data = useContentData(fullOn)
  const pending = usePendingDecisions()
  const [bankCounts, setBankCounts] = useState(false)
  const banks = useIdeaBanks(sub === 'ideas', bankCounts ? undefined : isLane(q.get('lane')) ? q.get('lane') as Lane : 'ivan')
  // PERF-COLD (2026-10-08): Ideas is one heavy read (operator_ranked_ideas: ~4.4 s of database time
  // for Ivan's seat on an idle database, 11 s on a cold open). It used to share the database with the
  // other two seats' ranked reads (from 1.5 s) and the three 1,000-row seat reads behind the sub-tab
  // counts (from 0 s), and finished last. Now the shown seat's ideas go first; the other seats' counts
  // and the full seat reads start the moment it answers (or fails), or after IDEAS_FIRST_MS at most.
  const shownBank = banks[isLane(q.get('lane')) ? q.get('lane') as Lane : 'ivan']
  const ideasSettled = !shownBank.loading || shownBank.items.length > 0
  useEffect(() => {
    if (!onIdeas || ((bankCounts || !cv2.ideas) && fullOn)) return
    const go = () => { if (cv2.ideas) setBankCounts(true); setFullOn(true) }
    if (ideasSettled) { go(); return }
    const t = setTimeout(go, IDEAS_FIRST_MS)
    return () => clearTimeout(t)
  }, [onIdeas, ideasSettled, cv2.ideas, bankCounts, fullOn])
  const magnets = useMagnetCounts()
  const xWaiting = useXWaiting()
  const registry = useLanes()
  const qLane: Lane = isLane(q.get('lane')) ? q.get('lane') as Lane : 'ivan'
  const legacyLane = q.get('lane') && registry.lanes.some(l => l.client_id === q.get('lane')) ? q.get('lane') as ContentLane : qLane
  // Review shows one seat at a time (Ivan 2026-10-15: no "All"): the last-picked seat, else Ivan. A saved or
  // linked 'all' falls back to Ivan.
  const [show, setShowState] = useState<Show>(() => { try { return deskSeatOf(localStorage.getItem(SHOW_KEY)) } catch { return 'ivan' } })
  const setShow = (s: Show) => { setShowState(s); try { localStorage.setItem(SHOW_KEY, s) } catch { /* private mode */ } }
  const deskOn = cv2.review && onNow && !magnetView && !allPosts
  // A linked date names the calendar's client. A draft can have its own lane.
  const who = q.get('who') ?? (onCal ? q.get('lane') : null)
  const [pick, setPick] = useState<Pick>(() => (isPick(who) ? who : savedPick()))
  useEffect(() => { if (onCal && isPick(who)) setPick(who) }, [onCal, who])
  const focusAsk = cv2.review && onNow ? q.get('focus') : null
  // Review focused on the pick (the landing above) shows Ivan's seat without writing it over the remembered one: only
  // this tab's state follows, so opening the pick's post does not flip the seat back for a frame.
  const pickFocus = deskOn && !!pickId && focusAsk === pickId
  // The held landing (?next=1) shows Ivan's seat the same way: this tab only, the remembered seat left as it was.
  const nextFocus = deskOn && q.get('next') === '1'
  useEffect(() => { if ((pickFocus || nextFocus) && show !== 'ivan') setShowState('ivan') }, [pickFocus, nextFocus]) // eslint-disable-line react-hooks/exhaustive-deps
  const seat: Lane = pickFocus || nextFocus || show === 'all' ? 'ivan' : show
  const seatPick = seat === 'ivan' ? pickCard : null
  // Keep the search origin distinct from the currently open result, including across phone takeovers.
  const searchLane = searching && isLane(who) ? who : qLane
  const [list, setList] = useState<{ origin: Lane; searching: boolean; lanes: Map<string, Lane> } | null>(null)
  const [selection, setSelection] = useState<{ route: URLSearchParams; pick: Pick; day: string | null } | null>(null)
  const onSelectedDay = useCallback((pick: Pick, day: string | null) => setSelection({ route: q, pick, day }), [q])
  const [dayOpen, setDayOpen] = useState<{ lane: Lane; keys: string[] } | null>(null)
  const phone = layout === 'phone'
  const draft = q.get('draft')
  const moveId = q.get('move')
  const go = useCallback((params: Record<string, string>, target = sub) => navigate(dHash('content', target, params)), [navigate, sub])
  // A move's day is the proposed target, separate from the day we should return to.
  const linkedDay = q.get(moveId ? 'returnDay' : 'day')
  const day = onCal && selection?.route === q && selection.pick === pick ? selection.day : linkedDay
  const dateContext = { ...(day ? { day } : {}), ...(onCal ? { who: pick } : {}) }
  const context = () => ({ ...dateContext, ...(searching ? { search: '1', who: searchLane } : {}), ...(view ? { view } : {}), ...(q.get('tab') ? { tab: q.get('tab')! } : {}), ...(q.get('section') ? { section: q.get('section')! } : {}), ...(q.get('insights') === '1' ? { insights: '1' } : {}), ...(q.has('lane') ? { lane: qLane } : {}) })
  const calendarReturn = { ...dateContext, ...(pick !== 'all' ? { lane: pick } : {}) }
  const close = () => go(onCal ? calendarReturn : { ...context(), ...(searching ? { lane: searchLane } : {}) })
  const setLane = (lane: Lane) => go({ ...context(), lane, ...(draft ? { draft } : {}) })
  const openDraft = (id: string, lane: Lane) => go({ ...context(), draft: id, lane }, 'now')
  const openFromDailyPlan = (id: string, lane: Lane) => go({ ...dateContext, draft: id, lane, ...(q.get('insights') === '1' ? { insights: '1' } : {}) }, 'plan')
  const openFromPlan = (id: string, lane: Lane, selectedDay?: string) => go({ ...dateContext, ...(selectedDay ? { day: selectedDay } : {}), draft: id, lane }, 'calendar')
  const openFromList = (id: string, lane: Lane, lanes: Map<string, Lane>) => {
    setList({ origin: searching ? searchLane : lane, searching, lanes })
    go({ ...context(), draft: id, lane, view: 'posts' }, 'now')
  }
  const days = useMemo(() => wallDays(now), [now])
  const items = useMemo(() => Object.fromEntries(LANES.map(l => [l, byDay(seatItems(data.seats[l].rows.filter(r => r.client_id !== undefined && laneOfRow(r) === l), l, data.queueRows, now))])) as Record<Lane, ReturnType<typeof byDay>>, [data.seats, data.queueRows, now])
  // Use the fast saved week until a full seat read has arrived; it never overrides a newer live seat.
  const rows = useMemo(() => LANES.flatMap(l => data.seats[l].loadedAt ? data.seats[l].rows : weekRead.rows.filter(r => laneOfRow(r) === l)), [data.seats, weekRead.rows])
  // Approve / Drop (run 39): saved verdicts from the database + this session's taps. A dropped draft leaves the list,
  // an approved one stays with a flag, an open strip holds its card's place and is not counted as work.
  const saved = useVerdicts()
  const judged = useJudged()
  const verdicts = useMemo(() => new Map([...saved.map].map(([id, v]) => [id, v.verdict])), [saved.map])
  // Review's model reads the steady rows: brain drafts stay in place while a refresh re-reads them (steadyRows.ts),
  // so the seat counts, the heading and the open post's "N of M" do not jump on every focus or write.
  const steady = useSteadyRows(rows)
  const modelShow: Show = cv2.review ? seat : show
  const nowModel = useMemo(() => buildNow(steady.rows, { now, show: modelShow, pending, blocks: data.blocks, verdicts, judged, includeBoard: deskOn }), [steady.rows, now, modelShow, pending, data.blocks, verdicts, judged, deskOn, boardVersion])
  const allNow = useMemo(() => buildNow(steady.rows, { now, pending, blocks: data.blocks, verdicts, judged, includeBoard: deskOn }), [steady.rows, now, pending, data.blocks, verdicts, judged, deskOn, boardVersion])
  const deskQueue = useMemo(() => {
    if (!deskOn) return null
    const desk = deskModel(nowModel, now, seatPick?.draft.id ?? null)
    return desk.board.some(c => c.r.id === draft) ? desk.board.map(c => c.r.id) : desk.queue
  }, [deskOn, nowModel, now, draft, seatPick])
  // A link into Review that names a seat (?lane=, an idea's or the plan's "Open Review") opens on it; a
  // Content Brain "Up next" (?focus=) opens on its draft's seat. Anything else keeps the remembered seat.
  const laneParam = q.get('lane')
  const focusLane = focusAsk ? laneOfRow(steady.rows.find(r => r.id === focusAsk) ?? { client_id: 'none' }) : null
  useEffect(() => { if (deskOn && isLane(laneParam) && laneParam !== show) setShow(laneParam) }, [laneParam, deskOn]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (deskOn && focusLane && focusLane !== show && !pickFocus) setShow(focusLane) }, [focusAsk, focusLane, deskOn]) // eslint-disable-line react-hooks/exhaustive-deps
  const pickSeat = (l: Lane) => { setShow(l); go({ ...dateContext, lane: l }, 'now') }
  const review = reviewCounts(allNow, now)
  const reading = LANES.some(l => !data.seats[l].loadedAt && !data.seats[l].error) || LANES.some(l => magnets[l] === undefined)
  const magnetLanes = LANES.filter(l => (magnets[l] ?? 0) > 0)
  const needs = allNow.ids.length + magnetLanes.reduce((n, l) => n + (magnets[l] ?? 0), 0)
  const failed = data.failed + (sub === 'ideas' ? LANES.filter(l => banks[l].error).length : 0)
  useReportFailed('content', failed)
  const refresh = useCallback(() => { weekRead.refresh(); data.refreshAll() }, [weekRead.refresh, data.refreshAll])
  const confirm = useDConfirm()
  const toast = useToast()
  const armIt = async (id: string) => {
    const r = data.seats.ivan.rows.find(x => x.id === id)
    if (!r?.scheduled_at) return
    const at = new Date(r.scheduled_at)
    if (isPastSchedule(at.toISOString())) { toast.show({ tone: 'failed', message: 'That time has already passed. Pick a later time.' }); return }
    if (!await confirm({ title: 'Put this post on LinkedIn?', message: `The publisher posts this on ${warsawDayTime(at)} Warsaw.`, confirmText: 'Schedule it', verb: 'confirm' })) return
    try { const stored = await scheduleGuarded(id, at.toISOString(), r); toast.show(armedReceipt(at, stored)); refresh() }
    catch (e) { refresh(); toast.show({ message: dateUncertain(e) ? 'Could not confirm the schedule. Check the post before trying again.' : (e as { message?: unknown })?.message && typeof (e as { message?: unknown }).message === 'string' ? (e as { message: string }).message : 'Could not arm it.', tone: 'failed' }) }
  }
  // The open draft stays open behind the move sheet when it is on the same seat (2026-10-09).
  const onMove = (id: string, lane: Lane, target?: string) => go({ move: id, lane, who: pick, ...(target ? { day: target } : {}), ...(day ? { returnDay: day } : {}), ...(draft && lane === qLane ? { draft } : {}) }, 'calendar')
  const wallProps = { data, items, stuck: null, onOpen: openFromPlan, onMove, onArm: armIt, onDay: (lane: Lane, keys: string[]) => setDayOpen({ lane, keys }), now }
  const planIds = sub === 'plan' && draft ? rows.filter(r => waitsForReview(r) && laneOfRow(r) === qLane && !verdicts.has(r.id)).sort((a, b) => b.created_at.localeCompare(a.created_at)).map(r => r.id) : []
  const listLanes = allPosts && draft && list?.origin === searchLane && list.searching === searching && list.lanes.get(draft) === qLane ? list.lanes : null
  const queueIds = sub === 'plan' && draft ? planIds : allPosts ? [...(listLanes?.keys() ?? [])] : onCal ? [...items[qLane].values()].flat().filter(i => i.source === 'draft').sort((a, b) => a.at.localeCompare(b.at)).map(i => i.id) : deskQueue ?? nowModel.ids
  const titles = Object.fromEntries(rows.filter(r => queueIds.includes(r.id)).map(r => [r.id, titleOf(r)]))
  const pickDraft = (id: string) => {
    if (!queueIds.includes(id)) return
    if (onCal) return openFromPlan(id, qLane)
    if (sub === 'plan') return openFromDailyPlan(id, qLane)
    const lane = allPosts ? listLanes?.get(id) : nowModel.lanes.get(id)
    if (lane) openDraft(id, lane)
  }
  const window_ = draft ? <DraftWindow id={draft} lane={laneParam === null || isLane(laneParam) ? qLane : null} queue={queueIds} onPick={pickDraft} onClose={close} refresh={refresh} days={days} armed={data.armed} armedFailed={data.armedFailed} titles={titles} startInEdit={q.get('edit') === '1'} /> : null
  const moveRow = moveId && isLane(laneParam) ? data.seats[qLane].rows.find(r => r.id === moveId && r.client_id !== undefined && laneOfRow(r) === qLane) : null
  const move = moveRow ? <MovePanel key={`${moveId}:${q.get('day') ?? ''}`} r={moveRow} lane={qLane} first={days[0].key} seatRows={data.seats[qLane].rows} phone={phone} quickCommit initialPick={q.get('day')} onClose={() => go(draft ? { ...dateContext, lane: qLane, draft } : calendarReturn)} onDone={refresh} /> : null
  const clearMagnet = () => { const p = new URLSearchParams(q); p.delete('magnet'); navigate(dHash('content', sub, p)) }
  const legacy = (s: 'errors' | 'magnets' | 'queue' | 'strategy' | 'styles' | 'results') => <Legacy sub={s} lane={legacyLane} setLane={l => go({ ...context(), lane: l })} openDraft={(id, lane, ids) => openFromList(id, lane, new Map(ids.map(i => [i, lane])))} openId={draft} magnet={q.get('magnet')} clearMagnet={clearMagnet} phone={phone} land={view === 'posts' && !q.get('tab') ? (qLane === 'ivan' ? 'all' : 'internal_review') : errorsLanding(data.seats[qLane].rows, qLane, now, data.blocks, q.get('tab') === 'generating' ? 'generating' : 'errors')} />
  const calendarBody = <>
    <Calendar linkedDay={linkedDay} onSelectedDay={onSelectedDay} data={data} items={items} now={now} phone={phone} pick={pick} setPick={setPick} onOpen={openFromPlan} onMove={onMove} onArm={armIt} onDay={wallProps.onDay} onChanged={refresh} v2={cv2.calendar} magnetCount={magnetLanes.reduce((n, l) => n + (magnets[l] ?? 0), 0)} />
    {move}
  </>
  const stackRead = LANES.every(l => !!data.seats[l].loadedAt) ? { ...weekRead, source: 'live' as const, rows, settled: true, error: null } : weekRead
  const nowBody = <>
    {lanesV4 && <TodayNotes />}
    <div className="cn-now-tools"><a href={dHash('content', 'calendar', { ...dateContext, who: show })}>Calendar →</a><a href={dHash('content', 'now', { ...dateContext, lane: seat, view: 'posts' })}>All posts</a></div>
    {data.failed > 0 && <p className="cn-now-failed" role="alert">Could not read every client. <button type="button" onClick={refresh}>Retry</button></p>}
    {magnetLanes.length > 0 && <div className="cn-magnet-summary" aria-label="Lead magnets awaiting review"><span>Lead magnets to review</span>{magnetLanes.map(l => <a key={l} href={dHash('content', 'magnets', { lane: l })}>{LANE_NAME[l]} · {magnets[l]} →</a>)}</div>}
    <WeekStack week={nowModel} read={stackRead} show={show} setShow={setShow} now={now} openId={draft} onOpen={openDraft} onChanged={refresh} firstDay={days[0].key} seatRows={l => rows.filter(r => laneOfRow(r) === l)} nowView />
    <section className="cn-week-strip" aria-label="Upcoming week"><div className="cn-week-strip-head"><b>This week</b><a href={dHash('content', 'calendar', { ...dateContext, who: show })}>Calendar →</a></div><div className="cn-week-strip-days">{windowDays(now, 5).map(key => {
      const n = LANES.reduce((v, l) => v + (items[l].get(key)?.length ?? 0), 0)
      return <a key={key} href={dHash('content', 'calendar', { who: 'all', day: key })}><b>{dayWord(key, now)}</b><small>{dayDate(key).replace(/^\w+ /, '')}</small><span>{reading ? '…' : `${n} post${n === 1 ? '' : 's'}`}</span></a>
    })}</div></section>
  </>
  const deskBody = <>
    {lanesV4 && <TodayNotes />}
    {data.failed > 0 && <div className="cv2-banner cv2-banner-bad" role="alert"><span>Could not read every client.</span><button type="button" onClick={refresh}>Retry</button></div>}
    <ReviewDesk linkedDay={dateContext.day} week={nowModel} total={allNow} read={stackRead} boardRead={data.seats[seat]} show={seat} setShow={pickSeat} now={now} openId={draft} focusId={q.get('focus') ?? (q.get('idea') ? reviewLanding(steady.rows, qLane, q.get('idea')!) : null)}
      onOpen={openDraft} onEdit={(id, lane) => go({ ...context(), draft: id, lane, edit: '1' }, 'now')} onChanged={refresh}
      firstDay={days[0].key} seatRows={l => rows.filter(r => laneOfRow(r) === l)} rows={steady.rows} armed={data.armed} armedFailed={data.armedFailed} held={steady.held} today={seatPick} />
  </>
  let body: React.ReactNode
  // Brief 4 sub-tabs sit in the page's one scrolling column (the 24 edge), like Review and Calendar.
  const column = (n: React.ReactNode) => <div className="cn-split"><div className="cn-left" data-d-scroll>{n}</div></div>
  if (cardReading) body = column(<Skeleton lines={6} label="Reading today’s post" />)
  else if (sub === 'plan') {
    const plan = <>{route.sub === 'today' && <CardDoneLine card={today.card} />}<PlanV2 lane={qLane} setLane={lane => go({ lane }, 'plan')} verdicts={saved.map} showInsights={q.get('insights') === '1'}
      ivanRows={qLane === 'ivan' ? data.seats.ivan.rows : undefined} onRowsChanged={refresh} /></>
    body = window_ ? phone ? window_ : <div className="cn-split cn-open"><div className="cn-left" data-d-scroll>{plan}</div>{window_}</div> : column(plan)
  }
  else if (sub === 'ideas') body = cv2.ideas ? column(<Ideas banks={banks} phone={phone} lane={qLane} onLaneChange={lane => go({ lane }, 'ideas')} v2 />) : <Ideas banks={banks} phone={phone} lane={qLane} onLaneChange={lane => go({ lane }, 'ideas')} />
  else if (sub === 'brain') body = <Suspense fallback={<Skeleton lines={5} label="Reading the brain area" />}><div className="cn-now-tools"><a href={dHash('content', 'plan', qLane === 'ivan' ? { insights: '1' } : { lane: qLane, insights: '1' })}>← Plan insights</a></div><BrainArea lane={qLane} setLane={setLane} phone={phone} query={q} /></Suspense>
  else if (sub === 'results') body = view === 'analytics' ? legacy('results') : cv2.frame ? column(<Results lane={qLane} setLane={setLane} v2 />) : <Results lane={qLane} setLane={setLane} />
  else if (sub === 'x') {
    const x = <Suspense fallback={<Skeleton lines={8} label="Reading the X review" />}><XReviewPage layout={layout} route={route} navigate={navigate} embedded /></Suspense>
    body = cv2.frame ? column(x) : x
  }
  else if (sub === 'inputs') body = <Suspense fallback={<Skeleton lines={5} label="Reading outliers" />}><InputsPage lane={qLane} setLane={setLane} phone={phone} query={q} /></Suspense>
  else if (sub === 'magnets') body = cv2.lms ? column(<MagnetsV2 lane={qLane} setLane={l => go({ lane: l }, 'magnets')} phone={phone} magnet={q.get('magnet')} clearMagnet={clearMagnet} counts={magnets} />) : legacy('magnets')
  else if (sub === 'strategy' || sub === 'styles') body = legacy(sub)
  else if (sub === 'desk') body = <DeskPage layout={layout} navigate={navigate} />
  else if (onCal) body = phone && window_ ? window_ : <div className={`cn-split cn-cal-split${window_ ? ' cn-open' : ''}`}><div className="cn-left">{calendarBody}</div>{window_}</div>
  else {
    const desk = cv2.review && !magnetView && !allPosts
    const left = searching ? <PostSearch data={data} lane={searchLane} day={dateContext.day} state={search?.lane === searchLane ? search.state : EMPTY_SEARCH} update={state => setSearch({ lane: searchLane, state })} open={openFromList} /> : magnetView ? <><div className="cn-now-tools"><a href={dHash('content', 'now', { ...dateContext, lane: qLane })}>← Review</a></div>{legacy('magnets')}</> : allPosts ? <><div className="cn-now-tools"><a href={dHash('content', 'now', { ...dateContext, lane: qLane })}>← Review</a></div>{legacy('errors')}</> : desk ? deskBody : nowBody
    body = phone && window_ ? window_ : <div className={`cn-split${window_ ? ' cn-open' : ''}${desk ? ' cv2-split' : ''}`} data-wide={desk ? (wide ? 'yes' : 'no') : undefined}><div className={`cn-left${allPosts ? ' cn-left-legacy' : ''}`}>{left}</div>{window_}</div>
  }
  const title = sub === 'plan' ? 'Plan' : sub === 'brain' ? 'Patterns and benchmarks' : sub === 'ideas' ? 'Best ideas for your next post' : sub === 'results' ? 'Performance' : sub === 'strategy' ? (q.get('section') === 'direction' ? 'Strategy' : q.get('section') === 'this-week' ? 'Content brain' : 'Strategy') : sub === 'inputs' ? 'Outliers' : sub === 'x' ? 'X' : sub === 'magnets' ? 'Lead magnets' : sub === 'styles' ? 'Styles' : sub === 'desk' ? 'Content desk' : onCal ? 'Calendar' : searching ? 'Search posts' : allPosts ? 'All posts' : magnetView ? 'Lead magnets' : 'Review'
  const navLane = deskOn ? seat : onCal ? (pick === 'all' ? seat : pick) : searchLane
  return <div ref={presentation} className={`cn${cv2.frame ? ' cv2-frame' : ''}`} data-cv2-sub={cv2.frame ? sub : undefined}>{!(phone && (title === SUB_LABEL[sub] || (cv2.frame && sub === 'ideas'))) && <AnswerRow title={title} />}<SubNav on={sub} attention={needs > 0} lane={navLane} day={day} section={q.get('section')} v2={cv2.frame} failed={{ x: xWaiting.failed }} counts={{ now: reading && !weekRead.settled ? null : review.all, x: xWaiting.failed ? undefined : xWaiting.n, magnets: LANES.some(l => magnets[l] === undefined) ? null : LANES.reduce((n, l) => n + (magnets[l] ?? 0), 0) }} />{body}
    {dayOpen && <DayPanel lane={dayOpen.lane} keys={dayOpen.keys} items={items[dayOpen.lane]} onClose={() => setDayOpen(null)} onOpen={openFromPlan} onMove={onMove} onArm={armIt} onChanged={refresh} />}
  </div>
}
