import type { DateSnapshot } from './content'
import { describe, it, expect, vi, beforeEach } from 'vitest'

// The client lane's write path (inbox-mattan-lane-actions).
//
// Every expectation below mirrors a predicate read off the LIVE function body
// (pg_get_functiondef, 2026-08-03 — goal-runs/inbox-mattan-lane-actions-
// 2026-08-03-out/rpc-defs.json). The point of the file is that if the SQL is
// ever changed, these go red rather than the client lane quietly doing the
// wrong thing to a paying client's board.

type Step = { table: string; op: 'select' | 'update' | 'delete'; filters: Record<string, unknown>; payload?: unknown }
type Call = { name: string; args: Record<string, unknown> }
const steps: Step[] = []
const rpcCalls: Call[] = []
let selectQueue: Array<{ data: unknown; error: unknown }> = []
let writeQueue: Array<{ data: unknown; error: unknown }> = []
let rpcQueue: Array<{ data: unknown; error: unknown; status?: number }> = []

function builder(table: string) {
  const make = (op: Step['op'], payload?: unknown) => {
    const step: Step = { table, op, filters: {}, payload }
    steps.push(step)
    const chain = {
      eq(k: string, v: unknown) { step.filters[`eq:${k}`] = v; return chain },
      is(k: string, v: unknown) { step.filters[`is:${k}`] = v; return chain },
      not(k: string, o: string, v: unknown) { step.filters[`not:${k}:${o}`] = v; return chain },
      abortSignal() { return chain },
      select() {
        return op === 'select' ? chain : Promise.resolve(writeQueue.shift() ?? { data: [{ id: 'd1' }], error: null })
      },
      maybeSingle() { return Promise.resolve(selectQueue.shift() ?? { data: null, error: null }) },
    }
    return chain
  }
  return {
    select: () => make('select'),
    update: (payload: unknown) => make('update', payload),
    delete: () => make('delete'),
  }
}

vi.mock('./supabase', () => ({
  supabase: {
    from: (t: string) => builder(t),
    rpc: (name: string, args: Record<string, unknown>) => {
      rpcCalls.push({ name, args })
      return { abortSignal: () => Promise.resolve(rpcQueue.shift() ?? { data: { ok: true, updated_at: NEW }, error: null }) }
    },
  },
}))

const {
  CLIENT_OPS_GATE, ClientRpcError, DraftSaveConflict, clientRpcMessage,
  canPromote, canUnpromote, clientEditable, clientDeletable,
  setBoardVisible, saveClientDraftBody, deleteClientDraft, setScheduleDateAt, clearScheduleDate,
  clientStageLabel, boardGroupOf, reviewActionable, STAGE_LABEL,
} = await import('./content')

beforeEach(() => {
  steps.length = 0; rpcCalls.length = 0
  selectQueue = []; writeQueue = []; rpcQueue = []
})

const OLD = '2026-08-03T10:00:00.234567+00:00'
const NEW = '2026-08-03T10:00:00.234568+00:00'
const reviewed = { client_id: 'risedtc', updated_at: OLD, board_visible: false }
const clientRow = { ...reviewed, post_body: 'mine' }

// ---------------------------------------------------------------------------

describe('the promote policy mirrors operator_set_board_visible', () => {
  it('promotes ONLY from review — the RPC answers not_in_review for anything else', () => {
    expect(canPromote('review', 'risedtc')).toBe(true)
    for (const s of ['approved', 'scheduled', 'published', 'error', 'disqualified', 'generating']) {
      expect(canPromote(s, 'risedtc')).toBe(false)
    }
  })
  it('never on the Ivan lane — the RPC reads client_id IS NULL as draft_not_found', () => {
    expect(canPromote('review', 'ivan')).toBe(false)
  })
  it('un-promote has no status rule: the not_in_review branch is guarded by p_visible', () => {
    expect(canUnpromote('risedtc', true)).toBe(true)
    expect(canUnpromote('risedtc', false)).toBe(false)
    // NULL is not evidence of promotion.
    expect(canUnpromote('risedtc', null)).toBe(false)
    expect(canUnpromote('risedtc', undefined)).toBe(false)
    expect(canUnpromote('ivan', true)).toBe(false)
  })
  it('approve stays Ivan-only — approving a client row would lock it off the board for good', () => {
    expect(reviewActionable('review', 'risedtc')).toBe(false)
    expect(reviewActionable('error', 'risedtc')).toBe(false)
    expect(reviewActionable('review', 'ivan')).toBe(true)
  })
})

