import { describe, it, expect, vi, beforeEach } from 'vitest'

import type { DateSnapshot } from './content'

// The calendar verifies a safe-view snapshot, then uses the checked date RPC.
// The separate operator_schedule_draft action promotes the post to the board.
type Call = { name: string; args: Record<string, unknown> }
type Result = { data: unknown; error: unknown; status?: number }
const rpcCalls: Call[] = []
const reads: string[] = []
let rpcQueue: Array<Result | Error> = []
let readQueue: Result[] = []
const old = '2026-08-03T10:00:00.654321+00:00'
const saved = '2026-08-03T10:00:00.654322+00:00'
const target = '2026-09-01T09:00:00Z'
const draft: DateSnapshot = {
  id: 'd', client_id: null, status: 'review', board_visible: false, published_at: null,
  post_body: 'Reviewed words', scheduled_at: null, updated_at: old,
}
const read = (row: DateSnapshot | null): Result => ({ data: row, error: null })
const receipt = (at: string | null, patch: Partial<DateSnapshot> & { pulled?: boolean } = {}): Result => ({
  data: { ok: true, id: draft.id, client_id: draft.client_id, pulled: false, scheduled_at: at, updated_at: saved, status: 'review', board_visible: false, ...patch }, error: null,
})

vi.mock('./supabase', () => ({
  supabase: {
    from: (table: string) => {
      expect(table).toBe('cb34_p2_safe_drafts')
      const q = {
        select() { return q },
        eq(key: string, value: string) { expect(key).toBe('id'); reads.push(value); return q },
        abortSignal(signal: AbortSignal) { expect(signal).toBeInstanceOf(AbortSignal); return q },
        maybeSingle() { return Promise.resolve(readQueue.shift() ?? read({ ...draft, id: reads.at(-1)! })) },
      }
      return q
    },
    rpc: (name: string, args: Record<string, unknown>) => {
      rpcCalls.push({ name, args })
      const next = rpcQueue.shift()
      if (name === 'operator_schedule_draft') return Promise.resolve(next)
      return {
        abortSignal(signal: AbortSignal) {
          expect(signal).toBeInstanceOf(AbortSignal)
          return next instanceof Error ? Promise.reject(next) : Promise.resolve(next)
        },
      }
    },
  },
}))

const {
  scheduleDraftAt, setScheduleDateAt, clearScheduleDate, CLIENT_OPS_GATE, ClientRpcError, clientRpcMessage,
} = await import('./content')
const { publishAtForDay, canMoveDate } = await import('./calendarItems')

beforeEach(() => { reads.length = 0; readQueue = []; rpcCalls.length = 0; rpcQueue = [] })

describe('scheduleDraftAt — the payload', () => {
  it('calls operator_schedule_draft with the three named params, and nothing else', async () => {
    rpcQueue = [{ data: { ok: true, scheduled_at: '2026-09-01T09:00:00Z' }, error: null }]
    await scheduleDraftAt('draft-1', '2026-09-01T09:00:00Z')
    expect(rpcCalls).toHaveLength(1)
    expect(rpcCalls[0].name).toBe('operator_schedule_draft')
    expect(rpcCalls[0].args).toEqual({
      p_gate: CLIENT_OPS_GATE,
      p_draft_id: 'draft-1',
      p_publish_at: '2026-09-01T09:00:00Z',
    })
    expect(Object.keys(rpcCalls[0].args)).toHaveLength(3)
  })

  it('the gate literal is the one operator_gate_ok hashes', () => {
    expect(CLIENT_OPS_GATE).toBe('clientops')
  })

  it('returns the date the DATABASE ended up holding, not the one we asked for', async () => {
    rpcQueue = [{ data: { ok: true, scheduled_at: '2026-09-01T13:00:00Z' }, error: null }]
    expect(await scheduleDraftAt('d', '2026-09-01T09:00:00Z')).toBe('2026-09-01T13:00:00Z')
  })

  it('falls back to what was sent when the row comes back without one', async () => {
    rpcQueue = [{ data: { ok: true }, error: null }]
    expect(await scheduleDraftAt('d', '2026-09-01T09:00:00Z')).toBe('2026-09-01T09:00:00Z')
  })

  it('the day the operator picked survives the round trip into the payload', async () => {
    const iso = publishAtForDay('2026-08-12T10:30:00Z', '2026-08-19')
    rpcQueue = [{ data: { ok: true, scheduled_at: iso }, error: null }]
    await scheduleDraftAt('d', iso)
    expect(rpcCalls[0].args.p_publish_at).toBe(iso)
    expect(new Date(String(rpcCalls[0].args.p_publish_at)).getDate()).toBe(19)
  })
})

