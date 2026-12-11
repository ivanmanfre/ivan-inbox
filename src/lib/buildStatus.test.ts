import { describe, expect, it } from 'vitest'
import { firstName, readFreshReply, readIvanBuild, readSwishBuild } from './buildStatus'

const hm = (iso: string) => iso.slice(11, 16)
const now = Date.parse('2026-01-05T10:20:00Z')
const ctx = { first: 'Alex', since: '2026-01-05T10:00:00Z', now, hm }

describe('readSwishBuild', () => {
  it('a running build says so, with its start', () => {
    const b = readSwishBuild({ status: 'requested', at: '2026-01-05T10:01:00Z', v8: { state: 'running', first_at: '2026-01-05T10:02:00Z', until: '2026-01-05T10:32:00Z' } }, ctx)
    expect(b?.tone).toBe('wait')
    expect(b?.head).toBe('Alex said yes to the report. It is being built now (started 10:02).')
  })
  it('a request with no live claim reads as queued, and a failed try says when it retries', () => {
    expect(readSwishBuild({ status: 'requested', at: '2026-01-05T10:01:00Z' }, ctx)?.head).toBe('Alex said yes to the report. It is queued to build (asked 10:01).')
    const stale = readSwishBuild({ status: 'requested', at: '2026-01-05T10:01:00Z', v8: { state: 'running', first_at: '2026-01-05T09:00:00Z', until: '2026-01-05T09:30:00Z' } }, ctx)
    expect(stale?.head).toContain('queued')
    expect(readSwishBuild({ status: 'requested', v8: { retry_after: '2026-01-05T10:40:00Z', why: 'proxy' } }, ctx)?.body).toContain('A build try failed (proxy), next try 10:40.')
  })
  it('a held page names what it waits for; an error is an alert', () => {
    expect(readSwishBuild({ status: 'held_rebuild', hold: 'post_accept_check_pending' }, ctx)?.head).toContain('the ChatGPT and Gemini check on the brand to finish')
    const e = readSwishBuild({ status: 'error', error: 'no_evidence', at: '2026-01-05T10:01:00Z' }, ctx)
    expect(e?.tone).toBe('alert')
    expect(e?.head).toContain('could not be built: there are no saved ChatGPT or Gemini answers')
  })
  it('a built page with no waiting reply links the page; nothing stamped draws nothing', () => {
    expect(readSwishBuild({ status: 'built_held', url: 'https://example.com/p/', at: '2026-01-05T10:01:00Z' }, ctx)?.url).toBe('https://example.com/p/')
    // a page built for an earlier yes says nothing about a later "thanks"
    expect(readSwishBuild({ status: 'built_held', url: 'https://example.com/p/', at: '2026-01-02T10:01:00Z' }, ctx)).toBeNull()
    expect(readSwishBuild(null, ctx)).toBeNull()
    expect(readSwishBuild({}, ctx)).toBeNull()
  })
})

