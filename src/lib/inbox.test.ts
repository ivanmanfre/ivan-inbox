import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { withDeferredCheckbacks } from './deferredCheckbacks'
import { offersReplyMyself, isReplyRetryPending, internalHoldSummary, isOwnerConfirmation, isInternalConfirmation, isDraft, isFollowUp, snoozeActive, snoozeTarget, SNOOZE_PRESETS, SNOOZE_HOUR, eventTime, groupThreads, filterThreads, dedupeMessages, searchThreads, threadChatId, needsAnswer, inboxBreakdown, inboxWaitingCount, isLeadMagnet, threadBucket, filterByStatus, browseOrder, messageChannel, isMixedChannel, channelFamilies, canRestore, isDiscarded, applyDraftGuard, DISCARD_GUARD, RESTORE_GUARD, DISMISS_HOLD_GUARD, DISCARD_REASON, RACE_HOLD_PREFIX, ladderSteps, sendFailed, isHeldSend, heldSend, heldReasonText, canScheduleHeld, isUnreachableRecipient, isUnreachableSend, unreachableLabel, timelineTime, operatorSentAt, operatorWords, missingManualGuardMeansPreMigration, isEngineRetired, isHiddenRetired, retiredLabel, holdReason, secondTouchTitle, secondTouchPageUrl, isSenderMirrorEmail, draftLegs, isOwedInbound, threadOrder, DELETED_REASON, type InboxMessage, type Status, type DraftGuard } from './inbox'

// inbox.ts:191 gates needsAnswer on a 14-day wall-clock staleness window
// (STALE_DAYS), measured against Date.now() by default -- and most callers
// here (threadBucket, inboxBreakdown, filterByStatus, inboxWaitingCount) call
// needsAnswer(t) with no `now` argument, so they can only ever see the real
// clock. Every fixture below is dated 2026-07-20/21/22. Freeze the clock a
// couple of days after the fixtures (comfortably inside the 14-day window)
// instead of injecting `now` per-call or rewriting fixtures to relative
// dates -- either of those would either miss the no-clock-param callers or
// silently delete staleness coverage.
const FROZEN_NOW = new Date('2026-07-22T20:00:00Z')

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(FROZEN_NOW)
})

afterEach(() => {
  vi.useRealTimers()
})

const base: InboxMessage = {
  id: '1', prospect_id: 'p1', direction: 'outbound', message_text: 'hey',
  message_type: 'dm', channel: 'linkedin', sent_at: null, approved_at: null,
  read_at: null, created_at: '2026-07-22T10:00:00Z', send_blocked_at: null,
  send_blocked_reason: null, unipile_chat_id: null, ai_model: null,
  prospect_name: 'A', prospect_company: null,
  prospect_headline: null, prospect_stage: 'replied', prospect_email: null,
  profile_photo_url: null, campaign_name: 'c', client_id: 'ivan',
  prospect_linkedin_url: 'https://www.linkedin.com/in/a', chat_provider_id: null,
  snoozed_until: null, snoozed_at: null,
}

it('keeps the dated check-back out of Needs you until the prospect writes again', () => {
  const defer = { ...base, id: 'defer', direction: 'inbound' as const, message_text: 'Check back in a week or so',
    sent_at: '2026-07-22T10:00:00Z' }
  const fresh = { ...base, id: 'fresh', direction: 'inbound' as const, message_text: 'Actually, can you send it now?',
    sent_at: '2026-07-22T11:00:00Z', created_at: '2026-07-22T11:00:00Z' }
  const parks = new Map([[defer.prospect_id, { id: defer.prospect_id, inbound_id: defer.id, next_touch_after: '2026-07-29T00:00:00Z' }]])
  expect(threadBucket(groupThreads(withDeferredCheckbacks([defer], parks))[0])).toBe('waiting')
  expect(threadBucket(groupThreads(withDeferredCheckbacks([defer, fresh], parks))[0])).toBe('answer')
})

describe('isDraft', () => {
  it('unsent unapproved unblocked outbound is a draft', () => {
    expect(isDraft(base)).toBe(true)
  })
  it('sent, approved, blocked, or inbound rows are not drafts', () => {
    expect(isDraft({ ...base, sent_at: '2026-07-22T11:00:00Z' })).toBe(false)
    expect(isDraft({ ...base, approved_at: '2026-07-22T11:00:00Z' })).toBe(false)
    expect(isDraft({ ...base, send_blocked_at: '2026-07-22T11:00:00Z' })).toBe(false)
    expect(isDraft({ ...base, direction: 'inbound' })).toBe(false)
  })
  it('a dispatcher race-hold stays a pending draft; a discard does not', () => {
    expect(isDraft({ ...base, send_blocked_at: '2026-07-22T11:00:00Z', send_blocked_reason: 'post_approval_race:outbound' })).toBe(true)
    expect(isDraft({ ...base, send_blocked_at: '2026-07-22T11:00:00Z', send_blocked_reason: 'post_approval_race:inbound' })).toBe(true)
    expect(isDraft({ ...base, send_blocked_at: '2026-07-22T11:00:00Z', send_blocked_reason: 'discarded_in_inbox' })).toBe(false)
    expect(isDraft({ ...base, send_blocked_at: '2026-07-22T11:00:00Z', send_blocked_reason: 'manual_reply_raced' })).toBe(false)
  })
  // A lint hold is the dispatcher's deterministic screen (06-PLAN item 3): the
  // row bounced because its copy promised an email nothing was stamped to send.
  // Same recovery contract as a race hold — fix the line, approve is one tap.
  it('a dispatcher lint-hold stays a pending draft', () => {
    expect(isDraft({ ...base, send_blocked_at: '2026-08-26T11:00:00Z', send_blocked_reason: 'lint_unbacked_commitment' })).toBe(true)
  })
})

describe('eventTime', () => {
  it('is when the human spoke, falling back to storage time for unsent drafts', () => {
    // Ronnie's reply: written 07-29 15:39, only stored 07-30 11:15.
    expect(eventTime({ ...base, sent_at: '2026-07-29T15:39:38Z', created_at: '2026-07-30T11:15:52Z' }))
      .toBe('2026-07-29T15:39:38Z')
    // an unsent draft has no sent_at, so storage time is the only clock it has
    expect(eventTime({ ...base, sent_at: null, created_at: '2026-07-30T12:05:00Z' }))
      .toBe('2026-07-30T12:05:00Z')
  })
})

describe('groupThreads', () => {
  // Ronnie Teja, 2026-07-30. He replied 24s after accepting the invite, but that reply
  // sat uncaptured for a day and was backfilled at 11:15 the next morning. Ordering by
  // created_at (insertion time) therefore rendered his reply BELOW a DM we sent 19h after
  // he wrote it, so the thread read as if he had answered our pitch. He had not.
  // sent_at is when the human actually spoke; created_at is when our detector wrote the row.
  it('orders a backfilled reply by when it was SENT, not when it was stored', () => {
    const rows: InboxMessage[] = [
      { ...base, id: 'note', sent_at: '2026-07-29T15:39:14Z', created_at: '2026-07-29T15:39:14Z' },
      { ...base, id: 'reply', direction: 'inbound', sent_at: '2026-07-29T15:39:38Z', created_at: '2026-07-30T11:15:52Z' },
      { ...base, id: 'dm', sent_at: '2026-07-30T10:04:47Z', created_at: '2026-07-30T10:04:47Z' },
    ]
    expect(groupThreads(rows)[0].messages.map(m => m.id)).toEqual(['note', 'reply', 'dm'])
  })

  // The Likely spam folder, 2026-09-12. The detector files cold pitches in one sweep,
  // so three threads whose people wrote on Aug 31, Sep 1 and Sep 2 all carry the same
  // created_at and came out Aug 31 first under day headers that read the real day.
  it('orders THREADS by when the last message happened, not when it was stored', () => {
    const filed = '2026-09-01T09:00:00Z'
    const rows: InboxMessage[] = [
      { ...base, id: 'a', prospect_id: 'p-aug31', direction: 'inbound', sent_at: '2026-08-31T10:00:00Z', created_at: filed },
      { ...base, id: 'b', prospect_id: 'p-sep2', direction: 'inbound', sent_at: '2026-09-02T10:00:00Z', created_at: filed },
      { ...base, id: 'c', prospect_id: 'p-sep1', direction: 'inbound', sent_at: '2026-09-01T10:00:00Z', created_at: filed },
    ]
    expect(groupThreads(rows).map(t => t.prospect_id)).toEqual(['p-sep2', 'p-sep1', 'p-aug31'])
  })

  // draftStale compared lastInbound (created_at) against lastSent (sent_at) -- two different
  // clocks. A backfilled reply made an unsent draft look stale when it was not.
  it('does not mark a draft stale when the newest human message is their reply', () => {
    const rows: InboxMessage[] = [
      { ...base, id: 'dm', sent_at: '2026-07-30T10:04:47Z', created_at: '2026-07-30T10:04:47Z' },
      { ...base, id: 'reply', direction: 'inbound', sent_at: '2026-07-30T12:00:00Z', created_at: '2026-07-30T12:00:00Z' },
      { ...base, id: 'draft', created_at: '2026-07-30T12:05:00Z' },
    ]
    expect(groupThreads(rows)[0].draftStale).toBe(false)
  })

  it('groups by prospect, counts unread inbound, surfaces newest draft, sorts desc', () => {
    const rows: InboxMessage[] = [
      { ...base, id: 'a', sent_at: '2026-07-21T09:00:00Z', created_at: '2026-07-21T09:00:00Z' },
      { ...base, id: 'b', direction: 'inbound', created_at: '2026-07-22T09:39:00Z' },
      { ...base, id: 'c', created_at: '2026-07-22T09:40:00Z' }, // draft
      { ...base, id: 'd', prospect_id: 'p2', prospect_name: 'B', client_id: 'risedtc', channel: 'email', sent_at: '2026-07-20T08:00:00Z', created_at: '2026-07-20T08:00:00Z' },
    ]
    const t = groupThreads(rows)
    expect(t).toHaveLength(2)
    expect(t[0].prospect_id).toBe('p1')
    expect(t[0].unread).toBe(1)
    expect(t[0].draft?.id).toBe('c')
    expect(t[0].messages.map(m => m.id)).toEqual(['a', 'b', 'c'])
    expect(t[1].client_id).toBe('risedtc')
  })
})

describe('draftStale', () => {
  it('flags a draft as stale when a real send is newer than the last inbound', () => {
    const rows: InboxMessage[] = [
      { ...base, id: 'in1', direction: 'inbound', created_at: '2026-07-22T04:47:00Z' },
      { ...base, id: 'sent1', sent_at: '2026-07-22T13:29:00Z', created_at: '2026-07-22T13:29:00Z', message_text: 'OK sounds good' },
      { ...base, id: 'dr1', created_at: '2026-07-22T05:00:00Z', message_text: 'stale drafted reply' },
    ]
    expect(groupThreads(rows)[0].draftStale).toBe(true)
  })
  it('fresh draft (no send after the last inbound) is not stale', () => {
    const rows: InboxMessage[] = [
      { ...base, id: 'sent1', sent_at: '2026-07-21T10:00:00Z', created_at: '2026-07-21T10:00:00Z' },
      { ...base, id: 'in1', direction: 'inbound', created_at: '2026-07-22T09:00:00Z' },
      { ...base, id: 'dr1', created_at: '2026-07-22T09:30:00Z' },
    ]
    expect(groupThreads(rows)[0].draftStale).toBe(false)
  })
  it('thread with no inbound at all is never stale-flagged', () => {
    const rows: InboxMessage[] = [
      { ...base, id: 'sent1', sent_at: '2026-07-21T10:00:00Z', created_at: '2026-07-21T10:00:00Z' },
      { ...base, id: 'dr1', created_at: '2026-07-22T09:30:00Z' },
    ]
    expect(groupThreads(rows)[0].draftStale).toBe(false)
  })
})

describe('dedupeMessages', () => {
  it('collapses phantom duplicates (same prospect+direction+text+timestamp)', () => {
    const rows: InboxMessage[] = Array.from({ length: 17 }).map((_, i) => ({
      ...base, id: `dup-${i}`, sent_at: '2026-06-13T16:02:46.991Z', message_text: 'Hi Brian',
    }))
    expect(dedupeMessages(rows)).toHaveLength(1)
    expect(dedupeMessages(rows)[0].id).toBe('dup-0') // keeps first seen
  })
  it('keeps real repeats sent at different times, and different prospects', () => {
    const rows: InboxMessage[] = [
      { ...base, id: 'a', sent_at: '2026-06-13T16:00:00Z', message_text: 'ping' },
      { ...base, id: 'b', sent_at: '2026-06-14T16:00:00Z', message_text: 'ping' }, // same text, later time
      { ...base, id: 'c', prospect_id: 'p2', sent_at: '2026-06-13T16:00:00Z', message_text: 'ping' }, // other person
    ]
    expect(dedupeMessages(rows)).toHaveLength(3)
  })
})