describe('scheduleDraftAt — the refusals, in the server’s own words', () => {
  const refuses = async (code: string) => {
    rpcQueue = [{ data: { ok: false, error: code }, error: null }]
    return scheduleDraftAt('d', '2026-09-01T09:00:00Z').catch(e => e)
  }

  it('🔴 not_a_client_draft: the Ivan lane is refused BY THE DATABASE, not by us', async () => {
    const e = await refuses('not_a_client_draft') as { code: string; message: string }
    expect(e).toBeInstanceOf(ClientRpcError)
    expect(e.code).toBe('not_a_client_draft')
    expect(e.message).toContain('your own drafts')
  })

  it('awaiting_media keeps its own sentence — a regen clears image_urls', async () => {
    const e = await refuses('awaiting_media') as { message: string }
    expect(e.message).toBe(clientRpcMessage('awaiting_media'))
  })

  it('an unknown refusal keeps its raw code rather than being smoothed away', async () => {
    const e = await refuses('some_new_rule') as { message: string }
    expect(e.message).toContain('some_new_rule')
  })

  it('a transport error is an error, never a silent success', async () => {
    rpcQueue = [{ data: null, error: { message: 'network down' } }]
    await expect(scheduleDraftAt('d', '2026-09-01T09:00:00Z')).rejects.toThrow('network down')
  })
})

describe('setScheduleDateAt — checked calendar write', () => {
  it.each([null, 'ivan', 'risedtc'] as const)('uses the exact stored client %s and raw preflight version', async client_id => {
    readQueue = [read({ ...draft, client_id })]
    rpcQueue = [receipt(target, { client_id })]
    await setScheduleDateAt('d', target, { lane: client_id ?? 'ivan', draft: { ...draft, client_id } })
    expect(reads).toEqual(['d'])
    expect(rpcCalls).toEqual([{
      name: 'operator_set_schedule_date_checked',
      args: {
        p_gate: CLIENT_OPS_GATE, p_draft_id: 'd', p_scheduled_at: target,
        p_expected_client_id: client_id, p_expected_updated_at: old,
      },
    }])
  })

  it('passes the stored time to Undo when the database chose a different time', async () => {
    const actual = '2026-09-01T13:00:00Z'
    const onReceipt = vi.fn()
    rpcQueue = [receipt(actual)]
    await expect(setScheduleDateAt('d', target, { lane: 'ivan', draft, onReceipt })).resolves.toBe(actual)
    expect(onReceipt).toHaveBeenCalledExactlyOnceWith({ ...draft, updated_at: saved, scheduled_at: actual })
  })

  it('allows a plan summary with matching version and an equivalent date offset', async () => {
    readQueue = [read({ ...draft, scheduled_at: target })]
    const later = '2026-09-02T09:00:00Z'
    rpcQueue = [receipt(later)]
    await expect(setScheduleDateAt('d', later, {
      lane: 'ivan', expectedDate: '2026-09-01T11:00:00+02:00', expectedVersion: old,
    })).resolves.toBe(later)
    expect(rpcCalls[0].args.p_expected_updated_at).toBe(old)
  })

  it.each([
    { lane: 'ivan', expectedDate: target, expectedVersion: old },
    { lane: 'risedtc', expectedDate: null, expectedVersion: old },
    { lane: 'ivan', expectedDate: null, expectedVersion: '' },
    { lane: 'ivan', expectedDate: null, expectedVersion: saved },
  ] as const)('refuses a stale plan summary without writing %j', async guard => {
    await expect(setScheduleDateAt('d', target, guard)).rejects.toMatchObject({ code: 'version_conflict' })
    expect(rpcCalls).toEqual([])
  })

  it('refuses an explicit ivan client row when the Plan expected the owner', async () => {
    readQueue = [read({ ...draft, client_id: 'ivan' })]
    await expect(setScheduleDateAt('d', target, {
      lane: 'ivan', expectedDate: null, expectedVersion: old,
    })).rejects.toMatchObject({ code: 'version_conflict' })
    expect(rpcCalls).toEqual([])
  })

  it('refuses a legacy Plan caller that only guarded the date, even on an exact date match', async () => {
    readQueue = [read({ ...draft, scheduled_at: target })]
    // @ts-expect-error A stale bundle can still supply an unversioned summary at runtime.
    await expect(setScheduleDateAt('d', saved, { lane: 'ivan', expectedDate: target })).rejects.toMatchObject({ code: 'version_conflict' })
    expect(rpcCalls).toEqual([])
  })

  it('does not arm a client draft changed at the same date, even by one microsecond', async () => {
    readQueue = [read({ ...draft, client_id: 'swishdm', board_visible: true, scheduled_at: target, updated_at: saved })]
    await expect(setScheduleDateAt('d', '2026-09-02T09:00:00Z', {
      lane: 'swishdm', expectedDate: target, expectedVersion: old,
    })).rejects.toMatchObject({ code: 'version_conflict' })
    expect(rpcCalls).toEqual([])
  })

  it.each([null, { ...draft, updated_at: '' }, { ...draft, published_at: target }])(
    'does not write without a live, versioned and unpublished row %j', async row => {
      readQueue = [read(row)]
      await expect(setScheduleDateAt('d', target, { lane: 'ivan', draft })).rejects.toMatchObject({ code: 'version_conflict' })
      expect(rpcCalls).toEqual([])
    },
  )

  it('does not re-read and retry a server-side version conflict', async () => {
    const onReceipt = vi.fn()
    rpcQueue = [{ data: { ok: false, error: 'version_conflict' }, error: null }]
    await expect(setScheduleDateAt('d', target, { draft, lane: 'ivan', onReceipt }))
      .rejects.toMatchObject({ code: 'version_conflict' })
    expect(reads).toEqual(['d'])
    expect(rpcCalls).toHaveLength(1)
    expect(onReceipt).not.toHaveBeenCalled()
  })

  it('surfaces a database error', async () => {
    rpcQueue = [{ data: null, error: { message: 'permission denied' }, status: 403 }]
    await expect(setScheduleDateAt('d', target, { lane: 'ivan', draft })).rejects.toThrow('permission denied')
    expect(reads).toEqual(['d'])
    expect(rpcCalls).toHaveLength(1)
  })
})

