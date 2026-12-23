import { describe, expect, it } from 'vitest'
import {
  answerHeadline, cardLines, FAMILY_LABEL, FAMILY_LANE, familyLabel, groupStateWord, heroSaysFailed, looksRaw,
  sanitizeBody, severityShape, stateWord, stripMarkdown, type FamilyKey,
} from './families'
import type { Notification } from '../../../lib/turns'
import { isExplicitFamily, kindFor } from '../../../lib/alertKinds'

// Every body below is copied verbatim (or near-verbatim, trimmed) from
// 00-notification-families.md §3 "Verbatim examples per family" — the brief's
// own instruction: "tested against the verbatim bodies ... it must produce a
// sane word for every family's examples and never a raw token like
// PARENT_CONNECTING."

function n(family: FamilyKey, body: string, extra: Partial<Notification> = {}): Notification {
  return {
    id: 'x', family, source: null, severity: 'info', title: body.slice(0, 40),
    body, url: null, media: null, group_key: null, tenant: null, count: 1,
    first_seen_at: '', last_seen_at: '', created_at: '', read_at: null, dismissed_at: null,
    ...extra,
  }
}

const ALL_FAMILIES: FamilyKey[] = [
  'reply_draft_pending', 'system_infra_alarm', 'outreach_engine_ops',
  'post_generation_failed', 'content_board_activity', 'health_reminder',
  'content_sourcing_pipeline', 'system_watchdog_digest', 'inbound_reply_notice',
  'reporting_digest', 'scan_quality_alert', 'comment_engagement_notice',
  'booking_notice', 'arch_build_progress', 'seat_health',
  'draft_generation_error', 'send_failed_alert', 'chat',
  // Not one of the 17 measured WhatsApp families: this app writes it about
  // itself when a turn finishes while the phone is away. It is the single
  // highest-volume family on the live feed.
  'claude_turn',
  // db/065: the tick's own push row, superseded rather than accumulated.
  'bot',
  // Run 39: brain drafts waiting for a Keep or Drop.
  'brain_drafts_pending',
  // 2026-11-05: SwishDM AI search report requests.
  'lead_request_notice',
  // 2026-11-12: the day's one post card.
  'content_card',
  // 2026-11-12: his results: a post that took off, a good-fit person who engaged.
  'content_result',
  'prospect_engaged',
  // 2026-12-23: a scheduled job that fails without saying so.
  'quiet_fault_alarm',
]

describe('FAMILY_LABEL', () => {
  it('covers all 17 keys plus chat, claude_turn, bot, brain_drafts_pending and lead_request_notice', () => {
    expect(Object.keys(FAMILY_LABEL).sort()).toEqual([...ALL_FAMILIES].sort())
  })
  it('never leaks a raw DB value as the label', () => {
    for (const f of ALL_FAMILIES) {
      expect(FAMILY_LABEL[f]).not.toBe(f)
      expect(FAMILY_LABEL[f]).not.toMatch(/_/)
    }
  })
  it('falls back for an unknown key rather than throwing', () => {
    expect(familyLabel('some_new_family_nobody_named_yet')).toBe('Notification')
  })
})

describe('looksRaw', () => {
  it('flags an ALL_CAPS_WITH_UNDERSCORES token', () => {
    expect(looksRaw('PARENT_CONNECTING')).toBe(true)
    expect(looksRaw('NEEDS_REGENERATE')).toBe(true)
  })
  it('does not flag ordinary words or a plain acronym', () => {
    expect(looksRaw('Halted')).toBe(false)
    expect(looksRaw('OK')).toBe(false)
    expect(looksRaw('Running again')).toBe(false)
  })
})