describe('threadChatId + archived drafts', () => {
  it('finds the newest chat id in the thread (InMail reply-routing)', () => {
    const rows: InboxMessage[] = [
      { ...base, id: 'a', message_type: 'inmail', unipile_chat_id: 'chat-1', sent_at: '2026-07-22T14:00:00Z', created_at: '2026-07-22T14:00:00Z' },
      { ...base, id: 'b', direction: 'inbound', unipile_chat_id: 'chat-1', created_at: '2026-07-22T17:00:00Z' },
      { ...base, id: 'c', created_at: '2026-07-22T18:00:00Z' }, // draft, no chat id
    ]
    const t = groupThreads(rows)[0]
    expect(threadChatId(t)).toBe('chat-1')
    expect(t.draft?.id).toBe('c')
  })
  it('archived prospects never surface a draft', () => {
    const rows: InboxMessage[] = [
      { ...base, id: 'dr', prospect_stage: 'archived', created_at: '2026-04-26T10:00:00Z' },
    ]
    expect(groupThreads(rows)[0].draft).toBeNull()
  })

  // Nitin Manchanda, 2026-09-03: he asked for the proposal by email, and the two
  // legs were staged as two rows in the same second — a LinkedIn DM saying it was
  // coming, and the email itself. Only the email rendered; the DM was invisible
  // (drafts are cut from the bubble list) and there was no way to send it.
  it('pairs a second pending draft on a DIFFERENT channel as the other leg', () => {
    const rows: InboxMessage[] = [
      { ...base, id: 'sent', sent_at: '2026-07-22T09:00:00Z', created_at: '2026-07-22T09:00:00Z' },
      { ...base, id: 'dm', message_text: 'Will shoot it over to n@b.com too.', created_at: '2026-07-22T10:00:00Z' },
      { ...base, id: 'em', channel: 'email', message_text: 'Subject: your scan\n\nHey', created_at: '2026-07-22T10:00:01Z' },
    ]
    const t = groupThreads(rows)[0]
    // The LinkedIn leg is the main box even though the email row is newer: the
    // email rides in the blue box under it, the same shape as the RISE mirror.
    expect(t.draft?.id).toBe('dm')
    expect(t.companionDraft?.id).toBe('em')
  })
  // 2026-09-26: an invite and a DM ride the SAME LinkedIn chat, so they are a
  // supersede, never a "Send both" pair (check3-drafts E1.12). Newest shows alone.
  it('never pairs an invite with a DM (same channel family)', () => {
    const rows: InboxMessage[] = [
      { ...base, id: 'dm', created_at: '2026-07-22T10:00:00Z' },
      { ...base, id: 'note', message_type: 'connection_note', created_at: '2026-07-22T10:00:01Z' },
    ]
    const t = groupThreads(rows)[0]
    expect(t.draft?.id).toBe('note')
    expect(t.companionDraft).toBeNull()
  })
  // A REDRAFT is not a second leg. Two rise_reply rows on the same channel mean
  // the newer supersedes the older, and offering both would send it twice.
  it('does not pair a same-channel redraft', () => {
    const rows: InboxMessage[] = [
      { ...base, id: 'old', created_at: '2026-07-22T10:00:00Z' },
      { ...base, id: 'new', created_at: '2026-07-22T11:00:00Z' },
    ]
    const t = groupThreads(rows)[0]
    expect(t.draft?.id).toBe('new')
    expect(t.companionDraft).toBeNull()
  })
  // thread.channel switches the composer off for email threads. A pending email
  // draft is not something the thread has ridden, and letting it flip the header
  // killed compose on a live LinkedIn conversation.
  it('thread.channel reads the last message that actually went out, not a draft', () => {
    const rows: InboxMessage[] = [
      { ...base, id: 'sent', sent_at: '2026-07-22T09:00:00Z', created_at: '2026-07-22T09:00:00Z' },
      { ...base, id: 'em', channel: 'email', created_at: '2026-07-22T10:00:00Z' },
    ]
    expect(groupThreads(rows)[0].channel).toBe('linkedin')
  })
  it('a thread that is only ever a draft still reports its own channel', () => {
    const rows: InboxMessage[] = [{ ...base, id: 'em', channel: 'email', created_at: '2026-07-22T10:00:00Z' }]
    expect(groupThreads(rows)[0].channel).toBe('email')
  })
})

describe('searchThreads', () => {
  const threads = groupThreads([
    { ...base, id: 'a', prospect_id: 'p1', prospect_name: 'Brian Gerstner', prospect_company: 'Acme', sent_at: 'x', message_text: 'we run a Shopify store and need help', created_at: '2026-07-21T09:00:00Z' },
    { ...base, id: 'b', prospect_id: 'p2', prospect_name: 'Karen Levin', prospect_company: 'LevinCo', sent_at: 'x', message_text: 'thanks but not now', created_at: '2026-07-20T09:00:00Z' },
  ])
  it('matches message text case-insensitively ("that guy who mentioned Shopify")', () => {
    expect(searchThreads(threads, 'shopify').map(t => t.prospect_id)).toEqual(['p1'])
  })
  it('matches name and company', () => {
    expect(searchThreads(threads, 'karen')).toHaveLength(1)
    expect(searchThreads(threads, 'acme')).toHaveLength(1)
  })
  it('multi-word queries require every word (across name+text)', () => {
    expect(searchThreads(threads, 'brian shopify')).toHaveLength(1)
    expect(searchThreads(threads, 'karen shopify')).toHaveLength(0)
  })
  it('empty query returns everything', () => {
    expect(searchThreads(threads, '  ')).toHaveLength(2)
  })
})

describe('filterThreads', () => {
  it('hides unaccepted connection invites (no inbound, no draft) from every filter', () => {
    const rows: InboxMessage[] = [
      // pure invite-in-the-void thread (Eric Osman case)
      { ...base, id: 'inv', prospect_id: 'p9', prospect_stage: 'connection_sent', message_type: 'connection_note', sent_at: '2026-07-22T10:00:00Z' },
      // connection_sent but the prospect wrote back -> stays visible
      { ...base, id: 'inv2', prospect_id: 'p10', prospect_stage: 'connection_sent', message_type: 'connection_note', sent_at: '2026-07-21T10:00:00Z' },
      { ...base, id: 'in10', prospect_id: 'p10', prospect_stage: 'connection_sent', direction: 'inbound', created_at: '2026-07-22T11:00:00Z' },
    ]
    const shown = filterThreads(groupThreads(rows), 'all')
    expect(shown.map(t => t.prospect_id)).toEqual(['p10'])
  })
  // Ask 11 — 1,072 of 1,169 listed threads were outbound-only send echoes.
  // A sent DM nobody ever answered is a send (Sends owns it), not a conversation.
  it('hides outbound-only send echoes at ANY stage, not just connection_sent', () => {
    const rows: InboxMessage[] = [
      { ...base, id: 'dm1', prospect_id: 'p1', prospect_stage: 'dm_sent', sent_at: '2026-07-22T10:00:00Z' },
      { ...base, id: 'dm2', prospect_id: 'p2', prospect_stage: 'replied', sent_at: '2026-07-21T10:00:00Z' },
      // real inbound -> stays
      { ...base, id: 'dm3', prospect_id: 'p3', prospect_stage: 'dm_sent', sent_at: '2026-07-20T10:00:00Z' },
      { ...base, id: 'in3', prospect_id: 'p3', direction: 'inbound', created_at: '2026-07-21T11:00:00Z' },
      // pending draft -> stays (that is work waiting on Ivan)
      { ...base, id: 'dm4', prospect_id: 'p4', sent_at: '2026-07-20T10:00:00Z' },
      { ...base, id: 'dr4', prospect_id: 'p4', created_at: '2026-07-21T09:00:00Z' },
    ]
    const shown = filterThreads(groupThreads(rows), 'all')
    expect(shown.map(t => t.prospect_id).sort()).toEqual(['p3', 'p4'])
  })
  // REVERSED 2026-08-03 (second pass, measured): the flag is NOT evidence of a
  // reply. Of 52 flagged prospects only 5 have any inbound row at all; the rest
  // sit at enriched / inmail_ready / dm_sent with reply_count 0. An
  // outbound-only thread stays OUT of the DM list no matter what the flag says.
  it('drops an outbound-only thread even when needs_manual_reply is flagged', () => {
    const rows: InboxMessage[] = [
      { ...base, id: 'dm1', prospect_id: 'p1', prospect_stage: 'dm_sent', sent_at: '2026-07-22T10:00:00Z' },
    ]
    expect(filterThreads(groupThreads(rows), 'all')).toHaveLength(0)
    const flagged = groupThreads(rows, new Set(['p1']))
    // The flag is still carried on the thread (it can rank a real conversation);
    // it just cannot conjure one into the list.
    expect(flagged[0].needsManualReply).toBe(true)
    expect(filterThreads(flagged, 'all')).toHaveLength(0)
  })
  it('filters by client and by email channel', () => {
    // every thread carries an inbound row: this test pins the client/email
    // axes, not the conversation predicate above
    const rows: InboxMessage[] = [
      { ...base, id: 'a', sent_at: 'x', created_at: '2026-07-21T09:00:00Z' },
      { ...base, id: 'ain', direction: 'inbound', created_at: '2026-07-21T10:00:00Z' },
      { ...base, id: 'd', prospect_id: 'p2', client_id: 'risedtc', channel: 'email', sent_at: 'x', created_at: '2026-07-20T08:00:00Z' },
      { ...base, id: 'din', prospect_id: 'p2', client_id: 'risedtc', channel: 'email', direction: 'inbound', created_at: '2026-07-20T09:00:00Z' },
    ]
    const t = groupThreads(rows)
    expect(filterThreads(t, 'all')).toHaveLength(2)
    expect(filterThreads(t, 'ivan')).toHaveLength(1)
    expect(filterThreads(t, 'risedtc')).toHaveLength(1)
    expect(filterThreads(t, 'email')[0].channel).toBe('email')
  })
})

describe('needsAnswer', () => {
  const inbound = (id: string, at: string, read = false): InboxMessage =>
    ({ ...base, id, direction: 'inbound', sent_at: at, created_at: at, read_at: read ? at : null })
  const sent = (id: string, at: string): InboxMessage =>
    ({ ...base, id, sent_at: at, created_at: at })
  it('unread inbound with no later send is waiting on Ivan', () => {
    const t = groupThreads([sent('a', '2026-07-20T10:00:00Z'), inbound('b', '2026-07-21T10:00:00Z')])[0]
    expect(needsAnswer(t)).toBe(true)
  })
  // 28 of the 56 "unread" threads: Ivan answered in the LinkedIn app (the
  // mirror writes the outbound row, nothing stamps read_at). Answered is not waiting.
  // Ivan 2026-10-08: an approved reply sitting in the send queue is his answer already.
  it('an approved reply still in the queue answers the thread; a failed one does not', () => {
    const now = Date.parse('2026-07-21T12:00:00Z')
    const queued = { ...base, id: 'q', sent_at: null, approved_at: '2026-07-21T11:00:00.000Z', created_at: '2026-07-21T10:30:00Z' }
    expect(needsAnswer(groupThreads([inbound('b', '2026-07-21T10:00:00+00:00'), queued])[0], now)).toBe(false)
    const failed = { ...queued, send_blocked_at: '2026-07-21T11:05:00Z', send_blocked_reason: 'send_failed' }
    expect(needsAnswer(groupThreads([inbound('b', '2026-07-21T10:00:00+00:00'), failed])[0], now)).toBe(true)
  })
  it('a reply scheduled in the inbox answers the thread until they write again', () => {
    const now = Date.parse('2026-07-21T12:00:00Z')
    const scheduled = { ...base, id: 'sc', sent_at: null, approved_at: null, created_at: '2026-07-21T10:30:00Z', send_blocked_reason: 'scheduled_in_inbox', send_blocked_at: '2026-07-21T11:00:00Z' }
    expect(needsAnswer(groupThreads([inbound('b', '2026-07-21T10:00:00+00:00'), scheduled])[0], now)).toBe(false)
    expect(needsAnswer(groupThreads([inbound('b', '2026-07-21T11:30:00+00:00'), scheduled])[0], now)).toBe(true)
  })
  it('unread inbound already answered by a later send is NOT waiting', () => {
    const t = groupThreads([inbound('b', '2026-07-21T10:00:00Z'), sent('c', '2026-07-22T10:00:00Z')])[0]
    expect(needsAnswer(t)).toBe(false)
  })
  // Reading a message is not answering it. Mattan's seat stamps read_at on all
  // 22 inbound rows (he reads in the LinkedIn app), so an unread test scored his
  // whole lane at zero. What answers a message is a send that comes after it.
  it('a READ but unanswered reply is still waiting on Ivan', () => {
    expect(needsAnswer(groupThreads([inbound('b', '2026-07-21T10:00:00Z', true)])[0])).toBe(true)
  })
  it('an outbound-only thread is never waiting', () => {
    expect(needsAnswer(groupThreads([sent('a', '2026-07-20T10:00:00Z')])[0])).toBe(false)
  })
  // STALE_DAYS = 14 (inbox.ts:191): a reply nobody answered eventually ages
  // out of the badge -- it stays reachable via search/'waiting', it just
  // stops driving a "today" count. Gate had zero intentional coverage.
  it('an inbound reply older than STALE_DAYS drops out of needsAnswer', () => {
    // FROZEN_NOW is 2026-07-22T20:00:00Z; 15 days earlier is outside the window.
    const t = groupThreads([inbound('old', '2026-07-07T19:00:00Z')])[0]
    expect(needsAnswer(t)).toBe(false)
  })
  it('an inbound reply just inside STALE_DAYS still needs an answer', () => {
    // 13 days before FROZEN_NOW -- well inside the 14-day window.
    const t = groupThreads([inbound('fresh', '2026-07-09T20:00:00Z')])[0]
    expect(needsAnswer(t)).toBe(true)
  })
  // 2026-09-22, Ivan: "some people here doesn't need a follow up". Andy Brenits
  // ("No thank you, not Needed."), Matias Gonzalez ("No, thanks!!") and Jonathan
  // S. ("Don't message me again") were all in "Needs your reply": the detector
  // had stamped every one `reply_intent=negative` and `blacklisted=true`, but
  // the app judged the text with its own regex (which knows "no thanks" and not
  // "no thank you") and the stage (still 'replied'). The engine's verdict wins.
  it('a decline the detector already stamped negative is not waiting', () => {
    const t = groupThreads([sent('a', '2026-07-20T10:00:00Z'),
      { ...inbound('b', '2026-07-21T10:00:00Z'), message_text: 'No thank you, not\nNeeded.', reply_intent: 'negative' }])[0]
    expect(needsAnswer(t)).toBe(false)
  })
  it('a blacklisted prospect never owes a reply, whatever the text says', () => {
    const t = groupThreads([sent('a', '2026-07-20T10:00:00Z'),
      { ...inbound('b', '2026-07-21T10:00:00Z'), message_text: 'lol how stupid do you think we are', prospect_blacklisted: true }])[0]
    expect(needsAnswer(t)).toBe(false)
  })
  it('a positive or neutral intent leaves the thread waiting', () => {
    const t = groupThreads([sent('a', '2026-07-20T10:00:00Z'),
      { ...inbound('b', '2026-07-21T10:00:00Z'), reply_intent: 'positive' }])[0]
    expect(needsAnswer(t)).toBe(true)
  })
})