describe('the edit policy mirrors operator_edit_draft_body', () => {
  it("status in ('review','scheduled'), verbatim", () => {
    expect(clientEditable('review', 'risedtc')).toBe(true)
    expect(clientEditable('scheduled', 'risedtc')).toBe(true)
    for (const s of ['published', 'approved', 'error', 'disqualified']) {
      expect(clientEditable(s, 'risedtc')).toBe(false)
    }
  })
  it('the RPC is client-rows-only (client_id IS NOT NULL), so the Ivan lane never uses it', () => {
    expect(clientEditable('review', 'ivan')).toBe(false)
  })
})

describe('the delete policy is OURS, and it protects the board', () => {
  it('a promoted row is not deletable — its copy would outlive it on the client board', () => {
    expect(clientDeletable('risedtc', true)).toBe(false)
  })
  it('a never-promoted row is deletable: it cannot be in the board queue', () => {
    expect(clientDeletable('risedtc', false)).toBe(true)
    expect(clientDeletable('risedtc', null)).toBe(true)
  })
})

// ---------------------------------------------------------------------------

describe('setBoardVisible', () => {
  it('pins the reviewed client and raw revision and returns the confirmed board version', async () => {
    rpcQueue = [{ data: { ok: true, sync_request_id: 42, board_visible: true, updated_at: NEW }, error: null }]
    await expect(setBoardVisible('d1', true, reviewed)).resolves.toBe(NEW)
    expect(rpcCalls).toEqual([{
      name: 'operator_set_board_visible_checked',
      args: { p_gate: CLIENT_OPS_GATE, p_draft_id: 'd1', p_visible: true,
        p_expected_client_id: 'risedtc', p_expected_updated_at: OLD },
    }])
    expect(steps).toEqual([])
  })
  it('refuses to write without an identified client and a reviewed version', async () => {
    for (const row of [undefined, { ...reviewed, updated_at: '' }, { ...reviewed, client_id: null }]) {
      await expect(setBoardVisible('d1', true, row)).rejects.toMatchObject({ code: 'version_conflict' })
    }
    expect(steps).toEqual([])
    expect(rpcCalls).toEqual([])
  })
  it('preserves the server refusal and never falls back to a direct write', async () => {
    rpcQueue = [{ data: { ok: false, error: 'not_in_review' }, error: null }]
    await expect(setBoardVisible('d1', true, reviewed)).rejects.toMatchObject({
      name: 'ClientRpcError', code: 'not_in_review', message: expect.stringContaining('Needs review'),
    })
    expect(rpcCalls).toHaveLength(1)
    expect(steps).toEqual([])
  })
  it('an unknown code keeps its name', () => {
    expect(clientRpcMessage('some_new_rule')).toContain('some_new_rule')
  })
  it('ok:false without a code still throws', async () => {
    rpcQueue = [{ data: { ok: false }, error: null }]
    await expect(setBoardVisible('d1', false, reviewed)).rejects.toBeInstanceOf(ClientRpcError)
  })
  it.each([{ status: 0 }, { status: 502 }, { status: 200 }])('does not retry a missing receipt at $status', async ({ status }) => {
    rpcQueue = [{ data: {}, error: null, status }]
    await expect(setBoardVisible('d1', true, reviewed)).rejects.toThrow(/confirm/)
    expect(rpcCalls).toHaveLength(1)
    expect(steps).toEqual([])
  })
})

