// The DMs page's reads. The list is TODAY'S read (useInbox: the whole message view, the four
// side probes, groupThreads, the saved copy for a fast first paint). Around it, three small reads
// the sections need, each failing on its own without taking the list down:
//   · inbox_interest_cards() (all seats; the raw rows also give Ivan's scan-open days for the lift)
//   · warm_signal_cards() (Ivan's seat)
//   · inbox_report_opens() (all seats: the thread timeline's "Opened the report" lines)
//   · dated follow-ups    (outreach_prospects skip_reason='follow_up_dated': id + date only;
//                          the seat comes from the conversation's own client_id)
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useDInbox } from '../counts/inbox'
import { groupThreads, type InboxMessage, type Thread } from '../../lib/inbox'
import { withSolved } from '../counts/solved'
import { supabase } from '../../lib/supabase'
import { FOLLOW_UP_REASON } from '../../lib/followUp'
import { interestPriority, scanOpenDays, scanReopenOnlyIvan, type CameBackCard } from '../../wb/dms/cameBackData'
import { fetchViewSeen, fetchWarmCards, type ViewSeen, type WarmCard } from '../../wb/dms/warmSignalsData'
import { fetchConversationAgentCards, type ConversationAgentCard, type ConversationAgentFeed } from '../../wb/dms/conversationAgentData'
import { projectFollowups, type FollowupSource } from './upcoming'
import { forget, recall, remember } from '../../lib/pageMemo'
import { fetchOwnerEngagers, type OwnerEngagerCard } from './ownerEngagers'
import { readStrangers, rememberedStrangers } from './strangers'
import { fetchReportOpens, type ReportOpen } from './reportOpens'

/** `at`: when the last read that worked landed (ms), for a failed read's "last read HH:MM". */
export type Side<T> = { rows: T[]; failed: boolean; loaded: boolean; at?: number | null }
export type DatedFollowUp = { prospect_id: string; at: string }

const none = <T,>(): Side<T> => ({ rows: [], failed: false, loaded: false })

async function readCameBackRaw(): Promise<CameBackCard[]> {
  const { data, error } = await supabase.rpc('inbox_interest_cards')
  if (error) throw error
  return (data ?? []) as CameBackCard[]
}

async function readDatedFollowUps(): Promise<DatedFollowUp[]> {
  const { data, error } = await supabase.from('outreach_prospects')
    .select('id,next_touch_after')
    .eq('skip_reason', FOLLOW_UP_REASON).not('next_touch_after', 'is', null)
    .is('call_booked_at', null).eq('blacklisted', false).is('skip_state', null)
    .in('stage', ['replied','positive_reply','dm_sent','connected'])
    .order('next_touch_after', { ascending: true }).limit(500)
  if (error) throw error
  return ((data ?? []) as { id: string; next_touch_after: string }[]).map(r => ({ prospect_id: r.id, at: r.next_touch_after }))
}

// Today's agent read (conversation_agent_cards): 'unavailable' is a reason to show, not a failure.
async function readAgent(): Promise<ConversationAgentFeed[]> { return [await fetchConversationAgentCards()] }
// Morning batch (2026-10-09): follow-ups are due at 05:00 Warsaw of their due day, the same rule the
// n8n drafter uses. Kill switch shared with it: integration_config followup_due_morning_batch = off (absent = on).
let followupMorningBatch = true
async function readMorningBatch(): Promise<void> {
  const { data, error } = await supabase.from('integration_config').select('value').eq('key', 'followup_due_morning_batch').maybeSingle()
  if (!error) followupMorningBatch = !/^(off|false|0|no)$/i.test(String(data?.value ?? '').trim())
}
async function fetchFollowupSources(): Promise<FollowupSource[]> {
  const [{ data, error }] = await Promise.all([supabase.rpc('inbox_followup_sources'), readMorningBatch().catch(() => {})])
  if (error) throw error
  if (!Array.isArray(data)) throw new Error('Could not read the follow-up schedule')
  return data as FollowupSource[]
}

