import { describe, it, expect, vi, beforeEach } from 'vitest'

// A fake PostgREST builder, only as capable as saveDraftBody actually is.
// Keep the timeout signal on reads and writes so a missing timeout is detectable.
type Step = { table: string; op: 'select' | 'update'; filters: Record<string, unknown>; payload?: unknown; signal?: AbortSignal }
const steps: Step[] = []
let selectQueue: Array<{ data: unknown; error: unknown }> = []
let updateQueue: Array<{ data: unknown; error: unknown; status?: number }> = []

function builder(table: string) {
  const make = (op: 'select' | 'update', payload?: unknown) => {
    const step: Step = { table, op, filters: {}, payload }
    steps.push(step)
    const chain = {
      eq(k: string, v: unknown) { step.filters[`eq:${k}`] = v; return chain },
      is(k: string, v: unknown) { step.filters[`is:${k}`] = v; return chain },
      not(k: string, op: string, v: unknown) { step.filters[`not:${k}:${op}`] = v; return chain },
      abortSignal(signal: AbortSignal) { step.signal = signal; return chain },
      select() {
        const response = Promise.resolve(updateQueue.shift() ?? { data: [], error: null })
        return Object.assign(response, { abortSignal(signal: AbortSignal) { step.signal = signal; return response } })
      },
      maybeSingle() { return Promise.resolve(selectQueue.shift() ?? { data: null, error: null }) },
    }
    return chain
  }
  return {
    select: () => make('select'),
    update: (payload: unknown) => make('update', payload),
  }
}

vi.mock('./supabase', () => ({ supabase: { from: (t: string) => builder(t) } }))

const { approveDraft, skipDraft, approveReviewDraft, saveDraftBody, saveClientDraftBody, DraftSaveConflict } = await import('./content')

beforeEach(() => { steps.length = 0; selectQueue = []; updateQueue = [] })

const OLD = '2026-08-03T10:00:00.123456+00:00'
const NEW = '2026-08-03T10:00:00.123457+00:00'

