import { supabase } from '../../lib/supabase'

/** Lanes as lane_spend_report names them, then the all-clients total. Anything else it adds later is shown under its own name. */
export const SPEND_LANE_NAME: Record<string, string> = { ivan: 'Ivan', risedtc: 'Rise', arch: 'ARCH', swishdm: 'SwishDM', unassigned: 'Unassigned / hand-run', all: 'All clients' }
export type SpendDay = { day: string; usd: number }
export type SpendLane = {
  lane: string; today: number; yesterday: number; days: SpendDay[]
  last7: number; prev7: number; last7_delta: number; last7_pct: number | null
  mtd: number; mtd_prev: number; mtd_delta: number; mtd_pct: number | null
  last30: number; prev30: number; last30_delta: number; last30_pct: number | null
}
export type SpendTrend = { schema_version: 1; generated_at: string; timezone: 'UTC'; as_of: string; mtd_days: number; lanes: SpendLane[] }

const invalid = (field: string): never => { throw new Error(`Spend feed is malformed at ${field}`) }
const obj = (v: unknown, f: string): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : invalid(f)
const num = (v: unknown, f: string): number => typeof v === 'number' && Number.isFinite(v) ? v : invalid(f)
const pct = (v: unknown, f: string): number | null => v === null || v === undefined ? null : num(v, f)
const day = (v: unknown, f: string): string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : invalid(f)

export function parseSpendTrend(raw: unknown): SpendTrend {
  const r = obj(raw, 'feed')
  if (r.schema_version !== 1) invalid('schema_version')
  if (r.timezone !== 'UTC') invalid('timezone')
  if (!Array.isArray(r.lanes)) invalid('lanes')
  const lanes = (r.lanes as unknown[]).map((x, i): SpendLane => {
    const l = obj(x, `lanes[${i}]`)
    const f = (k: string) => num(l[k], `lanes[${i}].${k}`)
    if (typeof l.lane !== 'string' || !l.lane) invalid(`lanes[${i}].lane`)
    if (!Array.isArray(l.days)) invalid(`lanes[${i}].days`)
    return {
      lane: l.lane as string, today: f('today'), yesterday: f('yesterday'),
      days: (l.days as unknown[]).map((d, j) => { const o = obj(d, `lanes[${i}].days[${j}]`); return { day: day(o.day, 'day'), usd: num(o.usd, 'usd') } }),
      last7: f('last7'), prev7: f('prev7'), last7_delta: f('last7_delta'), last7_pct: pct(l.last7_pct, 'last7_pct'),
      mtd: f('mtd'), mtd_prev: f('mtd_prev'), mtd_delta: f('mtd_delta'), mtd_pct: pct(l.mtd_pct, 'mtd_pct'),
      last30: f('last30'), prev30: f('prev30'), last30_delta: f('last30_delta'), last30_pct: pct(l.last30_pct, 'last30_pct'),
    }
  })
  if (!lanes.some(l => l.lane === 'all') || !lanes.some(l => l.lane === 'unassigned')) invalid('lanes')
  return {
    schema_version: 1, generated_at: typeof r.generated_at === 'string' ? r.generated_at : invalid('generated_at'),
    timezone: 'UTC', as_of: day(r.as_of, 'as_of'), mtd_days: num(r.mtd_days, 'mtd_days'), lanes,
  }
}

/** Operator-only aggregate over lane_spend_report; the browser never reads the ledgers. */
export async function fetchSpendTrend(signal?: AbortSignal): Promise<SpendTrend> {
  if (signal?.aborted) throw new DOMException('Spend read cancelled', 'AbortError')
  const controller = new AbortController()
  const abort = () => controller.abort()
  signal?.addEventListener('abort', abort, { once: true })
  const timeout = setTimeout(abort, 15000)
  try {
    const result = await supabase.rpc('client_spend_trend').abortSignal(controller.signal)
    if (controller.signal.aborted) throw new DOMException('Spend read cancelled', 'AbortError')
    if (result.error) throw new Error(result.error.message)
    return parseSpendTrend(result.data)
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', abort)
  }
}

/** Rows in the order they are drawn: clients, then Unassigned, then the total. */
export const orderedLanes = (t: SpendTrend): SpendLane[] => {
  const rank = (l: string) => l === 'all' ? 99 : l === 'unassigned' ? 50 : ['ivan', 'risedtc', 'arch', 'swishdm'].indexOf(l) >= 0 ? ['ivan', 'risedtc', 'arch', 'swishdm'].indexOf(l) : 10
  return [...t.lanes].sort((a, b) => rank(a.lane) - rank(b.lane))
}