describe('inboxBreakdown + inboxWaitingCount', () => {
  const rows: InboxMessage[] = [
    // p1: unanswered reply -> answer
    { ...base, id: 'p1s', prospect_id: 'p1', sent_at: '2026-07-20T10:00:00Z', created_at: '2026-07-20T10:00:00Z' },
    { ...base, id: 'p1r', prospect_id: 'p1', direction: 'inbound', sent_at: '2026-07-21T10:00:00Z', created_at: '2026-07-21T10:00:00Z' },
    // p2: unread but answered after, plus a pending draft -> approve (not answer)
    { ...base, id: 'p2r', prospect_id: 'p2', direction: 'inbound', sent_at: '2026-07-21T10:00:00Z', created_at: '2026-07-21T10:00:00Z' },
    { ...base, id: 'p2s', prospect_id: 'p2', sent_at: '2026-07-22T10:00:00Z', created_at: '2026-07-22T10:00:00Z' },
    { ...base, id: 'p2d', prospect_id: 'p2', created_at: '2026-07-22T11:00:00Z' },
    // p3: flagged needs_manual_reply, nothing inbound in the view -> NO bucket
    { ...base, id: 'p3s', prospect_id: 'p3', prospect_stage: 'dm_sent', sent_at: '2026-07-22T10:00:00Z', created_at: '2026-07-22T10:00:00Z' },
    // p4: they wrote, we answered after -> waiting on them
    { ...base, id: 'p4r', prospect_id: 'p4', direction: 'inbound', sent_at: '2026-07-21T10:00:00Z', created_at: '2026-07-21T10:00:00Z', read_at: '2026-07-21T10:05:00Z' },
    { ...base, id: 'p4s', prospect_id: 'p4', sent_at: '2026-07-22T10:00:00Z', created_at: '2026-07-22T10:00:00Z' },
    // p5: outbound-only echo -> in no bucket at all
    { ...base, id: 'p5s', prospect_id: 'p5', prospect_stage: 'dm_sent', sent_at: '2026-07-22T10:00:00Z', created_at: '2026-07-22T10:00:00Z' },
  ]
  const threads = groupThreads(rows, new Set(['p3']))
  it('buckets are non-overlapping, and a flag with no inbound counts nowhere', () => {
    expect(inboxBreakdown(threads)).toEqual({ answer: 1, approve: 1, flagged: 0, waiting: 1 })
  })
  it('the badge is exactly the sum of what waits on Ivan', () => {
    expect(inboxWaitingCount(threads)).toBe(2)
  })
  it('a thread both flagged and unanswered counts once, as answer', () => {
    const t = groupThreads(rows, new Set(['p1', 'p3']))
    expect(inboxBreakdown(t)).toEqual({ answer: 1, approve: 1, flagged: 0, waiting: 1 })
  })
})

// The Inbox job was removed on 2026-08-03 and DMs absorbed the conversation
// list, so the breakdown bar became the STATUS FILTER. These assertions are the
// reason that is safe: the bar's printed number and the list a click produces
// come from one function, so a segment can never advertise 42 and hand back 7.
describe('threadBucket + filterByStatus (the DMs status axis)', () => {
  // Fin Dittimi (2026-09-22): a cold-pitch draft written 12 days earlier sat in
  // "Needs your reply" with nothing owed. A draft ages out of the block on the
  // same STALE_DAYS clock an unanswered reply does; it stays reachable in 'all'.
  it('a pending draft older than STALE_DAYS is backlog, not approve', () => {
    const old = { ...base, id: 'd', created_at: '2026-07-07T19:00:00Z' }
    expect(threadBucket(groupThreads([old])[0])).toBe('waiting')
    const fresh = { ...base, id: 'e', created_at: '2026-07-21T10:00:00Z' }
    expect(threadBucket(groupThreads([fresh])[0])).toBe('approve')
  })
  const rows: InboxMessage[] = [
    // p1 unanswered reply -> answer
    { ...base, id: 'p1s', prospect_id: 'p1', sent_at: '2026-07-20T10:00:00Z', created_at: '2026-07-20T10:00:00Z' },
    { ...base, id: 'p1r', prospect_id: 'p1', direction: 'inbound', sent_at: '2026-07-21T10:00:00Z', created_at: '2026-07-21T10:00:00Z' },
    // p2 answered, with a pending draft -> approve
    { ...base, id: 'p2r', prospect_id: 'p2', direction: 'inbound', sent_at: '2026-07-21T10:00:00Z', created_at: '2026-07-21T10:00:00Z' },
    { ...base, id: 'p2s', prospect_id: 'p2', sent_at: '2026-07-22T10:00:00Z', created_at: '2026-07-22T10:00:00Z' },
    { ...base, id: 'p2d', prospect_id: 'p2', created_at: '2026-07-22T11:00:00Z' },
    // p3 flagged by the reply detector, zero inbound rows in the view -> not a
    // conversation at all now: the flag alone cannot put a row in the DM list
    { ...base, id: 'p3s', prospect_id: 'p3', prospect_stage: 'dm_sent', sent_at: '2026-07-22T10:00:00Z', created_at: '2026-07-22T10:00:00Z' },
    // p4 they wrote, we answered after -> waiting on them
    { ...base, id: 'p4r', prospect_id: 'p4', direction: 'inbound', sent_at: '2026-07-21T10:00:00Z', created_at: '2026-07-21T10:00:00Z', read_at: '2026-07-21T10:05:00Z' },
    { ...base, id: 'p4s', prospect_id: 'p4', sent_at: '2026-07-22T10:00:00Z', created_at: '2026-07-22T10:00:00Z' },
    // p5 outbound-only echo -> not a conversation, lives in Sends
    { ...base, id: 'p5s', prospect_id: 'p5', prospect_stage: 'dm_sent', sent_at: '2026-07-22T10:00:00Z', created_at: '2026-07-22T10:00:00Z' },
  ]
  const convos = filterThreads(groupThreads(rows, new Set(['p3'])), 'all')
  const ids = (s: Status) => filterByStatus(convos, s).map(t => t.prospect_id).sort()

  it('assigns each conversation exactly one bucket', () => {
    expect(Object.fromEntries(convos.map(t => [t.prospect_id, threadBucket(t)])))
      .toEqual({ p1: 'answer', p2: 'approve', p4: 'waiting' })
  })

  it('every bucket filter returns exactly the rows the bar counted', () => {
    const b = inboxBreakdown(convos)
    for (const k of ['answer', 'approve', 'flagged', 'waiting'] as const) {
      expect(filterByStatus(convos, k)).toHaveLength(b[k])
    }
    expect(ids('answer')).toEqual(['p1'])
    expect(ids('flagged')).toEqual([])
  })

  it('the default view is exactly what the badge counts — no more, no less', () => {
    expect(filterByStatus(convos, 'needs')).toHaveLength(inboxWaitingCount(convos))
    expect(ids('needs')).toEqual(['p1', 'p2'])
  })

  // 'all' means all PENDING now (2026-08-03) — the answered-and-waiting rows
  // left the browsable surface. They are still reachable two ways, which is why
  // this is a narrowing and not a deletion: the 'waiting' bucket itself still
  // resolves, and InboxScreen bypasses this filter entirely while a search
  // query is typed.
  it('all == the three pending buckets, and waiting is off the browsable views', () => {
    expect(ids('all')).toEqual(['p1', 'p2'])
    expect(ids('needs')).toEqual(ids('all'))
    expect(ids('waiting')).toEqual(['p4'])
    expect([...ids('all'), ...ids('waiting')].sort()).toEqual(['p1', 'p2', 'p4'])
  })

  it('a send echo is in no view at all — it belongs to Sends', () => {
    expect(ids('all')).not.toContain('p5')
  })
})

// Lead-magnet deliveries (2026-08-15). They are outbound-only until the person
// writes back, so every rule that requires an inbound row hid them: Ivan asked
// for a magnet gate on 08-14, three DMs went out, and none of them appeared.
describe('lead magnet deliveries', () => {
  const lm: InboxMessage = {
    ...base, id: 'lm1', prospect_id: 'lm', direction: 'outbound',
    message_text: "hey! here's the kit: https://resources.risedtc.com/x/",
    sent_at: '2026-07-22T11:00:00Z', approved_at: '2026-07-22T11:00:00Z',
    ai_model: 'lm_gate_v1', prospect_name: 'Magnet Asker', prospect_stage: 'lm_delivered',
  }

  it('shows in the conversation list even with no inbound row', () => {
    const [t] = groupThreads([lm])
    expect(isLeadMagnet(t)).toBe(true)
    expect(filterThreads([t], 'all').map(x => x.prospect_id)).toEqual(['lm'])
  })

  it('an ordinary outbound-only send stays hidden', () => {
    const echo = { ...lm, id: 'e1', prospect_id: 'echo', ai_model: null }
    const [t] = groupThreads([echo])
    expect(isLeadMagnet(t)).toBe(false)
    expect(filterThreads([t], 'all')).toEqual([])
  })

  it("rides the 'all' status view but never the badge", () => {
    const [t] = groupThreads([lm])
    expect(threadBucket(t)).toBe('waiting')
    expect(filterByStatus([t], 'all').map(x => x.prospect_id)).toEqual(['lm'])
    expect(filterByStatus([t], 'needs')).toEqual([])
    expect(inboxWaitingCount([t])).toBe(0)
  })
})

// Per-message channel (2026-08-19). The George Gazzard thread is the live shape:
// a connection note, their DM, our DM, our email mirror, then their next DM —
// which is a LinkedIn reply landing 20 minutes AFTER the email, not an answer to it.
describe('messageChannel + isMixedChannel', () => {
  const invite: InboxMessage = { ...base, id: 'c1', message_type: 'connection_note', channel: 'linkedin' }
  const dmIn: InboxMessage = { ...base, id: 'd1', direction: 'inbound', message_type: 'dm', channel: 'linkedin' }
  const dmOut: InboxMessage = { ...base, id: 'd2', message_type: 'dm', channel: 'linkedin' }
  const email: InboxMessage = { ...base, id: 'e1', message_type: 'email', channel: 'email', ai_model: 'rise_email_mirror_v1' }
  const inmail: InboxMessage = { ...base, id: 'i1', message_type: 'inmail', channel: 'linkedin_inmail' }

  it('reads the channel off the row, not off the thread', () => {
    expect(messageChannel(invite)).toBe('invite')
    expect(messageChannel(dmIn)).toBe('dm')
    expect(messageChannel(email)).toBe('email')
    expect(messageChannel(inmail)).toBe('inmail')
    // message_type left null by a mirror still resolves by channel
    expect(messageChannel({ ...email, message_type: null })).toBe('email')
    expect(messageChannel({ ...inmail, message_type: null })).toBe('inmail')
  })

  it('an invite plus DMs is ONE surface, so not mixed', () => {
    expect(isMixedChannel([invite, dmIn, dmOut])).toBe(false)
    expect(channelFamilies([invite, dmIn, dmOut])).toEqual(['linkedin'])
  })

  it('the email mirror makes the thread mixed', () => {
    expect(isMixedChannel([invite, dmIn, dmOut, email, dmIn])).toBe(true)
    expect(channelFamilies([invite, dmOut, email])).toEqual(['linkedin', 'email'])
  })

  it('InMail counts as its own surface', () => {
    expect(isMixedChannel([inmail, dmIn])).toBe(true)
    expect(channelFamilies([inmail, dmIn, email])).toEqual(['linkedin', 'inmail', 'email'])
  })

  it('an empty thread is not mixed', () => {
    expect(isMixedChannel([])).toBe(false)
  })
})