// PERF-SMOOTH (2026-10-08): inbox_followup_sources is ~2.1 MB (every eligible prospect with its whole
// message history) and was read twice on every DMs open (the mount read, then again for the inbox's
// loadedAt that was already there), again on every inbox land (each realtime message), every 60 s and
// on every window focus: 3 reads / 6.3 MB in 90 s of sitting on DMs. One shared read now: concurrent
// asks share the request in flight, an ask answered by a read younger than its `fresh` window gets
// that read, and the first open of a visit paints the last read of this session (lib/pageMemo).
// 2026-12-24: the answer is now ~3.7 MB (753 KB gzip), so reading it every minute cost ~45 MB an hour on an open
// screen. The minute tick still runs and still works out what is due by now, but from the read in hand; the server
// is asked again once that read is 5 minutes old. A person who answered or was messaged leaves the list at once
// either way (upcomingItems checks the conversation itself). A verb's own land keeps the old 20 s window; a dated
// verb, Retry and pull always read (force).
// Never a failure, never an empty list over a known non-empty one (that copy is dropped instead).
export const FOLLOWUP_FRESH = { mount: 60_000, verb: 20_000, land: 300_000, tick: 295_000, focus: 30_000, force: 0 } as const
/** A read still in flight after this long may be lost: the next background ask starts its own. */
const FOLLOWUP_JOIN_MS = 55_000
const FOLLOWUP_MEMO = 'dms:followup-sources'
let followupInFlight: { p: Promise<FollowupSource[]>; at: number } | null = null
/** `fresh` 0 (the default, every explicit reload) always starts a new read: a verb's write must be in it. */
export function readFollowupSources(fresh: number = FOLLOWUP_FRESH.force, now: number = Date.now()): Promise<FollowupSource[]> {
  const window_ = Number.isFinite(fresh) && fresh > 0 ? fresh : 0
  if (window_ > 0) {
    if (followupInFlight && now - followupInFlight.at < Math.min(window_, FOLLOWUP_JOIN_MS)) return followupInFlight.p
    const hit = recall<FollowupSource[]>(FOLLOWUP_MEMO, now)
    if (hit && now - hit.at < window_) return Promise.resolve(hit.value)
  }
  const at = Date.now()
  const p = fetchFollowupSources().then(rows => {
    // Only the newest read writes the copy; an empty answer over a non-empty copy drops it instead.
    if (!followupInFlight || followupInFlight.p === p) { if (!remember(FOLLOWUP_MEMO, rows, { at })) forget(FOLLOWUP_MEMO) }
    return rows
  })
  followupInFlight = { p, at }
  const done = () => { if (followupInFlight?.p === p) followupInFlight = null }
  void p.then(done, done)
  return p
}
/** The last read of this session, for the first paint of a DMs visit. */
export function rememberedFollowups(): FollowupSource[] | null {
  return recall<FollowupSource[]>(FOLLOWUP_MEMO)?.value ?? null
}
export type AgentSide = { cards: ConversationAgentCard[]; note: string | null; failed: boolean; loaded: boolean }

// `read` gets the freshness the caller asked for (readFollowupSources honours it; the others ignore it).
// `seed` is the first paint (a remembered copy); the mount read runs either way.
function useSide<T>(read: (fresh?: number) => Promise<T[]>, mountFresh?: number, seed?: () => T[] | null): [Side<T>, (fresh?: number) => void, (fn: (rows: T[]) => T[]) => void] {
  const [s, set] = useState<Side<T>>(() => { const rows = seed?.(); return rows ? { rows, failed: false, loaded: true } : none() })
  const alive = useRef(true)
  const request = useRef(0)
  const load = useCallback((fresh?: number) => {
    const id = ++request.current
    read(fresh).then(rows => { if (alive.current && id === request.current) set({ rows, failed: false, loaded: true, at: Date.now() }) })
      .catch(() => { if (alive.current && id === request.current) set(p => ({ ...p, failed: true, loaded: true })) })
  }, [read])
  useEffect(() => { alive.current = true; load(mountFresh); return () => { alive.current = false } }, [load, mountFresh])
  const edit = useCallback((fn: (rows: T[]) => T[]) => set(p => ({ ...p, rows: fn(p.rows) })), [])
  return [s, load, edit]
}