describe('saveClientDraftBody', () => {
  it('sends the body and version to one checked RPC without a separate taxonomy update', async () => {
    selectQueue = [{ data: clientRow, error: null }]
    rpcQueue = [{ data: { ok: true, updated_at: NEW }, error: null }]
    await expect(saveClientDraftBody('d1', 'mine, edited', { pillar: 'authority' }, 'mine', OLD)).resolves.toBe(NEW)
    expect(steps.map(s => s.op)).toEqual(['select'])
    expect(steps[0].filters['not:client_id:is']).toBeNull()
    expect(rpcCalls).toEqual([{
      name: 'operator_edit_draft_body_checked',
      args: { p_gate: CLIENT_OPS_GATE, p_draft_id: 'd1', p_body: 'mine, edited',
        p_expected_client_id: 'risedtc', p_expected_updated_at: OLD },
    }])
  })

  it.each([{ post_body: 'an engine rewrote it' }, { updated_at: NEW }, { updated_at: null }])(
    'reports a changed or unversioned row before writing %j', async patch => {
      const row = { ...clientRow, ...patch }
      selectQueue = [{ data: row, error: null }]
      await expect(saveClientDraftBody('d1', 'mine, edited', {}, 'mine', OLD)).rejects.toMatchObject({
        detail: { kind: 'conflict', theirs: row.post_body, theirUpdatedAt: row.updated_at },
      })
      expect(steps.map(s => s.op)).toEqual(['select'])
      expect(rpcCalls).toEqual([])
    },
  )

  it.each([null, { ...clientRow, client_id: 'swishdm' }])('hides a deleted or reassigned row %j', async row => {
    selectQueue = [{ data: row, error: null }]
    await expect(saveClientDraftBody('d1', 'x', {}, 'mine', OLD, 'risedtc')).rejects.toMatchObject({
      detail: { kind: 'gone', theirs: null, theirUpdatedAt: null },
    })
    expect(rpcCalls).toEqual([])
  })

  it('re-reads a lost compare-and-swap within the same client and never stamps or replays it', async () => {
    selectQueue = [{ data: clientRow, error: null }, { data: { ...clientRow, post_body: 'theirs', updated_at: NEW }, error: null }]
    rpcQueue = [{ data: { ok: false, error: 'version_conflict' }, error: null }]
    const error = await saveClientDraftBody('d1', 'my edit', {}, 'mine', OLD, 'risedtc').catch(e => e)
    expect(error).toBeInstanceOf(DraftSaveConflict)
    expect(error.detail).toEqual({ kind: 'conflict', theirs: 'theirs', theirUpdatedAt: NEW })
    expect(steps.map(s => [s.table, s.op, s.filters['eq:client_id']])).toEqual([
      ['cb34_p2_safe_drafts', 'select', 'risedtc'], ['cb34_p2_safe_drafts', 'select', 'risedtc'],
    ])
    expect(rpcCalls).toHaveLength(1)
  })

  it('surfaces a database refusal without leaving a standalone human-edit marker', async () => {
    selectQueue = [{ data: clientRow, error: null }]
    rpcQueue = [{ data: { ok: false, error: 'not_editable' }, error: null }]
    await expect(saveClientDraftBody('d1', 'x', {}, 'mine', OLD)).rejects.toMatchObject({
      code: 'not_editable', message: expect.stringContaining('Needs review or Scheduled'),
    })
    expect(steps.map(s => s.op)).toEqual(['select'])
    expect(rpcCalls).toHaveLength(1)
  })

  it.each([{ id: 'other', updated_at: NEW }, { id: 'd1' }, { id: 'd1', updated_at: OLD }, { client_id: 'swishdm', updated_at: NEW }])(
    'does not confirm a malformed client edit receipt %j', async receipt => {
      selectQueue = [{ data: clientRow, error: null }]
      rpcQueue = [{ data: { ok: true, ...receipt }, error: null }]
      await expect(saveClientDraftBody('d1', 'my edit', {}, 'mine', OLD, 'risedtc')).rejects.toThrow(/confirm/)
      expect(rpcCalls).toHaveLength(1)
      expect(steps.map(s => s.op)).toEqual(['select'])
    },
  )

  it.each([0, 504])('never repeats a client save after a lost response at %s', async status => {
    selectQueue = [{ data: clientRow, error: null }]
    rpcQueue = [{ data: null, error: { message: 'connection lost' }, status }]
    await expect(saveClientDraftBody('d1', 'my edit', {}, 'mine', OLD, 'risedtc')).rejects.toThrow(/confirm/)
    expect(rpcCalls.map(call => call.name)).toEqual(['operator_edit_draft_body_checked'])
    expect(steps.map(s => s.op)).toEqual(['select'])
  })
})