// ---- follow-up drafts are not stale drafts (Ivan, 2026-08-20) ----------------
// The live shape on the day: Marilou Hamer, Alec Lorenzo and Sharon Beckman all
// carried a `rise_stall_bump_time_ask_v1` draft, all three wore "you already
// replied", and all three were one bulk tap away from an unrecoverable discard.
describe('isFollowUp / draftStale', () => {
  const inbound: InboxMessage = {
    ...base, id: 'i', direction: 'inbound', message_text: 'sounds good',
    sent_at: '2026-07-20T09:00:00Z', created_at: '2026-07-20T09:00:00Z',
  }
  const ourReply: InboxMessage = {
    ...base, id: 's', sent_at: '2026-07-20T10:00:00Z',
    approved_at: '2026-07-20T10:00:00Z', created_at: '2026-07-20T10:00:00Z',
  }
  const pending = (ai_model: string | null): InboxMessage => ({
    ...base, id: 'd', ai_model, created_at: '2026-07-22T10:00:00Z',
  })

  it('tags every bump/follow-up drafter, and no reply drafter', () => {
    for (const m of ['stall_bump_v1', 'rise_stall_bump_time_ask_v1', 'rise_stall_bump_ctx_v1',
      'content_system_bump_v1', 'content_system_followup_v1', 'template/agency_followup_v1',
      'inmail_followup_connect_v1', 'swishdm_reply_nudge_v1']) {
      expect(isFollowUp({ ...base, ai_model: m })).toBe(true)
    }
    for (const m of ['rise_reply_draft_v1', 'warm_reply_auto_v1', 'manual_mirror', 'swishdm_reply_page_v1', 'rise_dm2_nudge_v1', null]) {
      expect(isFollowUp({ ...base, ai_model: m })).toBe(false)
    }
  })

  it('a REPLY draft written after our own send is still stale', () => {
    const t = groupThreads([inbound, ourReply, pending('rise_reply_draft_v1')])[0]
    expect(t.draftStale).toBe(true)
  })

  it('a FOLLOW-UP draft in the identical thread shape is NOT stale', () => {
    const t = groupThreads([inbound, ourReply, pending('rise_stall_bump_time_ask_v1')])[0]
    expect(t.draft?.id).toBe('d')
    expect(t.draftStale).toBe(false)
  })

  it('a SwishDM report nudge in the same thread shape is NOT stale', () => {
    const t = groupThreads([inbound, ourReply, pending('swishdm_reply_nudge_v1')])[0]
    expect(t.draft?.id).toBe('d')
    expect(t.draftStale).toBe(false)
  })
})

// ---- push to later (db/037) --------------------------------------------------
describe('snooze', () => {
  const inbound = (at: string): InboxMessage => ({
    ...base, id: `i${at}`, direction: 'inbound', message_text: 'im travelling, back soon',
    sent_at: at, created_at: at,
  })
  const pushed = (until: string, at: string): InboxMessage => ({
    ...base, id: 'd', created_at: '2026-07-22T10:00:00Z', snoozed_until: until, snoozed_at: at,
  })
  const PUSHED_AT = '2026-07-22T12:00:00Z'
  const RETURNS = '2026-07-29T08:00:00Z'
  const NOW = FROZEN_NOW.getTime()

  it('a live push parks the draft: out of the badge, off Needs you, still on its thread', () => {
    const t = groupThreads([inbound('2026-07-21T09:00:00Z'), pushed(RETURNS, PUSHED_AT)], new Set(), NOW)[0]
    expect(t.draft?.id).toBe('d')            // never hidden
    expect(t.draftSnoozedUntil).toBe(RETURNS)
    expect(threadBucket(t)).toBe('waiting')  // not 'approve', not 'answer'
    expect(needsAnswer(t)).toBe(false)
    expect(inboxWaitingCount([t])).toBe(0)
    expect(filterByStatus([t], 'needs' as Status)).toHaveLength(0)
    expect(filterByStatus([t], 'all' as Status)).toHaveLength(0)
    // reachable: it is a conversation, it just isn't work
    expect(filterByStatus([t], 'waiting' as Status)).toHaveLength(1)
  })

  it('an expired push is no push at all — the draft is back in the queue', () => {
    const t = groupThreads([inbound('2026-07-21T09:00:00Z'), pushed('2026-07-22T08:00:00Z', PUSHED_AT)], new Set(), NOW)[0]
    expect(t.draftSnoozedUntil).toBeNull()
    // 'answer', not 'approve': this thread also has an unanswered inbound, and
    // answer outranks approve. Either way it is back in the count, which is
    // what the expiry has to guarantee.
    expect(threadBucket(t)).toBe('answer')
    expect(inboxWaitingCount([t])).toBe(1)
  })

  it('a thread with no inbound at all comes back as a draft to approve', () => {
    const sent: InboxMessage = { ...base, id: 's', sent_at: '2026-07-20T10:00:00Z', approved_at: '2026-07-20T10:00:00Z' }
    const live = groupThreads([sent, pushed(RETURNS, PUSHED_AT)], new Set(), NOW)[0]
    expect(threadBucket(live)).toBe('waiting')
    const expired = groupThreads([sent, pushed('2026-07-22T08:00:00Z', PUSHED_AT)], new Set(), NOW)[0]
    expect(threadBucket(expired)).toBe('approve')
    expect(inboxWaitingCount([expired])).toBe(1)
  })

  it('THEY WRITE BACK: an inbound after the push voids it immediately', () => {
    const rows = [inbound('2026-07-21T09:00:00Z'), pushed(RETURNS, PUSHED_AT), inbound('2026-07-22T15:00:00Z')]
    const t = groupThreads(rows, new Set(), NOW)[0]
    expect(t.draftSnoozedUntil).toBeNull()
    // and the thread owes an answer again, because their message is last
    expect(needsAnswer(t, NOW)).toBe(true)
    expect(threadBucket(t)).toBe('answer')
  })

  it('an inbound BEFORE the push does not void it', () => {
    const rows = [inbound('2026-07-22T11:00:00Z'), pushed(RETURNS, PUSHED_AT)]
    expect(groupThreads(rows, new Set(), NOW)[0].draftSnoozedUntil).toBe(RETURNS)
  })

  it('snoozeActive: needs a target, and honours both conditions', () => {
    expect(snoozeActive({ ...base, snoozed_until: null, snoozed_at: null }, null, NOW)).toBe(false)
    expect(snoozeActive(pushed(RETURNS, PUSHED_AT), null, NOW)).toBe(true)
    expect(snoozeActive(pushed(RETURNS, PUSHED_AT), '2026-07-22T15:00:00Z', NOW)).toBe(false)
    expect(snoozeActive(pushed('2026-07-22T08:00:00Z', PUSHED_AT), null, NOW)).toBe(false)
  })

  it('presets land at 08:00 local on the target day, never inside the window they skip', () => {
    // 04:00 local + "3 days" must not resolve to a moment before +3 days
    const from = new Date(2026, 6, 22, 4, 0, 0)
    for (const p of SNOOZE_PRESETS) {
      const d = new Date(snoozeTarget(p.days, from))
      expect(d.getHours()).toBe(SNOOZE_HOUR)
      expect(d.getTime()).toBeGreaterThan(from.getTime() + (p.days - 1) * 86_400_000)
    }
    // late-night push still lands on the morning, not at 23:40 a week on
    const late = new Date(2026, 6, 22, 23, 40, 0)
    expect(new Date(snoozeTarget(7, late)).getHours()).toBe(SNOOZE_HOUR)
  })
})

// ---- discard and restore (phase 4a) -----------------------------------------
// The data layer behind the restore control. Every case here is about ONE
// question: can a row this app un-discards reach a real person without a fresh,
// explicit human approve. The answer has to stay no.
describe('isDiscarded + canRestore', () => {
  const at = (s: string) => `2026-07-22T${s}:00Z`
  // their question, unanswered
  const theirs: InboxMessage = {
    ...base, id: 'in', direction: 'inbound', message_text: 'can you send pricing?',
    sent_at: at('09:00'), created_at: at('09:00'),
  }
  // the drafted reply, discarded at 10:00
  const disc = (over: Partial<InboxMessage> = {}): InboxMessage => ({
    ...base, id: 'disc', message_text: 'happy to walk you through it',
    created_at: at('09:30'), send_blocked_at: at('10:00'),
    send_blocked_reason: DISCARD_REASON, ...over,
  })
  const thread = (rows: InboxMessage[]) => groupThreads(rows)[0]

  it('reads a discard off the row, and nothing else', () => {
    expect(isDiscarded(disc())).toBe(true)
    expect(isDiscarded({ ...disc(), direction: 'inbound' })).toBe(false)
    expect(isDiscarded({ ...disc(), sent_at: at('10:30') })).toBe(false)
    expect(isDiscarded({ ...disc(), approved_at: at('09:45') })).toBe(false)
    expect(isDiscarded({ ...base, send_blocked_reason: DISCARD_REASON, send_blocked_at: null })).toBe(false)
  })

  it('a plain discard that is the newest outbound event can come back', () => {
    const d = disc()
    expect(canRestore(thread([theirs, d]), d)).toBe(true)
  })

  // 🔴 THE composeReply CASE. Ivan hand-types his own reply, the app inserts it
  // approved (approved_at set, sent_at null) and THEN discards the draft, so the
  // human answer is a few hundred ms OLDER than the discard. Restoring here and
  // approving would send a SECOND reply to a real person.
  it('is refused while a hand-typed reply is still queued, even though it is older', () => {
    const manual: InboxMessage = {
      ...base, id: 'manual', message_type: 'manual_reply', message_text: 'sure, sending now',
      created_at: at('09:59'), approved_at: at('09:59'), sent_at: null,
    }
    const d = disc()
    const t = thread([theirs, manual, d])
    expect(eventTime(manual) < d.send_blocked_at!).toBe(true) // older, and still refused
    expect(canRestore(t, d)).toBe(false)
  })

  it('is refused once that reply has actually gone out', () => {
    const manual: InboxMessage = {
      ...base, id: 'manual', message_type: 'manual_reply',
      created_at: at('09:59'), approved_at: at('09:59'), sent_at: at('10:01'),
    }
    const d = disc()
    expect(canRestore(thread([theirs, manual, d]), d)).toBe(false)
  })

  it('is refused when any send is newer than the discard', () => {
    const later: InboxMessage = { ...base, id: 'sent', sent_at: at('11:00'), created_at: at('11:00') }
    const d = disc()
    expect(canRestore(thread([theirs, d, later]), d)).toBe(false)
    // ...and an older send does not block it
    const older: InboxMessage = { ...base, id: 'old', sent_at: at('08:00'), created_at: at('08:00') }
    expect(canRestore(thread([older, theirs, d]), d)).toBe(true)
  })

  it('is refused when a fresh pending draft was written after the discard', () => {
    const fresh: InboxMessage = { ...base, id: 'fresh', created_at: at('10:30') }
    const d = disc()
    expect(canRestore(thread([theirs, d, fresh]), d)).toBe(false)
  })

  it('an inbound reply after the discard does NOT block it', () => {
    // They wrote again. The thread owes an answer, and the drafted one is the
    // obvious candidate. Only OUR side speaking after the ruling blocks it.
    const again: InboxMessage = {
      ...base, id: 'in2', direction: 'inbound', sent_at: at('12:00'), created_at: at('12:00'),
    }
    const d = disc()
    expect(canRestore(thread([theirs, d, again]), d)).toBe(true)
  })

  // Every other block reason is somebody else's state, and clearing it would be
  // a live defect: a verified send failure may already have landed on the
  // platform, a geo gate is still queued upstream, a race hold is ALREADY a
  // pending draft with nothing to undo.
  it('refuses every block reason that is not our own discard', () => {
    for (const reason of ['send_failed_verified:unipile_422', 'geo_gate_v2:country_missing',
      `${RACE_HOLD_PREFIX}outbound`, `${RACE_HOLD_PREFIX}inbound`, 'manual_reply_raced', null]) {
      const row = disc({ send_blocked_reason: reason })
      expect(isDiscarded(row)).toBe(false)
      expect(canRestore(thread([theirs, row]), row)).toBe(false)
    }
  })

  it('refuses an approved row and a sent row outright', () => {
    const approved = disc({ approved_at: at('09:45') })
    expect(canRestore(thread([theirs, approved]), approved)).toBe(false)
    const sent = disc({ sent_at: at('10:30') })
    expect(canRestore(thread([theirs, sent]), sent)).toBe(false)
  })

  it('an unparseable timestamp holds the restore rather than allowing it', () => {
    const d = disc({ send_blocked_at: 'not a date' })
    expect(canRestore(thread([theirs, d]), d)).toBe(false)
    const good = disc()
    const junk: InboxMessage = { ...base, id: 'junk', sent_at: 'x', created_at: 'x' }
    expect(canRestore(thread([theirs, good, junk]), good)).toBe(false)
  })

  // The round trip: what restoreDraft writes is exactly the two nulls, and a row
  // in that state is a pending draft again by isDraft's own definition.
  it('clearing the discard block makes the row a pending draft again', () => {
    const d = disc()
    expect(isDraft(d)).toBe(false)
    const restored = { ...d, send_blocked_reason: null, send_blocked_at: null }
    expect(isDraft(restored)).toBe(true)
    expect(thread([theirs, restored]).draft?.id).toBe('disc')
    // and the thread owes an answer again, which is the ruling restore reverses
    expect(needsAnswer(thread([theirs, d]))).toBe(false)
    expect(needsAnswer(thread([theirs, restored]))).toBe(true)
  })
})