describe('stateWord — every family, on its own verbatim bodies', () => {
  it('reports auto-queued DM1 progress as queued, not waiting for approval', () => {
    const item = n('reply_draft_pending', 'DM1 wins auto-queued for Jamie Woodbridge:', { title: 'DM1 wins auto-queued for Jamie Woodbridge:' })
    expect(stateWord(item)).toBe('Queued')
    expect(groupStateWord(4, item.family, item.title)).toBe('4 queued')
    const failed = { ...item, severity: 'error' as const }
    expect(stateWord(failed)).toBe('Failed')
    expect(groupStateWord(4, failed.family, failed.title, failed.severity)).toBe('4 failed')
  })
  it('reply_draft_pending', () => {
    const body = "[risedtc seat] Stalled convo bump drafted for Alec Lorenzo (ICP 7, silent 8d, judged interest_then_silence):\n\nAlec -- Want to get some time next week to have a look at this? Cheers"
    // 'Waiting on you' is a substring of the family label 'Reply waiting on
    // you', so `cardLines` collapses the pair to one line on the card.
    expect(stateWord(n('reply_draft_pending', body))).toBe('Waiting on you')
    expect(stateWord(n('reply_draft_pending', body, { count: 3 }))).toBe('3 waiting on you')
  })

  it('system_infra_alarm', () => {
    const body = '⚠️ Railway OAuth: Railway OAuth critically low or failed: 1h remaining'
    expect(stateWord(n('system_infra_alarm', body))).toBe('Broke')
  })

  it('outreach_engine_ops — halted', () => {
    const body = '🛑 RISE Warm Engager HALTED — Apify MTD $120.57 >= cap $120'
    expect(stateWord(n('outreach_engine_ops', body))).toBe('Halted')
  })

  it('outreach_engine_ops — under delivery', () => {
    const body = '⚠ UNDER-DELIVERY: full slice drained, 0 staged'
    expect(stateWord(n('outreach_engine_ops', body))).toBe('Under floor')
  })

  it('outreach_engine_ops — recovered reads as running again', () => {
    const body = 'Fri-Sat the senders were silent because of a scheduling bug on my side (trigger cron was weekdays-only) - fixed, the lane now runs Sun-Fri as you asked.'
    expect(stateWord(n('outreach_engine_ops', body))).toBe('Running again')
  })

  it('outreach_engine_ops — routine pace line reads as running', () => {
    const body = '❄️ RISE Cold Engine [pace 30 @ yield 7%]\nqueue 249→236 (swept 0)'
    expect(stateWord(n('outreach_engine_ops', body))).toBe('Running')
  })

  it('post_generation_failed', () => {
    const body = '⚠️ Post Generation FAILED (no draft id recovered)\nexec 1314612 at "Execute Carousel Workflow"\naborted'
    expect(stateWord(n('post_generation_failed', body))).toBe('Failed')
    expect(stateWord(n('post_generation_failed', body, { count: 8 }))).toBe('8 failed')
  })

  it('content_board_activity — count of taps becomes the word', () => {
    const body = "Rise DTC board: 6 taps · SET SCHEDULE 'Carousel: The $6k Meta teardown'"
    expect(stateWord(n('content_board_activity', body))).toBe('6 today')
  })

  it('content_board_activity — no tap count falls back cleanly', () => {
    const body = 'RISE weekly note for Monday, already on the board.'
    expect(stateWord(n('content_board_activity', body))).toBe('Board updated')
  })

  it('health_reminder', () => {
    expect(stateWord(n('health_reminder', '⏰ Reminder: Take your TRT 💉'))).toBe('Reminder')
  })

  it('content_sourcing_pipeline', () => {
    const body = 'Idea Supply LOW — topping up\nFresh high-ICP (<=3d): 7 / floor 10'
    expect(stateWord(n('content_sourcing_pipeline', body))).toBe('New ideas')
  })

  it('system_watchdog_digest — all clear', () => {
    expect(stateWord(n('system_watchdog_digest', '✅ memory watchdog: all checks clear again'))).toBe('All clear')
  })

  it('system_watchdog_digest — failed', () => {
    const body = '🌙 Dreaming 2026-08-23\n⚠ GATE SELF-TEST FAILED — LLM lane skipped'
    expect(stateWord(n('system_watchdog_digest', body))).toBe('Checks failed')
  })

  it('inbound_reply_notice', () => {
    const body = '🟢 RISE DTC — new inbound reply on Mattan\'s campaigns:\n\n• Alec Lorenzo — RISE lane:\n  "Yes"'
    expect(stateWord(n('inbound_reply_notice', body))).toBe('Replied')
    expect(stateWord(n('inbound_reply_notice', body, { count: 8 }))).toBe('8 replied')
  })

  it('reporting_digest', () => {
    const body = 'Thursday brief ready: ARCH onboarding built out plus a real Apify cap and Smartlead cleanup.'
    expect(stateWord(n('reporting_digest', body))).toBe('Ready')
  })

  it('scan_quality_alert — blocked', () => {
    const body = '⛔ Audit BLOCKED for humann.com — Apify nearly out ($220.02/$220). Top up to resume audits.'
    expect(stateWord(n('scan_quality_alert', body))).toBe('Blocked')
  })

  it('scan_quality_alert — degrading', () => {
    const body = '⚠️ Audit enrichment credits LOW — Apify 97% ($266.69/$275). Audits are degrading silently'
    expect(stateWord(n('scan_quality_alert', body))).toBe('Degrading')
  })

  it('comment_engagement_notice', () => {
    const body = '1 new comment on Davorin\'s posts (ARCH):\n\nAnna Romaniuk: "And then you..."'
    expect(stateWord(n('comment_engagement_notice', body))).toBe('New comment')
  })

  it('booking_notice', () => {
    const body = '📊 RISE booking attribution\n\n1 booking attributed:\n\n• Mace Peter · mattan5\n  unattributed · no evidence trail'
    expect(stateWord(n('booking_notice', body))).toBe('Booked')
  })

  it('arch_build_progress', () => {
    const body = '✅ Client board ready: focuswp-co\nhttps://inboundonsteroids.com/client/focuswp-co?k=0b556bb12062db3226fd8838'
    expect(stateWord(n('arch_build_progress', body))).toBe('Ready')
  })

  it('seat_health — a bad transition never leaks the raw target token', () => {
    const body = 'SEAT HEALTH\n🔴 Seat Mattan Danino Sales Navigator: OK → PARENT_CONNECTING'
    const word = stateWord(n('seat_health', body, { severity: 'error' }))
    expect(word).toBe('Disconnected')
    expect(word).not.toMatch(/PARENT_CONNECTING/)
    expect(looksRaw(word)).toBe(false)
  })

  it('seat_health — CREDENTIALS transition also reads as disconnected, not the raw word', () => {
    const body = 'SEAT HEALTH\n🔴 Seat Davorin Smit account: OK → CREDENTIALS'
    const word = stateWord(n('seat_health', body, { severity: 'error' }))
    expect(word).toBe('Disconnected')
    expect(word).not.toMatch(/CREDENTIALS/)
  })

  it('seat_health — recovered', () => {
    const body = '✅ Seat Davorin Smit account: OK'
    expect(stateWord(n('seat_health', body))).toBe('Reconnected')
  })

  it('draft_generation_error', () => {
    const body = "⚠ Warm drafter couldn't write a reply for Gemma Telford (ICP 7): proxy call error: timeout of 60000ms exceeded."
    expect(stateWord(n('draft_generation_error', body))).toBe('Failed')
  })

  it('send_failed_alert', () => {
    const body = 'Send FAILED (verified not delivered) to Sarah Francis. Row reset + blocked. Reason: hard error: Request failed with status code 422'
    expect(stateWord(n('send_failed_alert', body))).toBe('Send failed')
  })

  it('chat is never rendered as a family card, but resolves to a safe word if asked', () => {
    expect(stateWord(n('chat', 'Found it — that is likely...'))).toBe('Message')
  })

  it('every family in the doc produces a word that is never a raw enum token', () => {
    for (const f of ALL_FAMILIES) {
      const word = stateWord(n(f, 'some body text OK → PARENT_CONNECTING NEEDS_REGENERATE', { severity: 'error' }))
      expect(looksRaw(word)).toBe(false)
    }
  })

  it('an unknown family falls back on severity rather than throwing', () => {
    // @ts-expect-error deliberately an unlisted key, to prove the fallback holds
    const word = stateWord(n('made_up_family', 'anything', { severity: 'urgent' as never }))
    expect(typeof word).toBe('string')
    expect(looksRaw(word)).toBe(false)
  })
})

