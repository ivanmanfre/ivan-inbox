// D · DMs. Three seat columns + the open conversation (desktop); one seat list with seat tiles and
// the conversation as its own page (phone). Every hook runs before any branch (09-09 rule).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { usePreRead } from '../../exp/v2c/chat/usePreRead'
import { applyThreadTokens, readTokens, writeTokens, type FilterToken } from '../../lib/filterTokens'
import { eventTime, isConversation, searchThreads, type Thread } from '../../lib/inbox'
import { subjectForThread } from '../../wb/ask/askAbout'
import { dmNumbers, useFrameCounts } from '../counts/useFrameCounts'
import type { PlaceProps } from '../places'
import { dHash } from '../route'
import { ALL_SEATS, seatOf, type Seat } from '../seats'
import { isHiddenClient } from '../../lib/hiddenClients'
import { useFrame } from '../shell/frame'
import { pickSeat, readSeat, writeSeat } from './SeatSquares'
import { ALL_FALLBACK_GROUPS, ALL_SEAT_KEYS, groupDef, groupOf, groupSum, isSplitTenant, pickSeats, pickToStored, resolvePick, seatKeyOf, tenantOf, threadStart, type GroupKey, type SeatKey, type SeatPick, type SeatSlot } from '../seatGroups'
import { useSeatGroups } from '../useSeatGroups'
import { nextNeedsYouIn } from './next'
import { useReportFailed } from '../shell/health'
import { handOffToClaude } from '../ui/claudeHandoff'
import { DmAsks } from './asks'
import type { Mode } from './Column'
import { DesktopDms, PhoneDms, type PageModel } from './Layouts'
import type { MenuAct } from './Menu'
import { needsCount, outByDay, replied7d, seatView } from './model'
import { copyText } from './Thread'
import { useDmsData } from './useDmsData'
import { useDmVerbs } from './verbs'
import { needsRows, nextNeedsYou } from './next'
import { AgentOnlySheet, WarmSheet } from './Warm'
import { useWarmVerbs } from './warmVerbs'
import { RowMenu } from './RowMenu'
import { cameTags, withViewTags } from './signals'
import { useToast } from '../ui/toast'
import { rowsOnScreen, useDmKeys } from './useDmKeys'
import { KeySheet } from './KeySheet'
import { useDCommands } from '../shell/commands'
import type { WbCommand } from '../../exp/v2c/commandSource'
import { useSkin } from '../../ds/useSkin'
import './dms.css'
import './dms-thread.css'
import './dms-more.css'
import './dms-calm.css'
import './dms-bubbles.css'
import './dms-seats.css'
import './v4/dms-v4.css'
import './phone-ox.css'

const PICK_KEY = 'd.dms.pick.v2'
function readPick(): string | null { try { return localStorage.getItem(PICK_KEY) } catch { return null } }
function writePick(p: SeatPick) { try { localStorage.setItem(PICK_KEY, pickToStored(p)) } catch { /* private mode: this session only */ } }

export default function DmsPage(props: PlaceProps) {
  return <DmAsks><Dms {...props} /></DmAsks>
}