describe('lost or partial schedule confirmations', () => {
  const after = { ...draft, scheduled_at: target, updated_at: saved }
  it.each([
    new Error('dropped connection'),
    { data: null, error: { message: 'timeout' }, status: 0 },
    { data: null, error: { message: 'gateway timeout' }, status: 504 },
    { data: { ok: true }, error: null },
    receipt(target, { id: 'another' }), receipt(target, { client_id: 'risedtc' }),
    receipt(target, { id: undefined }), receipt(target, { client_id: undefined }),
    receipt(target, { pulled: undefined }), receipt(target, { pulled: true }),
    receipt(target, { status: undefined }), receipt(target, { board_visible: undefined }),
    receipt(target, { updated_at: undefined }), receipt('invalid time'),
    receipt(target, { status: 'published' }), receipt(target, { board_visible: true }),
    receipt(target, { updated_at: 'invalid' }),
    receipt(target, { updated_at: old }), receipt(null),
  ])('checks the post exactly once and never gives Undo a guessed revision %j', async response => {
    const onReceipt = vi.fn()
    readQueue = [read(draft), read(after)]
    rpcQueue = [response]
    await expect(setScheduleDateAt('d', target, { draft, lane: 'ivan', onReceipt })).resolves.toBe(target)
    expect(reads).toEqual(['d', 'd'])
    expect(rpcCalls).toHaveLength(1)
    expect(onReceipt).not.toHaveBeenCalled()
  })

  it.each([
    null, draft, { ...after, updated_at: old }, { ...after, updated_at: 'invalid' }, { ...after, id: 'other' }, { ...after, client_id: 'risedtc' },
    { ...after, board_visible: true }, { ...after, status: 'scheduled' }, { ...after, published_at: target },
    { ...after, post_body: 'changed elsewhere' }, { ...after, scheduled_at: '2026-09-02T09:00:00Z' },
  ])('does not infer success from a missing or conflicting post %j', async row => {
    const onReceipt = vi.fn()
    readQueue = [read(draft), read(row)]
    rpcQueue = [new Error('connection lost')]
    await expect(setScheduleDateAt('d', target, { draft, lane: 'ivan', onReceipt })).rejects.toThrow(/confirm/)
    expect(reads).toEqual(['d', 'd'])
    expect(rpcCalls).toHaveLength(1)
    expect(onReceipt).not.toHaveBeenCalled()
  })

  it.each([
    new Error('connection lost'), receipt(null), receipt(null, { pulled: undefined }),
    receipt(null, { pulled: true, status: 'scheduled' }), receipt(null, { pulled: true, id: undefined }),
    receipt(null, { pulled: true, client_id: undefined }), receipt(null, { pulled: true, updated_at: old }),
  ])('cannot confirm a queue cancellation just because the draft returned to review %j', async response => {
    const armed = { ...draft, scheduled_at: target, status: 'scheduled' }
    const onReceipt = vi.fn()
    readQueue = [read(armed), read({ ...draft, updated_at: saved })]
    rpcQueue = [response]
    await expect(clearScheduleDate('d', { lane: 'ivan', draft: armed, onReceipt })).rejects.toThrow(/confirm cancellation/)
    expect(reads).toEqual(['d', 'd'])
    expect(rpcCalls).toHaveLength(1)
    expect(onReceipt).not.toHaveBeenCalled()
  })

  it('accepts a confirmed owner queue cancellation without offering an Undo', async () => {
    const armed = { ...draft, scheduled_at: target, status: 'scheduled' }
    const onReceipt = vi.fn()
    readQueue = [read(armed)]
    rpcQueue = [receipt(null, { pulled: true })]
    await expect(clearScheduleDate('d', { lane: 'ivan', draft: armed, onReceipt })).resolves.toEqual({ pulled: true })
    expect(rpcCalls).toHaveLength(1)
    expect(rpcCalls[0].args.p_scheduled_at).toBeNull()
    expect(onReceipt).not.toHaveBeenCalled()
  })
})