describe('sanitizeBody', () => {
  it('keeps the ownership hold reason readable', () => {
    expect(sanitizeBody('Reason: hard error: conversation_agent_owned_or_unresolved'))
      .toBe('Reason: hard error: conversation ownership could not be confirmed')
  })

  it('strips the leading status emoji and the raw arrow-transition token', () => {
    const body = 'SEAT HEALTH\n🔴 Seat Mattan Danino Sales Navigator: OK → PARENT_CONNECTING'
    const out = sanitizeBody(body)
    expect(out).not.toMatch(/PARENT_CONNECTING/)
    expect(out).not.toMatch(/🔴/)
    expect(out).toMatch(/disconnected/)
  })
  it('never leaves a raw enum token standing anywhere in the line', () => {
    const body = 'Board note NEEDS_REGENERATE for two drafts, otherwise fine'
    expect(looksRaw(sanitizeBody(body))).toBe(false)
  })
  it('strips emoji that are not a leading status mark', () => {
    expect(sanitizeBody('⏰ Reminder: Take your TRT 💉')).not.toMatch(/[⏰💉]/u)
  })
  it('collapses newlines into a single readable line', () => {
    expect(sanitizeBody('line one\nline two')).toBe('line one line two')
  })
  it('never leaves an em dash on screen (the source corpus uses it as a clause break)', () => {
    const body = 'RISE Warm Engager HALTED — Apify MTD $120.57 >= cap $120'
    const out = sanitizeBody(body)
    expect(out).not.toMatch(/—/)
    expect(out).toBe('RISE Warm Engager HALTED. Apify MTD $120.57 >= cap $120')
  })
  it('strips a LOWERCASE field name, and the key it was the value of', () => {
    // The copy seat's failing case, verbatim off a live body.
    const out = sanitizeBody('Idea extraction failed (stop=max_tokens)')
    expect(out).not.toMatch(/max_tokens/)
    expect(out).toBe('Idea extraction failed')
  })
  it('strips a bare snake_case token mid-sentence', () => {
    expect(sanitizeBody('Refused with thread_busy while the first one ran'))
      .toBe('Refused with while the first one ran')
    expect(sanitizeBody('Wrote session_started_at back as null'))
      .toBe('Wrote back as null')
  })
  it('leaves a real path and a url whole', () => {
    expect(sanitizeBody('Read memory/goal_runs/index.md and stopped'))
      .toBe('Read memory/goal_runs/index.md and stopped')
    expect(sanitizeBody('See https://example.test/a_b_c for the run'))
      .toBe('See https://example.test/a_b_c for the run')
  })
})

