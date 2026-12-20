/* ==========================================================================
   src/d/lanes/useLanesLive.ts — Fast, single-roundtrip, live-updating data
   engine for the Lanes Command Center.

   Replaces the legacy 28-query mount storm with:
     1. Instant 0ms paint from session pageMemo (seed).
     2. ONE fast RPC (`lanes_live_bundle_v1`) returning LIVE monitor, counters,
        budgets, pauses, ramps, studio summaries, governor, outcomes, inbound +
        3-min server-cached heavy aggregates (ready_summary, seat_activity,
        replacement, interest_perf).
     3. Supabase Realtime subscription on `outreach_messages` + lightweight
        25s `lanes_live_tick_v1()` heartbeat so live invite/DM/status changes
        animate in automatically with zero manual refreshing.
     4. On-demand lazy loader (`loadInboundExtras`) for heavy Inbound extras
        (`inboundDaily`, `cameBack`, `engagers`, `warm`) ONLY when opened.
     5. Graceful fallback to direct reads if the bundle RPC is unavailable.
   ========================================================================== */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { isContractError, parsePayload, type CcPayload } from '../../lib/campaignControl'
import { fetchGovernor, fetchOutcomes, type GovernorRow, type OutcomeRow, type ReplacementRow } from '../../lib/kpis'
import { fetchInbound, fetchInboundDaily, type InboundRow } from '../../lib/inbound'
import { recall, remember } from '../../lib/pageMemo'
import { supabase } from '../../lib/supabase'
import { withTimeout } from '../ui/timeout'
import type { SeatActivity } from './acceptShift'
import { fetchSeatActivity } from './acceptShift'
import type { AnnaStatus } from './anna'
import { fetchReady, type ReadyRead } from './glance/ready'
import { fetchInterestPerf, fetchInterestReplacement, type InterestPerf } from './interestReads'
import {
  CHANNEL_PAUSE_KEYS, KILL_SWITCH_KEY, PAUSE_KEY,
  fetchCameBack, fetchCounters, fetchEngagers7d, fetchInviteBudgets, fetchPauses, fetchWarmCount,
  type Counter, type InviteBudget, type Pauses,
} from './reads'
import type { LanesData, LanesKey, Slot } from './useLanesData'
import { parseRamp, type Ramp } from './v4/SeatGroups'
import type { SeatKey } from '../seatGroups'

export type ReadyMeta = {
  swishdm_awaiting_release?: number
  rise_inflow_48h?: number | null
  rise_needs_replenishment?: boolean | null
  ivan_needs_replenishment?: boolean | null
}

/** Lightweight status returned by anna_lane_status() / leah_lane_status() inside the bundle. */
export type StudioLight = Pick<
  AnnaStatus,
  'enabled' | 'pause_reason' | 'daily_cap' | 'sent_today' | 'pending' | 'accepted' | 'replied' | 'queued' | 'last_sync_at'
> & { qualified_queued?: number }

export type HarvestClientKey = 'ivan' | 'swishdm' | 'risedtc'

export type HarvestLiveStatus = {
  active: boolean
  burst: boolean
  feeding: boolean
  active_label: string | null
  started_at: string | null
  last_run_at: string | null
  last_lead_at: string | null
  qualified_24h: number
  scanned_24h: number
  pending_queue: number | null
}

export type HarvestStatusMap = Partial<Record<HarvestClientKey, HarvestLiveStatus>>

export type LiveStatus = 'live' | 'syncing' | 'degraded' | 'offline'

export type LanesLiveState = {
  data: LanesData
  seatActivity: Slot<SeatActivity[]>
  interestPerf: Slot<InterestPerf[]>
  ramps: Record<string, Ramp | null>
  studioLight: { anna: StudioLight | null; leah: StudioLight | null }
  readyMeta: ReadyMeta | null
  harvest: HarvestStatusMap
  /** Timestamp of the most recent live sync (ms). */
  at: number | null
  /** Oldest heavy-cache generation timestamp (ms), if served from cache. */
  cacheAt: number | null
  /** Live badge state. */
  status: LiveStatus
  /** True while a manual or initial refresh is in flight. */
  syncing: boolean
  /** Count of live realtime signals observed in this session. */
  livePulses: number
  /** Count of failed CORE V4 reads (never counts dead V3 reads). */
  coreFailed: number
  refresh: () => void
  loadInboundExtras: () => void
}

