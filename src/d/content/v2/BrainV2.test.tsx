// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { renderInFrame } from '../../test-utils'
import type { InputsOutlier } from '../../../lib/cb22'
import type { OutlierRow } from '../../../lib/outliers'
import type { PostAudienceRow } from '../../../lib/reach'

// Content Brain, rebuilt 2026-10-15 on Ivan's read of it ("Direction i cant even read it", "up next idk what
// is that", the ideas were famous X accounts, the seat tabs repeated the count). Every read is mocked.
const NOW = Date.parse('2026-10-15T10:00:00Z')
const H = 3_600_000
const DAY = 24 * H
const iso = (ms: number) => new Date(NOW + ms).toISOString()

const lib = vi.hoisted(() => ({ top: [] as unknown[], pool: [] as unknown[], posts: [] as unknown[], inputsFailed: false }))
vi.mock('../../../lib/editorialDirection', () => ({
  readEditorialDirection: vi.fn((_client, lane) => Promise.resolve({ status: 'active', updated_at: '2026-09-28T11:00:00Z', direction: { weekly_policy: {
    status: lane === 'swishdm' ? 'planning_draft' : 'adopted', weekly_total: lane === 'swishdm' ? 5 : 4, objective: 'Grow relevant reach', allocation: { unit: 'count', values: { buyer: 1, reach: 2, consideration: 1 } } } } })),
}))
vi.mock('../../../lib/reach', async orig => ({ ...(await orig<typeof import('../../../lib/reach')>()),
  fetchPostAudience: vi.fn(() => Promise.resolve({ kind: 'ready', rows: lib.posts, followers: null, readAt: iso(0) })) }))
vi.mock('../../../lib/cb22', async orig => ({ ...(await orig<typeof import('../../../lib/cb22')>()),
  fetchInputs: vi.fn(() => Promise.resolve(lib.inputsFailed ? { kind: 'failed', message: 'fit read failed' } : { kind: 'ready', data: { client: 'ivan', week_start: '2026-10-12', top: lib.top, buyers: [], counts: { window: 9, recommended: 1, in_review: 0, judged: 1, outliers: 9, buyers: 0 }, last_run: null, rule: '' } })) }))
vi.mock('../../../lib/outliers', async orig => ({ ...(await orig<typeof import('../../../lib/outliers')>()),
  fetchOutliers: vi.fn(() => Promise.resolve({ kind: 'ready', data: { client: 'ivan', studies: { linkedin: null, x: null }, weeks: [], rows: lib.pool } })) }))
vi.mock('../../../lib/brainPage', async orig => ({ ...(await orig<typeof import('../../../lib/brainPage')>()),
  fetchDecisionHistory: vi.fn(() => Promise.resolve({ rulings: [], links: new Map() })), fetchDraftSources: vi.fn(() => Promise.resolve(new Map())) }))

import { bestPosts, directionWords, nicheList, NicheIdeas, shortReason } from '../ContentBrain'

const LONG = 'A long enough first line about client acquisition for agencies.\nSecond line here with more words in it.'
const out = (o: Partial<OutlierRow> & { post_id: string; platform: 'linkedin' | 'x'; lift: number }): OutlierRow => ({
  author: `author-${o.post_id}`, text: LONG, url: `https://example.test/${o.post_id}`, published_at: iso(-2 * DAY), week: '2026-10-12',
  baseline: 10, baseline_n: 20, likes: 100, reposts: 0, comments: 5, views: null, labels: null, personal: false, traits: [], traits_note: null, buyer: null, idea: null, ...o,
})
const pick = (o: Partial<InputsOutlier> & { post_id: string }): InputsOutlier => ({
  rank: 1, platform: 'linkedin', author: 'Noam', author_url: null, url: 'https://example.test/p', text: 'Sales and marketing should be one conversation.\nMore.',
  published_at: iso(-3 * DAY), lift: 6.2, likes: 80, comments: 4, views: null, is_5x: true, fit: 7, purpose: 'consideration', lane: 'service',
  reason: 'Fits agency founders who sell with content; reframe so the engine does the work.', state: 'recommended', idea: null, ...o,
})

afterEach(() => { cleanup(); localStorage.clear(); lib.top = []; lib.pool = []; lib.posts = []; lib.inputsFailed = false })