// The guards are declared as data and applied by applyDraftGuard, so these
// assert the filters the REAL write sends, not a copy of them.
describe('discard + restore guards', () => {
  type Call = [string, string, string | null]
  type FakeQuery = {
    eq(column: string, value: string): FakeQuery
    is(column: string, value: null): FakeQuery
  }
  const recorder = () => {
    const calls: Call[] = []
    const q: FakeQuery = {
      eq(column, value) { calls.push(['eq', column, value]); return q },
      is(column, value) { calls.push(['is', column, value]); return q },
    }
    return { q, calls }
  }

  it('restore matches one row: this id, unsent, unapproved, discarded by us', () => {
    const { q, calls } = recorder()
    applyDraftGuard(q, 'msg-1', RESTORE_GUARD)
    expect(calls).toEqual([
      ['eq', 'id', 'msg-1'],
      ['is', 'sent_at', null],
      ['is', 'approved_at', null],
      ['eq', 'send_blocked_reason', 'discarded_in_inbox'],
    ])
    // NEVER `send_blocked_at is not null`: that guard would also match
    // send_failed_verified:* and geo_gate_v2:* rows.
    expect(RESTORE_GUARD.some(g => g.column === 'send_blocked_at')).toBe(false)
  })

  it('discard now carries the approved_at guard that closed the fail-open', () => {
    const { q, calls } = recorder()
    applyDraftGuard(q, 'msg-2', DISCARD_GUARD)
    expect(calls).toEqual([
      ['eq', 'id', 'msg-2'],
      ['is', 'sent_at', null],
      ['is', 'approved_at', null],
    ])
  })

  // What the guard MEANS, not just its shape. A race-held row keeps
  // approved_at NULL (the dispatcher's bounce writes approved_at=null), which is
  // why the simple guard does not break the race-hold discard path.
  it('admits every row the callers actually pass, and refuses an approved one', () => {
    const passes = (m: InboxMessage, guard: readonly DraftGuard[]) => guard.every(g =>
      g.op === 'is'
        ? (m as unknown as Record<string, unknown>)[g.column] === null
        : (m as unknown as Record<string, unknown>)[g.column] === g.value)
    const pending: InboxMessage = { ...base, id: 'p' }
    const raceHeld: InboxMessage = {
      ...base, id: 'r', send_blocked_at: '2026-07-22T11:00:00Z',
      send_blocked_reason: `${RACE_HOLD_PREFIX}outbound`,
    }
    const approved: InboxMessage = { ...base, id: 'a', approved_at: '2026-07-22T11:00:00Z' }
    const sent: InboxMessage = { ...base, id: 's', sent_at: '2026-07-22T11:00:00Z' }
    // every discardDraft caller passes thread.draft, which is isDraft by
    // construction, so both of these are the live shapes
    expect(isDraft(pending) && isDraft(raceHeld)).toBe(true)
    expect(passes(pending, DISCARD_GUARD)).toBe(true)
    expect(passes(raceHeld, DISCARD_GUARD)).toBe(true)
    // the fail-open that is now closed: an approved row is a queued send
    expect(passes(approved, DISCARD_GUARD)).toBe(false)
    expect(passes(sent, DISCARD_GUARD)).toBe(false)
    // restore only ever matches a row we discarded
    const discarded: InboxMessage = {
      ...base, id: 'd', send_blocked_at: '2026-07-22T11:00:00Z', send_blocked_reason: DISCARD_REASON,
    }
    expect(passes(discarded, RESTORE_GUARD)).toBe(true)
    expect(passes(raceHeld, RESTORE_GUARD)).toBe(false)
    expect(passes({ ...discarded, approved_at: '2026-07-22T11:30:00Z' }, RESTORE_GUARD)).toBe(false)
    expect(passes({ ...discarded, sent_at: '2026-07-22T11:30:00Z' }, RESTORE_GUARD)).toBe(false)
  })
})

describe('deleted threads (2026-09-22)', () => {
  it('a thread deleted on LinkedIn drops out of every list, spam included', () => {
    const gone: InboxMessage = { ...base, id: 'dl1', prospect_id: 'del1', direction: 'inbound', message_text: 'not interested', sent_at: '2026-09-22T20:02:00Z', client_id: 'arch', prospect_stage: 'disqualified', prospect_skip_reason: DELETED_REASON }
    const kept: InboxMessage = { ...base, id: 'kp1', prospect_id: 'keep1', direction: 'inbound', message_text: 'tell me more', sent_at: '2026-09-22T20:03:00Z', client_id: 'arch', prospect_skip_reason: null }
    const threads = groupThreads([gone, kept])
    expect(threads.map(t => t.prospect_id)).toEqual(['keep1'])
    expect(filterThreads(threads, 'spam')).toEqual([])
  })
})

describe('likely spam folder (2026-09-07)', () => {
  const pitch: InboxMessage = { ...base, id: 'sp1', prospect_id: 'spam1', direction: 'inbound', message_text: 'Top Rated Upwork strategist, open to a call?', sent_at: '2026-09-01T23:29:00Z', client_id: 'risedtc', prospect_stage: 'disqualified', prospect_skip_reason: 'inbound_vendor_pitch' }
  const real: InboxMessage = { ...base, id: 'rl1', prospect_id: 'real1', direction: 'inbound', message_text: 'what do you charge?', sent_at: '2026-09-01T23:29:00Z', client_id: 'risedtc', prospect_skip_reason: null }
  it('a filed pitch is only in the spam lane, and a real reply never is', () => {
    const threads = groupThreads([pitch, real])
    expect(threads.find(t => t.prospect_id === 'spam1')?.spam).toBe(true)
    expect(filterThreads(threads, 'all').map(t => t.prospect_id)).toEqual(['real1'])
    expect(filterThreads(threads, 'risedtc').map(t => t.prospect_id)).toEqual(['real1'])
    expect(filterThreads(threads, 'spam').map(t => t.prospect_id)).toEqual(['spam1'])
  })
  it('a filed pitch does not ring the badge', () => {
    const threads = groupThreads([pitch, real])
    expect(inboxWaitingCount(threads)).toBe(1)
    expect(inboxBreakdown(threads).answer).toBe(1)
  })
})


describe('owner confirmation holds', () => {
  const hold: InboxMessage = { ...base, id: 'hold', message_text: '', created_at: '2026-07-22T12:00:00Z', send_blocked_at: '2026-07-22T12:00:00Z', send_blocked_reason: 'owner_confirmation' }
  it('is internal work, never an approvable or restorable draft', () => {
    expect(isOwnerConfirmation(hold)).toBe(true)
    expect(isDraft(hold)).toBe(false)
    expect(isDraft({ ...hold, send_blocked_at: null })).toBe(false)
    expect(isDiscarded(hold)).toBe(false)
    const thread = groupThreads([base, hold])[0]
    expect(thread.ownerConfirmation?.id).toBe('hold')
    expect(thread.draft).toBeNull()
    expect(thread.companionDraft).toBeNull()
    expect(threadBucket(thread)).toBe('answer')
    expect(filterByStatus([thread], 'needs')).toHaveLength(1)
    expect(filterThreads([thread], 'all')).toHaveLength(1)
    expect(inboxWaitingCount([thread])).toBe(1)
  })
  it('suppresses an older companion and retires the hold when a newer decision appears', () => {
    const email = { ...base, id: 'email', channel: 'email' as const }
    expect(groupThreads([base, email, hold])[0].companionDraft).toBeNull()
    const fresh = { ...base, id: 'fresh', created_at: '2026-07-22T13:00:00Z' }
    const thread = groupThreads([base, email, hold, fresh])[0]
    expect(thread.ownerConfirmation).toBeNull()
    expect(thread.draft?.id).toBe('fresh')
    expect(thread.companionDraft).toBeNull()
  })
  it('a hand-dismissed hold drops the thread out of "Needs your reply" when the reply was a decline (Søren Gleie, 2026-09-22)', () => {
    const passes = (m: InboxMessage, guard: readonly DraftGuard[]) => guard.every(g => g.op === 'is' ? m[g.column as keyof InboxMessage] === null : m[g.column as keyof InboxMessage] === g.value)
    expect(passes(hold, DISMISS_HOLD_GUARD)).toBe(true)
    expect(passes({ ...hold, send_blocked_reason: 'owner_confirmation_superseded' }, DISMISS_HOLD_GUARD)).toBe(false)
    expect(passes({ ...hold, send_blocked_reason: 'reply_retry_pending' }, DISMISS_HOLD_GUARD)).toBe(false)
    expect(passes({ ...hold, approved_at: '2026-07-22T12:30:00Z' }, DISMISS_HOLD_GUARD)).toBe(false)
    const no: InboxMessage = { ...base, id: 'no', direction: 'inbound', message_text: 'no', reply_intent: 'negative', sent_at: '2026-07-22T11:50:00Z', created_at: '2026-07-22T11:50:00Z' }
    const held = groupThreads([no, hold])[0]
    expect(threadBucket(held)).toBe('answer')
    const dismissed = groupThreads([no, { ...hold, send_blocked_reason: 'owner_confirmation_superseded' }])[0]
    expect(dismissed.ownerConfirmation).toBeNull()
    expect(dismissed.draft).toBeNull()
    expect(threadBucket(dismissed)).toBe('waiting')
    expect(filterThreads([dismissed], 'all')).toHaveLength(1)
  })
  it('hides retired internal holds without presenting them as current work', () => {
    const retired = { ...hold, send_blocked_reason: 'owner_confirmation_superseded' }
    expect(isInternalConfirmation(retired)).toBe(true)
    expect(isOwnerConfirmation(retired)).toBe(false)
    expect(groupThreads([retired])[0].ownerConfirmation).toBeNull()
    expect(isInternalConfirmation({ ...hold, sent_at: hold.created_at })).toBe(false)
  })
})


describe('automatic reply retry boundary', () => {
  it('keeps a due retry internal until a new decision row exists', () => {
    const retry = { ...base, id: 'retry', message_text: '', send_blocked_reason: 'reply_retry_pending', send_blocked_at: base.created_at, draft_evidence: { retry_after: '2026-07-22T10:05:00Z' } }
    expect(isReplyRetryPending(retry)).toBe(true)
    expect(isOwnerConfirmation(retry)).toBe(false)
    expect(isDraft(retry)).toBe(false)
    expect(internalHoldSummary(retry)).toBe('Waiting for automatic retry')
    const thread = groupThreads([retry])[0]
    expect(thread.ownerConfirmation?.id).toBe('retry')
    expect(thread.draft).toBeNull()
    expect(filterThreads([thread], 'all')).toHaveLength(1)
    const next = { ...base, id: 'new', created_at: '2026-07-22T11:00:00Z' }
    expect(groupThreads([retry, next])[0].ownerConfirmation).toBeNull()
    expect(groupThreads([retry, next])[0].draft?.id).toBe('new')
  })
})

/* E1 · THE LADDER, DERIVED FROM FIELDS.

   `failed` is a live signal, so it may only be drawn where a field proves it.
   These fixtures are the four shapes the pane has to get right: a young thread,
   one that has stalled (which is NOT a failure), one that has left the ladder,
   and one where the last send was actually blocked. */
describe('ladderSteps', () => {
  const out = (o: Partial<InboxMessage>): InboxMessage => ({ ...base, direction: 'outbound', sent_at: '2026-07-22T10:00:00Z', approved_at: '2026-07-22T09:00:00Z', ...o })
  const inb = (o: Partial<InboxMessage> = {}): InboxMessage => ({ ...base, direction: 'inbound', sent_at: '2026-07-22T10:00:00Z', ...o })
  const states = (v: ReturnType<typeof ladderSteps>) =>
    (v.kind === 'steps' ? v.steps.map(s => s.state) : v.kind)

  it('a young thread: the invite is the rung it stands on', () => {
    expect(states(ladderSteps({ stage: 'connection_sent', messages: [out({ message_type: 'connection_note' })] })))
      .toEqual(['current', 'todo', 'todo', 'todo'])
  })

  it('a stalled thread is not a failed one — silence is not a field', () => {
    // Messaged weeks ago, nothing since. Still `current`: nothing FAILED.
    expect(states(ladderSteps({ stage: 'dm_sent', messages: [out({ created_at: '2026-06-01T10:00:00Z' })] })))
      .toEqual(['done', 'done', 'current', 'todo'])
  })

  it('an archived thread is off the ladder, and says which exit it took', () => {
    expect(ladderSteps({ stage: 'archived', messages: [] })).toEqual({ kind: 'off', stage: 'archived' })
    expect(ladderSteps({ stage: 'bounced', messages: [] })).toEqual({ kind: 'off', stage: 'bounced' })
  })

  it('a stage this app has not been taught draws no guessed position', () => {
    expect(ladderSteps({ stage: 'some_new_engine_stage', messages: [] }))
      .toEqual({ kind: 'unknown', stage: 'some_new_engine_stage' })
  })

  it('a blocked last send marks the rung FAILED', () => {
    const v = ladderSteps({
      stage: 'dm_sent',
      messages: [out({ id: 'a' }), out({ id: 'b', sent_at: null, send_blocked_at: '2026-07-22T11:00:00Z', send_blocked_reason: 'send_failed_verified:unipile_422' })],
    })
    expect(states(v)).toEqual(['done', 'done', 'failed', 'todo'])
  })

  it('an OLD failure followed by a send that landed is history, not state', () => {
    const v = ladderSteps({
      stage: 'dm_sent',
      messages: [
        out({ id: 'a', sent_at: null, send_blocked_at: '2026-07-20T11:00:00Z', send_blocked_reason: 'send_failed_verified:unipile_422' }),
        out({ id: 'b' }),
      ],
    })
    expect(states(v)).toEqual(['done', 'done', 'current', 'todo'])
  })

  it('a pending draft or an inbound reply never decides the rung', () => {
    const draft = { ...base, id: 'd', direction: 'outbound' as const, sent_at: null, approved_at: null }
    expect(states(ladderSteps({ stage: 'dm_sent', messages: [out({ id: 'a' }), draft, inb({ id: 'i' })] })))
      .toEqual(['done', 'done', 'current', 'todo'])
  })
})