describe('groupStateWord', () => {
  it('puts the count first, on a counted noun that agrees with it', () => {
    expect(groupStateWord(6, 'reply_draft_pending')).toBe('6 drafts waiting')
    expect(groupStateWord(1, 'reply_draft_pending')).toBe('1 draft waiting')
    expect(groupStateWord(3, 'inbound_reply_notice')).toBe('3 replies')
    expect(groupStateWord(2, 'claude_turn')).toBe('2 answers')
  })
  it('never pastes a raw family key or a label with a stray article after the digit', () => {
    for (const f of ALL_FAMILIES) {
      const out = groupStateWord(4, f)
      expect(out.startsWith('4 ')).toBe(true)
      expect(out).not.toMatch(/_/)
      expect(out).not.toMatch(/\b(?:a|an|on you)\b/)
    }
  })
  it('falls back for a family nobody has named yet', () => {
    expect(groupStateWord(2, 'some_new_family')).toBe('2 updates')
  })
})

describe('claude_turn — the family the live feed is mostly made of', () => {
  it('has a human label and no lane button', () => {
    expect(familyLabel('claude_turn')).toBe('Claude answered')
  })

  it('stripMarkdown keeps the words and drops the authoring marks', () => {
    expect(stripMarkdown('**File:** `project/ops-board-task-system.md`'))
      .toBe('File: project/ops-board-task-system.md')
    expect(stripMarkdown('### What is waiting')).toBe('What is waiting')
    expect(stripMarkdown('- three drafts are waiting on you')).toBe('three drafts are waiting on you')
    expect(stripMarkdown('1. three drafts are waiting')).toBe('three drafts are waiting')
    expect(stripMarkdown('> quoted line')).toBe('quoted line')
    expect(stripMarkdown('see [the ledger](https://example.com/x) for it'))
      .toBe('see the ledger for it')
    expect(stripMarkdown('*emphasis* holds')).toBe('emphasis holds')
    expect(stripMarkdown('```')).toBe('')
  })

  it('answerHeadline takes the first line that is actually words', () => {
    expect(answerHeadline('```\n# Nothing waiting\nsecond line')).toBe('Nothing waiting')
    expect(answerHeadline('**Three drafts** are waiting on you.\nmore'))
      .toBe('Three drafts are waiting on you.')
    expect(answerHeadline('')).toBe(null)
    expect(answerHeadline(null)).toBe(null)
    expect(answerHeadline('```\n```')).toBe(null)
  })

  it('never makes a headline out of a line with no letters in it', () => {
    // The counting turn this run used for its own running/aborted evidence:
    // the answer opens "1\n2\n3" and the card printed a headline reading "1".
    expect(answerHeadline('1\n2\n3\n4\n5\n6\n7\n8\n9\n10')).toBe(null)
    expect(answerHeadline('1\n2\nThree drafts are waiting.')).toBe('Three drafts are waiting.')
    expect(answerHeadline('Yes.')).toBe('Yes.')
  })

  it('falls back to a state word when the answer never arrived', () => {
    expect(stateWord(n('claude_turn', '', { severity: 'info' }))).toBe('Answered')
    expect(stateWord(n('claude_turn', '', { severity: 'error' }))).toBe('The turn failed')
  })
})