describe('the calendar move, end to end at the wire', () => {
  // What the component does on Move, with the network mocked: pick a day →
  // publishAtForDay → setScheduleDateAt. Check both account scopes.
  const move = async (row: { status: string; client_id: string | null }, at: string | null, day: string) => {
    if (!canMoveDate(row)) return { offered: false as const }
    const iso = publishAtForDay(at, day)
    const current = { ...draft, ...row, scheduled_at: at }
    readQueue = [read(current)]
    const lane = row.client_id === 'risedtc' ? 'risedtc' : 'ivan'
    return { offered: true as const, at: await setScheduleDateAt('d', iso, { draft: current, lane }), iso }
  }

  it('🔴 an IVAN row is offered the move and the day survives into the payload', async () => {
    rpcQueue = [receipt('2026-08-19T14:30:00Z', { status: 'scheduled' })]
    const r = await move({ status: 'scheduled', client_id: null }, '2026-08-12T10:30:00Z', '2026-08-19')
    expect(r.offered).toBe(true)
    expect(rpcCalls[0].name).toBe('operator_set_schedule_date_checked')
    expect(new Date(String(rpcCalls[0].args.p_scheduled_at)).getDate()).toBe(19)
  })

  it('a CLIENT review row takes the same path — one write, one function', async () => {
    rpcQueue = [receipt('2026-08-19T14:30:00Z', { client_id: 'risedtc' })]
    await move({ status: 'review', client_id: 'risedtc' }, '2026-08-12T10:30:00Z', '2026-08-19')
    expect(rpcCalls).toHaveLength(1)
    expect(rpcCalls[0].name).toBe('operator_set_schedule_date_checked')
  })

  it('a published row is never offered the control, so no call is made at all', async () => {
    const r = await move({ status: 'published', client_id: 'risedtc' }, '2026-08-12T10:30:00Z', '2026-08-19')
    expect(r.offered).toBe(false)
    expect(rpcCalls).toHaveLength(0)
  })

  it('🔴 bad_status reaches the operator as a SENTENCE, not as a raw code', async () => {
    rpcQueue = [{ data: { ok: false, error: 'bad_status', status: 'published' }, error: null }]
    const e = await setScheduleDateAt('d', target, { lane: 'ivan', draft }).catch(err => err) as { code: string; message: string }
    expect(e).toBeInstanceOf(ClientRpcError)
    expect(e.code).toBe('bad_status')
    // this string is what the calendar renders in .ops-err
    expect(e.message).toBe(clientRpcMessage('bad_status'))
    expect(e.message).toContain('Needs review or Scheduled')
    expect(e.message).toContain('Nothing changed')
    expect(e.message).not.toContain('bad_status')
  })

  it('not_found and bad_gate keep their own sentences too', async () => {
    for (const code of ['not_found', 'bad_gate']) {
      rpcQueue = [{ data: { ok: false, error: code }, error: null }]
      const e = await setScheduleDateAt('d', target, { lane: 'ivan', draft }).catch(err => err) as { code: string; message: string }
      expect(e.code).toBe(code)
      expect(e.message).toBe(clientRpcMessage(code))
    }
  })
})