describe('readIvanBuild', () => {
  it('an attempt after the yes reads as building while inside the run window', () => {
    const b = readIvanBuild({ requested_at: '2026-01-05T10:12:00Z', first_requested_at: '2026-01-05T10:12:00Z', attempts: 1 }, ctx)
    expect(b?.tone).toBe('wait')
    expect(b?.head).toBe('Alex said yes to the audit. It is being built now (started 10:12).')
    expect(b?.body).toContain('usually within 30 minutes')
  })
  it('a stale stamp from an older yes draws nothing (the drafter never clears it)', () => {
    expect(readIvanBuild({ requested_at: '2025-12-01T10:00:00Z', attempts: 2 }, ctx)).toBeNull()
    expect(readIvanBuild({ requested_at: '2026-01-05T10:12:00Z' }, { ...ctx, since: null })).toBeNull()
  })
  it('a failed build try shows an alert with the failure time and reason instead of "being built now"', () => {
    const b = readIvanBuild({
      requested_at: '2026-01-05T10:12:00Z',
      first_requested_at: '2026-01-05T10:02:00Z',
      attempts: 2,
      state: 'failed',
      last_failed_at: '2026-01-05T10:14:00Z',
      last_error: 'RuntimeError: diagnosis check rejected count',
    }, ctx)
    expect(b?.tone).toBe('alert')
    expect(b?.head).toBe('Alex said yes to the audit. The last audit build try failed at 10:14 (try 2).')
    expect(b?.body).toContain('RuntimeError: diagnosis check rejected count')
  })
  it('a newer retry attempt supersedes an older failure timestamp', () => {
    const b = readIvanBuild({
      requested_at: '2026-01-05T10:18:00Z',
      first_requested_at: '2026-01-05T10:02:00Z',
      attempts: 3,
      last_failed_at: '2026-01-05T10:14:00Z',
      last_error: 'old error',
    }, ctx)
    expect(b?.tone).toBe('wait')
    expect(b?.head).toContain('It is being built now')
    expect(b?.body).toContain('try 3, the last one at 10:18')
  })
  it('an attempt older than 15 minutes without completion alerts as unfinished instead of "being built now"', () => {
    const b = readIvanBuild({ requested_at: '2026-01-05T10:02:00Z', first_requested_at: '2026-01-05T10:02:00Z', attempts: 1 }, ctx)
    expect(b?.tone).toBe('alert')
    expect(b?.head).toBe('Alex said yes to the audit. Build try 1 from 10:02 did not finish.')
  })
  it('exhausted retries alert instead of saying "being built now"', () => {
    const b = readIvanBuild({
      requested_at: '2026-01-05T10:15:00Z',
      first_requested_at: '2026-01-05T09:00:00Z',
      attempts: 4,
      exhausted_alert_at: '2026-01-05T10:18:00Z',
      last_error: 'RuntimeError: failed 4x',
    }, ctx)
    expect(b?.tone).toBe('alert')
    expect(b?.head).toBe('Alex said yes to the audit. The audit build failed after 4 tries.')
    expect(b?.body).toContain('RuntimeError: failed 4x')
  })
  it('a completed build waiting on page publication says so clearly', () => {
    const b = readIvanBuild({
      requested_at: '2026-01-05T10:12:00Z',
      first_requested_at: '2026-01-05T10:02:00Z',
      attempts: 2,
      state: 'complete',
      completed_at: '2026-01-05T10:15:00Z',
    }, ctx)
    expect(b?.tone).toBe('wait')
    expect(b?.head).toBe('Alex said yes to the audit. The audit is built (10:15). Waiting for the page to publish.')
  })
  it('a slow build says how many tries; a thin profile is an alert', () => {
    expect(readIvanBuild({ requested_at: '2026-01-05T10:15:00Z', first_requested_at: '2026-01-05T09:00:00Z', attempts: 4 }, ctx)?.body).toContain('try 4, the last one at 10:15')
    expect(readIvanBuild({ skipped: 'thin_corpus', at: '2026-01-05T10:03:00Z' }, ctx)?.tone).toBe('alert')
    expect(readIvanBuild({ skipped: 'thin_corpus', at: '2025-07-01T10:00:00Z' }, ctx)).toBeNull()
  })
})

describe('readFreshReply', () => {
  it('a reply the drafter has not read yet says so, inside the run window only', () => {
    expect(readFreshReply({ ...ctx, now: Date.parse('2026-01-05T10:03:00Z') }, 15)?.head).toBe('Alex replied 3 min ago. The drafter has not read it yet.')
    expect(readFreshReply({ ...ctx, now: Date.parse('2026-01-05T10:30:00Z') }, 15)).toBeNull()
    expect(readFreshReply({ ...ctx, now: Date.parse('2026-01-05T10:03:00Z') }, 15, '2026-01-05T10:02:00Z')).toBeNull()
  })
})

describe('firstName', () => {
  it('skips a leading initial', () => {
    expect(firstName('C. Jane Example')).toBe('Jane')
    expect(firstName('Alex Example')).toBe('Alex')
    expect(firstName('J')).toBe('J')
  })
})
