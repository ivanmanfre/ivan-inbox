// The two canvases. Desktop: bar, three seat squares, ONE list for the chosen seat and the
// conversation pane. Phone: the squares as a 3-up strip, the list; the conversation is its own page.
import type { RefObject } from 'react'
import type { PreReadHandle } from '../../exp/v2c/chat/usePreRead'
import type { FilterToken } from '../../lib/filterTokens'
import type { Thread } from '../../lib/inbox'
import { dmNumbers, type FrameCounts } from '../counts/useFrameCounts'
import type { Layout } from '../places'
import { SEATS, SEAT_NAME, type Seat } from '../seats'
import { usePull } from './usePull'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Empty, Failed, Skeleton } from '../ui/states'
import { Bar, BulkBar, Folders, Headline, Health, noDraftLine } from './Chrome'
import { ColumnBody, type Mode } from './Column'
import type { MenuAct } from './Menu'
import { spamCount, type DayOut, type SeatView } from './model'
import { SearchField, TokenBar } from './Search'
import { SeatSquares, type SquareStat } from './SeatSquares'
import { CameSignal } from './CameSignal'
import type { CameTag } from './signals'
import { ThreadPane } from './Thread'
import type { RowCtx } from './threadRows'
import type { DmsData } from './useDmsData'
import type { DmVerbs } from './verbs'
import type { WarmVerbs } from './warmVerbs'
import { useEdgeSwipeBack } from './useEdgeSwipeBack'
import { SearchV4 } from './v4/SearchV4'
import { ListHead, SeatSeg } from './v4/Chrome'
import { DesktopDmsV4, ListScroll, PhoneDmsV4 } from './v4/Layout'
import { GroupSeg, SeatChips } from './v4/Groups'
import { groupDef, type GroupDef, type Ownership, type SeatDef, type SeatKey, type SeatPick, type SeatSlot } from '../seatGroups'
import { Quiet } from './Row'

/** Grouped DMs (seatGroups): present when the grouping is on, null for the old one-tab-per-tenant layout. */
export type GroupedModel = {
  groups: GroupDef[]; pick: SeatPick; setPick: (p: SeatPick) => void
  /** The seats the pick shows, in order (All = every seat of the group). */
  blocks: SeatDef[]
  keyViews: Record<SeatKey, SeatView>
  /** Each seat's own activity; null = unknown (a split client with rows whose owner is not proven). */
  keyStats: Record<SeatKey, { days: DayOut[]; replied: number } | null>
  /** Where a row sits: its seat, or 'unresolved' for a split client's row whose owner is not proven. */
  slotOf: (t: Pick<Thread, 'prospect_id' | 'client_id'>) => SeatSlot | null
  own: Ownership; ownersFailed: boolean; state: 'loading' | 'registry' | 'fallback'
  /** The chips' and block heads' numbers per seat (FrameCounts.dmsKey, or this page's own list for a split client). */
  chipCounts: FrameCounts['dmsKey']
  /** Search hits for the shown seats. */
  matches: Thread[]
  /** Split clients whose seat numbers are not known now (ownership unread, an unproven row, or no full read yet),
   *  whatever chip is picked. */
  uncertain: Seat[]
  /** In a group's All: each split client's conversations whose owner is not proven, listed apart. */
  unassigned: Array<{ tenant: Seat; view: SeatView; matches: Thread[] }>
}