describe('sendFailed', () => {
  const blocked = (reason: string): InboxMessage => ({
    ...base, direction: 'outbound', sent_at: null, approved_at: '2026-07-22T09:00:00Z',
    send_blocked_at: '2026-07-22T11:00:00Z', send_blocked_reason: reason,
  })

  it('a verified send failure is a failure', () => {
    expect(sendFailed(blocked('send_failed_verified:unipile_422'))).toBe(true)
  })

  it('a discard is not a failure', () => {
    expect(sendFailed(blocked(DISCARD_REASON))).toBe(false)
  })

  it('a recoverable hold is not a failure — it is one tap from being sent', () => {
    expect(sendFailed(blocked(`${RACE_HOLD_PREFIX}newer_inbound`))).toBe(false)
    expect(sendFailed(blocked('lint_unbacked_commitment'))).toBe(false)
  })

  it('an internal confirmation is a question, not a failure', () => {
    expect(sendFailed({ ...blocked('owner_confirmation'), approved_at: null })).toBe(false)
    expect(sendFailed({ ...blocked('reply_retry_pending'), approved_at: null })).toBe(false)
  })

  it('an unblocked or inbound row is never a failure', () => {
    expect(sendFailed({ ...base, direction: 'outbound', sent_at: '2026-07-22T10:00:00Z' })).toBe(false)
    expect(sendFailed({ ...blocked('send_failed_verified:x'), direction: 'inbound' })).toBe(false)
  })
})

describe('manual reply conversation-agent readiness', () => {
  const missing = { code: 'PGRST202', message: 'Could not find conversation_agent_before_manual_send' }

  it('preserves legacy manual replies only when both guard and cards prove the migration is absent', () => {
    expect(missingManualGuardMeansPreMigration(missing, missing)).toBe(true)
  })

  it('fails closed for a partial migration, permission denial or network uncertainty', () => {
    expect(missingManualGuardMeansPreMigration(missing, null)).toBe(false)
    expect(missingManualGuardMeansPreMigration(missing, { code: '42501', message: 'permission denied' })).toBe(false)
    expect(missingManualGuardMeansPreMigration(new Error('network failed'), missing)).toBe(false)
  })
})

// Ivan, 2026-09-21: a fresh batch of his own sends buried the replies he owed.
describe('browseOrder', () => {
  const m = (id: string, pid: string, direction: 'inbound' | 'outbound', at: string): InboxMessage =>
    ({ ...base, id, prospect_id: pid, direction, sent_at: at, created_at: at })
  it('puts every thread that owes a reply above newer sends, newest first in each block', () => {
    const threads = groupThreads([
      // owes a reply, older than every send below
      m('a1', 'owes-old', 'inbound', '2026-07-18T10:00:00Z'),
      m('b1', 'owes-new', 'outbound', '2026-07-19T10:00:00Z'),
      m('b2', 'owes-new', 'inbound', '2026-07-20T10:00:00Z'),
      // answered: their reply, then his send an hour ago
      m('c1', 'sent-new', 'inbound', '2026-07-21T10:00:00Z'),
      m('c2', 'sent-new', 'outbound', '2026-07-22T19:00:00Z'),
      m('d1', 'sent-old', 'inbound', '2026-07-19T10:00:00Z'),
      m('d2', 'sent-old', 'outbound', '2026-07-22T09:00:00Z'),
      // an invite nobody answered is not a conversation at all
      m('e1', 'invite-only', 'outbound', '2026-07-22T19:30:00Z'),
    ])
    const o = browseOrder(threads)
    expect(o.pending.map(t => t.prospect_id)).toEqual(['owes-new', 'owes-old'])
    expect(o.rest.map(t => t.prospect_id)).toEqual(['sent-new', 'sent-old'])
    expect(o.pending).toHaveLength(inboxWaitingCount(threads))
  })
})

describe('drafts with email and follow-ups, 2026-09-26 live fixes', () => {
  // Ofir Bello (ARCH) and Heather Sloan (RISE): the thread ENDED on the sender's
  // mirror email row, which flipped thread.channel to email.
  it('a sender mirror email row does not switch the thread to email', () => {
    const rows: InboxMessage[] = [
      { ...base, id: 'dm', client_id: 'arch', sent_at: '2026-07-22T09:00:00Z', created_at: '2026-07-22T09:00:00Z' },
      { ...base, id: 'em', client_id: 'arch', channel: 'email', ai_model: 'arch_email_mirror_v1', sent_at: '2026-07-22T09:01:00Z', created_at: '2026-07-22T09:01:00Z' },
    ]
    expect(isSenderMirrorEmail(rows[1])).toBe(true)
    expect(groupThreads(rows)[0].channel).toBe('linkedin')
  })
  it('a real email conversation still reads as email', () => {
    const rows: InboxMessage[] = [
      { ...base, id: 'in', direction: 'inbound', channel: 'email', sent_at: '2026-07-22T09:00:00Z', created_at: '2026-07-22T09:00:00Z' },
    ]
    expect(groupThreads(rows)[0].channel).toBe('email')
  })
  // JeongHyun Bae: six superseded redrafts rendered as red "Send failed".
  it('engine-retired drafts are neither failed nor pending', () => {
    const r = { ...base, id: 'old', send_blocked_at: '2026-07-22T11:00:00Z', send_blocked_reason: 'superseded_by_v2_redraft' }
    expect(isEngineRetired(r)).toBe(true)
    expect(sendFailed(r)).toBe(false)
    expect(isDraft(r)).toBe(false)
    expect(retiredLabel(r)).toMatch(/replaced by a newer one/)
    expect(retiredLabel({ ...r, send_blocked_reason: 'stale_draft_expired_3d' })).toMatch(/expired/)
    expect(retiredLabel({ ...r, send_blocked_reason: 'model_meta_no_reply_2026-09-25' })).toMatch(/no reply/)
    // A real sender block stays a failure.
    expect(sendFailed({ ...r, send_blocked_reason: 'duplicate_in_thread' })).toBe(true)
  })
  it('a draft retired after the conversation closed is history, not a sending failure', () => {
    const old = { ...base, send_blocked_at:'2026-07-16T17:40:27Z', send_blocked_reason:'stale_convo_closed_2026-07-16' }
    expect(isEngineRetired(old)).toBe(true)
    expect(sendFailed(old)).toBe(false)
    expect(isDraft(old)).toBe(false)
    expect(retiredLabel(old)).toMatch(/conversation was closed/)
    expect(sendFailed({ ...old, send_blocked_reason:'copy_lint:hedge_curious_if' })).toBe(true)
  })
  // Danil Kontsevoy (2026-09-28): the canned inbound-request opener, pulled
  // because he wrote first, showed as "Send failed" + "Replied (send failed)".
  it('a qualifier pulled because they wrote first is hidden, never failed', () => {
    const q = { ...base, id: 'q', ai_model: 'inbound_request_dm_v1', send_blocked_at: '2026-09-28T07:00:00Z', send_blocked_reason: 'replied_before_qualifier' }
    expect(sendFailed(q)).toBe(false)
    expect(isHiddenRetired(q)).toBe(true)
    expect(isHiddenRetired({ ...q, send_blocked_reason: 'superseded_by_v2_redraft' })).toBe(false)
    const them = { ...base, id: 'in', direction: 'inbound' as const, sent_at: '2026-09-28T06:00:00Z', created_at: '2026-09-28T06:00:00Z' }
    const v = ladderSteps({ stage: 'replied', messages: [them, q] })
    expect(v.kind === 'steps' && v.steps.some(s => s.state === 'failed')).toBe(false)
  })
  it('a recoverable hold says why it came back', () => {
    const race = { ...base, send_blocked_at: '2026-07-22T11:00:00Z', send_blocked_reason: `${RACE_HOLD_PREFIX}inbound` }
    expect(holdReason(race)).toMatch(/they wrote while it was queued/)
    for (const r of ['outbound', 'unseen_outbound', 'turn_outbound']) expect(holdReason({ ...race, send_blocked_reason: `${RACE_HOLD_PREFIX}${r}` })).toMatch(/a message went out on this thread/)
    for (const r of ['unseen_inbound', 'turn_inbound']) expect(holdReason({ ...race, send_blocked_reason: `${RACE_HOLD_PREFIX}${r}` })).toMatch(/they wrote while it was queued/)
    expect(holdReason({ ...race, send_blocked_reason: 'lint_unbacked_commitment' })).toMatch(/promises an email/)
    expect(holdReason(base)).toBeNull()
    expect(holdReason({ ...race, send_blocked_reason: 'lint_calendar_proposal_edited' })).toMatch(/not sent.*calendar/i)
    expect(isDraft({ ...race, send_blocked_reason: 'lint_calendar_proposal_edited' })).toBe(true)
  })
  it('draftLegs returns both legs of a pair and only the main otherwise', () => {
    const a = { ...base, id: 'a' }, b = { ...base, id: 'b', channel: 'email' as const }
    expect(draftLegs({ draft: a, companionDraft: b }).map(m => m.id)).toEqual(['a', 'b'])
    expect(draftLegs({ draft: a, companionDraft: null }).map(m => m.id)).toEqual(['a'])
    expect(draftLegs({ draft: null, companionDraft: null })).toEqual([])
  })
  // Barbara Nagelberg 😄, Amy Boysen 👍: a reaction is a response (ruled 4+ times).
  it('a reaction after our last send is owed', () => {
    const rows: InboxMessage[] = [
      { ...base, id: 'out', sent_at: '2026-07-22T09:00:00Z', created_at: '2026-07-22T09:00:00Z' },
      { ...base, id: 'rx', direction: 'inbound', message_text: 'Barbara reacted 😄', sent_at: '2026-07-22T10:00:00Z', created_at: '2026-07-22T10:00:00Z' },
    ]
    expect(isOwedInbound(rows[1])).toBe(true)
    expect(needsAnswer(groupThreads(rows)[0])).toBe(true)
    expect(isOwedInbound({ ...rows[1], message_text: '👍' })).toBe(true)
    expect(isOwedInbound({ ...rows[1], reply_intent: 'negative' })).toBe(false)
  })
  // Lis Anderson, 2026-09-29: captured and flagged, but the sign-off regex hid her reply.
  it.each(['ivan', 'risedtc', 'arch', 'swishdm'] as const)('keeps a flagged thank-you visible on %s while the writer decides', client_id => {
    const rows: InboxMessage[] = [
      { ...base, id: 'offer', client_id, message_text: 'May I send you your complete plan?', sent_at: '2026-07-22T09:00:00Z', created_at: '2026-07-22T09:00:00Z' },
      { ...base, id: 'thanks', client_id, direction: 'inbound', message_text: 'Thanks Iván', reply_intent: 'neutral', sent_at: '2026-07-22T10:00:00Z', created_at: '2026-07-22T10:00:00Z' },
    ]
    const thread = groupThreads(rows, new Set([base.prospect_id]))[0]
    expect(needsAnswer(thread)).toBe(true)
    expect(browseOrder([thread]).pending.map(t => t.prospect_id)).toEqual([base.prospect_id])
    // A flag alone cannot reopen a handled, declined, or automatic reply.
    expect(needsAnswer(groupThreads(rows, new Set())[0])).toBe(false)
    expect(needsAnswer(groupThreads([...rows, { ...rows[0], id: 'answered', sent_at: '2026-07-22T11:00:00Z', created_at: '2026-07-22T11:00:00Z' }], new Set([base.prospect_id]))[0])).toBe(false)
    expect(needsAnswer(groupThreads([rows[0], { ...rows[1], reply_intent: 'negative' }], new Set([base.prospect_id]))[0])).toBe(false)
    expect(needsAnswer(groupThreads([rows[0], { ...rows[1], message_text: "Thanks for your message. I'm out of the office until Monday." }], new Set([base.prospect_id]))[0])).toBe(false)
    expect(needsAnswer(groupThreads([...rows, { ...base, id: 'ruled', client_id, created_at: '2026-07-22T10:05:00Z', send_blocked_reason: 'writer_no_reply_2026-09-29' }], new Set([base.prospect_id]))[0])).toBe(false)
  })
  it("the writer's no-reply ruling after a reaction answers it", () => {
    const rows: InboxMessage[] = [
      { ...base, id: 'out', sent_at: '2026-07-22T09:00:00Z', created_at: '2026-07-22T09:00:00Z' },
      { ...base, id: 'rx', direction: 'inbound', message_text: 'Michal reacted 👍', sent_at: '2026-07-22T10:00:00Z', created_at: '2026-07-22T10:00:00Z' },
      { ...base, id: 'meta', created_at: '2026-07-22T10:05:00Z', send_blocked_at: '2026-07-22T10:06:00Z', send_blocked_reason: 'model_meta_no_reply_2026-09-25' },
    ]
    expect(needsAnswer(groupThreads(rows)[0])).toBe(false)
  })
  it('the scan-opener lift survives the browse order', () => {
    const rows: InboxMessage[] = [
      { ...base, id: 'new', prospect_id: 'new', direction: 'inbound', message_text: 'question?', sent_at: '2026-07-22T12:00:00Z', created_at: '2026-07-22T12:00:00Z' },
      { ...base, id: 'bump', prospect_id: 'opener', ai_model: 'stall_bump_v1', created_at: '2026-07-20T10:00:00Z',
        draft_evidence: { scan_open_days: 2 } as unknown as InboxMessage['draft_evidence'] },
    ]
    const threads = groupThreads(rows)
    expect(browseOrder(threads).pending.map(t => t.prospect_id)).toEqual(['opener', 'new'])
    expect([...threads].sort(threadOrder)[0].prospect_id).toBe('opener')
  })
})