const ALL_KEYS: LanesKey[] = [
  'cc', 'perf', 'gov', 'outcomes', 'pipeline', 'replacement', 'viewed', 'counters', 'budgets',
  'inbound', 'inboundDaily', 'scans', 'campSends', 'cameBack', 'warm', 'engagers', 'health',
  'pauses', 'attempts', 'ready',
]

/** Only keys actively drawn on the primary Lanes V4 surface count toward the page alert. */
const CORE_KEYS: readonly LanesKey[] = ['cc', 'counters', 'budgets', 'pauses', 'ready', 'replacement', 'outcomes']

const emptySlot = <T,>(): Slot<T> => ({ value: null, failed: null })
const emptyData = (): LanesData => Object.fromEntries(ALL_KEYS.map(k => [k, emptySlot()])) as unknown as LanesData

const BUNDLE_MEMO = 'lanes:live-bundle:v1'

type RawBundle = {
  server_now?: string
  cc?: unknown
  counters?: Counter[]
  budgets?: InviteBudget[]
  pauses?: Record<string, string>
  ramps?: Record<string, string>
  gov?: GovernorRow[]
  outcomes?: { value?: OutcomeRow[] | null; generated_at?: string | null }
  inbound?: InboundRow[] | null
  anna?: StudioLight | null
  leah?: StudioLight | null
  harvest?: HarvestStatusMap | null
  heavy?: {
    ready_summary?: { value?: ReadyRead & { meta?: ReadyMeta }; generated_at?: string; from_cache?: boolean }
    seat_activity?: { value?: SeatActivity[]; generated_at?: string; from_cache?: boolean }
    replacement?: { value?: ReplacementRow[]; generated_at?: string; from_cache?: boolean }
    interest_perf?: { value?: InterestPerf[]; generated_at?: string; from_cache?: boolean }
  }
}

type RawTick = {
  server_now?: string
  cc_generated_at?: string | null
  cc_unchanged?: boolean
  cc?: unknown
  counters?: Counter[]
  budgets?: InviteBudget[]
  pauses?: Record<string, string>
  anna?: StudioLight | null
  leah?: StudioLight | null
  harvest?: HarvestStatusMap | null
}

function parsePausesMap(raw: Record<string, string> | undefined | null): Pauses {
  const out: Pauses = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [seat, key] of [...Object.entries(PAUSE_KEY), ['all', KILL_SWITCH_KEY]] as Array<[SeatKey | 'all', string]>) {
    const v = raw[key]
    if (v && Number.isFinite(Date.parse(v))) out[seat] = v
  }
  const channelKeys = Object.values(CHANNEL_PAUSE_KEYS).flatMap(l => (l ?? []).map(k => k.key))
  for (const key of channelKeys) {
    const v = raw[key]
    if (v && Number.isFinite(Date.parse(v))) (out.byKey ??= {})[key] = v
  }
  return out
}

function parseCc(raw: unknown): CcPayload | null {
  if (!raw || typeof raw !== 'object') return null
  const parsed = parsePayload(raw)
  if (isContractError(parsed)) return null
  return parsed
}

function parseReplacement(raw: unknown): ReplacementRow[] | null {
  if (!Array.isArray(raw)) return null
  return raw.map(r => {
    const row = r as Record<string, unknown>
    return {
      client_id: String(row.client_id ?? ''),
      lane: String(row.lane ?? ''),
      day: String(row.day ?? ''),
      qualified_in: Number(row.qualified_in ?? 0),
      sent_out: Number(row.sent_out ?? 0),
    }
  })
}

function parseInterestPerf(raw: unknown): InterestPerf[] | null {
  if (!Array.isArray(raw)) return null
  return raw.map(r => {
    const row = r as Record<string, unknown>
    return {
      ...row,
      invites_7d: Number(row.invites_7d ?? 0),
      dms_7d: Number(row.dms_7d ?? 0),
      replied_7d: Number(row.replied_7d ?? 0),
      positive_7d: Number(row.positive_7d ?? 0),
      calls_30d: Number(row.calls_30d ?? 0),
      accept_judged: Number(row.accept_judged ?? 0),
      accept_72h: Number(row.accept_72h ?? 0),
    }
  }) as InterestPerf[]
}