type Patch = { at: number; p: Partial<InboxMessage> }

export function useDmsData() {
  const inbox = useDInbox()
  const [cameRaw, reloadCame, editCame] = useSide(readCameBackRaw)
  const [ownerEngagers, reloadOwners, editOwners] = useSide<OwnerEngagerCard>(fetchOwnerEngagers)
  const [strangers, reloadStrangers] = useSide(readStrangers, undefined, rememberedStrangers)
  const [warm, reloadWarm, editWarm] = useSide<WarmCard>(fetchWarmCards)
  const [viewSeen, reloadViewSeen] = useSide<ViewSeen>(fetchViewSeen)
  const [reportOpens, reloadReportOpens] = useSide<ReportOpen>(fetchReportOpens)
  const [dated, readDates] = useSide(readDatedFollowUps)
  const [followupRaw, reloadFollowups] = useSide(readFollowupSources, FOLLOWUP_FRESH.mount, rememberedFollowups)
  const upcoming = useMemo(() => ({ ...followupRaw, rows: projectFollowups(followupRaw.rows, Date.now(), followupMorningBatch) }), [followupRaw])
  // An explicit reload (a verb's `dated`, Retry, pull) always reads; the background asks say how fresh is enough.
  const reloadDated = useCallback((fresh: number = FOLLOWUP_FRESH.force) => { readDates(); reloadFollowups(fresh) }, [readDates, reloadFollowups])
  useEffect(() => {
    const tick = () => { if (document.visibilityState !== 'hidden') reloadDated(FOLLOWUP_FRESH.tick) }
    const focus = () => { if (document.visibilityState !== 'hidden') reloadDated(FOLLOWUP_FRESH.focus) }
    const interval = window.setInterval(tick, 60_000)
    window.addEventListener('focus', focus)
    return () => { window.clearInterval(interval); window.removeEventListener('focus', focus) }
  }, [reloadDated])
  // A land of the inbox (a message moved) re-reads; the loadedAt already there when the page mounted does
  // not (the mount read above covers it: it was the second 2 MB read of every open).
  const landSeen = useRef(inbox.loadedAt)
  // Set by a verb's refresh: the next land carries his own write, so the schedule is read for it too.
  const verbLand = useRef(false)
  const inboxRefresh = inbox.refresh, inboxRefreshChanged = inbox.refreshChanged
  const refreshList = useCallback(() => { verbLand.current = true; inboxRefresh() }, [inboxRefresh])
  const refreshChanged = useCallback((pids: readonly string[]) => { verbLand.current = true; inboxRefreshChanged(pids) }, [inboxRefreshChanged])
  useEffect(() => {
    if (!inbox.loadedAt || inbox.loadedAt === landSeen.current) return
    landSeen.current = inbox.loadedAt
    reloadDated(verbLand.current ? FOLLOWUP_FRESH.verb : FOLLOWUP_FRESH.land)
    verbLand.current = false
  }, [inbox.loadedAt, reloadDated])
  const [agentRaw, reloadAgent] = useSide(readAgent)
  const agent: AgentSide = useMemo(() => {
    const f = agentRaw.rows[0]
    return { cards: f?.kind === 'ready' ? f.cards : [], note: f && f.kind !== 'ready' ? f.reason : null, failed: agentRaw.failed || f?.kind === 'error', loaded: agentRaw.loaded }
  }, [agentRaw])

  // Optimistic overlay: a verb's effect shows at once and is dropped the moment a read that
  // started after it lands (that read already carries the write).
  const [patches, setPatches] = useState<Map<string, Patch>>(new Map())
  const patch = useCallback((ids: string[], p: Partial<InboxMessage>) => {
    setPatches(prev => {
      const next = new Map(prev)
      const at = Date.now()
      for (const id of ids) next.set(id, { at, p: { ...(prev.get(id)?.p ?? {}), ...p } })
      return next
    })
  }, [])
  // A read that STARTED before the write may land after it without the write in it, so the patch is kept
  // until a read that began after it lands. (A caller that cannot say when its read began keeps the old rule.)
  const loadedMs = inbox.loadedAt ? Date.parse(inbox.loadedAt) : 0
  const keepAfter = inbox.readStartedAt || loadedMs - 1500
  useEffect(() => {
    setPatches(prev => {
      if (!prev.size) return prev
      const next = new Map([...prev].filter(([, v]) => v.at > keepAfter))
      return next.size === prev.size ? prev : next
    })
  }, [keepAfter])

  const threads: Thread[] = useMemo(() => {
    if (!patches.size) return inbox.threads
    const rows = inbox.threads.flatMap(t => t.messages.map(m => {
      const hit = patches.get(m.id)
      return hit ? { ...m, ...hit.p } : m
    }))
    const flags = new Set(inbox.threads.filter(t => t.needsManualReply).map(t => t.prospect_id))
    // Regrouping drops what the view does not carry: put the merged "Mark as solved" stamps back.
    const solved = new Map(inbox.threads.filter(t => t.solvedAt).map(t => [t.prospect_id, t.solvedAt ?? null] as const))
    return withSolved(groupThreads(rows, flags), solved)
  }, [inbox.threads, patches])

  const cameBack = useMemo(() => cameRaw.rows.filter(c => !scanReopenOnlyIvan(c)), [cameRaw.rows])
  const scanDays = useMemo(() => new Map(cameRaw.rows.map(c => [c.prospect_id, scanOpenDays(c)])), [cameRaw.rows])
  const interestRanks = useMemo(() => new Map(cameRaw.rows.map(c => [c.prospect_id, interestPriority(c)])), [cameRaw.rows])

  const refreshAll = useCallback(() => {
    inbox.refresh(); reloadCame(); reloadOwners(); reloadStrangers(); reloadWarm(); reloadViewSeen(); reloadDated(); reloadAgent(); reloadReportOpens()
  }, [inbox, reloadCame, reloadOwners, reloadStrangers, reloadWarm, reloadViewSeen, reloadDated, reloadAgent, reloadReportOpens])

  return {
    threads, loading: inbox.loading, error: inbox.error, loadedAt: inbox.loadedAt, priorityAt: inbox.priorityAt, fromCache: inbox.fromCache, cachedAt: inbox.cachedAt,
    // refreshList: the whole view (pull, Retry, a verb kept on the whole read). refreshChanged: a verb's own
    // conversations plus a changed-since sweep (hooks/useInbox, 2026-12-12 N1).
    refreshList, refreshChanged, refreshAll, patch, solved: inbox.solved,
    cameBack: { ...cameRaw, rows: cameBack }, dropCameBack: (pid: string) => editCame(r => r.filter(c => c.prospect_id !== pid)), reloadCame,
    ownerEngagers, reloadOwners, dropOwnerEngager: (card: OwnerEngagerCard) => editOwners(r => r.filter(c => c.tenant !== card.tenant || c.profile_id !== card.profile_id)),
    strangers, scanDays, interestRanks, warm, viewSeen, dropWarm: (pid: string) => editWarm(r => r.filter(c => c.prospect_id !== pid)), reloadWarm,
    dated, reloadDated, upcoming,
    agent, reloadAgent, reportOpens,
  }
}

export type DmsData = ReturnType<typeof useDmsData>