export type PageModel = {
  layout: Layout; mode: Mode; folder: string | null
  q: string; setQ: (s: string) => void; tokens: FilterToken[]; setTokens: (t: FilterToken[]) => void; searchRef: RefObject<HTMLInputElement | null>
  views: Record<Seat, SeatView>; stats: Record<Seat, { days: DayOut[]; replied: number }>; matches: Record<Seat, Thread[]>
  open: Thread | null; threadId: string | null; auto: boolean; threads: Thread[]; byId: ReadonlyMap<string, Thread>
  data: DmsData; counts: FrameCounts; verbs: DmVerbs; warmVerbs: WarmVerbs; now: number; fail: (m: string) => void; openWarm: (pid: string) => void
  busy: string | null; setBusy: (s: string | null) => void; checked: Set<string>; setChecked: (s: Set<string>) => void
  openThread: (t: Thread) => void; closeThread: () => void; ask: (t: Thread, i: 'ask' | 'draft') => void
  onMenu: (t: Thread, a: MenuAct) => void; staleN: number; pre: PreReadHandle
  staleBy: Record<Seat, Thread[]>; rowMore: (t: Thread) => void; refreshAll: () => void
  /** The stale drafts a verb on this thread may discard: its own seat's only (grouped), none while its owner is unproven. */
  staleFor: (t: Pick<Thread, 'prospect_id' | 'client_id'>) => Thread[]
  seat: Seat; setSeat: (s: Seat) => void; setFolder: (f: string | null) => void
  /** Came-back tags by person, and their Dismiss (today's came_back_dismiss + Undo). */
  came: ReadonlyMap<string, CameTag>; dismissCame: (pid: string, name: string) => Promise<void>
  /** Brief 4 (skin section `dms`): the v4 layouts. Read once per render in Dms(), above any branch. */
  v4: boolean
  /** Brief 4: the open thread registers its unsaved check here (SPEC-dms §3.4). */
  registerGuard: (f: (() => boolean) | null) => void
  /** Who writes our side, where a client has more than one LinkedIn seat (SwishDM). Undefined = the client's one name. */
  senderName: (t: Thread) => string | undefined
  grouped: GroupedModel | null
}

function rowCtx(m: PageModel): RowCtx {
  return { selected: m.open?.prospect_id ?? m.threadId, checked: m.checked, open: m.openThread, now: m.now, verbs: m.verbs, busy: m.busy, setBusy: m.setBusy, fail: m.fail, pre: m.pre, more: m.rowMore, came: m.came, v4: m.v4, senderName: m.senderName }
}

function Body({ m, seat }: { m: PageModel; seat: Seat }) {
  const d = m.data
  if (!d.threads.length && d.loading) return <Skeleton lines={6} label={`Reading ${SEAT_NAME[seat]}'s conversations`} />
  if (!d.threads.length && d.error) return <Failed what="the conversations" detail={d.error} onRetry={d.refreshAll} />
  return <ColumnBody seat={seat} view={m.views[seat]} mode={m.mode} matches={m.matches[seat]} c={rowCtx(m)} byId={m.byId}
    cameBack={d.cameBack} dropCameBack={d.dropCameBack} ownerEngagers={d.ownerEngagers} dropOwnerEngager={d.dropOwnerEngager} warm={d.warm} agent={d.agent} warmVerbs={m.warmVerbs} openWarm={m.openWarm} dated={d.dated.rows} upcoming={d.upcoming} scanDays={d.scanDays} stale={m.staleBy[seat]} toEmail={() => m.setFolder('email')}
    retry={{ warm: d.reloadWarm, came: d.reloadCame, owners: d.reloadOwners, upcoming: () => d.reloadDated(), agent: d.reloadAgent }} />
}

/** One block per shown seat, each exactly the seat's own column (same sections, same rows, same verbs);
 *  in All, a header names the seat above its block. Writes route by each row's own thread, never the tab. */