describe('DMs rebuild 2: owner questions first, older-owed and auto-reply folds', () => {
  const now = Date.parse('2026-09-26T12:00:00Z')
  const m = (id: string, pid: string, direction: 'inbound' | 'outbound', at: string, extra: Partial<InboxMessage> = {}): InboxMessage =>
    ({ ...base, id, prospect_id: pid, direction, sent_at: at, created_at: at, ...extra })
  it('files a reply owed past 14 days under Older, not under waiting', () => {
    const threads = groupThreads([
      m('a1', 'old-owed', 'inbound', '2026-09-01T10:00:00Z'),
      m('b1', 'waiting', 'inbound', '2026-09-20T10:00:00Z'),
      m('b2', 'waiting', 'outbound', '2026-09-21T10:00:00Z'),
    ], new Set(), now)
    const o = browseOrder(threads, now)
    expect(o.older.map(t => t.prospect_id)).toEqual(['old-owed'])
    expect(o.rest.map(t => t.prospect_id)).toEqual(['waiting'])
  })
  it('folds a thread that ends on their out-of-office', () => {
    const threads = groupThreads([
      m('c1', 'ooo', 'outbound', '2026-09-24T10:00:00Z'),
      m('c2', 'ooo', 'inbound', '2026-09-24T10:05:00Z', { message_text: "Thanks for your message. I'm out of the office until Monday." }),
    ], new Set(), now)
    const o = browseOrder(threads, now)
    expect(o.auto.map(t => t.prospect_id)).toEqual(['ooo'])
    expect(o.pending).toHaveLength(0)
  })
  it('lifts an owner question above newer replies', () => {
    const threads = groupThreads([
      m('d1', 'owner', 'inbound', '2026-09-24T10:00:00Z'),
      m('d2', 'owner', 'outbound', '2026-09-24T11:00:00Z', { sent_at: null, send_blocked_at: '2026-09-24T11:00:00Z', send_blocked_reason: 'owner_confirmation' }),
      m('e1', 'fresh', 'inbound', '2026-09-26T10:00:00Z'),
    ], new Set(), now)
    expect(browseOrder(threads, now).pending.map(t => t.prospect_id)).toEqual(['owner', 'fresh'])
  })
})

describe("decision 12: Discard, I'll reply myself", () => {
  const now = Date.parse('2026-09-26T12:00:00Z')
  const m = (id: string, direction: 'inbound' | 'outbound', at: string, extra: Partial<InboxMessage> = {}): InboxMessage =>
    ({ ...base, id, prospect_id: 'lou', direction, sent_at: at, created_at: at, ...extra })
  const discarded = (mode: string | null) => groupThreads([
    m('a', 'inbound', '2026-09-25T10:00:00Z'),
    m('b', 'outbound', '2026-09-25T11:00:00Z', { sent_at: null, send_blocked_reason: DISCARD_REASON, send_blocked_at: '2026-09-25T12:00:00Z', discard_mode: mode }),
  ], new Set(), now)[0]
  it('a plain discard answers the thread', () => {
    expect(needsAnswer(discarded(null), now)).toBe(false)
  })
  it('reply_myself keeps it under Needs your reply', () => {
    expect(needsAnswer(discarded('reply_myself'), now)).toBe(true)
  })
  it('is offered on a reply draft to an owed message, not on a follow-up', () => {
    const t = groupThreads([m('a', 'inbound', '2026-09-25T10:00:00Z'), m('d', 'outbound', '2026-09-25T11:00:00Z', { sent_at: null })], new Set(), now)[0]
    expect(offersReplyMyself(t)).toBe(true)
  })
})

// Ivan 2026-10-21 (Barak Zuman): a message a gate held is never invisible.
describe('held sends', () => {
  const held = (reason: string, extra: Partial<InboxMessage> = {}): InboxMessage => ({ ...base, message_text: 'Coffee?', send_blocked_at: '2026-07-22T11:00:00Z', send_blocked_reason: reason, ...extra })
  it('a gate reason on an unsent row with words is a hold', () => {
    for (const r of ['arch_market_claim_unratified:Israel', 'lint_calendar_proposal_edited', 'send_failed_verified: hard error: 422', 'inmail_failed_422: {}', 'calendar_context_or_wording_unverified',
      'accuracy_hold_2026-10-19: x', 'duplicate_in_thread', 'rise_followup_repeated_or_unwarranted', 'arch_qualification_review', 'followup_prospect_held', 'arch_conversation_owner_only',
      'no_connection_with_recipient', 'geo_gate_v2:blocked:pakistan', 'provider_success_unconfirmed: x', 'post_approval_race:inbound', 'some_new_gate_code']) {
      expect(isHeldSend(held(r)), r).toBe(true)
    }
  })
  it('discards, supersedes, schedules, invites instead, internal holds, retirements, stops, review holds and empty rows are not holds', () => {
    for (const r of ['discarded_in_inbox', 'discarded_repeat_ask_bump', 'routed_to_invite: x', 'owner_confirmation_superseded', 'superseded', 'superseded_by_redraft', 'superseded:scan',
      'scheduled_in_inbox', 'owner_confirmation', 'reply_retry_pending', 'stale_draft_expired_3d', 'replied_stop', 'manual_touch']) {
      expect(isHeldSend(held(r)), r).toBe(false)
    }
    expect(isHeldSend(held('awaiting_client_review', { client_id: 'swishdm', ai_model: 'swishdm_reply_writer_v1' }))).toBe(false)
    expect(isHeldSend(held('duplicate_in_thread', { message_text: '  ' }))).toBe(false)
    expect(isHeldSend(held('duplicate_in_thread', { sent_at: '2026-07-22T12:00:00Z' }))).toBe(false)
    expect(isHeldSend(held('duplicate_in_thread', { direction: 'inbound' }))).toBe(false)
    expect(isHeldSend(held('duplicate_in_thread', { send_blocked_at: null }))).toBe(false)
  })
  it('the thread hold is the newest held row, until something is sent after it', () => {
    const older = held('duplicate_in_thread', { id: 'h1', send_blocked_at: '2026-07-21T10:00:00Z' })
    const newer = held('arch_market_claim_unratified:Israel', { id: 'h2', send_blocked_at: '2026-07-22T10:00:00Z' })
    expect(heldSend({ messages: [older, newer] })?.id).toBe('h2')
    expect(heldSend({ messages: [older, newer, { ...base, id: 's', sent_at: '2026-07-22T11:00:00Z' }] })).toBeNull()
    expect(heldSend({ messages: [older, newer, { ...base, id: 'i', direction: 'inbound', sent_at: '2026-07-22T11:00:00Z' }] })?.id).toBe('h2')
  })
  it('a send after the held row was written means we followed up, even if the hold landed later (Ivan 10-21)', () => {
    const h = held('provider_success_unconfirmed: first bubble absent', { id: 'h', created_at: '2026-10-18T14:34:00Z', send_blocked_at: '2026-10-19T09:00:00Z' })
    expect(heldSend({ messages: [h] })?.id).toBe('h')
    expect(heldSend({ messages: [h, { ...base, id: 's', sent_at: '2026-10-18T20:00:00Z' }] })).toBeNull()
    expect(heldSend({ messages: [h, { ...base, id: 's0', sent_at: '2026-10-18T10:00:00Z' }] })?.id).toBe('h')
  })
  it('says why in plain words; an unknown code shows as written', () => {
    expect(heldReasonText('arch_market_claim_unratified:Israel')).toBe('It mentions Israel, which is not a confirmed ARCH market.')
    expect(heldReasonText('lint_calendar_proposal_edited')).toMatch(/calendar check/)
    expect(heldReasonText('send_failed_verified: hard error: Request failed with status code 422')).toBe('LinkedIn refused the send (error 422). Check LinkedIn before sending again.')
    expect(heldReasonText('inmail_failed_422: {"type":"errors/limit_exceeded"}')).toBe('The InMail limit for this period was reached.')
    expect(heldReasonText('wins_operator_review_required')).toBe('Needs your review before it sends.')
  })
  // Send audit 2: no raw code reaches Ivan under a held bubble.
  it('gives every live held code plain words, and humanises an unknown one', () => {
    const plain: Array<[string, RegExp]> = [
      ['wins_release_review_withdrawn', /wins review withdrew/], ['ballot', /decision/], ['audit_request_repair', /audit request/],
      ['arch_owner_quote_review', /Davorin/], ['followup_structured_hold', /follow-up check/],
      ['em_dash', /language check/], ['buzzword', /language check/], ['opener_quick_context', /language check/],
      ['em_dash,opener_been_following,hedge_resonate', /language check/], ['em_dash,closer_would_love', /language check/],
      ['dispatch_hold: reservation_unavailable', /Nothing was sent\. Send anyway to try again\./],
      ['dm_dispatch:claim_changed', /^The send slot changed while it was going out\. Nothing was sent\./],
      ['dm_dispatch:daily_cap_reached', /^The send slot was not available\. Nothing was sent\./],
    ]
    for (const [r, words] of plain) {
      expect(heldReasonText(r), r).toMatch(words)
      expect(heldReasonText(r), r).not.toContain('_')
    }
    expect(heldReasonText('some_new_gate_code')).toBe('Some new gate code')
    expect(heldReasonText('price_led_test_2026-10-21: needs a re-test on its home ground')).toBe('Price led test: needs a re-test on its home ground')
  })
  // Send audit 10-21: send_failed_verified said "LinkedIn refused" for failures that never reached LinkedIn.
  it('names our own failure, a dead recipient and a real LinkedIn refusal apart', () => {
    // dispatch_error is written only on the 3rd and final failure, with the approval cleared: nothing retries it.
    expect(heldReasonText('dispatch_error:riseReferralInmail is not defined')).toBe('Couldn\u2019t reach LinkedIn after 3 tries. Nothing was sent. Send anyway to try again.')
    expect(heldReasonText('dispatch_error: prior_reservation_requires_reconciliation')).toBe('Couldn\u2019t reach LinkedIn after 3 tries. Nothing was sent. Send anyway to try again.')
    // 2026-11-09: an email-lane hold never says LinkedIn could not be reached.
    expect(heldReasonText('dispatch_error: email_bridge_dispatch_hold:interchannel_spacing')).toBe('An email went to them in the last 2 days, so LinkedIn waited. Nothing was sent. Send anyway to try again.')
    expect(heldReasonText('dispatch_error: email_bridge_dispatch_hold:replied')).toBe('They replied to your email, so the LinkedIn follow-up stopped. Nothing was sent.')
    expect(heldReasonText('dispatch_error: email_bridge_dispatch_hold:email_reserved')).toBe('This person is in the cold-email lane, so LinkedIn waits. Nothing was sent.')
    expect(heldReasonText('dispatch_error: email_bridge_dispatch_hold:email_bridge_gate_unavailable')).toBe('The email lane could not confirm what was already emailed to them. Nothing was sent. Send anyway to try again.')
    expect(heldReasonText('dispatch_error: email_bridge_dispatch_hold:interchannel_spacing')).not.toMatch(/reach LinkedIn/)
    expect(heldReasonText('dispatch_error:x')).not.toMatch(/will retry|approval/i)
    expect(heldReasonText('provider_invalid_recipient: 422')).toBe('LinkedIn says this person can\u2019t receive messages.')
    expect(heldReasonText('send_failed_verified: hard error: 422 {"type":"errors/invalid_recipient"}')).toBe('LinkedIn says this person can\u2019t receive messages.')
    expect(heldReasonText('send_failed_verified: chat create failed: Request failed with status code 422')).toBe('LinkedIn refused the send (error 422). Check LinkedIn before sending again.')
    expect(heldReasonText('send_failed_verified: hard error: Request failed with status code 404')).toBe('LinkedIn refused the send. Check LinkedIn before sending again.')
    expect(heldReasonText('send_failed_verified: hard error: conversation_agent_owned_or_unresolved')).toBe('Our system stopped it before it reached LinkedIn (conversation agent owned or unresolved).')
    expect(isUnreachableRecipient('provider_invalid_recipient')).toBe(true)
    expect(isUnreachableRecipient('inmail_failed_422: {"type":"errors/invalid_recipient"}')).toBe(true)
    for (const r of ['send_failed_verified: hard error: Request failed with status code 422', 'dispatch_error:x', null]) expect(isUnreachableRecipient(r), String(r)).toBe(false)
  })
  // Ivan 10-21 (Ben Chehebar, Toby Hart): "if he's blocked, he shouldn't even appear as an error ... I don't want to see it".
  it('a recipient LinkedIn will not deliver to is not a hold, not a failure and not a draft', () => {
    const reasons = ['provider_invalid_recipient: LinkedIn 422 errors/blocked_recipient (relabeled 2026-10-21, repeated 422 on Send anyway)',
      'provider_invalid_recipient: LinkedIn 422 on every send incl. Send anyway 2026-10-21; treated as unreachable',
      'send_failed_verified: hard error: Request failed with status code 422 [errors/blocked_recipient]',
      'inmail_failed_422: {"type":"errors/invalid_recipient"}', 'send_failed_verified: hard error: 422 {"type":"errors/invalid_recipient"}']
    for (const r of reasons) {
      const m = held(r)
      expect(isUnreachableRecipient(r), r).toBe(true)
      expect(isUnreachableSend(m), r).toBe(true)
      expect(isHeldSend(m), r).toBe(false)
      expect(sendFailed(m), r).toBe(false)
      expect(isDraft(m), r).toBe(false)
      expect(heldSend({ messages: [m] }), r).toBeNull()
    }
    expect(isUnreachableSend(held(reasons[0], { sent_at: '2026-07-22T12:00:00Z' }))).toBe(false)
    expect(isUnreachableSend(held('duplicate_in_thread'))).toBe(false)
    expect(unreachableLabel(held(reasons[0]))).toBe('Not delivered \u00b7 blocked you on LinkedIn')
    expect(unreachableLabel(held(reasons[2]))).toBe('Not delivered \u00b7 blocked you on LinkedIn')
    expect(unreachableLabel(held(reasons[1]))).toBe('Not delivered \u00b7 can\u2019t receive messages on LinkedIn')
  })
  it('the thread ladder does not turn red for an unreachable recipient, and the thread is not Needs you', () => {
    const sent = { ...base, id: 's', message_type: 'dm', sent_at: '2026-07-20T10:00:00Z' }
    const m = held('provider_invalid_recipient: LinkedIn 422 errors/blocked_recipient', { id: 'u', prospect_stage: 'dm_sent' })
    const [t] = groupThreads([sent, m])
    expect(t.draft).toBeNull()
    expect(threadBucket(t)).toBe('waiting')
    const view = ladderSteps({ stage: 'dm_sent', messages: [sent, m] })
    expect(view.kind === 'steps' && view.steps.some(s => s.state === 'failed')).toBe(false)
  })
  it('not connected stays a held send, with the invite hint', () => {
    expect(isHeldSend(held('no_connection_with_recipient'))).toBe(true)
    expect(isUnreachableRecipient('no_connection_with_recipient')).toBe(false)
    expect(heldReasonText('no_connection_with_recipient')).toBe('Not connected on LinkedIn: send an invite first.')
    expect(heldReasonText('send_failed_verified: hard error: 422 {"type":"errors/no_connection_with_recipient"}')).toBe('Not connected on LinkedIn: send an invite first.')
  })
  // Ivan 10-21 (Leighton Penrose): a Send anyway held again jumped back to the row's creation day.
  it('a held row sits at its hold in the timeline; every other row keeps its event time', () => {
    const h = held('duplicate_in_thread', { created_at: '2026-10-12T11:48:46Z', send_blocked_at: '2026-10-21T15:20:07Z' })
    expect(timelineTime(h)).toBe('2026-10-21T15:20:07Z')
    expect(eventTime(h)).toBe('2026-10-12T11:48:46Z')
    const sent = { ...base, id: 's', sent_at: '2026-10-21T15:00:00Z', created_at: '2026-10-20T15:00:00Z' }
    expect(timelineTime(sent)).toBe(eventTime(sent))
    const discarded = held('discarded_in_inbox', { created_at: '2026-10-12T11:48:46Z', send_blocked_at: '2026-10-21T15:20:07Z' })
    expect(timelineTime(discarded)).toBe('2026-10-12T11:48:46Z')
  })
  it('knows when he pressed Send before the hold: the latest press, a schedule, or a hand reply', () => {
    // Leighton's row as stored after the 15:20 re-hold (draft_evidence shapes from outreach_messages).
    const leighton = held('duplicate_in_thread', { message_type: 'manual_reply', ai_model: 'inbox_scheduled_manual_v1', created_at: '2026-10-12T11:48:46Z', send_blocked_at: '2026-10-21T15:20:07.559Z',
      draft_evidence: { scheduled_send: { at: '2026-10-12T12:47:00+00:00', timezone: 'Europe/Warsaw', state: 'released' },
        operator_send_anyways: { approved_at: '2026-10-21T15:19:43.895293+00:00' } } as InboxMessage['draft_evidence'] })
    expect(operatorSentAt(leighton)).toEqual({ at: '2026-10-21T15:19:43.895293+00:00', scheduled: false })
    const firstHold = { ...leighton, send_blocked_at: '2026-10-12T12:48:04.077Z', draft_evidence: { scheduled_send: { at: '2026-10-12T12:47:00+00:00', timezone: 'Europe/Warsaw' } } }
    expect(operatorSentAt(firstHold)).toEqual({ at: '2026-10-12T12:47:00+00:00', scheduled: true })
    const hand = held('lint_calendar_proposal_edited', { message_type: 'manual_reply', created_at: '2026-10-21T09:00:00Z', send_blocked_at: '2026-10-21T09:02:00Z' })
    expect(operatorSentAt(hand)).toEqual({ at: '2026-10-21T09:00:00Z', scheduled: false })
    // An approval after the hold is not "sent before it was held"; a row never approved has no press.
    expect(operatorSentAt({ ...hand, message_type: 'dm', draft_evidence: { operator_copy_approval: { approved_at: '2026-10-21T10:00:00Z' } } as InboxMessage['draft_evidence'] })).toBeNull()
    expect(operatorSentAt(held('duplicate_in_thread'))).toBeNull()
  })
  // Ivan 10-21 (Barak Zuman): his own edited reply, back in the draft box after a lint hold, said "AI draft".
  it('tells his own words from the drafter\'s', () => {
    const ev = (e: object) => e as InboxMessage['draft_evidence']
    const row = held('lint_calendar_proposal_edited', { message_text: 'All good! Which day are you in Tel Aviv?' })
    expect(operatorWords({ ...row, draft_evidence: ev({ generated_text: 'Drafted words', operator_copy_approval: { text: row.message_text, approved_at: '2026-10-21T09:00:00Z' } }) })).toBe('own')
    expect(operatorWords({ ...row, draft_evidence: ev({ generated_text: row.message_text, operator_copy_approval: { text: row.message_text } }) })).toBe('approved')
    expect(operatorWords({ ...row, draft_evidence: ev({ generated_text: 'Drafted words', operator_copy_approval: { text: 'an older approved text' } }) })).toBeNull()
    expect(operatorWords({ ...row, draft_evidence: ev({ generated_text: 'Drafted words' }) })).toBeNull()
    expect(operatorWords({ ...row, message_type: 'manual_reply' })).toBe('own')
    expect(operatorWords({ ...row, draft_evidence: ev({ operator_edits: [{ new_text: row.message_text }] }) })).toBe('own')
  })
  // Ivan 10-21 (Leighton Penrose): "edit and send later". Only a hold the existing scheduler takes may be scheduled.
  it('only a lint or race hold can go to the existing scheduler; a gate hold, a paused schedule or an approved row cannot', () => {
    expect(canScheduleHeld(held('lint_calendar_proposal_edited'))).toBe(true)
    expect(canScheduleHeld(held('post_approval_race:inbound'))).toBe(true)
    for (const r of ['duplicate_in_thread', 'send_failed_verified: hard error', 'arch_market_claim_unratified:Israel', 'post_approval_race:scheduled_thread_changed', 'discarded_in_inbox']) {
      expect(canScheduleHeld(held(r)), r).toBe(false)
    }
    expect(canScheduleHeld(held('lint_calendar_proposal_edited', { approved_at: '2026-07-22T10:00:00Z' }))).toBe(false)
    expect(canScheduleHeld(held('lint_calendar_proposal_edited', { message_text: ' ' }))).toBe(false)
  })
})