describe('bot — the tick\'s own push row (db/065)', () => {
  it('has a human label distinct from claude_turn, no lane, and the same state word rule', () => {
    expect(familyLabel('bot')).toBe('Claude needs you')
    expect(FAMILY_LANE.bot).toBeNull()
    expect(stateWord(n('bot', '', { severity: 'info' }))).toBe('Answered')
    expect(stateWord(n('bot', '', { severity: 'error' }))).toBe('The turn failed')
  })

  it('counts the same noun as claude_turn', () => {
    expect(groupStateWord(2, 'bot')).toBe('2 answers')
    expect(groupStateWord(1, 'bot')).toBe('1 answer')
  })
})

describe('severityShape', () => {
  it('maps the three severities to the three drawn shapes', () => {
    expect(severityShape('error')).toBe('bar')
    expect(severityShape('attention')).toBe('square')
    expect(severityShape('info')).toBe('dot')
  })
})

describe('cardLines — the hero and the line under it', () => {
  it('collapses a byte-identical pair to one line', () => {
    expect(cardLines('Send failed', 'Send failed')).toEqual({ hero: 'Send failed', sub: null })
  })
  it('keeps the longer of a contained pair, because it says more', () => {
    expect(cardLines('Broke', 'Something broke')).toEqual({ hero: 'Something broke', sub: null })
    expect(cardLines('Failed', 'Drafter failed')).toEqual({ hero: 'Drafter failed', sub: null })
    expect(cardLines('Failed', 'Post generation failed')).toEqual({ hero: 'Post generation failed', sub: null })
    expect(cardLines('Waiting on you', 'Reply waiting on you'))
      .toEqual({ hero: 'Reply waiting on you', sub: null })
  })
  it('keeps both when they are different facts', () => {
    expect(cardLines('Disconnected', 'Seat health')).toEqual({ hero: 'Disconnected', sub: 'Seat health' })
    expect(cardLines('Halted', 'Outreach engine')).toEqual({ hero: 'Halted', sub: 'Outreach engine' })
  })
  it('never returns an empty hero', () => {
    expect(cardLines('', 'Booking')).toEqual({ hero: 'Booking', sub: null })
  })
})