function GroupedBody({ m, g }: { m: PageModel; g: GroupedModel }) {
  const d = m.data
  if (!d.threads.length && d.loading) return <Skeleton lines={6} label="Reading the conversations" />
  if (!d.threads.length && d.error) return <Failed what="the conversations" detail={d.error} onRetry={d.refreshAll} />
  const many = g.blocks.length > 1 || g.unassigned.length > 0
  const isSplit = (t: Seat) => g.groups.flatMap(x => x.seats).filter(x => x.tenant === t).length > 1
  const block = (key: string, tenant: Seat, slot: SeatSlot, title: string, v: SeatView, matches: Thread[], opts: { who?: string; showOwners: boolean; note?: ReactNode; n: number | null; unknown?: boolean }) => {
    const split = isSplit(tenant)
    const keepPid = split ? (pid: string) => g.slotOf(m.byId.get(pid) ?? { prospect_id: pid, client_id: tenant }) === slot : undefined
    return <div key={key} className="dx-seatblock" data-seat-key={slot} data-seat={tenant}>
      {many && <div className="dx-seatblock-h" role="heading" aria-level={3}><b>{title}</b><span>{opts.n == null ? 'needs you unknown' : opts.n ? `${opts.n} need${opts.n === 1 ? 's' : ''} you` : 'nothing waiting'}</span></div>}
      {opts.note}
      <ColumnBody seat={tenant} seatKey={slot} who={opts.who} keepPid={keepPid} showOwners={opts.showOwners} unknown={opts.unknown}
        view={v} mode={m.mode} matches={matches} c={rowCtx(m)} byId={m.byId}
        cameBack={d.cameBack} dropCameBack={d.dropCameBack} ownerEngagers={d.ownerEngagers} dropOwnerEngager={d.dropOwnerEngager} warm={d.warm} agent={d.agent} warmVerbs={m.warmVerbs} openWarm={m.openWarm} dated={d.dated.rows} upcoming={d.upcoming} scanDays={d.scanDays}
        stale={slot === 'unresolved' ? [] : split ? m.staleBy[tenant].filter(t => g.slotOf(t) === slot) : m.staleBy[tenant]} toEmail={() => m.setFolder('email')}
        retry={{ warm: d.reloadWarm, came: d.reloadCame, owners: d.reloadOwners, upcoming: () => d.reloadDated(), agent: d.reloadAgent }} />
    </div>
  }
  return <>
    {g.blocks.map(b => {
      const split = isSplit(b.tenant)
      const unread = split && !g.own.known
      // A split client's seat with rows whose owner is not proven: its counts and "nothing waiting" are not known.
      const unknown = split && g.uncertain.includes(b.tenant)
      return block(b.key, b.tenant, b.key, b.full, g.keyViews[b.key], g.matches.filter(t => g.slotOf(t) === b.key), {
        who: b.isDefault ? undefined : b.name, showOwners: b.isDefault, n: unknown ? null : g.chipCounts[b.key]?.value?.needs ?? null, unknown,
        note: unread ? <Quiet>{g.ownersFailed ? 'Could not read which SwishDM conversations are whose. They are listed under “Seat not proven yet”, not here.' : 'Reading which conversations are whose…'}</Quiet> : undefined,
      })
    })}
    {g.unassigned.map(u => block(`unresolved:${u.tenant}`, u.tenant, 'unresolved', 'Seat not proven yet', u.view, u.matches, {
      who: 'this seat', showOwners: false, n: u.view.owner.length + u.view.drafted.length + u.view.nodraft.length,
      note: <Quiet>These conversations are not shown under a seat until the database proves whose they are (owner not read yet, or the records disagree).</Quiet>,
    }))}
  </>
}

/** The footer stat for a pick: one seat's line, or each seat's own line in All (never added). */
function GroupedFoot({ g }: { g: GroupedModel }) {
  return <div className="dx-foot" data-foot-seats={g.blocks.map(b => b.key).join(' ')}>
    {g.blocks.map((b, i) => { const st = g.keyStats[b.key]; const t = st?.days.at(-1); return <span key={b.key}>{i > 0 ? ' · ' : ''}{b.name}: {st ? <>replied 7d <b>{st.replied}</b>, today <b>{t?.msg ?? 0}</b> msgs <b>{t?.inv ?? 0}</b> inv</> : 'activity unknown until every conversation’s seat is proven'}</span> })}
  </div>
}

function Pane({ m, phone }: { m: PageModel; phone: boolean }) {
  const t = m.open
  if (!t) {
    if (m.threadId && m.data.loading) return <section className="dm-pane"><Skeleton lines={8} label="Opening the conversation" /></section>
    if (m.threadId) return <section className="dm-pane"><Empty title="This conversation is not in the list." reason="It may have been deleted from the seat, or it is not a conversation yet (nobody wrote back)." /></section>
    return <section className="dm-pane dm-pane-none"><Empty title="Pick a conversation." /></section>
  }
  const tag = m.came.get(t.prospect_id)
  const engagements = m.data.cameBack.rows.find(c => c.prospect_id === t.prospect_id)?.signals
  const reportOpens = m.data.reportOpens.rows.filter(r => r.prospect_id === t.prospect_id)
  // Keyed per conversation (Ivan 10-21, Diane O'Brien): no state of one thread's keys carries into another.
  return <ThreadPane key={t.prospect_id} t={t} senderName={m.senderName(t)} auto={m.auto} all={m.threads} phone={phone} verbs={m.verbs} now={m.now} onBack={m.closeThread} v4={m.v4} registerGuard={m.registerGuard} reading={!m.data.loadedAt && !m.data.fromCache}
    engagements={engagements} reportOpens={reportOpens}
    signal={tag ? <CameSignal tag={tag} onDismiss={() => m.dismissCame(t.prospect_id, t.prospect_name)} /> : null}
    onAsk={() => m.ask(t, 'ask')} onDraftStart={() => m.openThread(t)} onMenu={a => m.onMenu(t, a)} staleN={m.staleFor(t).length} pre={m.pre} reload={m.data.refreshAll} />
}