function parseRampsMap(raw: Record<string, string> | undefined | null): Record<string, Ramp | null> {
  if (!raw || typeof raw !== 'object') return {}
  return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, parseRamp(v)]))
}

function parseReadySummary(raw: (ReadyRead & { meta?: ReadyMeta }) | undefined | null): { ready: ReadyRead | null; meta: ReadyMeta | null } {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.lanes)) return { ready: null, meta: null }
  return {
    ready: { saturdayNy: Boolean(raw.saturdayNy), lanes: raw.lanes },
    meta: raw.meta ?? null,
  }
}

function parseTime(iso: string | null | undefined): number | undefined {
  if (!iso) return undefined
  const t = Date.parse(iso)
  return Number.isFinite(t) ? t : undefined
}

type StoredSnapshot = {
  data: LanesData
  seatActivity: Slot<SeatActivity[]>
  interestPerf: Slot<InterestPerf[]>
  ramps: Record<string, Ramp | null>
  studioLight: { anna: StudioLight | null; leah: StudioLight | null }
  readyMeta: ReadyMeta | null
  harvest?: HarvestStatusMap
  cacheAt: number | null
}

function seedFromMemo(): { snap: StoredSnapshot; at: number | null } {
  const hit = recall<StoredSnapshot>(BUNDLE_MEMO)
  if (hit) return { snap: hit.value, at: hit.at }
  return {
    snap: {
      data: emptyData(),
      seatActivity: emptySlot(),
      interestPerf: emptySlot(),
      ramps: {},
      studioLight: { anna: null, leah: null },
      readyMeta: null,
      harvest: {},
      cacheAt: null,
    },
    at: null,
  }
}

