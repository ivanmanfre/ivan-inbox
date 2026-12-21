import { beforeEach, describe, expect, it, vi } from 'vitest'
import { approveReaction, approveRiseReaction, type ReactionRow, canApprove, nextFreeSlot, toEvidence, REACTION_SLOT_HOUR_UTC } from './reactions'

describe('nextFreeSlot', () => {
  const now = new Date('2026-08-19T13:00:00Z')

  it('starts at tomorrow, never today', () => {
    // Today's slot hour may already be behind us; a past scheduled_at is a
    // publish-now with extra steps.
    expect(nextFreeSlot([], now)).toBe('2026-08-20T14:00:00.000Z')
  })

  it('takes the EARLIEST free day, not the end of the queue', () => {
    // 20th and 21st are taken, the 22nd is free, and days beyond it are taken
    // too. A queue-position rule would land on the 25th; a reaction posted six
    // days late is an answer nobody is still waiting for.
    const occupied = ['2026-08-20', '2026-08-21', '2026-08-23', '2026-08-24']
    expect(nextFreeSlot(occupied, now)).toBe('2026-08-22T14:00:00.000Z')
  })

  it('crosses a month boundary', () => {
    const late = new Date('2026-08-30T09:00:00Z')
    expect(nextFreeSlot(['2026-08-31'], late)).toBe('2026-09-01T14:00:00.000Z')
  })

  it('honours a caller-supplied hour', () => {
    expect(nextFreeSlot([], now, 9)).toBe('2026-08-20T09:00:00.000Z')
    expect(REACTION_SLOT_HOUR_UTC).toBe(14)
  })

  it('still returns a usable timestamp when the calendar is implausibly full', () => {
    const full = Array.from({ length: 61 }, (_, i) => {
      const d = new Date(Date.UTC(2026, 7, 20 + i))
      return d.toISOString().slice(0, 10)
    })
    // Never an empty string — the caller writes whatever this returns.
    expect(nextFreeSlot(full, now)).toMatch(/^2026-\d\d-\d\dT14:00:00\.000Z$/)
  })
})

describe('canApprove', () => {
  it('refuses a blank or whitespace-only body', () => {
    // There is no generator behind this desk to fill a blank, so an empty body
    // would schedule a post whose text is ''.
    expect(canApprove('')).toBe(false)
    expect(canApprove('   \n  ')).toBe(false)
  })

  it('accepts any real text', () => {
    expect(canApprove('No.')).toBe(true)
  })
})

describe('toEvidence', () => {
  it('reads the first element of the evidence array', () => {
    const e = toEvidence([{ author: 'levie', quotes: 18, thread_url: 'https://x.com/levie/status/1' }])
    expect(e?.author).toBe('levie')
    expect(e?.quotes).toBe(18)
  })

  it('coerces a malformed blob to nulls rather than throwing', () => {
    // One bad row costs that row its numbers; it must not blank the desk.
    const e = toEvidence([{ author: 42, quotes: 'lots', excerpt: '' }])
    expect(e).not.toBeNull()
    expect(e?.author).toBeNull()
    expect(e?.quotes).toBeNull()
    expect(e?.excerpt).toBeNull()
  })

  it('answers null for a missing or non-array evidence column', () => {
    expect(toEvidence(null)).toBeNull()
    expect(toEvidence([])).toBeNull()
    expect(toEvidence({ author: 'levie' })).toBeNull()
  })
})

const db = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }))
vi.mock('./supabase', () => ({ supabase: db }))

