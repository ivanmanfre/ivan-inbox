import { useCallback, useEffect, useMemo, useState } from 'react'
import { LiveBadge, useMotionStudio } from '../../../ds/motionStudio'
import { packsInWindow } from '../../../wb/sales/match'
import { reviewPattern } from '../../../lib/transcripts'
import type { PlaceProps } from '../../places'
import { dHash } from '../../route'
import { useReportFailed } from '../../shell/health'
import { AnswerRow } from '../../ui/AnswerRow'
import { DIcon } from '../../ui/icons'
import { Failed, Skeleton } from '../../ui/states'
import { CallsOnRecord } from './Calls'
import { filterRecordings, useArchiveFilters } from './archiveFilters'
import { Window } from './Window'
import { Schedule } from './Schedule'
import { SalesPulseStrip } from './SalesPulseStrip'
import { Segmented } from '../../../ds/Segmented'
import { filterFortnight, SalesFilter, tokenLine, useSalesTokens } from '../Filter'
import { nextCall, packIndex, readFortnight, throughLabel } from '../model'
import { OrbitHost } from '../OrbitHost'
import { EmailListsLink, EmailListsPage } from '../EmailLists'
import { CallResultsLink, CallResultsPage } from '../CallResults'
import { useSalesData } from '../useSalesData'
import { useSalesLive } from '../useSalesLive'
import { ARCHIVE_TABS, archiveTab, buildArchive, type ArchiveTab } from '../archive'
import '../sales.css'
import './sales4.css'

// D · SALES. Desktop: the next call (both clocks, Join, pack links) over the
// fortnight and the packs on file | calls on record | the call window (j / k).
// Phone: the plate, the fortnight, calls on record, packs; a call opens full
// page (`?call=`). Orbit is a tool in the answer row. Read only, all of it:
// the only things that leave are links (Join, packs) into new tabs.
// Hooks rule: every hook runs before any branch that returns.

const ORBIT = dHash('sales', 'orbit', { tenant: 'ivan', range: '30d' })

function relativeSync(at: number | null, nowMs: number): string {
  if (at == null) return 'Live'
  const sec = Math.max(0, Math.round((nowMs - at) / 1000))
  if (sec < 8) return 'Live · now'
  if (sec < 60) return `Live · ${sec}s`
  return `Live · ${Math.round(sec / 60)}m`
}

// The three sub-screens (Orbit, Email lists, Call results) take only `navigate` and `layout` and read none of
// the Sales data, so they are chosen BEFORE the data hooks run: SalesMain owns useSalesData + useSalesLive and
// mounts only on the Sales screen itself. (Hooks stay unconditional inside each component.)
export default function SalesPage(props: PlaceProps) {
  const { layout, route, navigate } = props
  const filters = useArchiveFilters()
  if (route.sub === 'orbit') return <OrbitHost navigate={navigate} layout={layout} />
  if (route.sub === 'email') return <EmailListsPage navigate={navigate} layout={layout} />
  if (route.sub === 'results') return <CallResultsPage navigate={navigate} />
  return <SalesMain {...props} filters={filters} />
}

