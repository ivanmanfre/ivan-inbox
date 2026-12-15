import { expect, it } from 'vitest'
import type { Thread, InboxMessage } from './inbox'
import { fitDecision, type FitRecord } from './decisionEvidence'
import { replyDecision } from './replyDecision'
import { ideaDecision, planDecision } from '../d/content/selectionDecision'
import type { IdeaItem } from '../d/content/ideaModel'
import { insightDecision } from '../d/lanes/v4/insightDecision'
import type { SeatAnalysisInput } from '../d/lanes/v4/SeatInsights'

const at = (day: number) => '2026-12-0' + day + 'T09:00:00Z'
function message(id: string, day: number, patch: Record<string, unknown> = {}) {
  return { id, created_at: at(day), prospect_id: 'p', client_id: 'ivan', direction: 'inbound',
    message_text: id + ' text', ...patch } as unknown as InboxMessage
}
function decision(messages: InboxMessage[], evidence: object, text = 'draft text') {
  const draft = message('draft', 4, { direction: 'outbound', draft_evidence: evidence })
  return replyDecision({ ...draft, messages: [...messages, draft], draft } as unknown as Thread, draft, text)
}

it('separates the input, changed context and later outbound approval', () => {
  const result = decision([message('in', 1), message('other', 2, { client_id: 'other' }),
    message('late', 5), message('discarded', 7, { send_blocked_reason: 'discarded_in_inbox' }), message('approval', 6, { direction: 'outbound', approved_at: at(6) })],
  { replies_to_inbound: 'in', private_reasoning: 'never expose' })!
  const rows = Object.fromEntries(result.rows)
  expect(rows['Linked reply']).toContain('in text')
  expect(rows['Since drafting']).toContain('They replied · 5 Dec')
  expect(rows['Since drafting']).not.toContain('We sent')
  expect(result.caution).toBe(true)
  expect(JSON.stringify(result)).not.toMatch(/never expose|other text|approval text/)
})

it('rejects foreign, missing, ambiguous or superseded inputs', () => {
  const rows = [message('first', 1), message('newer', 2), message('secret', 2, { prospect_id: 'different' })]
  const result = decision(rows, { replies_to_inbound: 'secret' })!
  expect(JSON.stringify(result)).not.toContain('secret')
  expect(Object.fromEntries(result.rows)['Earlier conversation']).toContain('newer text')
  expect(result.caution).toBe(true)
  expect(decision(rows, { input_message_ids: ['first'] })?.caution).toBe(true)
  expect(decision([...rows, message('dup', 2)], { seen_inbound_at: at(2) })?.caution).toBe(true)
  expect(decision(rows, { seen_inbound_at: at(2) })?.caution).toBe(false)
  expect(decision(rows, { seen_inbound_at: at(2) }, 'edited')?.change).toContain('edited')
})

it('labels unlinked input as context and keeps the previous send distinct from a due date', () => {
  const first = message('first', 1)
  const result = decision([first], {})!
  expect(Object.fromEntries(result.rows)['Evidence gap']).toContain('context')
  const follow = decision([first, message('send', 3, { direction: 'outbound', sent_at: at(3) })],
    { followup: { anchor_message_id: 'send', due_at: at(5) } })!
  expect(Object.fromEntries(follow.rows)['Follow-up timing']).toMatch(/Previous send · 3 Dec[\s\S]+Due · 5 Dec/)
  expect(follow.caution).toBe(false)
})

it('distinguishes the fit at send time, listed score and current fit, even at zero', () => {
  const fit = fitDecision({ icp_score: 0, icp_score_at_send: 7, last_dm_sent_at: at(3), last_reply_at: at(1) } as FitRecord, null, 8)
  const rows = Object.fromEntries(fit.rows)
  expect(rows['Fit assessment']).toContain('0/10')
  expect(rows['At send time']).toContain('7/10')
  expect(rows['Earlier score']).toContain('8/10')
  expect(rows['Recorded reason']).toContain('No explanation')
  expect(fit.change).toContain('after our last message')
})

it('only attributes a ranking bonus with consistent scores and same-account evidence', () => {
  const idea = { lane: 'ivan', originalRank: 4, patternBonus: 0.5, rank: 4.5 }
  const score = (client_id: string, n: number, rank = 4.5) => ideaDecision({ ...idea, rank,
    patternRead: { state: 'ready', pattern: { client_id, n, breakouts: 7, base_rate: 0.1 } } } as unknown as IdeaItem)
  expect(score('ivan', 30).change).toContain('4 points')
  expect(score('ivan', 30, 5).caution).toBe(true)
  expect(JSON.stringify(score('ivan', 30, 5))).not.toContain(' = ')
  for (const d of [score('ivan', 7), score('other', 30)]) {
    expect(Object.fromEntries(d.rows)['Past results']).toBeNull()
    expect(d.change).not.toContain('4 points')
  }
  expect(JSON.stringify(ideaDecision({ ...idea, patternBonus: 0, rank: 4 } as IdeaItem))).toContain('bonus 0')
  expect(planDecision({ facts: { pass: false } } as Parameters<typeof planDecision>[0], []).caution).toBe(true)
})

it('identifies the exact sample behind a lane flag', () => {
  const input = { activity: { recent_accepted: 3, recent_invited: 31, poster_checked: 30, poster_yes: 20 } } as SeatAnalysisInput
  const rows = Object.fromEntries(insightDecision('copy-lever', input).rows)
  expect(rows.Sample).toContain('3 of 31')
  expect(rows.Sample).toContain('20 of 30')
  expect(rows['Why it appeared']).toContain('55%')
})

it('only links a LinkedIn post from the selected prospect', () => {
  for (const post_url of ['javascript:alert(1)', 'https://linkedin.com.example.com/posts/a', 'https://www.linkedin.com/in/person']) {
    expect(fitDecision({ post_url } as FitRecord).sourcePost).toBeUndefined()
  }
  const post_url = 'https://www.linkedin.com/feed/update/urn:li:activity:123'
  expect(fitDecision({ post_url } as FitRecord).sourcePost).toBe(post_url)
})
