import { beforeEach, describe, expect, it, vi } from 'vitest'

// scheduleGuarded: a past time is refused before any write, and the stored scheduled_at comes back
// (the weekday guard trigger can store another day than the one asked for).
const db = vi.hoisted(() => ({ result: { data: [{ id: 'd1', client_id: null, status: 'scheduled', published_at: null, scheduled_at: '2099-01-07T09:45:00Z', updated_at: '2026-09-11T13:02:09.130102Z' }], error: null } as { data: unknown; error: unknown; status?: number }, update: vi.fn(), filter: vi.fn() }))
const move = vi.hoisted(() => vi.fn())
vi.mock('../../lib/content', async importOriginal => ({ ...await importOriginal<typeof import('../../lib/content')>(), setScheduleDateAt: move }))
vi.mock('../../lib/supabase', () => {
  const chain: Record<string, unknown> = {}
  for (const k of ['from', 'eq', 'is', 'in']) chain[k] = (...args: unknown[]) => { db.filter(k, ...args); return chain }
  chain.update = (v: unknown) => { db.update(v); return chain }
  chain.select = () => ({ abortSignal: () => Promise.resolve(db.result) })
  return { supabase: chain }
})
import { scheduleGuarded } from './writes'

const review = { id: 'd1', client_id: null, updated_at: '2026-09-10T11:00:00.123456Z', status: 'approved', scheduled_at: null }
beforeEach(() => { db.filter.mockReset(); db.update.mockReset(); db.result = { data: [{ id: 'd1', client_id: null, status: 'scheduled', published_at: null, scheduled_at: '2099-01-07T09:45:00Z', updated_at: '2026-09-11T13:02:09.130102Z' }], error: null } })

describe('scheduleGuarded', () => {
  it('refuses a time that already passed and writes nothing', async () => {
    await expect(scheduleGuarded('d1', '2020-01-01T09:45:00Z', review)).rejects.toThrow('already passed')
    expect(db.update).not.toHaveBeenCalled()
  })
  it('returns the time the row now holds, which may be another day than asked', async () => {
    const receive = vi.fn()
    await expect(scheduleGuarded('d1', '2099-01-05T09:45:00Z', review, receive)).resolves.toBe('2099-01-07T09:45:00Z')
    expect(receive).toHaveBeenCalledWith(expect.objectContaining({ scheduled_at: '2099-01-07T09:45:00Z', updated_at: '2026-09-11T13:02:09.130102Z' }))
    expect(db.update).toHaveBeenCalledWith({ status: 'scheduled', scheduled_at: '2099-01-05T09:45:00Z' })
  })
  it('requires the exact reviewed revision, status, date and Ivan scope in the update', async () => {
    await scheduleGuarded('d1', '2099-01-05T09:45:00Z', review)
    expect(db.filter).toHaveBeenCalledWith('eq', 'updated_at', review.updated_at)
    expect(db.filter).toHaveBeenCalledWith('eq', 'status', 'approved')
    expect(db.filter).toHaveBeenCalledWith('is', 'client_id', null)
    expect(db.filter).toHaveBeenCalledWith('is', 'scheduled_at', null)
    expect(db.filter).toHaveBeenCalledWith('is', 'published_at', null)
  })
  it('moves an armed post only through the publisher lock and returns its actual slot', async () => {
    const previous = '2099-02-05T09:45:00Z'
    const target = '2099-01-05T09:45:00Z'
    const stored = '2099-01-06T09:45:00Z'
    const onReceipt = vi.fn()
    move.mockResolvedValueOnce(stored)
    await expect(scheduleGuarded('d1', target, { ...review, scheduled_at: previous, status: 'scheduled' }, onReceipt)).resolves.toBe(stored)
    expect(move).toHaveBeenCalledWith('d1', target, { lane: 'ivan', expectedDate: previous, expectedVersion: review.updated_at, onReceipt })
    expect(db.update).not.toHaveBeenCalled()
  })
  it.each([{ id: 'other' }, { client_id: 'arch' }, { updated_at: '' }, { status: 'published' }, { published_at: '2026-05-01' }])('refuses an unsafe review before writing %j', async patch => {
    await expect(scheduleGuarded('d1', '2099-01-05T09:45:00Z', { ...review, ...patch })).rejects.toThrow('Not scheduled')
    expect(db.update).not.toHaveBeenCalled()
  })
  it.each([{ status: 0, data: null }, { status: 503, data: null }, { status: 200, data: [{ id: 'other' }] }, { status: 200, data: [{ id: 'd1' }] }])('does not claim a schedule from a lost or malformed receipt %j', async response => {
    db.result = { ...response, error: response.status === 503 ? { message: 'Unavailable' } : null }
    await expect(scheduleGuarded('d1', '2099-01-05T09:45:00Z', review)).rejects.toThrow('confirm the schedule')
  })
  it('an empty answer is still a refusal', async () => {
    db.result = { data: [], error: null }
    await expect(scheduleGuarded('d1', '2099-01-05T09:45:00Z', review)).rejects.toThrow('Not scheduled')
  })
})