describe('heroSaysFailed', () => {
  it('catches the live failed turn the card labelled "Claude answered"', () => {
    // inbox_notifications?family=eq.claude_turn&severity=eq.attention, verbatim.
    expect(heroSaysFailed('The turn failed.')).toBe(true)
    expect(familyLabel('claude_turn')).toBe('Claude answered')
  })
  it('catches the other ways a turn reports not working', () => {
    for (const hero of [
      'Could not reach Claude', 'The run errored', 'Something broke', 'Timed out waiting',
      'Claude refused this one', 'You stopped this one', 'Send failed',
    ]) expect(heroSaysFailed(hero)).toBe(true)
  })
  it('is not consulted where the family label elaborates rather than argues', () => {
    // cardLines already collapses this pair onto the longer, more informative
    // line, so the failure rule never gets to throw the better one away.
    expect(cardLines('Failed', 'Drafter failed')).toEqual({ hero: 'Drafter failed', sub: null })
    expect(cardLines('Send failed', 'Send failed')).toEqual({ hero: 'Send failed', sub: null })
  })
  it('leaves a real answer alone, so the family line still captions it', () => {
    for (const hero of [
      'Three drafts are waiting on you', 'The lane is running again',
      'Booked for Tuesday', 'Here is what the scan found',
    ]) expect(heroSaysFailed(hero)).toBe(false)
  })
})

describe('brain_drafts_pending (run 39)', () => {
  it('is labelled Brain drafts and points at the content lane', () => {
    expect(FAMILY_LABEL.brain_drafts_pending).toBe('Brain drafts')
    expect(familyLabel('brain_drafts_pending')).toBe('Brain drafts')
    expect(FAMILY_LANE.brain_drafts_pending).toBe('content')
  })
  it('resolves to needs_you through the name fallback, no shared-file edit', () => {
    expect(kindFor('brain_drafts_pending', 'info', 'x')).toBe('needs_you')
    expect(kindFor('brain_drafts_pending', 'attention', 'x')).toBe('needs_you')
    expect(isExplicitFamily('brain_drafts_pending')).toBe(false)
  })
  it('has a state word and a counted noun', () => {
    expect(stateWord(n('brain_drafts_pending', 'Three brain drafts are ready to judge.'))).toBe('To judge')
    expect(groupStateWord(3, 'brain_drafts_pending')).toBe('3 drafts to judge')
  })
})

describe('lead_request_notice (SwishDM report requests, 2026-11-05)', () => {
  const card = (media: Record<string, unknown> | null) => n('lead_request_notice',
    'Fit: yes. Real Shopify store with a matching email.', { title: 'SwishDM report request: Ana, brand.com ($1M to $5M, this month), fit yes', media })
  it('has a human label, so the tile never prints Notification', () => {
    expect(familyLabel('lead_request_notice')).toBe('Report request')
    expect(FAMILY_LANE.lead_request_notice).toBeNull()
    expect(groupStateWord(2, 'lead_request_notice')).toContain('report requests')
  })
  it('leads with the brand check verdict from media', () => {
    expect(stateWord(card({ fit: 'yes', check_state: 'checked' }))).toBe('Good fit')
    expect(stateWord(card({ fit: 'maybe', check_state: 'checked' }))).toBe('Maybe a fit')
    expect(stateWord(card({ fit: 'no', check_state: 'checked' }))).toBe('Not a fit')
    expect(stateWord(card({ fit: null, check_state: 'unchecked' }))).toBe('Unchecked')
    expect(stateWord(card({ check_state: 'pending' }))).toBe('Checking')
  })
  it('never prints an unknown value off media', () => {
    expect(stateWord(card({ fit: 'DEFINITELY', check_state: 'weird' }))).toBe('New request')
    expect(stateWord(card(null))).toBe('New request')
  })
})