describe('niche recommendations', () => {
  it('recommends only current posts with fit 7+, a recognized purpose and a reason, including picks in review', () => {
    const top = [
      pick({ post_id: 'p1' }),
      pick({ post_id: 'null', fit: null }),
      pick({ post_id: 'low', fit: 6 }),
      pick({ post_id: 'none', purpose: 'none' }),
      pick({ post_id: 'unknown', purpose: 'other' }),
      pick({ post_id: 'reasonless', reason: '  ' }),
      pick({ post_id: 'old', published_at: iso(-22 * DAY) }),
      pick({ post_id: 'future', published_at: iso(2 * DAY) }),
      pick({ post_id: 'decided', state: 'decided' }),
      pick({ post_id: 'review', state: 'in_review', idea: { id: 'idea-1' } }),
      pick({ post_id: 'p2', author: 'Maya', fit: 8, purpose: 'buyer', reason: 'Reaches service buyers.' }),
    ]
    const list = nicheList(top, NOW)
    expect(list.map(r => r.post_id)).toEqual(['p1', 'review', 'p2'])
    expect(list[0]).toMatchObject({ picked: true, purpose: 'consideration', why: 'Fits agency founders who sell with content' })
    expect(list[1]).toMatchObject({ picked: true, state: 'in_review', why: 'Fits agency founders who sell with content' })
    expect(list[2]).toMatchObject({ picked: true, purpose: 'buyer', why: 'Reaches service buyers' })
  })
  it('cuts a fit reason to one plain line', () => {
    expect(shortReason('Passes the gate for agency founders; reframe so the engine — not the founder — does it.')).toBe('Passes the gate for agency founders')
    expect(shortReason(null)).toBeNull()
  })
})

describe('direction words', () => {
  it('reads the weekly count first, with the app’s aim words', () => {
    const w = directionWords({ weekly_total: 4, objective: 'Increase relevant reach', allocation: { values: { buyer: 1, reach: 2, consideration: 1 } }, status: 'adopted' })
    expect(w).toEqual({ main: '4 posts a week: 2 for reach, 1 for trust, 1 for buyers', aim: 'Increase relevant reach.', weekly: 4 })
  })
  it('says a planning draft is not adopted yet', () => {
    expect(directionWords({ weekly_total: 5, objective: 'Reach buyers', allocation: { values: { reach: 5 } }, status: 'planning_draft' }).aim).toBe('Draft, not adopted yet. Reach buyers.')
    expect(directionWords(null).main).toBe('No weekly count set.')
  })
})

describe('best posts', () => {
  it('ranks by impressions, the tile’s measure, over the last 12 weeks', () => {
    const p = (id: string, days: number, impressions: number | null, comments = 0) => ({ activity_id: id, post_url: null, published_at: iso(-days * DAY), title: id, impressions, comments, in_pct: null, out_pct: null, members_reached: null }) as PostAudienceRow
    const rows = [p('talked', 5, 300, 40), p('seen', 10, 18000, 2), p('old', 120, 90000), p('mid', 20, 5000), p('none', 3, null, 9)]
    expect(bestPosts(rows, NOW).map(r => r.activity_id)).toEqual(['seen', 'mid', 'talked'])
  })
})

describe('the Content Brain page', () => {
  it('shows no recommendation when the fit read fails, keeps tracked sources available, and retries', async () => {
    lib.top = [pick({ post_id: 'p1' })]
    lib.pool = [out({ post_id: 'raw', platform: 'x', lift: 193 })]
    localStorage.setItem('sb-test-auth-token', JSON.stringify({ user: { id: 'tester' } }))
    localStorage.setItem('swr1:tester:cb22-inputs:ivan', JSON.stringify({ savedAt: iso(0), user: 'tester', payload: { top: lib.top } }))
    lib.inputsFailed = true
    const { container } = renderInFrame(<NicheIdeas lane="ivan" now={NOW} />)
    await waitFor(() => expect(screen.getByText('Could not read the fit picks.')).toBeTruthy())
    expect(container.querySelectorAll('[data-niche-row]')).toHaveLength(0)
    expect(screen.getByText('Tracked sources (1)')).toBeTruthy()
    lib.inputsFailed = false
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(container.querySelectorAll('[data-niche-row]')).toHaveLength(1))
  })

  it('keeps unrelated raw sources in research without presenting them as niche picks', async () => {
    lib.top = [pick({ post_id: 'unjudged', fit: null, purpose: null, reason: null })]
    lib.pool = [
      out({ post_id: 'game', platform: 'x', lift: 193, author: 'Nick Saraev', text: 'A long post about game development and what worked for a new game release.' }),
      out({ post_id: 'baseball', platform: 'linkedin', lift: 8, text: 'A personal baseball outing with friends and a long story about the day.' }),
      out({ post_id: 'appointment', platform: 'linkedin', lift: 6, text: 'A new job appointment and a long account of joining the team.' }),
    ]
    const { container } = renderInFrame(<NicheIdeas lane="ivan" now={NOW} />)
    await waitFor(() => expect(screen.getByText('No verified niche picks in the last 21 days. Browse tracked sources below for research.')).toBeTruthy())
    expect(container.querySelectorAll('[data-niche-row]')).toHaveLength(0)
    expect(screen.getByText('Tracked sources (3)')).toBeTruthy()
  })
})