describe('deleteClientDraft', () => {
  const row = { ...reviewed, published_at: null, taxonomy: { source: 'current' } }
  const filters = {
    'eq:id': 'd1', 'eq:client_id': 'risedtc', 'eq:updated_at': OLD,
    'not:board_visible:is': true, 'is:published_at': null,
  }
  const archive = { id: 'd1', status: 'disqualified', updated_at: NEW }

  it('re-reads board visibility and refuses a promoted row', async () => {
    selectQueue = [{ data: { ...row, board_visible: true }, error: null }]
    await expect(deleteClientDraft('d1', {}, reviewed)).rejects.toThrow(/on the client’s board/)
    expect(steps.map(s => s.op)).toEqual(['select'])
  })
  it.each([{ client_id: null }, { client_id: 'ivan' }, { updated_at: '' }])('refuses an unverified delete %j', async patch => {
    await expect(deleteClientDraft('d1', {}, { ...reviewed, ...patch })).rejects.toMatchObject({ code: 'version_conflict' })
    expect(steps).toEqual([])
  })
  it.each([{ client_id: 'swishdm' }, { updated_at: NEW }, { published_at: NEW }])('leaves a changed draft alone %j', async patch => {
    selectQueue = [{ data: { ...row, ...patch }, error: null }]
    await expect(deleteClientDraft('d1', {}, reviewed)).rejects.toMatchObject({ code: 'version_conflict' })
    expect(steps.map(s => s.op)).toEqual(['select'])
  })
  it('hard-deletes only the same private, unpublished revision', async () => {
    selectQueue = [{ data: row, error: null }]
    writeQueue = [{ data: [{ id: 'd1' }], error: null }]
    expect(await deleteClientDraft('d1', {}, reviewed)).toBe('deleted')
    expect(steps[0].filters).toEqual({ 'eq:id': 'd1', 'eq:client_id': 'risedtc' })
    expect(steps[1]).toMatchObject({ op: 'delete', filters })
  })
  it.each([{ data: [], error: null }, { data: null, error: { code: '23503' } }, { data: null, error: { code: '42501' } }])(
    'guards both delete and fallback archive and keeps current taxonomy %j', async refusal => {
      selectQueue = [{ data: { ...row, board_visible: null }, error: null }]
      writeQueue = [refusal, { data: [archive], error: null }]
      expect(await deleteClientDraft('d1', { source: 'older' }, reviewed)).toBe('disqualified')
      expect(steps[1]).toMatchObject({ op: 'delete', filters })
      expect(steps[2]).toMatchObject({
        op: 'update', filters, payload: { status: 'disqualified', taxonomy: { deleted_by_operator: true, source: 'current' } },
      })
    },
  )
  it.each([{ data: null, error: null }, { data: [{ id: 'other' }], error: null }, { data: null, error: { code: 'timeout' } }])(
    'does not try to archive after an uncertain delete %j', async response => {
      selectQueue = [{ data: row, error: null }]
      writeQueue = [response]
      await expect(deleteClientDraft('d1', {}, reviewed)).rejects.toThrow(/confirm deletion/)
      expect(steps.map(s => s.op)).toEqual(['select', 'delete'])
    },
  )
  it.each([{ id: 'other' }, { status: 'review' }, { updated_at: OLD }, { updated_at: null }, { updated_at: 'invalid' }])(
    'requires a matching archive receipt %j', async patch => {
      selectQueue = [{ data: row, error: null }]
      writeQueue = [{ data: [], error: null }, { data: [{ ...archive, ...patch }], error: null }]
      await expect(deleteClientDraft('d1', {}, reviewed)).rejects.toThrow(/confirm the archive/)
    },
  )
  it('refuses a row promoted after the preflight even if neither write returns an error', async () => {
    selectQueue = [{ data: row, error: null }]
    writeQueue = [{ data: [], error: null }, { data: [], error: null }]
    await expect(deleteClientDraft('d1', {}, reviewed)).rejects.toThrow(/neither removed nor archived/)
    expect(steps.slice(1).map(s => s.filters)).toEqual([filters, filters])
  })
})

// ---------------------------------------------------------------------------

describe('clientStageLabel — one status, two meanings, two labels (Ivan’s item 3)', () => {
  it('“Needs review” never appears on either client category', () => {
    expect(clientStageLabel('review', 'board')).not.toContain('Needs review')
    expect(clientStageLabel('review', 'internal')).not.toContain('Needs review')
    // …while the Ivan lane keeps it.
    expect(STAGE_LABEL.review).toBe('Needs review')
  })
  it('names WHOSE review it is', () => {
    // Ivan's own word for it, 2026-08-04: the rows sitting on a client board.
    // Lane-neutral since arch joined risedtc as a second client lane.
    expect(clientStageLabel('review', 'board')).toBe('On buffer · client board')
    expect(clientStageLabel('review', 'internal')).toBe('Waiting on you')
  })
  it('every stage that means two things renders as two different labels', () => {
    // The whole of item 3: these are the stages a client draft can sit at on
    // either side of the promotion line, and none of them may read the same in
    // both categories. (published/error mean one thing, so they share a label.)
    for (const s of ['review', 'approved', 'scheduled'] as const) {
      expect(clientStageLabel(s, 'board')).not.toBe(clientStageLabel(s, 'internal'))
    }
  })
  it('a stage with no client-specific meaning keeps the shared label', () => {
    expect(clientStageLabel('published', 'board')).toBe(STAGE_LABEL.published)
    expect(clientStageLabel('error', 'internal')).toBe(STAGE_LABEL.error)
  })
  it('boardGroupOf treats NULL as not promoted, exactly as countBoardVisible does', () => {
    expect(boardGroupOf({ board_visible: true })).toBe('board')
    expect(boardGroupOf({ board_visible: false })).toBe('internal')
    expect(boardGroupOf({ board_visible: null })).toBe('internal')
    expect(boardGroupOf({})).toBe('internal')
  })
})