describe('content_card (the day\'s post card, 2026-11-12)', () => {
  it('has a label, a lane and a word, and is a needs-you row: never muted, never folded into Activity', async () => {
    const { isActivityRow, isMutedNotificationFamily, ACTIVITY_FAMILIES } = await import('../../../../supabase/functions/_shared/notification-lifecycle')
    expect(familyLabel('content_card')).toBe('Post for today')
    expect(FAMILY_LANE.content_card).toBe('content')
    expect(stateWord(n('content_card', 'The second line of the post.'))).toBe('Ready to post')
    expect(kindFor('content_card', 'info', 'A first line')).toBe('needs_you')
    expect(isExplicitFamily('content_card')).toBe(true)
    expect(isMutedNotificationFamily('content_card')).toBe(false)
    expect(isActivityRow('content_card', 'info', 'A first line')).toBe(false)
    expect(ACTIVITY_FAMILIES).not.toContain('content_card')
  })
})

describe('quiet_fault_alarm (2026-12-23)', () => {
  it('has a name of its own and no lane button', () => {
    expect(familyLabel('quiet_fault_alarm')).toBe('Quiet fault')
    expect(FAMILY_LANE.quiet_fault_alarm).toBeNull()
    expect(groupStateWord(2, 'quiet_fault_alarm')).toBe('2 quiet faults')
  })
})

describe('content_result and prospect_engaged (his results, 2026-11-12)', () => {
  it('both have a label, a lane and a word, and are needs-you rows: never muted, never folded into Activity', async () => {
    const { isActivityRow, isMutedNotificationFamily, ACTIVITY_FAMILIES } = await import('../../../../supabase/functions/_shared/notification-lifecycle')
    expect(familyLabel('content_result')).toBe('Post result')
    expect(familyLabel('prospect_engaged')).toBe('Good fit on your post')
    expect(FAMILY_LANE.content_result).toBe('content')
    expect(FAMILY_LANE.prospect_engaged).toBe('dms')
    expect(stateWord({ ...n('content_result', 'Do people even speak English in Poland? 7 times your usual 113.'), title: 'Your post passed 830 views' })).toBe('Took off')
    for (const f of ['content_result', 'prospect_engaged'] as const) {
      expect(kindFor(f, 'info', 'A title')).toBe('needs_you')
      expect(isExplicitFamily(f)).toBe(true)
      expect(isMutedNotificationFamily(f)).toBe(false)
      expect(isActivityRow(f, 'info', 'A title')).toBe(false)
      expect(ACTIVITY_FAMILIES).not.toContain(f)
    }
  })

  it('says whether the person reacted or commented, from the row itself', () => {
    const row = (title: string, media: Notification['media'] = null) => ({ ...n('prospect_engaged', 'Founder at Acme'), title, media })
    expect(stateWord(row('Jo Kaminska commented on your post'))).toBe('Commented')
    expect(stateWord(row('Jo Kaminska reacted to your post'))).toBe('Reacted')
    expect(stateWord(row('Jo Kaminska reacted to your post', { engagement: 'comment' }))).toBe('Commented')
    expect(groupStateWord(2, 'prospect_engaged')).toBe('2 people engaged')
    expect(groupStateWord(1, 'content_result')).toBe('1 post took off')
  })
})