export function useLanesLive(): LanesLiveState {
  const [initial] = useState(seedFromMemo)
  const [data, setData] = useState<LanesData>(initial.snap.data)
  const [seatActivity, setSeatActivity] = useState<Slot<SeatActivity[]>>(initial.snap.seatActivity)
  const [interestPerf, setInterestPerf] = useState<Slot<InterestPerf[]>>(initial.snap.interestPerf)
  const [ramps, setRamps] = useState<Record<string, Ramp | null>>(initial.snap.ramps)
  const [studioLight, setStudioLight] = useState<{ anna: StudioLight | null; leah: StudioLight | null }>(initial.snap.studioLight)
  const [readyMeta, setReadyMeta] = useState<ReadyMeta | null>(initial.snap.readyMeta)
  const [harvest, setHarvest] = useState<HarvestStatusMap>(initial.snap.harvest ?? {})
  const [at, setAt] = useState<number | null>(initial.at)
  const [cacheAt, setCacheAt] = useState<number | null>(initial.snap.cacheAt)
  const [syncing, setSyncing] = useState(initial.at == null)
  const [livePulses, setLivePulses] = useState(0)

  const liveRef = useRef(true)
  const inflightBundle = useRef(false)
  const inflightTick = useRef(false)
  const inboundExtrasLoaded = useRef(false)
  const lastRealtimeTick = useRef(0)
  const ccGenRef = useRef<string | null>(null)

  // These values only fill gaps in the memo. Making them fetch dependencies
  // would restart the subscription and request a full bundle on every response.
  const memoFallback = useRef({ harvest, interestPerf, ramps, seatActivity, readyMeta })
  useLayoutEffect(() => {
    memoFallback.current = { harvest, interestPerf, ramps, seatActivity, readyMeta }
  }, [harvest, interestPerf, ramps, seatActivity, readyMeta])

  const applyBundle = useCallback((b: RawBundle) => {
    const { harvest, interestPerf, ramps, seatActivity, readyMeta } = memoFallback.current
    const nowMs = parseTime(b.server_now) ?? Date.now()
    const cc = parseCc(b.cc)
    if (cc?.generated_at) ccGenRef.current = cc.generated_at
    const { ready, meta } = parseReadySummary(b.heavy?.ready_summary?.value)
    const replacement = parseReplacement(b.heavy?.replacement?.value)
    const perf = parseInterestPerf(b.heavy?.interest_perf?.value)
    const activity = Array.isArray(b.heavy?.seat_activity?.value) ? b.heavy!.seat_activity!.value : null
    const pauses = parsePausesMap(b.pauses)
    const rampsMap = parseRampsMap(b.ramps)

    const cacheTimes = [
      parseTime(b.heavy?.ready_summary?.generated_at),
      parseTime(b.heavy?.seat_activity?.generated_at),
      parseTime(b.heavy?.replacement?.generated_at),
      parseTime(b.heavy?.interest_perf?.generated_at),
    ].filter((x): x is number => x != null)
    const oldestCache = cacheTimes.length ? Math.min(...cacheTimes) : null

    const nextSeatActivity: Slot<SeatActivity[]> = activity
      ? { value: activity, failed: null, generatedAt: parseTime(b.heavy?.seat_activity?.generated_at) }
      : { value: null, failed: null }
    const nextInterestPerf: Slot<InterestPerf[]> = perf
      ? { value: perf, failed: null, generatedAt: parseTime(b.heavy?.interest_perf?.generated_at) }
      : { value: null, failed: null }
    const nextStudio = { anna: b.anna ?? null, leah: b.leah ?? null }

    setData(prev => {
      const next: LanesData = {
        ...prev,
        cc: cc ? { value: cc, failed: null } : prev.cc.value ? prev.cc : { value: null, failed: 'Send monitor unavailable' },
        counters: Array.isArray(b.counters) ? { value: b.counters, failed: null } : prev.counters,
        budgets: Array.isArray(b.budgets) ? { value: b.budgets, failed: null } : prev.budgets,
        pauses: { value: pauses, failed: null },
        gov: Array.isArray(b.gov) ? { value: b.gov, failed: null } : prev.gov,
        outcomes: Array.isArray(b.outcomes?.value)
          ? { value: b.outcomes!.value!, failed: null, generatedAt: parseTime(b.outcomes?.generated_at) }
          : prev.outcomes,
        inbound: Array.isArray(b.inbound) ? { value: b.inbound, failed: null } : prev.inbound,
        ready: ready ? { value: ready, failed: null, generatedAt: parseTime(b.heavy?.ready_summary?.generated_at) } : prev.ready,
        replacement: replacement ? { value: replacement, failed: null, generatedAt: parseTime(b.heavy?.replacement?.generated_at) } : prev.replacement,
      }
      remember(BUNDLE_MEMO, {
        data: next,
        seatActivity: activity ? nextSeatActivity : seatActivity,
        interestPerf: perf ? nextInterestPerf : interestPerf,
        ramps: Object.keys(rampsMap).length ? rampsMap : ramps,
        studioLight: nextStudio,
        readyMeta: meta ?? readyMeta,
        harvest: b.harvest ?? harvest,
        cacheAt: oldestCache,
      }, { at: nowMs })
      return next
    })
    if (activity) setSeatActivity(nextSeatActivity)
    if (perf) setInterestPerf(nextInterestPerf)
    if (Object.keys(rampsMap).length) setRamps(rampsMap)
    setStudioLight(nextStudio)
    if (meta) setReadyMeta(meta)
    if (b.harvest && typeof b.harvest === 'object') setHarvest(b.harvest)
    setCacheAt(oldestCache)
    setAt(nowMs)
  }, [])

  const fallbackDirect = useCallback(async () => {
    const settled = await Promise.allSettled([
      withTimeout(supabase.rpc('inbox_phone_lanes_cached_r3', { p_keys: ['cc'], p_fresh: false }, { get: true }), 6000),
      withTimeout(fetchCounters(), 6000),
      withTimeout(fetchInviteBudgets(), 6000),
      withTimeout(fetchPauses(), 6000),
      withTimeout(fetchGovernor(), 6000),
      withTimeout(fetchOutcomes(), 6000),
      withTimeout(fetchInbound(), 6000),
      withTimeout(fetchReady(), 12000),
      withTimeout(fetchInterestReplacement(), 12000),
      withTimeout(fetchSeatActivity(), 12000),
      withTimeout(fetchInterestPerf(), 8000),
    ])
    if (!liveRef.current) return
    const [ccR, cntR, budR, pauR, govR, outR, inbR, rdyR, repR, actR, ipR] = settled
    const ccRaw = ccR.status === 'fulfilled' ? (ccR.value as { data?: { cc?: { value?: unknown } } })?.data?.cc?.value : null
    const cc = parseCc(ccRaw)
    const errOf = (r: PromiseSettledResult<unknown>) => r.status === 'rejected' ? (r.reason instanceof Error ? r.reason.message : String(r.reason)) : null
    setData(prev => ({
      ...prev,
      cc: cc ? { value: cc, failed: null } : { value: prev.cc.value, failed: errOf(ccR) ?? 'Send monitor unavailable' },
      counters: cntR.status === 'fulfilled' ? { value: cntR.value as Counter[], failed: null } : { value: prev.counters.value, failed: errOf(cntR) },
      budgets: budR.status === 'fulfilled' ? { value: budR.value as InviteBudget[], failed: null } : { value: prev.budgets.value, failed: errOf(budR) },
      pauses: pauR.status === 'fulfilled' ? { value: pauR.value as Pauses, failed: null } : { value: prev.pauses.value, failed: errOf(pauR) },
      gov: govR.status === 'fulfilled' ? { value: govR.value as GovernorRow[], failed: null } : { value: prev.gov.value, failed: errOf(govR) },
      outcomes: outR.status === 'fulfilled' ? { value: outR.value as OutcomeRow[], failed: null } : { value: prev.outcomes.value, failed: errOf(outR) },
      inbound: inbR.status === 'fulfilled' ? { value: inbR.value as InboundRow[], failed: null } : { value: prev.inbound.value, failed: errOf(inbR) },
      ready: rdyR.status === 'fulfilled' ? { value: rdyR.value as ReadyRead, failed: null } : { value: prev.ready.value, failed: errOf(rdyR) },
      replacement: repR.status === 'fulfilled' ? { value: repR.value as ReplacementRow[], failed: null } : { value: prev.replacement.value, failed: errOf(repR) },
    }))
    if (actR.status === 'fulfilled') setSeatActivity({ value: actR.value as SeatActivity[], failed: null })
    else setSeatActivity(prev => ({ value: prev.value, failed: errOf(actR) }))
    if (ipR.status === 'fulfilled') setInterestPerf({ value: ipR.value as InterestPerf[], failed: null })
    else setInterestPerf(prev => ({ value: prev.value, failed: errOf(ipR) }))
    setAt(Date.now())
  }, [])

  const fetchBundle = useCallback(async (fresh = false) => {
    if (inflightBundle.current) return
    inflightBundle.current = true
    setSyncing(true)
    try {
      const res = await withTimeout(
        Promise.resolve(supabase.rpc('lanes_live_bundle_v1', { p_fresh: fresh })),
        8000,
      )
      if (!liveRef.current) return
      if (res.error || !res.data || typeof res.data !== 'object') {
        await fallbackDirect()
      } else {
        applyBundle(res.data as RawBundle)
      }
    } catch {
      if (liveRef.current) await fallbackDirect()
    } finally {
      inflightBundle.current = false
      if (liveRef.current) setSyncing(false)
    }
  }, [applyBundle, fallbackDirect])

  const fetchTick = useCallback(async (fromRealtime = false) => {
    if (inflightTick.current || inflightBundle.current) return
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    inflightTick.current = true
    try {
      const res = await withTimeout(Promise.resolve(supabase.rpc('lanes_live_tick_v1', { p_cc_generated_at: ccGenRef.current })), 6000)
      if (!liveRef.current || res.error || !res.data || typeof res.data !== 'object') return
      const tk = res.data as RawTick
      if (tk.cc_generated_at) ccGenRef.current = tk.cc_generated_at
      const nowMs = parseTime(tk.server_now) ?? Date.now()
      const cc = tk.cc_unchanged ? null : parseCc(tk.cc)
      const pauses = parsePausesMap(tk.pauses)
      setData(prev => ({
        ...prev,
        cc: cc ? { value: cc, failed: null } : prev.cc,
        counters: Array.isArray(tk.counters) ? { value: tk.counters, failed: null } : prev.counters,
        budgets: Array.isArray(tk.budgets) ? { value: tk.budgets, failed: null } : prev.budgets,
        pauses: { value: pauses, failed: null },
      }))
      if (tk.anna || tk.leah) {
        setStudioLight(prev => ({ anna: tk.anna ?? prev.anna, leah: tk.leah ?? prev.leah }))
      }
      if (tk.harvest && typeof tk.harvest === 'object') {
        setHarvest(tk.harvest)
      }
      setAt(nowMs)
      if (fromRealtime) setLivePulses(n => n + 1)
    } catch {
      // Quiet background tick never blanks live state.
    } finally {
      inflightTick.current = false
    }
  }, [])

  const loadInboundExtras = useCallback(() => {
    if (inboundExtrasLoaded.current) return
    inboundExtrasLoaded.current = true
    void Promise.allSettled([
      withTimeout(fetchInboundDaily(), 8000),
      withTimeout(fetchCameBack(), 8000),
      withTimeout(fetchEngagers7d(), 8000),
      withTimeout(fetchWarmCount(), 8000),
    ]).then(([dailyR, cbR, engR, warmR]) => {
      if (!liveRef.current) return
      setData(prev => ({
        ...prev,
        inboundDaily: dailyR.status === 'fulfilled' ? { value: dailyR.value, failed: null } : prev.inboundDaily,
        cameBack: cbR.status === 'fulfilled' ? { value: cbR.value, failed: null } : prev.cameBack,
        engagers: engR.status === 'fulfilled' ? { value: engR.value, failed: null } : prev.engagers,
        warm: warmR.status === 'fulfilled' ? { value: warmR.value, failed: null } : prev.warm,
      }))
    })
  }, [])

  const anyHarvestActive = Object.values(harvest).some(h => Boolean(h?.active))

  useEffect(() => {
    // Accelerate live tick to 12s while any lane is actively harvesting, otherwise 25s.
    const ms = anyHarvestActive ? 12_000 : 25_000
    const tickTimer = window.setInterval(() => { void fetchTick(false) }, ms)
    return () => window.clearInterval(tickTimer)
  }, [anyHarvestActive, fetchTick])

  useEffect(() => {
    liveRef.current = true
    let deferred = document.visibilityState === 'hidden'
    if (!deferred) void fetchBundle(false)

    // Full bundle refresh every 3 min (aligned with pg_cron cache cadence).
    const bundleTimer = window.setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') void fetchBundle(false)
    }, 180_000)

    const onFocus = () => {
      if (document.visibilityState === 'hidden') return
      if (deferred) {
        deferred = false
        void fetchBundle(false)
      } else void fetchTick(false)
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onFocus)

    // Supabase Realtime subscription on outreach_messages (throttled to max 1 tick per 4s).
    let channel: ReturnType<typeof supabase.channel> | null = null
    try {
      if (import.meta.env.MODE !== 'test' && typeof supabase.channel === 'function') {
        channel = supabase
          .channel('lanes-live-messages')
          .on('postgres_changes', { event: '*', schema: 'public', table: 'outreach_messages' }, () => {
            const now = Date.now()
            if (now - lastRealtimeTick.current < 4000) return
            lastRealtimeTick.current = now
            void fetchTick(true)
          })
          .subscribe()
      }
    } catch {
      // Realtime optional (tests / restricted networks)
    }

    return () => {
      liveRef.current = false
      window.clearInterval(bundleTimer)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onFocus)
      if (channel && typeof supabase.removeChannel === 'function') {
        void supabase.removeChannel(channel)
      }
    }
  }, [fetchBundle, fetchTick])

  const refresh = useCallback(() => {
    void fetchBundle(true)
  }, [fetchBundle])

  const coreFailed = CORE_KEYS.filter(k => data[k].failed && data[k].value == null).length
  const online = typeof navigator === 'undefined' ? true : navigator.onLine
  const status: LiveStatus = !online ? 'offline' : syncing && at == null ? 'syncing' : coreFailed > 0 ? 'degraded' : 'live'

  return {
    data,
    seatActivity,
    interestPerf,
    ramps,
    studioLight,
    readyMeta,
    harvest,
    at,
    cacheAt,
    status,
    syncing,
    livePulses,
    coreFailed,
    refresh,
    loadInboundExtras,
  }
}