describe('snoozeDraft / unsnoozeDraft on a SwishDM reply hold', () => {
  it('include the awaiting_client_review clause and fail when no row matched', async () => {
    const { snoozeDraft } = await import('./inbox')
    const { supabase } = await import('./supabase')
    const calls: string[] = []
    const q: Record<string, unknown> = {}
    q.update = () => q; q.eq = () => q; q.is = () => q
    q.or = (f: string) => { calls.push(f); return q }
    q.select = () => Promise.resolve({ data: [], error: null })
    const spy = vi.spyOn(supabase, 'from').mockReturnValue(q as never)
    await expect(snoozeDraft('x', '2026-07-30T00:00:00Z')).rejects.toThrow(/not moved/)
    expect(calls[0]).toContain('awaiting_client_review')
    spy.mockRestore()
  })
})

describe('normalizeBubbleBreaks', () => {
  it('turns iOS smart-dash bubble breaks back into ---', async () => {
    const { normalizeBubbleBreaks } = await import('./inbox')
    expect(normalizeBubbleBreaks('Hey Alec\n—\nMay I send you a short report?')).toBe('Hey Alec\n---\nMay I send you a short report?')
    expect(normalizeBubbleBreaks('Hey\n—-\nx')).toBe('Hey\n---\nx')
    expect(normalizeBubbleBreaks('Hey\n – \nx')).toBe('Hey\n---\nx')
    expect(normalizeBubbleBreaks('Hey\n---\nx')).toBe('Hey\n---\nx')
  })
  it('leaves dashes inside sentences and a lone hyphen line alone', async () => {
    const { normalizeBubbleBreaks } = await import('./inbox')
    expect(normalizeBubbleBreaks('Price — about $3k\n-\nok')).toBe('Price — about $3k\n-\nok')
  })
})

describe('second-touch draft hold line', () => {
  const line = 'Reopened the scan 5 days after delivery. Held, nothing sent.'
  const row = (ai_model: string | null, extra: Partial<InboxMessage> = {}): InboxMessage => ({
    ...base, id: 'st', ai_model, draft_evidence: { second_touch: { v: 1, kind: 'scan_reopen', hold_line: line } }, ...extra,
  })
  it('returns the line for each of the three models', () => {
    for (const m of ['ivan_scan_reopen_followup_v1', 'ivan_second_resource_followup_v1', 'ivan_second_resource_link_v1']) expect(holdReason(row(m))).toBe(line)
  })
  it('trims and caps the line at 160 characters', () => {
    const long = row('ivan_scan_reopen_followup_v1', { draft_evidence: { second_touch: { hold_line: `  ${'x'.repeat(200)}  ` } } })
    expect(holdReason(long)).toBe('x'.repeat(160))
  })
  it('is null without a usable line', () => {
    expect(holdReason(row('ivan_scan_reopen_followup_v1', { draft_evidence: { second_touch: { kind: 'scan_reopen' } } }))).toBeNull()
    expect(holdReason(row('ivan_scan_reopen_followup_v1', { draft_evidence: { second_touch: { hold_line: '   ' } } }))).toBeNull()
    expect(holdReason(row('ivan_scan_reopen_followup_v1', { draft_evidence: { second_touch: { hold_line: 5 as unknown as string } } }))).toBeNull()
    expect(holdReason(row('ivan_scan_reopen_followup_v1', { draft_evidence: null }))).toBeNull()
  })
  it('is null for the same evidence on another model', () => {
    expect(holdReason(row('stall_bump_v1'))).toBeNull()
    expect(holdReason(row('ivan_second_resource_v1'))).toBeNull()
    expect(holdReason(row(null))).toBeNull()
  })
  it('is null once the row is sent or approved', () => {
    expect(holdReason(row('ivan_scan_reopen_followup_v1', { sent_at: '2026-07-22T10:00:00Z' }))).toBeNull()
    expect(holdReason(row('ivan_scan_reopen_followup_v1', { approved_at: '2026-07-22T10:00:00Z' }))).toBeNull()
  })
  it('an existing lint hold still wins over the line', () => {
    expect(holdReason(row('ivan_scan_reopen_followup_v1', { send_blocked_at: '2026-07-22T10:00:00Z', send_blocked_reason: 'lint_unbacked_commitment' }))).toMatch(/promises an email/)
  })
  it('maps kind to a title, and only an allowed scan url to a link', () => {
    expect(secondTouchTitle(row('ivan_scan_reopen_followup_v1'))).toBe('Scan reopened · AI follow-up')
    expect(secondTouchTitle(row('ivan_second_resource_followup_v1', { draft_evidence: { second_touch: { kind: 'second_resource' } } }))).toBe('New page offer · AI follow-up')
    expect(secondTouchTitle(row('ivan_second_resource_link_v1', { draft_evidence: { second_touch: { kind: 'second_resource_link' } } }))).toBe('Page link · AI reply')
    expect(secondTouchTitle(row('stall_bump_v1'))).toBeNull()
    expect(secondTouchTitle(row('ivan_scan_reopen_followup_v1', { draft_evidence: { second_touch: { kind: 'other' } } }))).toBeNull()
    const url = (u: string) => secondTouchPageUrl(row('ivan_second_resource_link_v1', { draft_evidence: { second_touch: { asset_url: u } } }))
    expect(url('https://inboundonsteroids.com/scan/acme-co')).toBe('https://inboundonsteroids.com/scan/acme-co')
    for (const bad of ['http://inboundonsteroids.com/scan/acme', 'https://inboundonsteroids.com.evil.test/scan/a', 'https://inboundonsteroids.com/other/a', 'https://inboundonsteroids.com/scan/', 'javascript:alert(1)', 'https://inboundonsteroids.com/scan/../x']) expect(url(bad)).toBeNull()
  })
  it('isFollowUp is true for the two _followup names', () => {
    expect(isFollowUp(row('ivan_scan_reopen_followup_v1'))).toBe(true)
    expect(isFollowUp(row('ivan_second_resource_followup_v1'))).toBe(true)
  })
})