function squareStats(m: PageModel): Record<Seat, SquareStat> {
  const known = Boolean(m.data.loadedAt || m.data.fromCache)
  return Object.fromEntries(SEATS.map(s => [s, {
    replied: known ? m.stats[s].replied : null,
    today: m.stats[s].days.at(-1),
    extra: m.mode === 'search' ? `${m.matches[s].length} match${m.matches[s].length === 1 ? '' : 'es'}`
      : m.mode === 'email' ? `${m.views[s].emailWaiting.length} email waiting`
        : m.mode === 'spam' ? (s === 'ivan' ? 'no spam folder' : `${spamCount(m.views[s])} likely spam`) : null,
  }])) as Record<Seat, SquareStat>
}

export function DesktopDms({ m }: { m: PageModel }) {
  const [listOpen, setListOpen] = useState(false)
  useEffect(() => setListOpen(false), [m.threadId])
  const s = m.seat
  const g = m.grouped
  if (m.v4 && g) {
    const bulk = m.checked.size > 0
    const gd = groupDef(g.groups, g.pick.group)
    return <DesktopDmsV4 seat={s} listOpen={listOpen} closeList={() => setListOpen(false)} replied={null} today={undefined}
      foot={<GroupedFoot g={g} />} groupsState={g.state}
      headline={<Headline mode={m.mode} views={m.views} counts={m.counts} noSub groups={g.groups} tools={<>
        <button type="button" className="d-btn dx-list-trigger" aria-label="Conversations" title="Conversations" aria-haspopup="dialog" aria-expanded={listOpen} onClick={() => setListOpen(v => !v)}>Conversations ▾</button>
        <GroupSeg groups={g.groups} pick={g.pick} setPick={g.setPick} needs={dmNumbers(m.counts, 'needs')} />
        <span className="dx-grow" />
        {noDraftLine(m.views) && <span className="dx-nodraft">{noDraftLine(m.views)}</span>}
        <SearchV4 ref={m.searchRef} q={m.q} setQ={m.setQ} reach={m.data.threads.length || null} />
      </>} />}
      head={<>
        <SeatChips group={gd} pick={g.pick} setPick={g.setPick} byKey={g.chipCounts} ownersKnown={g.own.known} ownersFailed={g.ownersFailed} />
        {bulk
          ? <BulkBar checked={m.checked} byId={m.byId} clear={() => m.setChecked(new Set())} onDiscard={ts => { void m.verbs.bulkDiscard(ts, 'The selected drafts.').then(() => m.setChecked(new Set())) }} />
          : <ListHead pick={m.folder ?? ''} folders={<Folders v4 folder={m.folder} setFolder={m.setFolder} views={m.views} />} filter={<TokenBar tokens={m.tokens} setTokens={m.setTokens} />} />}
      </>}
      health={<div className="dx-health"><Health data={m.data} /></div>}
      list={<ListScroll key={`${g.pick.group}:${g.pick.seat}:${m.folder ?? ''}:${m.mode}`}><GroupedBody m={m} g={g} /></ListScroll>}
      pane={<Pane m={m} phone={false} />} />
  }
  if (m.v4) {
    const bulk = m.checked.size > 0
    const sq = squareStats(m)
    return <DesktopDmsV4 seat={s} listOpen={listOpen} closeList={() => setListOpen(false)} replied={sq[s].replied} today={sq[s].today}
      headline={<Headline mode={m.mode} views={m.views} counts={m.counts} noSub tools={<>
        <button type="button" className="d-btn dx-list-trigger" aria-label="Conversations" title="Conversations" aria-haspopup="dialog" aria-expanded={listOpen} onClick={() => setListOpen(v => !v)}>Conversations ▾</button>
        <SeatSeg seat={s} pick={m.setSeat} needs={dmNumbers(m.counts, 'needs')} drafts={dmNumbers(m.counts, 'drafts')} stats={sq} />
        <span className="dx-grow" />
        {noDraftLine(m.views) && <span className="dx-nodraft">{noDraftLine(m.views)}</span>}
        <SearchV4 ref={m.searchRef} q={m.q} setQ={m.setQ} reach={m.data.threads.length || null} />
      </>} />}
      head={bulk
        ? <BulkBar checked={m.checked} byId={m.byId} clear={() => m.setChecked(new Set())} onDiscard={ts => { void m.verbs.bulkDiscard(ts, 'The selected drafts.').then(() => m.setChecked(new Set())) }} />
        : <ListHead pick={m.folder ?? ''} folders={<Folders v4 folder={m.folder} setFolder={m.setFolder} views={m.views} />} filter={<TokenBar tokens={m.tokens} setTokens={m.setTokens} />} />}
      health={<div className="dx-health"><Health data={m.data} /></div>}
      list={<ListScroll key={`${s}:${m.folder ?? ''}:${m.mode}`}><Body m={m} seat={s} /></ListScroll>}
      pane={<Pane m={m} phone={false} />} />
  }
  return (
    <div className="dm-page dm-desk">
      <Headline mode={m.mode} views={m.views} counts={m.counts} tools={<SearchField ref={m.searchRef} q={m.q} setQ={m.setQ} reach={m.data.threads.length || null} />} />
      <Bar folder={m.folder} setFolder={m.setFolder} views={m.views} tokens={m.tokens} setTokens={m.setTokens} data={m.data} />
      <BulkBar checked={m.checked} byId={m.byId} clear={() => m.setChecked(new Set())} onDiscard={ts => { void m.verbs.bulkDiscard(ts, 'The selected drafts.').then(() => m.setChecked(new Set())) }} />
      <SeatSquares seat={s} pick={m.setSeat} needs={dmNumbers(m.counts, 'needs')} drafts={dmNumbers(m.counts, 'drafts')} stats={squareStats(m)} />
      <div className="dm-grid4">
        <section className="dm-col dm-list" aria-label={`${SEAT_NAME[s]}'s conversations`} data-seat={s}>
          <div className="dm-colscroll"><Body m={m} seat={s} /></div>
        </section>
        <Pane m={m} phone={false} />
      </div>
    </div>
  )
}