describe('saveDraftBody — a conflict surfaces, it never picks a winner', () => {
  it('writes when the stored body still matches what the editor opened on', async () => {
    selectQueue = [{ data: { post_body: 'mine', updated_at: OLD }, error: null }]
    updateQueue = [{ data: [{ id: 'd1', updated_at: NEW }], error: null }]
    await expect(saveDraftBody('d1', 'mine, edited', {}, 'mine', OLD)).resolves.toBe(NEW)
    expect(steps.every(s => s.signal instanceof AbortSignal)).toBe(true)
    const upd = steps.find(s => s.op === 'update')!
    expect((upd.payload as Record<string, unknown>).post_body).toBe('mine, edited')
    // The CAS rides in the predicate, and it uses the PRE-FLIGHT value.
    expect(upd.filters['eq:updated_at']).toBe(OLD)
    // Ivan lane only, same scope as approve.
    expect(upd.filters['is:client_id']).toBe(null)
    expect(upd.filters['is:published_at']).toBe(null)
  })

  it('REFUSES to write when an engine moved the body underneath the edit', async () => {
    selectQueue = [{ data: { post_body: 'the engine rewrote this', updated_at: '2026-08-03T11:00:00Z' }, error: null }]
    await expect(saveDraftBody('d1', 'mine, edited', {}, 'mine', OLD))
      .rejects.toBeInstanceOf(DraftSaveConflict)
    // The load-bearing property: NO update was attempted.
    expect(steps.filter(s => s.op === 'update')).toHaveLength(0)
  })

  it('hands back the OTHER text so the operator can decide', async () => {
    selectQueue = [{ data: { post_body: 'theirs', updated_at: '2026-08-03T11:00:00Z' }, error: null }]
    const err = await saveDraftBody('d1', 'mine', {}, 'base', OLD).catch(e => e)
    expect(err).toBeInstanceOf(DraftSaveConflict)
    expect(err.detail.kind).toBe('conflict')
    expect(err.detail.theirs).toBe('theirs')
    expect(err.detail.theirUpdatedAt).toBe('2026-08-03T11:00:00Z')
  })

  it('reports a deleted row as GONE, not as a conflict', async () => {
    selectQueue = [{ data: null, error: null }]
    const err = await saveDraftBody('d1', 'mine', {}, 'base', OLD).catch(e => e)
    expect(err).toBeInstanceOf(DraftSaveConflict)
    expect(err.detail.kind).toBe('gone')
    expect(err.detail.theirs).toBe(null)
  })

  it('treats a null stored body and an empty base as the same thing', async () => {
    selectQueue = [{ data: { post_body: null, updated_at: OLD }, error: null }]
    updateQueue = [{ data: [{ id: 'd1', updated_at: NEW }], error: null }]
    await expect(saveDraftBody('d1', 'first words', {}, '', OLD)).resolves.toBe(NEW)
  })

  it('an RLS-filtered write is an ERROR, never a silent success', async () => {
    // pre-flight agrees, the UPDATE returns zero rows, the re-read shows the
    // body never moved -> the write was filtered away, not raced.
    selectQueue = [
      { data: { post_body: 'mine', updated_at: OLD }, error: null },
      { data: { post_body: 'mine', updated_at: OLD }, error: null },
    ]
    updateQueue = [{ data: [], error: null }]
    await expect(saveDraftBody('d1', 'edited', {}, 'mine', OLD))
      .rejects.toThrow('the database did not accept the edit')
  })

  it('a zero-row UPDATE whose re-read shows a MOVED body is a conflict, not an RLS error', async () => {
    selectQueue = [
      { data: { post_body: 'mine', updated_at: OLD }, error: null },
      { data: { post_body: 'raced in', updated_at: '2026-08-03T12:00:00Z' }, error: null },
    ]
    updateQueue = [{ data: [], error: null }]
    const err = await saveDraftBody('d1', 'edited', {}, 'mine', OLD).catch(e => e)
    expect(err).toBeInstanceOf(DraftSaveConflict)
    expect(err.detail.theirs).toBe('raced in')
  })

  it('stamps the db/025 human-edit marker in the SAME patch as the body', async () => {
    selectQueue = [{ data: { post_body: 'mine', updated_at: OLD }, error: null }]
    updateQueue = [{ data: [{ id: 'd1', updated_at: NEW }], error: null }]
    await saveDraftBody('d1', 'edited', { pillar: 'authority' }, 'mine', OLD)
    const tax = (steps.find(s => s.op === 'update')!.payload as Record<string, Record<string, unknown>>).taxonomy
    expect(tax.human_edited).toBe(true)
    expect(tax.pillar).toBe('authority')
  })

  it.each([[null, null], [null, OLD], [OLD, null], [NEW, OLD], [OLD, '']] as const)(
    'refuses a blind or stale write with server version %s and editor version %s', async (stored, editor) => {
      selectQueue = [{ data: { post_body: 'mine', updated_at: stored }, error: null }]
      await expect(saveDraftBody('d1', 'edited', {}, 'mine', editor)).rejects.toMatchObject({
        detail: { kind: 'conflict', theirs: 'mine', theirUpdatedAt: stored },
      })
      expect(steps.map(s => s.op)).toEqual(['select'])
    },
  )

  it('does not save a side selection from an older read of the same words', async () => {
    selectQueue = [{ data: { post_body: 'mine', updated_at: NEW }, error: null }]
    await expect(saveDraftBody('d1', 'edited', {}, 'mine', NEW, { sourceDetail: {}, readAt: OLD }))
      .rejects.toBeInstanceOf(DraftSaveConflict)
    expect(steps.map(s => s.op)).toEqual(['select'])
  })

  it('preserves metadata read at resolution, even when the editor opened with old metadata', async () => {
    selectQueue = [{ data: { post_body: 'theirs', updated_at: NEW, taxonomy: { pillar: 'current', keep: true } }, error: null }]
    updateQueue = [{ data: [{ id: 'd1', updated_at: '2026-08-03T10:00:01.123457Z' }], error: null }]
    await saveDraftBody('d1', 'my resolved text', { pillar: 'stale' }, 'theirs', NEW)
    expect(steps[1].payload).toMatchObject({
      post_body: 'my resolved text', taxonomy: { pillar: 'current', keep: true, human_edited: true },
    })
  })

  it('distinguishes a racing metadata change from an unchanged filtered row', async () => {
    selectQueue = [OLD, NEW].map(updated_at => ({ data: { post_body: 'mine', updated_at }, error: null }))
    updateQueue = [{ data: [], error: null }]
    await expect(saveDraftBody('d1', 'edited', {}, 'mine', OLD)).rejects.toMatchObject({
      detail: { kind: 'conflict', theirs: 'mine', theirUpdatedAt: NEW },
    })
    expect(steps.map(s => s.op)).toEqual(['select', 'update', 'select'])
  })

  it.each([{ id: 'other', updated_at: NEW }, { id: 'd1' }, { updated_at: NEW }, { id: 'd1', updated_at: OLD }])(
    'rejects a malformed save receipt %j without retry', async receipt => {
      selectQueue = [{ data: { post_body: 'mine', updated_at: OLD }, error: null }]
      updateQueue = [{ data: [receipt], error: null }]
      await expect(saveDraftBody('d1', 'edited', {}, 'mine', OLD)).rejects.toThrow(/confirm/)
      expect(steps.map(s => s.op)).toEqual(['select', 'update'])
    },
  )

  it('requires exactly one returned row for the edited post', async () => {
    selectQueue = [{ data: { post_body: 'mine', updated_at: OLD }, error: null }]
    updateQueue = [{ data: [{ id: 'd1', updated_at: NEW }, { id: 'other', updated_at: NEW }], error: null }]
    await expect(saveDraftBody('d1', 'edited', {}, 'mine', OLD)).rejects.toThrow(/confirm/)
    expect(steps.map(s => s.op)).toEqual(['select', 'update'])
  })

  it.each([0, 504])('does not retry or report success after a lost owner response at %s', async status => {
    selectQueue = [{ data: { post_body: 'mine', updated_at: OLD }, error: null }]
    updateQueue = [{ data: null, error: { message: 'connection lost' }, status }]
    await expect(saveDraftBody('d1', 'edited', {}, 'mine', OLD)).rejects.toThrow(/confirm/)
    expect(steps.map(s => s.op)).toEqual(['select', 'update'])
  })

  it('stops on an unavailable preflight, and never retries a failed write', async () => {
    const error = new Error('offline')
    selectQueue = [{ data: null, error }, { data: { post_body: 'mine', updated_at: OLD }, error: null }]
    await expect(saveDraftBody('d1', 'edited', {}, 'mine', OLD)).rejects.toThrow('offline')
    expect(steps.map(s => s.op)).toEqual(['select'])
    updateQueue = [{ data: null, error }]
    await expect(saveDraftBody('d1', 'edited', {}, 'mine', OLD)).rejects.toThrow('offline')
    expect(steps.map(s => s.op)).toEqual(['select', 'select', 'update'])
  })
})