describe('Review on the phone', () => {
  const draft = { id: 'd1', client_id: 'risedtc', status: 'review', board_visible: false, published_at: null,
    scheduled_at: null, post_body: 'mine', updated_at: OLD }
  const date = '2027-01-22T17:00:00Z'
  it('scopes both the read and checked edit to the requested client', async () => {
    selectQueue = [{ data: draft, error: null }]
    await saveClientDraftBody('d1', 'edit', {}, 'mine', OLD, 'risedtc')
    expect(steps.map(s => s.filters['eq:client_id'])).toEqual(['risedtc'])
    expect(rpcCalls[0].args.p_expected_client_id).toBe('risedtc')
  })
  it.each([{id:'other'}, {client_id:'swishdm'}, {board_visible:true}, {published_at:OLD}, {status:'scheduled'},
    {scheduled_at:date}, {updated_at:date}, {post_body:'another draft'}])('refuses a new date after the row changed %j', async patch => {
    selectQueue = [{ data: { ...draft, ...patch }, error: null }]
    await expect(setScheduleDateAt('d1', date, { draft, lane: 'risedtc' })).rejects.toThrow(/changed/)
    expect(rpcCalls).toEqual([])
  })
  it('blocks Undo after a second move, a new revision at the same instant or an unavailable read', async () => {
    const saved = { ...draft, scheduled_at: date, updated_at: NEW }
    const guard = { draft: saved, lane: 'risedtc' } as const
    selectQueue = [
      { data: { ...saved, scheduled_at: OLD }, error: null },
      { data: { ...saved, updated_at: '2026-08-03T10:00:00.234569+00:00' }, error: null },
      { data: null, error: { message: 'Offline' } },
    ]
    await expect(clearScheduleDate('d1', guard)).rejects.toThrow(/changed/)
    await expect(clearScheduleDate('d1', guard)).rejects.toThrow(/changed/)
    await expect(clearScheduleDate('d1', guard)).rejects.toThrow(/verify/)
    expect(rpcCalls).toEqual([])
  })
  it('uses the post-write revision, date and promoted status for Undo', async () => {
    const before = { ...draft, board_visible: true }
    const saved = { ...before, scheduled_at: date, updated_at: NEW, status: 'scheduled' }
    const onReceipt = vi.fn<(snapshot: DateSnapshot) => void>()
    selectQueue = [
      { data: before, error: null },
      { data: { ...saved, scheduled_at: '2027-01-22T17:00:00+00:00' }, error: null },
    ]
    rpcQueue = [
      { data: { ok: true, pulled: false, ...saved }, error: null },
      { data: { ok: true, pulled: false, ...saved, scheduled_at: null, updated_at: '2026-08-03T10:00:00.234569+00:00' }, error: null },
    ]
    await setScheduleDateAt('d1', date, { draft: before, lane: 'risedtc', onReceipt })
    expect(onReceipt).toHaveBeenCalledExactlyOnceWith(saved)
    const cleared = vi.fn()
    await clearScheduleDate('d1', { draft: onReceipt.mock.calls[0][0], lane: 'risedtc', onReceipt: cleared })
    expect(cleared).toHaveBeenCalledExactlyOnceWith({ ...saved, scheduled_at: null, updated_at: '2026-08-03T10:00:00.234569+00:00' })
    expect(steps[0].filters['eq:id']).toBe('d1')
    expect(rpcCalls.map(c => [c.args.p_scheduled_at, c.args.p_expected_updated_at])).toEqual([[date, OLD], [null, NEW]])
  })
})