export function PhoneDms({ m }: { m: PageModel }) {
  // Hooks first: the edge swipe-back sits above the thread/list early return.
  const threadRef = useRef<HTMLDivElement>(null)
  useEdgeSwipeBack(threadRef, Boolean(m.threadId), m.closeThread)
  if (m.threadId) return <div ref={threadRef} className={`dm-page dm-phone dm-phone-thread${m.v4 ? ' dx-phone' : ''}`} data-v4-guard={m.v4 ? '' : undefined}><Pane m={m} phone /></div>
  const s = m.seat
  const st = m.stats[s]
  const today = st.days.at(-1)
  const g = m.grouped
  if (m.v4 && g) {
    const gd = groupDef(g.groups, g.pick.group)
    return <PhoneDmsV4 seat={s} groupsState={g.state}
      headline={<Headline phone mode={m.mode} views={m.views} counts={m.counts} groups={g.groups} />}
      seats={<>
        <GroupSeg phone groups={g.groups} pick={g.pick} setPick={g.setPick} needs={dmNumbers(m.counts, 'needs')} />
        <SeatChips group={gd} pick={g.pick} setPick={g.setPick} byKey={g.chipCounts} ownersKnown={g.own.known} ownersFailed={g.ownersFailed} />
      </>}
      stat={<div className="dm-pstat"><span className="dm-pstat-t"><GroupedFoot g={g} /></span><Health data={m.data} /></div>}
      search={<div className="dm-psearch"><SearchField ref={m.searchRef} q={m.q} setQ={m.setQ} reach={m.data.threads.length || null} phone /><TokenBar tokens={m.tokens} setTokens={m.setTokens} /></div>}
      folders={<Folders v4 folder={m.folder} setFolder={m.setFolder} views={m.views} phone />}
      bulk={<BulkBar checked={m.checked} byId={m.byId} clear={() => m.setChecked(new Set())} onDiscard={ts => { void m.verbs.bulkDiscard(ts, 'The selected drafts.').then(() => m.setChecked(new Set())) }} />}
      list={<PullList onRefresh={m.refreshAll}><GroupedBody m={m} g={g} /></PullList>} />
  }
  if (m.v4) {
    const sq = squareStats(m)
    return <PhoneDmsV4 seat={s}
      headline={<Headline phone mode={m.mode} views={m.views} counts={m.counts} />}
      seats={<SeatSeg phone seat={s} pick={m.setSeat} needs={dmNumbers(m.counts, 'needs')} drafts={dmNumbers(m.counts, 'drafts')} stats={sq} />}
      stat={<div className="dm-pstat"><span className="dm-pstat-t">replied 7d <b>{st.replied}</b> · today <b>{today?.msg ?? 0}</b> msgs <b>{today?.inv ?? 0}</b> inv · </span><Health data={m.data} /></div>}
      search={<div className="dm-psearch"><SearchField ref={m.searchRef} q={m.q} setQ={m.setQ} reach={m.data.threads.length || null} phone /><TokenBar tokens={m.tokens} setTokens={m.setTokens} /></div>}
      folders={<Folders v4 folder={m.folder} setFolder={m.setFolder} views={m.views} phone />}
      bulk={<BulkBar checked={m.checked} byId={m.byId} clear={() => m.setChecked(new Set())} onDiscard={ts => { void m.verbs.bulkDiscard(ts, 'The selected drafts.').then(() => m.setChecked(new Set())) }} />}
      list={<PullList onRefresh={m.refreshAll}><Body m={m} seat={s} /></PullList>} />
  }
  return (
    <div className="dm-page dm-phone">
      <Headline phone mode={m.mode} views={m.views} counts={m.counts} />
      <SeatSquares phone seat={s} pick={m.setSeat} needs={dmNumbers(m.counts, 'needs')} drafts={dmNumbers(m.counts, 'drafts')} stats={squareStats(m)} />
      <div className="dm-pstat"><span className="dm-pstat-t">replied 7d <b>{st.replied}</b> · today <b>{today?.msg ?? 0}</b> msgs <b>{today?.inv ?? 0}</b> inv · </span><Health data={m.data} /></div>
      <div className="dm-psearch"><SearchField ref={m.searchRef} q={m.q} setQ={m.setQ} reach={m.data.threads.length || null} phone /><TokenBar tokens={m.tokens} setTokens={m.setTokens} /></div>
      <Folders folder={m.folder} setFolder={m.setFolder} views={m.views} phone />
      <BulkBar checked={m.checked} byId={m.byId} clear={() => m.setChecked(new Set())} onDiscard={ts => { void m.verbs.bulkDiscard(ts, 'The selected drafts.').then(() => m.setChecked(new Set())) }} />
      <section className="dm-col dm-list" aria-label={`${SEAT_NAME[s]}'s conversations`} data-seat={s}>
        <PullList onRefresh={m.refreshAll}><Body m={m} seat={s} /></PullList>
      </section>
    </div>
  )
}

/** Phone: pull the list down at the top to re-read it (today's pull-to-refresh on the DMs list). */
function PullList({ onRefresh, children }: { onRefresh: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const ptr = usePull(ref, onRefresh)
  return (
    <div className="dm-plist" ref={ref}>
      <div className="dm-ptr" style={{ height: ptr.pull }} aria-live="polite">{ptr.refreshing ? 'Reading…' : ptr.pull >= ptr.trigger ? 'Release to refresh' : ptr.pull > 0 ? 'Pull to refresh' : ''}</div>
      {children}
    </div>
  )
}