it('an invalidated member is unavailable at preflight and never supplies hidden conflict text or writes', async () => {
 selectQueue = [{ data: null, error: null }]
 const err = await saveDraftBody('member', 'my edit', {}, 'old released body', OLD).catch(e => e)
 expect(err).toBeInstanceOf(DraftSaveConflict)
 expect(err.detail).toEqual({ kind: 'gone', theirs: null, theirUpdatedAt: null })
 expect(steps.map(s => [s.table, s.op])).toEqual([['cb34_p2_safe_drafts', 'select']])
})
it('a save race uses guarded postflight so hidden text cannot become Preview theirs', async () => {
 selectQueue = [{ data: { post_body: 'mine', updated_at: OLD }, error: null }, { data: null, error: null }]
 updateQueue = [{ data: [], error: null }]
 const err = await saveDraftBody('member', 'edit', {}, 'mine', OLD).catch(e => e)
 expect(err.detail).toEqual({ kind: 'gone', theirs: null, theirUpdatedAt: null })
 expect(steps.map(s => [s.table, s.op])).toEqual([['cb34_p2_safe_drafts', 'select'], ['carousel_drafts', 'update'], ['cb34_p2_safe_drafts', 'select']])
})
it('ordinary conflicts still return the other body from guarded reads while mutations stay raw', async () => {
 selectQueue = [{ data: { post_body: 'ordinary other body', updated_at: OLD }, error: null }]
 const err = await saveDraftBody('ordinary', 'edit', {}, 'base', OLD).catch(e => e)
 expect(err.detail.theirs).toBe('ordinary other body')
 expect(steps[0].table).toBe('cb34_p2_safe_drafts')
})
it('client conflict preflight has the same guarded unavailable behavior', async () => {
 selectQueue = [{ data: null, error: null }]
 const err = await saveClientDraftBody('client-member', 'edit', {}, 'base', OLD).catch(e => e)
 expect(err.detail.theirs).toBeNull()
 expect(steps.map(s => [s.table, s.op])).toEqual([['cb34_p2_safe_drafts', 'select']])
})