function SalesMain({ layout, route, navigate, filters }: PlaceProps & { filters: ReturnType<typeof useArchiveFilters> }) {
  const motionEngine = useMotionStudio()
  const motion = motionEngine.dsLevel
  const data = useSalesData()
  const live = useSalesLive()
  const [clockMs, setClockMs] = useState(() => Date.now())
  useEffect(() => {
    const t = window.setInterval(() => setClockMs(Date.now()), 15_000)
    return () => window.clearInterval(t)
  }, [])
  const [rail, setRail] = useState<'schedule' | 'calls'>('schedule')
  const idx = useMemo(() => packIndex(data.packs), [data.packs])
  const f = useMemo(() => readFortnight(data.events, idx, data.calls, data.now), [data.events, idx, data.calls, data.now])
  const { lists, byId } = useMemo(() => buildArchive(data.calls), [data.calls])
  const want = route.query.get('call')
  const wanted = want ? byId.get(want) ?? null : null
  const seg = archiveTab(route.query.get('seg') ?? (want ? null : filters.segment.current), wanted)
  const pickedWeek = filters.segment.current === seg ? filters.pickedWeek : null
  const filteredQueue = useMemo(() => filterRecordings(lists[seg], filters.query, pickedWeek), [lists, seg, filters.query, pickedWeek])
  // A direct link can open a historical recording outside the active archive.
  // Show it alone instead of counting it as position zero in an unrelated list.
  const standalone = wanted && !filteredQueue.includes(wanted) && (layout === 'phone' || !lists[seg].includes(wanted))
  const queue = useMemo(() => standalone && wanted ? [wanted] : filteredQueue, [standalone, wanted, filteredQueue])
  const sendsRecorded = lists.sales.some(c => c.follow_up_sent === true)
  const pattern = useMemo(() => reviewPattern(lists.sales), [lists.sales])
  // Today's "This call didn't load": the address names a call the archive read does not hold.
  const missing = Boolean(want) && !wanted && data.state.calls === 'ok'
  const open = wanted && queue.includes(wanted) ? wanted : (layout === 'desktop' && !missing ? queue[0] ?? null : null)
  const [tokens, setTokens] = useSalesTokens()
  const shownF = useMemo(() => filterFortnight(f, tokens), [f, tokens])
  const shownEvents = useMemo(() => Object.values(shownF).flat().map(r => r.ev), [shownF])
  const packsIn = data.state.packs === 'ok' || data.packs.length > 0 ? packsInWindow(shownEvents, idx.slugs, idx.meta) : null
  const at = open ? queue.findIndex(c => c.id === open.id) + 1 : 0
  const go = useCallback((s: ArchiveTab, call?: string | null) => navigate(dHash('sales', null, call ? { seg: s, call } : { seg: s })), [navigate])
  const step = useCallback((d: 1 | -1) => {
    if (!at) return
    const i = at - 1 + d
    if (i >= 0 && i < queue.length) go(seg, queue[i].id)
  }, [at, queue, seg, go])
  const failedReads = (data.state.events === 'failed' ? 1 : 0) + (data.state.packs === 'failed' ? 1 : 0) + (data.state.calls === 'failed' ? 1 : 0)
  useReportFailed('sales', failedReads)

  const showReport = (id: string) => {
    const row = byId.get(id)
    if (row && !filteredQueue.includes(row)) {
      filters.setQuery('')
      filters.setPickedWeek(null)
    }
    navigate(dHash('sales', null, { call: id }))
  }

  const handleRefresh = () => {
    data.retry()
    void live.refresh()
  }

  // Primary tools stay clean; legacy Email & Orbit fold neatly into More ⋯ while preserving routes & links.
  const orbit = (
    <div className="sl5-tools">
      {(live.syncing || failedReads > 0) && (
        <LiveBadge
          label={live.syncing ? 'Syncing…' : relativeSync(live.syncedAt, clockMs)}
          syncing={live.syncing}
          error={failedReads > 0}
          pulseOn={motionEngine.pulseOn}
          speed={motionEngine.prefs.speed}
        />
      )}
      <CallResultsLink navigate={navigate} />
      <button type="button" className="sl5-icon-btn" onClick={handleRefresh} title="Refresh Sales data" aria-label="Refresh Sales">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M21 12a9 9 0 1 1-2.64-6.36" />
          <path d="M21 3v6h-6" />
        </svg>
      </button>
      <details className="sl5-more">
        <summary className="sl5-icon-btn" aria-label="More Sales tools" title="Email lists & Orbit">⋯</summary>
        <div className="sl5-more-menu">
          <EmailListsLink navigate={navigate} />
          <a href={ORBIT} className="sl-orbit" data-verb="open-orbit" onClick={e => { e.preventDefault(); navigate(ORBIT) }}><DIcon name="eye" /><span>Orbit</span></a>
        </div>
      </details>
    </div>
  )
  const n = nextCall(f)
  const through = throughLabel(data.week.to)
  const title = data.state.events === 'failed' && !data.events.length ? <>Could not read the calendar.</>
    : data.state.events === 'loading' ? <>Reading the calendar…</>
      : n ? (n.phase === 'running'
        ? <>On now: <mark>{n.name}</mark>, until {n.endWarsaw} Warsaw.</>
        : <>Next call: {n.name}, <b className="d-n">{n.day.split(' ')[0]} {n.warsaw}</b>.</>)
        : <>No calls booked through {through}.</>
  const savedLine = Object.entries(data.saved).filter(([, saved]) => saved).map(([key]) => key).join(', ')
  const answer = <AnswerRow title={title} sub={savedLine ? `Showing saved ${savedLine}.` : undefined} tools={orbit} />

  const soft = [
    data.state.events === 'failed' && data.events.length > 0 ? `The calendar refresh failed (${data.eventsError}); showing the last read.` : '',
    data.state.packs === 'failed' ? data.packs.length > 0 ? 'The packs refresh failed; showing the last read.' : 'The packs did not load, so a call reading "no pack yet" may have one.' : '',
    data.state.calls === 'failed' && data.events.length > 0 ? 'The call reports did not load, so past calls show no report yet.' : '',
  ].filter(Boolean).join(' ')
  const cal = data.state.events === 'failed' && !data.events.length
    ? <Failed what="the calendar" detail={`${data.eventsError} This is not an empty week, it is an unread one.`} onRetry={data.retry} />
    : data.state.events === 'loading' ? <Skeleton lines={5} label="Reading the calendar" />
      : <>
        {soft && <div className="sl-warn">{soft}<button type="button" data-verb="retry" onClick={data.retry}>Read again</button></div>}
        <Schedule f={f} shown={shownF} now={data.now} next={n} idx={idx} packs={packsIn} tools={<SalesFilter tokens={tokens} setTokens={setTokens} />} filtered={tokenLine(tokens)} clear={() => setTokens([])} report={showReport} packsFailed={data.state.packs === 'failed' && data.packs.length === 0} />
      </>

  const calls = (limit?: number) => (
    <CallsOnRecord filters={filters} filteredQueue={filteredQueue} lists={lists} state={data.state.calls} seg={seg} setSeg={s => go(s)} openId={open?.id ?? null}
      onOpen={id => go(seg, id)} now={data.now} onRetry={data.retry} limit={limit} />
  )

  if (layout === 'phone' && want && (open || missing)) {
    return (
      <div data-motion={motion} className="sl4 sl4-phone sl4-open" data-layout-v4="sales">
        <div className="sl-back">
          <button type="button" className="d-ib" aria-label="Back to Sales" onClick={() => navigate(dHash('sales', null, { seg }))}><DIcon name="back" /></button>
          <div><small>Calls on record</small><b>{at} of {queue.length}, {ARCHIVE_TABS.find(tab => tab.id === seg)?.label}</b></div>
        </div>
        <Window row={open} at={at} of={queue.length} onStep={step} layout="phone" missing={missing} sendsRecorded={sendsRecorded} pattern={pattern} />
      </div>
    )
  }

  if (layout === 'phone') {
    return (
      <div data-motion={motion} className="sl4 sl4-phone" data-layout-v4="sales">
        {answer}
        <SalesPulseStrip snap={live.snap} motionEngine={motionEngine} replayKey={0} navigate={navigate} />
        {cal}
        {calls(6)}
      </div>
    )
  }

  return (
    <div data-motion={motion} className="sl4 sl4-desktop" data-layout-v4="sales">
      {answer}
      <SalesPulseStrip snap={live.snap} motionEngine={motionEngine} replayKey={0} navigate={navigate} />
      <div className="sl4-desk" data-rail={rail}>
        <div className="sl4-rail-tabs"><Segmented markerId="sl4-rail" label="Sales rail" value={rail} options={[{ id:'schedule', label:'Schedule' }, { id:'calls', label:'Calls' }]} onChange={r => setRail(r as 'schedule' | 'calls')} /></div>
        <section className="sl4-cal" data-d-scroll>{cal}</section>
        <section className="sl4-mid">{calls()}</section>
        <section className="sl4-win"><Window row={open} at={at} of={queue.length} onStep={step} layout="desktop" missing={missing} sendsRecorded={sendsRecorded} pattern={pattern} motionEngine={motionEngine} /></section>
      </div>
    </div>
  )
}
