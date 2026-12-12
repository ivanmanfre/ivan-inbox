import { beforeEach, describe, expect, it, vi } from 'vitest'

type Row = { id: string; client_id: string | null; status: string; created_at: string | null; scheduled_at: string | null; board_visible: boolean | null }
const db = vi.hoisted(() => ({ rows: [] as unknown[], clamp: 1000, calls: [] as string[], failPile: false }))

// A small evaluator of exactly the filters content.ts uses, so the two paths run over the same fixture.
vi.mock('../../lib/supabase', () => ({
  supabase: {
    from(table: string) {
      db.calls.push(table)
      const preds: Array<(r: Row) => boolean> = []
      let head = false, exact = false
      const q: Record<string, unknown> = {}
      q.select = (cols: string, o?: { count?: string; head?: boolean }) => { head = !!o?.head; exact = o?.count === 'exact'; if (!head) db.calls.push(`pile:${cols}`); return q }
      q.eq = (c: string, v: unknown) => { preds.push(r => (r as Record<string, unknown>)[c] === v); return q }
      q.or = (f: string) => {
        const parts = f.split(',')
        preds.push(r => parts.some(p => { const [c, op, ...v] = p.split('.'); const x = (r as Record<string, unknown>)[c]; return op === 'is' ? x == null : x === v.join('.') }))
        return q
      }
      q.not = (c: string, op: string, v: unknown) => { preds.push(r => { const x = (r as Record<string, unknown>)[c]; return !(op === 'is' && (v === null ? x == null : x === v)) }); return q }
      q.gt = (c: string, v: string) => { preds.push(r => { const x = (r as Record<string, unknown>)[c] as string | null; return x != null && Date.parse(x) > Date.parse(v) }); return q }
      q.lte = (c: string, v: string) => { preds.push(r => { const x = (r as Record<string, unknown>)[c] as string | null; return x != null && Date.parse(x) <= Date.parse(v) }); return q }
      q.then = (resolve: (v: unknown) => unknown) => {
        if (!head && db.failPile) return Promise.resolve({ data: null, error: new Error('down'), count: null }).then(resolve)
        const all = (db.rows as Row[]).filter(r => preds.every(p => p(r)))
        const out = head ? { data: null, error: null, count: all.length } : { data: all.slice(0, db.clamp), error: null, count: exact ? all.length : null }
        return Promise.resolve(out).then(resolve)
      }
      return q
    },
  },
}))

import { countContentRows, fetchContentWaiting, fetchContentWaitingHeads } from './content'
import { SEATS, isStudioSeat } from '../seats'

const NOW = Date.parse('2026-12-12T12:00:00Z')
const day = 86_400_000
const at = (d: number) => new Date(NOW - d * day).toISOString()
let n = 0
const row = (client_id: string | null, o: Partial<Row> = {}): Row => ({ id: `r${++n}`, client_id, status: 'review', created_at: at(1), scheduled_at: null, board_visible: null, ...o })

const fixture = (): Row[] => [
  row(null), row('ivan'), row('ivan', { board_visible: true }),                    // ivan: board flag does not matter
  row('ivan', { created_at: at(20) }),                                           // old undated: stops counting
  row('ivan', { created_at: at(20), scheduled_at: at(-2) }),                     // old but dated: counts
  row('risedtc'), row('rise'), row('risedtc', { board_visible: true }),          // on the client's board: not Ivan's
  row('risedtc', { board_visible: false, created_at: at(30), scheduled_at: at(-1) }),
  row('risedtc', { created_at: at(30) }),
  row('arch'), row('arch', { created_at: at(14.5) }), row('arch', { board_visible: true }),
  row('swishdm'), row('swishdm', { created_at: at(40), scheduled_at: at(3) }),
  row('someone-else'), row('ivan', { status: 'approved' }),
  row('arch', { created_at: new Date(NOW - 14 * day).toISOString() }),           // exactly on the boundary: old (lte), undated
  row('arch', { created_at: new Date(NOW - 14 * day + 1).toISOString() }),       // 1 ms newer: counts
]

beforeEach(() => { db.rows = fixture(); db.clamp = 1000; db.calls = []; db.failPile = false })

const seats = SEATS.filter(s => !isStudioSeat(s))

describe('frame content count in one read (2026-12-12 speed pass)', () => {
  it('the single read gives the same four numbers as the head counts', async () => {
    const heads = await Promise.all(seats.map(s => fetchContentWaitingHeads(s, NOW)))
    db.calls = []
    const one = await Promise.all(seats.map(s => fetchContentWaiting(s, NOW)))
    expect(one).toEqual(heads)
    expect(heads.some(v => v > 0)).toBe(true)
    // one read of the pile for all four seats, not eight head counts
    expect(db.calls.filter(c => c === 'cb34_p2_safe_drafts')).toHaveLength(1)
    expect(db.calls.find(c => c.startsWith('pile:'))).toBe('pile:id,client_id,created_at,scheduled_at,board_visible')
  })

  it('counts by the rules: per seat, board flag only for clients, old undated rows drop', () => {
    const rows = db.rows as Row[]
    expect(countContentRows(rows.filter(r => r.status === 'review'), 'ivan', NOW)).toBe(4)
    expect(countContentRows(rows.filter(r => r.status === 'review'), 'risedtc', NOW)).toBe(3)
    expect(countContentRows(rows.filter(r => r.status === 'review'), 'arch', NOW)).toBe(2)
  })

  it('falls back to the head counts when the exact count is larger than the rows returned', async () => {
    db.clamp = 3
    const heads = await Promise.all(seats.map(s => fetchContentWaitingHeads(s, NOW)))
    db.calls = []
    const got = await Promise.all(seats.map(s => fetchContentWaiting(s, NOW)))
    expect(got).toEqual(heads)
    // 1 pile read + 2 head counts for each of 4 seats
    expect(db.calls.filter(c => c === 'cb34_p2_safe_drafts')).toHaveLength(1 + 2 * seats.length)
  })

  it('falls back to the head counts when the pile read fails', async () => {
    const heads = await Promise.all(seats.map(s => fetchContentWaitingHeads(s, NOW)))
    db.failPile = true
    expect(await Promise.all(seats.map(s => fetchContentWaiting(s, NOW)))).toEqual(heads)
  })

  it('a refresh that starts after the read settled reads again', async () => {
    await fetchContentWaiting('ivan', NOW)
    db.calls = []
    await fetchContentWaiting('ivan', NOW)
    expect(db.calls.filter(c => c === 'cb34_p2_safe_drafts')).toHaveLength(1)
  })
})