describe('reaction draft handoff', () => {
  const idea: ReactionRow = {
    lane: 'ivan', id: 'idea', raw_topic: null, source_ref: null, composite_score: null,
    icp_fit_score: null, why_score: null, ingested_at: null, evidence: null, shot_url: null,
  }
  const created = '2026-08-03T10:00:00.654321+00:00'
  const changed = '2026-08-03T10:00:00.654322+00:00'
  const target = '2026-09-10T09:00:00Z'
  const insert = vi.fn()
  const close = vi.fn()
  const newlyCreated = { id: 'draft', client_id: null, updated_at: created }
  const reread = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    insert.mockResolvedValue({ data: newlyCreated, error: null })
    close.mockResolvedValue({ error: null })
    reread.mockResolvedValue({
      data: { ...newlyCreated, published_at: null, scheduled_at: null, board_visible: true, status: 'review', post_body: 'My words' },
      error: null,
    })
    db.from.mockImplementation((table: string) => {
      if (table === 'carousel_drafts') return {
        insert: () => ({ select: (columns: string) => {
          expect(columns.split(',')).toEqual(expect.arrayContaining(['id', 'client_id', 'updated_at']))
          return { single: insert }
        } }),
      }
      if (table === 'cb34_p2_safe_drafts') {
        const q = { select: () => q, eq: () => q, abortSignal: () => q, maybeSingle: reread }
        return q
      }
      expect(['client_ideas', 'lm_idea_candidates']).toContain(table)
      return { update: () => ({ eq: close }) }
    })
    db.rpc.mockReturnValue({
      abortSignal: async () => ({
        data: { ok: true, id: 'draft', client_id: null, pulled: false, updated_at: changed, scheduled_at: target, status: 'review', board_visible: true },
        error: null,
      }),
    })
  })

  it('dates the owner draft at its freshly inserted revision and closes the candidate last', async () => {
    await expect(approveReaction(idea, 'My words', target)).resolves.toEqual({ draftId: 'draft', scheduledAt: target })
    expect(db.rpc).toHaveBeenCalledExactlyOnceWith('operator_set_schedule_date_checked', {
      p_gate: 'clientops', p_draft_id: 'draft', p_expected_client_id: null,
      p_expected_updated_at: created, p_scheduled_at: target,
    })
    expect(close).toHaveBeenCalledExactlyOnceWith('id', 'idea')
    expect(db.rpc.mock.invocationCallOrder[0]).toBeLessThan(close.mock.invocationCallOrder[0])
  })

  it('leaves the candidate open if the draft changed between insert and schedule', async () => {
    reread.mockResolvedValue({ data: { ...newlyCreated, updated_at: changed, scheduled_at: null, published_at: null }, error: null })
    await expect(approveReaction(idea, 'My words', target)).rejects.toMatchObject({ code: 'version_conflict' })
    expect(db.rpc).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()
  })

  it.each([{ id: null }, { updated_at: null }, { client_id: 'swishdm' }])(
    'does not promote or close either reaction with an invalid insert receipt %j', async patch => {
      insert.mockResolvedValueOnce({ data: { ...newlyCreated, ...patch }, error: null })
      await expect(approveReaction(idea, 'My words', target)).rejects.toThrow(/confirm the new draft/)
      insert.mockResolvedValueOnce({ data: { ...newlyCreated, client_id: 'risedtc', ...patch }, error: null })
      await expect(approveRiseReaction({ ...idea, lane: 'risedtc' }, 'My words')).rejects.toThrow(/confirm the new draft/)
      expect(reread).not.toHaveBeenCalled()
      expect(db.rpc).not.toHaveBeenCalled()
      expect(close).not.toHaveBeenCalled()
    },
  )

  it('uses the newly inserted Rise revision for the client board and keeps the idea open on conflict', async () => {
    insert.mockResolvedValue({ data: { ...newlyCreated, client_id: 'risedtc' }, error: null })
    db.rpc.mockReturnValue({ abortSignal: async () => ({ data: { ok: false, error: 'version_conflict' }, error: null }) })
    await expect(approveRiseReaction({ ...idea, lane: 'risedtc' }, 'My words')).rejects.toMatchObject({ code: 'version_conflict' })
    expect(db.rpc).toHaveBeenCalledExactlyOnceWith('operator_set_board_visible_checked', {
      p_gate: 'clientops', p_draft_id: 'draft', p_expected_client_id: 'risedtc',
      p_expected_updated_at: created, p_visible: true,
    })
    expect(close).not.toHaveBeenCalled()
  })
})