describe('Approval as the first step of scheduling', () => {
  it('pins the reviewed version in the approval itself and returns the revision it produced', async () => {
    updateQueue = [{ data: [{ id: 'd1', status: 'approved', updated_at: NEW }], error: null }]
    await expect(approveReviewDraft('d1', OLD)).resolves.toBe(NEW)
    expect(steps[0].filters).toEqual({ 'eq:id': 'd1', 'eq:updated_at': OLD, 'eq:status': 'review',
      'is:published_at': null, 'is:scheduled_at': null, 'is:client_id': null })
  })
  it.each([
    { id: 'other' }, { status: 'review' }, { updated_at: OLD }, { updated_at: undefined }, { updated_at: 'invalid' },
  ])('withholds the scheduling version after an invalid approval receipt %j', async patch => {
    updateQueue = [{ data: [{ id: 'd1', status: 'approved', updated_at: NEW, ...patch }], error: null }]
    await expect(approveReviewDraft('d1', OLD)).rejects.toThrow(/confirm/)
    expect(steps).toHaveLength(1)
  })

  it('refuses a concurrent change and never retries approval', async () => {
    updateQueue = [{ data: [], error: null }]
    await expect(approveReviewDraft('d1', OLD)).rejects.toThrow('changed')
    expect(steps).toHaveLength(1)
  })
})

describe.each([
  { decide: approveDraft, next: 'approved' },
  { decide: skipDraft, next: 'disqualified' },
])('guarded owner decision to $next', ({ decide, next }) => {
  const reviewed = { id: 'd1', client_id: null, status: 'review', updated_at: OLD }
  const saved = { ...reviewed, status: next, updated_at: NEW }

  it.each(['review', 'error'])('uses the exact reviewed state and version when committing a %s row', async status => {
    updateQueue = [{ data: [saved], error: null }]
    await expect(decide('d1', { ...reviewed, status })).resolves.toBeUndefined()
    expect(steps).toEqual([{
      table: 'carousel_drafts', op: 'update', payload: { status: next }, signal: expect.any(AbortSignal),
      filters: { 'eq:id': 'd1', 'is:client_id': null, 'is:published_at': null, 'eq:status': status, 'eq:updated_at': OLD },
    }])
  })

  it.each([{ id: 'other' }, { updated_at: '' }, { client_id: 'risedtc' }, { client_id: 'ivan' }, { status: 'scheduled' }])(
    'refuses a missing revision or a non-actionable review %j', async patch => {
      await expect(decide('d1', { ...reviewed, ...patch })).rejects.toMatchObject({ code: 'version_conflict' })
      expect(steps).toEqual([])
    },
  )

  it('does not re-read and retry a stale decision after the Undo window', async () => {
    updateQueue = [{ data: [], error: null }]
    await expect(decide('d1', reviewed)).rejects.toMatchObject({ code: 'version_conflict' })
    expect(steps).toHaveLength(1)
    expect(steps[0].filters['eq:updated_at']).toBe(OLD)
  })

  it.each([
    { id: 'another' }, { client_id: 'arch' }, { status: 'review' }, { updated_at: OLD },
    { updated_at: undefined }, { updated_at: 'invalid' },
  ])('does not report a malformed or unrelated receipt as saved %j', async patch => {
    updateQueue = [{ data: [{ ...saved, ...patch }], error: null }]
    await expect(decide('d1', reviewed)).rejects.toThrow(/confirm/)
    expect(steps).toHaveLength(1)
  })

  it.each([0, 504])('does not replay an uncertain write after HTTP status %s', async status => {
    updateQueue = [{ data: null, error: { message: 'unavailable' }, status }]
    await expect(decide('d1', reviewed)).rejects.toThrow(/confirm/)
    expect(steps).toHaveLength(1)
  })
})