function Dms({ layout, route, navigate }: PlaceProps) {
  const data = useDmsData()
  const counts = useFrameCounts()
  const frame = useFrame()
  const pre = usePreRead()
  const [q, setQ] = useState(() => route.query.get('q') ?? '')
  const [tokens, setTokensState] = useState<FilterToken[]>(() => readTokens('dms'))
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const searchRef = useRef<HTMLInputElement>(null)
  // Brief 4 (skin section `dms`). A plain value for the whole render: it only picks views at final returns.
  const v4 = useSkin('dms')
  // The unsaved reply/draft guard, owned by React under v4 (SPEC-dms §3.4; Brief's bridge stands down
  // while [data-v4-guard] is on the page). The open ThreadPane registers its dirty check here.
  const guard = useRef<(() => boolean) | null>(null)
  const prepareQuick = useRef<() => boolean>(() => true)
  const registerGuard = useCallback((f: (() => boolean) | null) => { guard.current = f }, [])
  useEffect(() => { const i = window.setInterval(() => setNow(Date.now()), 60_000); return () => window.clearInterval(i) }, [])
  useEffect(() => { setNow(Date.now()) }, [data.loadedAt])

  const setTokens = useCallback((t: FilterToken[]) => { setTokensState(t); writeTokens('dms', t) }, [])
  const refreshCounts = counts.refresh
  // Step 8 (#9): set further down each render, once the views and the open thread are known.
  const advance = useRef<(t: Thread) => string | null>(() => null)
  const needsOrder = useRef<{ pid: string; ids: string[] } | null>(null)
  const seatNameRef = useRef<(t: Thread) => string | null>(() => 'Jonathan')
  // A verb that names the conversations it wrote re-reads those (plus a changed-since sweep); with no ids it
  // takes the whole view, as every verb did before 2026-12-12 (N1). The verb table is in verbs.ts.
  const ctx = useMemo(() => ({ swishdmSeatName: (t: Thread) => seatNameRef.current(t), prepareQuickDiscard: () => prepareQuick.current(),
    refresh: (pids?: readonly string[]) => { if (pids && pids.length) data.refreshChanged(pids); else data.refreshList(); data.reloadCame(); refreshCounts('dms') },
    patch: data.patch, solved: data.solved.setLocal, dated: data.reloadDated, advance: (t: Thread) => advance.current(t) }),
    [data.refreshList, data.refreshChanged, data.reloadCame, data.patch, data.solved.setLocal, data.reloadDated, refreshCounts]) // eslint-disable-line react-hooks/exhaustive-deps
  const verbs = useDmVerbs(ctx)
  const toast = useToast()
  const fail = useCallback((message: string) => { toast.show({ message, tone: 'failed' }) }, [toast])
  const warmAfter = useCallback(() => { data.reloadWarm(); data.reloadAgent(); ctx.refresh() }, [data.reloadWarm, data.reloadAgent, ctx]) // eslint-disable-line react-hooks/exhaustive-deps
  const warmVerbs = useWarmVerbs(warmAfter)

  const folder = route.query.get('folder')
  // A query or filter chip always searches, in any folder (it used to be ignored inside Email and Likely spam).
  const mode: Mode = q.trim() || tokens.length ? 'search' : folder === 'spam' ? 'spam' : folder === 'email' ? 'email' : 'conversations'
  const threadId = route.query.get('thread')
  // One seat at a time: the link's ?seat=, else the remembered pick, else the seat with most Needs you.
  const [stored, setStored] = useState<Seat | null>(readSeat)
  // Grouped (seatGroups, on by default): a group tab (Ivan · SwishDM · ARCH · RISE) and, inside it, All or
  // one LinkedIn seat. Old ?seat= links and the remembered old tab open their seat's chip.
  const sgBase = useSeatGroups()
  const grouped = sgBase.on && v4
  const [storedPick, setStoredPick] = useState<string | null>(readPick)
  const needsN = dmNumbers(counts, 'needs')
  const threads = data.threads
  // A HIDDEN CLIENT'S CONVERSATION STAYS REACHABLE (src/lib/hiddenClients.ts). Its chip is not in the tabs, but while one
  // of its conversations needs you, its group is added after the others, so a late reply is never lost.
  const hiddenWaiting = useMemo(() => ALL_SEATS.filter(s => isHiddenClient(s) && seatView(threads, s, now).owner.length > 0), [threads, now])
  const sg = useMemo(() => {
    const extra = ALL_FALLBACK_GROUPS.filter(g => !sgBase.groups.some(x => x.key === g.key) && g.seats.some(x => hiddenWaiting.includes(x.tenant)))
    return extra.length ? { ...sgBase, groups: [...sgBase.groups, ...extra] } : sgBase
  }, [sgBase, hiddenWaiting])
  const busiest = sg.groups.reduce<{ g: GroupKey; n: number }>((best, g) => { const n = groupSum(g, needsN) ?? -1; return n > best.n ? { g: g.key, n } : best }, { g: sg.groups[0]?.key ?? 'ivan', n: -1 }).g
  const byId = useMemo(() => new Map(threads.map(t => [t.prospect_id, t])), [threads])
  // Where each conversation sits: its LinkedIn seat, or 'unresolved' (a SwishDM row whose owner is not proven).
  const own = sg.own
  const slots = useMemo(() => new Map(threads.map(t => [t.prospect_id, seatKeyOf({ client_id: t.client_id, prospect_id: t.prospect_id, startedAt: threadStart(t) }, own, sg.groups)] as const)), [threads, own, sg.groups])
  const slotOf = useCallback((t: Pick<Thread, 'prospect_id' | 'client_id'>): SeatSlot | null => slots.get(t.prospect_id) ?? seatKeyOf(t, own, sg.groups), [slots, own, sg.groups])
  // The approve copy names the SwishDM seat only when its owner is proven (else "the SwishDM LinkedIn sender").
  // Grouped or not: the sender is named by the thread's proven owner, never by the layout.
  seatNameRef.current = (t: Thread) => {
    const k = slotOf(t)
    return k && k !== 'unresolved' ? sg.groups.flatMap(g => g.seats).find(x => x.key === k)?.name ?? null : null
  }
  // SwishDM is two people behind one client, so the pane names the thread's own. Other seats keep their one name.
  const senderName = (t: Thread) => seatOf(t.client_id) === 'swishdm' ? seatNameRef.current(t) ?? 'SwishDM' : undefined
  // The remembered pick, else the remembered old tab (a seat key, passed straight through), else the busiest group.
  const stickPick: SeatPick = resolvePick(sg.groups, route.query.get('seat'), route.query.get('group'), storedPick ?? stored, busiest)
  // A link to a thread (or a warm card) opens where that thread is: the current view when it already shows it,
  // else its own group's All. Never an unrelated group's list beside it.
  const linked = byId.get(route.query.get('thread') ?? '') ?? byId.get(route.query.get('warm') ?? '')
  const linkedSlot = grouped && linked ? slotOf(linked) : null
  const shows = (p: SeatPick, sl: SeatSlot) => {
    const g = groupDef(sg.groups, p.group)
    if (!g) return false
    if (sl === 'unresolved') return p.seat === 'all' && g.seats.some(x => x.tenant === seatOf(linked?.client_id))
    return g.seats.some(x => x.key === sl) && (p.seat === 'all' || p.seat === sl)
  }
  const pick: SeatPick = linkedSlot && linked && !shows(stickPick, linkedSlot)
    ? resolvePick(sg.groups, null, linkedSlot === 'unresolved' ? groupOf(seatOf(linked.client_id) ?? 'ivan') : groupOf(linkedSlot), null, busiest)
    : stickPick
  const blocks = grouped ? pickSeats(sg.groups, pick) : []
  const seat = grouped ? (blocks[0]?.tenant ?? 'ivan') : pickSeat(route.query.get('seat'), stored, needsN)
  const views = useMemo(() => Object.fromEntries(ALL_SEATS.map(s => [s, seatView(threads, s, now, data.scanDays, data.interestRanks, data.strangers.rows)])) as Record<Seat, ReturnType<typeof seatView>>, [threads, now, data.scanDays, data.interestRanks, data.strangers.rows])
  // One view per LinkedIn seat. A one-seat tenant reuses its tenant view; a split tenant (SwishDM) is cut
  // by owner (operator_seat_owned_prospects), the strangers by the seat their detector wrote.
  const keepOf = useCallback((k: SeatSlot) => (t: Thread) => slotOf(t) === k, [slotOf])
  // Strangers carry the seat their detector wrote; a row with none on a split client is the default seat's only
  // when that seat's detector is the one that writes no seat (Jonathan's writes 'swishdm').
  const strangerKeep = useCallback((k: SeatSlot, tenant: Seat) => (x: { seat?: string | null }) => {
    const def = sg.groups.flatMap(g => g.seats).find(d => d.key === k)
    if (k === 'unresolved') return x.seat != null && x.seat !== '' && x.seat !== tenant && !sg.groups.some(g => g.seats.some(d => d.key === x.seat))
    return def?.isDefault ? (x.seat == null || x.seat === '' || x.seat === tenant) : x.seat === k
  }, [sg.groups])
  const keyViews = useMemo(() => Object.fromEntries(ALL_SEAT_KEYS.map(k => {
    const tenant = tenantOf(k)
    if (!grouped || !isSplitTenant(sg.groups, tenant)) return [k, k === tenant ? views[tenant] : seatView([], tenant, now)]
    return [k, seatView(threads, tenant, now, data.scanDays, data.interestRanks, data.strangers.rows, keepOf(k), strangerKeep(k, tenant))]
  })) as Record<SeatKey, ReturnType<typeof seatView>>, [grouped, sg.groups, views, threads, now, data.scanDays, data.interestRanks, data.strangers.rows, keepOf, strangerKeep])
  // A split client's conversations whose owner is not proven: listed apart (group All only), never under a seat.
  const unassigned = useMemo(() => {
    if (!grouped) return {} as Partial<Record<Seat, ReturnType<typeof seatView>>>
    const out: Partial<Record<Seat, ReturnType<typeof seatView>>> = {}
    for (const tenant of ALL_SEATS) {
      if (!isSplitTenant(sg.groups, tenant) || !threads.some(t => seatOf(t.client_id) === tenant && slotOf(t) === 'unresolved')) continue
      out[tenant] = seatView(threads, tenant, now, data.scanDays, data.interestRanks, data.strangers.rows, keepOf('unresolved'), strangerKeep('unresolved', tenant))
    }
    return out
  }, [grouped, sg.groups, threads, now, data.scanDays, data.interestRanks, data.strangers.rows, slotOf, keepOf, strangerKeep])
  // The chips' numbers: the frame's per-seat number; a split client's seats are counted off this page's own list when
  // every one of its conversations has a proven seat (the same list the blocks draw), else unknown.
  const chipCounts = useMemo(() => Object.fromEntries(ALL_SEAT_KEYS.map(k => {
    const tenant = tenantOf(k), base = counts.dmsKey[k]
    if (isHiddenClient(tenant)) return [k, { value: { needs: needsCount(keyViews[k]), drafts: keyViews[k].drafted.length }, failed: false, at: base?.at ?? null }]
    if (!grouped || !isSplitTenant(sg.groups, tenant) || base?.value) return [k, base]
    // Only off a full live read (not the saved copy or the needs-you-first read).
    const ok = own.known && !unassigned[tenant] && threads.length > 0 && Boolean(data.loadedAt)
    return [k, ok ? { value: { needs: needsCount(keyViews[k]), drafts: keyViews[k].drafted.length }, failed: false, at: base?.at ?? null } : base]
  })) as typeof counts.dmsKey, [grouped, sg.groups, counts.dmsKey, own, unassigned, threads.length, keyViews, data.loadedAt])
  // Each seat's own activity line. Unknown (null) for every seat of a split client while any of its rows is unresolved.
  const keyStats = useMemo(() => Object.fromEntries(ALL_SEAT_KEYS.map(k => {
    const tenant = tenantOf(k), split = grouped && isSplitTenant(sg.groups, tenant)
    // Activity counts history: only off a full live read, and only while every row of the client has a proven seat.
    if (split && (unassigned[tenant] || !own.known || !threads.length || !data.loadedAt)) return [k, null]
    return [k, { days: outByDay(threads, tenant, now, split ? keepOf(k) : undefined), replied: replied7d(threads, tenant, now, split ? keepOf(k) : undefined) }]
  })) as Record<SeatKey, { days: ReturnType<typeof outByDay>; replied: number } | null>, [grouped, sg.groups, threads, now, keepOf, unassigned, own.known, data.loadedAt])
  const stats = useMemo(() => Object.fromEntries(ALL_SEATS.map(s => [s, { days: outByDay(threads, s, now), replied: replied7d(threads, s, now) }])) as PageModel['stats'], [threads, now])
  const matches = useMemo(() => {
    if (mode !== 'search') return { ivan: [], risedtc: [], arch: [] , swishdm: [], anna: [], leah: [] } as Record<Seat, Thread[]>
    const hits = applyThreadTokens(searchThreads(threads, q.trim()), tokens, now).sort((a, b) => eventTime(b.last).localeCompare(eventTime(a.last)))
    return Object.fromEntries(ALL_SEATS.map(s => [s, hits.filter(t => seatOf(t.client_id) === s)])) as Record<Seat, Thread[]>
  }, [mode, threads, q, tokens, now])
  // Today's StaleBar set, per seat (lane-scoped): drafts answering a message he already replied to.
  const staleBy = useMemo(() => Object.fromEntries(ALL_SEATS.map(s => [s, threads.filter(t => isConversation(t) && !t.spam && t.draft !== null && t.draftStale && seatOf(t.client_id) === s)])) as Record<Seat, Thread[]>, [threads])
  const [rowMenu, setRowMenu] = useState<Thread | null>(null)
  // Desktop with no ?thread: the first conversation that needs you is shown (as the mock does), but it
  // was not opened by Ivan, so its read stamp is not written (`auto`).
  const sv = views[seat]
  const shownViews = grouped ? blocks.map(b => keyViews[b.key]) : [sv]
  const firstOf = (f: (v: typeof sv) => Thread | undefined) => shownViews.map(f).find(Boolean) ?? null
  const shownMatches = grouped ? blocks.flatMap(b => matches[b.tenant].filter(t => slotOf(t) === b.key)) : matches[seat]
  // The stale-draft set a verb may act on, for THIS thread's own seat: a split client's unresolved row gets none.
  const staleFor = (t: Pick<Thread, 'prospect_id' | 'client_id'>): Thread[] => {
    // A client this app does not know gets nothing (never another client's drafts).
    const tenant = seatOf(t.client_id)
    if (!tenant) return []
    if (!grouped || !isSplitTenant(sg.groups, tenant)) return staleBy[tenant]
    const k = slotOf(t)
    return k == null || k === 'unresolved' ? [] : staleBy[tenant].filter(x => slotOf(x) === k)
  }
  const autoOpen = threadId || layout !== 'desktop' ? null
    : mode === 'conversations' ? firstOf(v => v.owner[0] ?? v.drafted[0] ?? v.nodraft[0])
      : mode === 'spam' ? firstOf(v => v.spam[0])
        : mode === 'email' ? firstOf(v => v.emailWaiting[0])
          : mode === 'search' ? shownMatches[0] ?? null : null
  const open = threadId ? byId.get(threadId) ?? null : autoOpen
  prepareQuick.current = () => {
    if (guard.current?.()) return false
    // Keep the current pane mounted while this write runs, including text typed during the request.
    if (autoOpen) {
      const next = new URLSearchParams(route.query)
      next.set('thread', autoOpen.prospect_id)
      navigate(dHash('dms', null, next))
    }
    return true
  }

  // After Send, Discard, Later or Solved on the open thread: open the next Needs you thread on the same
  // seat, then the next seat. Only when that thread is the one on screen and nothing unsaved is in it
  // (a typed reply stays where it is). Opening never sends.
  // The open thread's place in its seat's Needs you list, kept from the last render it was in it.
  const openSeat = open ? seatOf(open.client_id) : null
  const openKey = open && grouped ? slotOf(open) : null
  const openOrder = openKey && openKey !== 'unresolved' ? needsRows(keyViews[openKey]).map(r => r.prospect_id) : !grouped && openSeat ? needsRows(views[openSeat]).map(r => r.prospect_id) : null
  if (open && openOrder?.includes(open.prospect_id)) needsOrder.current = { pid: open.prospect_id, ids: openOrder }
  advance.current = (t: Thread) => {
    if (open?.prospect_id !== t.prospect_id || guard.current?.()) return null
    const before = needsOrder.current?.pid === t.prospect_id ? needsOrder.current.ids : undefined
    if (grouped) {
      // Same seat, then the rest of its group, then the other groups in tab order. Opening never sends.
      const k = slotOf(t)
      if (!k || k === 'unresolved') return null
      const order = sg.groups.flatMap(g => g.seats.map(x => x.key))
      const n = nextNeedsYouIn(order, x => keyViews[x], k, t, before)
      if (!n) return null
      const nk = slotOf(n)
      const next = new URLSearchParams(route.query)
      next.set('thread', n.prospect_id)
      next.delete('warm')
      if (nk && nk !== 'unresolved' && !blocks.some(b => b.key === nk)) {
        const np: SeatPick = { group: sg.groups.find(g => g.seats.some(x => x.key === nk))?.key ?? pick.group, seat: 'all' }
        writePick(np); setStoredPick(pickToStored(np)); next.delete('seat'); next.delete('group')
      }
      navigate(dHash('dms', null, next))
      return n.prospect_name
    }
    const n = nextNeedsYou(views, t, before)
    if (!n) return null
    const s = seatOf(n.client_id)
    const next = new URLSearchParams(route.query)
    next.set('thread', n.prospect_id)
    next.delete('warm')
    if (s && s !== seat) { writeSeat(s); setStored(s); next.delete('seat') }
    navigate(dHash('dms', null, next))
    return n.prospect_name
  }

  const failedN = (data.error ? 1 : 0) + (data.cameBack.failed ? 1 : 0) + (data.ownerEngagers?.failed ? 1 : 0) + (data.warm.failed ? 1 : 0) + (data.dated.failed ? 1 : 0) + (data.upcoming?.failed ? 1 : 0) + (data.strangers.failed ? 1 : 0)
  useReportFailed('dms', failedN)

  const openId = open?.prospect_id ?? null
  const go = useCallback((extra: Record<string, string | null>) => {
    // v4: leaving the open conversation (another thread, a close, a seat or a folder) asks first while
    // it holds an unsaved reply or draft edit. Same words as Brief's bridge guard. A warm card or a
    // query that keeps the thread never asks.
    const leaves = ('thread' in extra && (extra.thread ?? null) !== openId) || 'seat' in extra || 'group' in extra || 'folder' in extra
    if (v4 && leaves && guard.current?.() && !window.confirm('Discard the unsaved reply or draft changes and continue?')) return false
    const next = new URLSearchParams(route.query)
    for (const [k, v] of Object.entries(extra)) { if (v == null) next.delete(k); else next.set(k, v) }
    navigate(dHash('dms', null, next))
    return true
  }, [route.query, navigate, v4, openId])
  const openThread = useCallback((t: Thread) => go({ thread: t.prospect_id, warm: null }), [go])
  // `?warm=1` lands on the Warm signals section; `?warm=<prospect>` opens that card (today's deep link).
  const warm = route.query.get('warm')
  const openWarm = useCallback((pid: string) => go({ warm: pid }), [go])
  const closeWarm = useCallback(() => go({ warm: null }), [go])
  const warmFocused = useRef<string | null>(null)
  useEffect(() => {
    if (!warm || warmFocused.current === warm || !data.warm.loaded) return
    warmFocused.current = warm
    const el = warm === '1' ? document.getElementById('dm-warm') : document.querySelector(`[data-pid="${CSS.escape(warm)}"]`) ?? document.getElementById('dm-warm')
    el?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }, [warm, data.warm.loaded])
  const warmCard = warm && warm !== '1' ? data.warm.rows.find(w => w.prospect_id === warm) ?? null : null
  const agentOnlyCard = warm && warm !== '1' && !warmCard ? data.agent.cards.find(a => a.prospect_id === warm) ?? null : null
  const closeThread = useCallback(() => go({ thread: null }), [go])
  const toggleCheck = useCallback((id: string) => setChecked(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n }), [])

  const ask = useCallback((t: Thread, intent: 'ask' | 'draft') => {
    handOffToClaude({ subject: subjectForThread(t), intent })
    frame.setClaudeOpen(true)
  }, [frame])

  const onMenu = useCallback((t: Thread, a: MenuAct) => {
    if (a === 'spam') void verbs.spam(t)
    else if (a === 'not-spam') void verbs.notSpam(t)
    else if (a === 'delete-seat') void verbs.deleteSeat(t).then(ok => { if (ok) closeThread() })
    else if (a === 'select') toggleCheck(t.prospect_id)
    else if (a === 'stale-discard') { const st = staleFor(t); if (st.length) void verbs.discardStale(st) }
    else if (a === 'copy-thread') void copyText(`${location.origin}${location.pathname}${dHash('dms', null, { thread: t.prospect_id })}`)
  }, [verbs, closeThread, toggleCheck, staleFor])

  const [keysOpen, setKeysOpen] = useState(false)
  const selectMany = useCallback((ids: string[]) => setChecked(s => new Set([...s, ...ids])), [])
  const openKeys = useCallback(() => setKeysOpen(true), [])
  const pickSeatKey = useCallback((s: Seat) => { writeSeat(s); setStored(s); go({ seat: null, thread: null }) }, [go])
  // The pick is saved only after the unsaved-reply guard lets the page move (Cancel keeps the typed reply and the tab).
  const setPick = useCallback((p: SeatPick) => { if (go({ seat: null, group: null, thread: null })) { writePick(p); setStoredPick(pickToStored(p)) } }, [go])
  // Keys 1-4 pick a group, [ and ] walk All and its seats (grouped); 1-3 pick a seat (old layout).
  const pickNth = useCallback((i: number) => { const g = sg.groups[i]; if (g) setPick({ group: g.key, seat: 'all' }) }, [sg.groups, setPick])
  const cycleSeat = useCallback((dir: 1 | -1) => {
    const g = groupDef(sg.groups, pick.group)
    if (!g || g.seats.length < 2) return
    const ring: Array<SeatKey | 'all'> = ['all', ...g.seats.map(x => x.key)]
    setPick({ group: g.key, seat: ring[(ring.indexOf(pick.seat) + dir + ring.length) % ring.length] })
  }, [sg.groups, pick.group, pick.seat, setPick])
  useDmKeys({ searchRef, open, openThread, closeThread, toggleCheck, selectMany, openKeys, setSeat: v4 && !grouped ? pickSeatKey : undefined, pickNth: grouped ? pickNth : undefined, cycleSeat: grouped ? cycleSeat : undefined })
  // ⌘K rows for this page (today's CommandLayer: select all, clear, the shortcut sheet).
  useDCommands(useMemo<WbCommand[]>(() => [
    { id: 'dms.select-all', title: 'Select every conversation on screen', group: 'Select', icon: 'check', key: null, hint: 'Then Discard from the bar.', ready: true, run: () => selectMany(rowsOnScreen()) },
    { id: 'dms.select-none', title: 'Clear the selection', group: 'Select', key: null, hint: 'Nothing is changed.', ready: true, run: () => setChecked(new Set()) },
    { id: 'dms.keys', title: 'Keyboard shortcuts', group: 'Open', key: '?', hint: 'Every key on this page.', ready: true, run: openKeys },
  ], [selectMany, openKeys]))

  const came = useMemo(() => withViewTags(cameTags(data.cameBack.rows, now), data.viewSeen.rows, byId, now), [data.cameBack.rows, data.viewSeen.rows, byId, now])
  const dropCame = data.dropCameBack
  const dismissCame = useCallback((pid: string, name: string) => verbs.cameBackDismiss(pid, name, () => dropCame(pid)), [verbs, dropCame])
  const model: PageModel = {
    layout, mode, folder, q, setQ, tokens, setTokens, searchRef, views, stats, matches, open, threadId, auto: autoOpen !== null, threads, byId,
    data, counts, verbs, warmVerbs, fail, openWarm, now, busy, setBusy, checked, setChecked, openThread, closeThread, ask, onMenu, staleN: 0, staleBy, rowMore: setRowMenu, refreshAll: data.refreshAll, pre,
    came, dismissCame, seat, setSeat: (s: Seat) => { writeSeat(s); setStored(s); go({ seat: null, thread: null }) }, setFolder: (f: string | null) => go({ folder: f, thread: null }),
    v4, registerGuard, senderName,
    staleFor,
    grouped: grouped ? { groups: sg.groups, pick, setPick, blocks, keyViews, keyStats, slotOf, own, chipCounts, ownersFailed: sg.ownersFailed, state: sg.state, matches: shownMatches,
      uncertain: ALL_SEATS.filter(t => isSplitTenant(sg.groups, t) && (!own.known || Boolean(unassigned[t]) || !data.loadedAt)),
      unassigned: pick.seat === 'all' ? blocks.map(b => b.tenant).filter((t, i, a) => a.indexOf(t) === i && unassigned[t]).map(t => ({ tenant: t, view: unassigned[t]!, matches: matches[t].filter(x => slotOf(x) === 'unresolved') })) : [] } : null,
  }
  const agentChanged = () => { data.reloadAgent(); data.reloadWarm() }
  return <>
    {layout === 'desktop' ? <DesktopDms m={model} /> : <PhoneDms m={model} />}
    {warmCard && <WarmSheet c={warmCard} agent={data.agent.cards.find(a => a.prospect_id === warmCard.prospect_id) ?? null} thread={byId.get(warmCard.prospect_id) ?? null}
      verbs={warmVerbs} onClose={closeWarm} onOpenThread={openThread} onAgentChanged={agentChanged} />}
    {keysOpen && <KeySheet v4={v4} grouped={grouped} onClose={() => setKeysOpen(false)} />}
    {rowMenu && <RowMenu t={rowMenu} pre={pre} verbs={verbs} onClose={() => setRowMenu(null)} onOpen={() => openThread(rowMenu)} onAsk={() => ask(rowMenu, 'ask')}
      came={came.get(rowMenu.prospect_id) ?? null} onDismissCame={() => dismissCame(rowMenu.prospect_id, rowMenu.prospect_name)} />}
    {agentOnlyCard && <AgentOnlySheet card={agentOnlyCard} thread={byId.get(agentOnlyCard.prospect_id) ?? null} onClose={closeWarm} onOpenThread={openThread} onAgentChanged={agentChanged} />}
  </>
}
