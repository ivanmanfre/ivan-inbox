import { describe, expect, it } from 'vitest'
import {
  ageLabel, BUCKET_LABEL, cardCount, chipText, confidenceNote, copiedToast, COPY_HEAD, COPY_TAIL, copyForPass, dayLabel, deskLead, deskSub, deskTitle, groupRows, isDeskSnap,
  librarySub, passRows, rowLink, seenLine,
  libQueryPatch, metaLine, parseLibQuery, passDate, proofLine, rowLine, rowThumb, searchRows, STATUS_LABEL, statusText, statusTone, viewOf,
} from './deskModel'
import { afterPassDesk, dailyDesk, dayOneDesk, emptyDesk, FIXTURE_NOW, libraryDropped, libraryKept } from './fixtures'
import { CHECK_STATUSES } from './types'
import type { DeskSnap, IntelRow } from './types'

const NOW = FIXTURE_NOW
const byStatus = (rows: IntelRow[], s: string): IntelRow => {
  const r = rows.find(x => x.eff_status === s)
  if (!r) throw new Error(`no ${s} row in the fixture`)
  return r
}
const q = (s: string) => new URLSearchParams(s)

describe('the day-one fixture has the shape of the first day', () => {
  const g = groupRows(dayOneDesk.rows)
  it('has few new cards, older ones folded, and nothing waiting on Ivan', () => {
    expect(g.new.fresh).toHaveLength(8)
    expect(g.new.stale).toHaveLength(12)
    expect(g.yours.fresh).toHaveLength(0)
    expect(g.yours.stale).toHaveLength(0)
    expect(g.lines.fresh).toHaveLength(0)
    expect(dayOneDesk.rows.some(r => r.check?.owed_by === 'ivan')).toBe(false)
  })
  it('agrees with its own counts', () => {
    const c = dayOneDesk.counts
    expect(g.new.fresh.length).toBe(c.new)
    expect(g.new.stale.length).toBe(c.new_older)
    expect(g.last.fresh.length + g.last.stale.length).toBe(c.last)
    expect(g.owed.stale.length).toBe(c.owed_stale)
    // counts.owed is every fresh open check not owed by Ivan, wherever it is drawn: the owed group plus the open rows of the last pass.
    const openInLast = g.last.fresh.filter(r => ['do', 'test', 'parked'].includes(r.eff_status)).length
    expect(g.owed.fresh.length + openInLast).toBe(c.owed)
    expect(g.closed.fresh.length).toBe(c.closed_7d)
    expect(Object.values(dayOneDesk.closed_by_status).reduce((a, b) => a + (b ?? 0), 0)).toBe(c.closed_7d)
    expect(Object.values(dayOneDesk.last_pass?.counts ?? {}).reduce((a, b) => a + (b ?? 0), 0)).toBe(dayOneDesk.last_pass?.n_cards)
  })
  it('carries recovered verdicts, a video, a call card, a note and both labelled and unlabelled rows', () => {
    expect(g.last.fresh.map(r => r.eff_status)).toEqual(['built', 'built', 'tested_no', 'test'])
    expect(g.last.fresh.filter(r => r.eff_status === 'built').every(r => r.check?.confidence === 'high')).toBe(true)
    expect(g.new.fresh.filter(r => r.kind === 'youtube')).toHaveLength(5)
    expect(g.new.fresh.some(r => r.kind === 'kyle')).toBe(true)
    expect(dayOneDesk.rows.some(r => r.n_notes > 0)).toBe(true)
    expect(dayOneDesk.rows.some(r => r.bucket && r.label_src)).toBe(true)
    expect(dayOneDesk.rows.some(r => !r.bucket)).toBe(true)
    expect(dayOneDesk.rows.every(r => (r.bucket === null) === (r.label_src === null))).toBe(true)
  })
  it('keeps proposed and seen-only cards off the desk and in the library', () => {
    expect(dayOneDesk.rows.some(r => r.eff_status === 'proposed' || r.eff_status === 'seen_only')).toBe(false)
    const inLib = new Set(libraryKept.rows.map(r => r.eff_status))
    for (const s of [...CHECK_STATUSES, 'unchecked', 'seen_only']) expect(inLib.has(s as IntelRow['eff_status'])).toBe(true)
    expect(inLib.has('dropped')).toBe(false)
    expect(libraryKept.rows).toHaveLength(40)
    expect(libraryKept.rows.filter(r => r.eff_status === 'seen_only').length).toBeGreaterThan(5)
    expect(libraryKept.rows.filter(r => r.bucket)).toHaveLength(6)
    expect(libraryKept.rows.filter(r => r.kind === 'kyle')).toHaveLength(2)
  })
  it('has no list row with a url, and every id is its own', () => {
    const all = [...dayOneDesk.rows, ...afterPassDesk.rows, ...libraryKept.rows, ...libraryDropped.rows]
    expect(all.some(r => 'url' in r)).toBe(false)
    expect(new Set(all.map(r => r.id)).size).toBe(all.length)
    expect(all.every(r => r.id8 === r.id.slice(0, 8) && r.title.length > 0)).toBe(true)
  })
})

describe('deskTitle', () => {
  it('reads word for word on the day-one fixture: the older not-checked cards are counted in the header', () => {
    expect(deskTitle(dayOneDesk)).toBe('8 new since the pass of 11 Dec. 12 older, never checked.')
  })
  it('never says Nothing new while a not-checked card exists', () => {
    const noOlder: DeskSnap = { ...dayOneDesk, counts: { ...dayOneDesk.counts, new_older: 0 } }
    expect(deskTitle(noOlder)).toBe('8 new since the pass of 11 Dec.')
    // A small pass can make every not-checked card "older" at once: the header still counts them.
    const onlyOlder: DeskSnap = { ...dayOneDesk, counts: { ...dayOneDesk.counts, new: 0, new_older: 20 } }
    expect(deskTitle(onlyOlder)).toBe('20 never checked, all from before the pass of 11 Dec.')
    expect(deskTitle(onlyOlder)).not.toContain('Nothing new')
    expect(deskTitle({ ...onlyOlder, last_pass: null })).toBe('20 never checked.')
    for (const n of [1, 3]) for (const older of [0, 1, 7]) {
      const s: DeskSnap = { ...dayOneDesk, counts: { ...dayOneDesk.counts, new: n, new_older: older } }
      expect(deskTitle(s)).not.toContain('Nothing new')
    }
  })
  it('covers the cases with nothing left to check, and no pass', () => {
    const noPass: DeskSnap = { ...dayOneDesk, last_pass: null, counts: { ...dayOneDesk.counts, new_older: 0 } }
    expect(deskTitle(noPass)).toBe('8 new, not checked.')
    expect(deskTitle(afterPassDesk)).toBe('Nothing new since the pass of 12 Dec.')
    expect(deskTitle(emptyDesk)).toBe('Nothing new.')
  })
  it('passDate is null with no pass', () => {
    expect(passDate(emptyDesk)).toBeNull()
    expect(passDate(dayOneDesk)).toBe('11 Dec')
  })
})

describe('with the daily check (db/20261223)', () => {
  const with_ = (counts: Partial<DeskSnap['counts']>): DeskSnap => ({ ...dailyDesk, counts: { ...dailyDesk.counts, ...counts } })
  it('the header counts checked cards, and says how many still wait', () => {
    expect(deskTitle(dailyDesk)).toBe('2 cards checked for you.')
    expect(deskTitle(with_({ new: 1 }))).toBe('1 card checked for you.')
    expect(deskTitle(with_({ new: 0 }))).toBe('No checked cards right now.')
    expect(deskTitle(with_({ new: 0, waiting: 0 }))).toBe('Nothing new.')
    expect(deskSub(dailyDesk, NOW)).toBe('Waiting on you: 1. Claude owes 7. 7 cards waiting for a check. Feed read today.')
    expect(deskSub(with_({ waiting: 0 }), NOW)).not.toContain('waiting for a check')
    expect(deskLead(dailyDesk)).toBe('new')
  })
  it('a picked card reads as a suggestion: what was found, then the next step, and nobody owes it', () => {
    const [test, todo] = dailyDesk.rows
    expect([chipText(test), chipText(todo)]).toEqual(['Worth testing', 'Worth doing'])
    expect(rowLine(test)).toBe('We sent 40 notes last week and 3 name the trigger.\nNext: Name the trigger in the next 20 notes')
    expect(rowLine({ ...todo, check: { ...todo.check!, finding: null } })).toBe(`${todo.check!.reason}\nNext: Make both jobs read the whole list`)
    const text = copyForPass([test], NOW)
    expect(text).toContain('   Worth testing, checked automatically today\n')
    expect(text).toContain('   Next step: Name the trigger in the next 20 notes\n   Found: We sent 40 notes last week')
    expect(text).not.toMatch(/Owed|Claude\)/)
    // The copy key takes the picks first.
    expect(passRows(dailyDesk.rows).slice(0, 2).map(r => r.id)).toEqual([test.id, todo.id])
  })
})

describe('deskSub and librarySub', () => {
  it('the Desk line holds only what needs someone, and counts the items over 14 days old too', () => {
    const sub = deskSub(dayOneDesk, NOW)
    expect(sub).toBe('Claude owes 8. Feed read today.')
    expect(sub).not.toContain('Waiting on you')
  })
  it('starts with Waiting on you only when a check names Ivan', () => {
    expect(deskSub(afterPassDesk, NOW)).toBe('Waiting on you: 1. Claude owes 7. Feed read today.')
  })
  it('never prints a zero: a part with nothing in it is left out', () => {
    expect(deskSub(emptyDesk, NOW)).toBe('')
    const old: DeskSnap = { ...dayOneDesk, feed_read_at: new Date(NOW - 3 * 86400000).toISOString() }
    expect(deskSub(old, NOW).endsWith('Feed read 3 days ago.')).toBe(true)
    // Every open item is over 14 days old: the header still names them.
    const allOld: DeskSnap = { ...dayOneDesk, counts: { ...dayOneDesk.counts, owed: 0, owed_stale: 11, yours: 0, yours_stale: 2 } }
    expect(deskSub(allOld, NOW)).toBe('Waiting on you: 2. Claude owes 11. Feed read today.')
    for (const s of [dayOneDesk, afterPassDesk, emptyDesk, allOld]) expect(deskSub(s, NOW)).not.toMatch(/(owes|you:) 0\b/)
  })
  it('the Library line says how many kept cards have a finding, in plain words', () => {
    expect(librarySub(dayOneDesk)).toBe('232 of 781 kept cards have a finding. 529 were only marked seen.')
    expect(librarySub(emptyDesk)).toBe('')
    expect(librarySub({ ...dayOneDesk, totals: { ...dayOneDesk.totals, keeps: 1, checked: 1, seen_only: 0 } })).toBe('1 of 1 kept card has a finding.')
  })
  it('counts read right in the singular and with thousands', () => {
    expect([cardCount(1), cardCount(8), cardCount(3469)]).toEqual(['1 card', '8 cards', '3,469 cards'])
    expect([copiedToast(1), copiedToast(8)]).toEqual(['Copied 1 card.', 'Copied 8 cards.'])
  })
})

describe('deskLead and viewOf', () => {
  it('new leads while any card is not checked, new or older', () => {
    expect(deskLead(dayOneDesk)).toBe('new')
    expect(deskLead({ ...dayOneDesk, counts: { ...dayOneDesk.counts, new: 0 } })).toBe('new')
    expect(deskLead(afterPassDesk)).toBe('last')
    expect(deskLead(emptyDesk)).toBe('last')
  })
  it('the route alone picks the view', () => {
    expect(viewOf(q(''))).toBe('desk')
    expect(viewOf(q('view=library'))).toBe('library')
    expect(viewOf(q('view=classic'))).toBe('classic')
    expect(viewOf(q('tab=sources'))).toBe('classic')
    expect(viewOf(q('view=library&tab=seen'))).toBe('classic')
    expect(viewOf(q('view=nonsense&card=x'))).toBe('desk')
  })
})

describe('isDeskSnap', () => {
  it('refuses null, an array and an old-shape object', () => {
    expect(isDeskSnap(null)).toBe(false)
    expect(isDeskSnap(undefined)).toBe(false)
    expect(isDeskSnap([])).toBe(false)
    expect(isDeskSnap('x')).toBe(false)
    expect(isDeskSnap({ items: [], sources: [] })).toBe(false)
    expect(isDeskSnap({ v: 2, counts: {}, totals: {}, rows: [] })).toBe(false)
    expect(isDeskSnap({ v: 1, counts: {}, totals: {}, rows: null })).toBe(false)
    expect(isDeskSnap({ v: 1, counts: [], totals: {}, rows: [] })).toBe(false)
    expect(isDeskSnap({ v: 1, counts: {}, totals: {}, rows: [null] })).toBe(false)
    expect(isDeskSnap({ v: 1, counts: {}, totals: {}, rows: [{ title: 'no id' }] })).toBe(false)
  })
  it('accepts the fixtures', () => {
    expect(isDeskSnap(dayOneDesk)).toBe(true)
    expect(isDeskSnap(emptyDesk)).toBe(true)
    expect(isDeskSnap(JSON.parse(JSON.stringify(afterPassDesk)))).toBe(true)
  })
})

describe('groupRows', () => {
  it('keeps the arrival order and splits fresh from stale', () => {
    const g = groupRows(afterPassDesk.rows)
    expect(g.yours.fresh).toHaveLength(1)
    expect(g.yours.fresh[0].check?.owed_by).toBe('ivan')
    expect(g.last.fresh.map(r => r.eff_status)).toEqual(['built', 'tested_no', 'test', 'test', 'parked', 'line'])
    expect(g.owed.fresh).toHaveLength(2)
    expect(g.owed.stale).toHaveLength(2)
    expect(g.lines.fresh).toHaveLength(1)
    expect(g.closed.fresh).toHaveLength(13)
  })
  it('leaves out rows with no group or a group it does not know', () => {
    const g = groupRows([...libraryKept.rows.filter(r => r.group === null), { ...dayOneDesk.rows[0], group: 'mystery' as never }])
    expect(Object.values(g).every(x => x.fresh.length === 0 && x.stale.length === 0)).toBe(true)
    expect(Object.keys(g)).toEqual(['yours', 'new', 'last', 'owed', 'lines', 'closed'])
  })
})

describe('status words', () => {
  it('has a label for every status', () => {
    for (const s of [...CHECK_STATUSES, 'unchecked', 'seen_only', 'dropped'] as const) expect(STATUS_LABEL[s].length).toBeGreaterThan(1)
    expect(STATUS_LABEL.proposed).toBe('Proposed, not adopted')
    expect(STATUS_LABEL.seen_only).toBe('Seen, finding not kept')
    expect(BUCKET_LABEL).toEqual({ sales: 'Sales process', content: 'Content', system: 'System' })
  })
  it('a built check recovered from notes says so', () => {
    expect(statusText(byStatus(dayOneDesk.rows, 'built'))).toBe('Built (from notes)')
    expect(statusText(byStatus(afterPassDesk.rows, 'built'))).toBe('Built')
    expect(statusText(byStatus(dayOneDesk.rows, 'unchecked'))).toBe('Not checked')
    expect(statusText(byStatus(libraryKept.rows, 'proposed'))).toBe('Proposed, not adopted')
  })
  it('a check a client owes says so on the chip', () => {
    const client = afterPassDesk.rows.find(r => r.check?.owed_by === 'client') as IntelRow
    expect(chipText(client)).toBe('Parked (client)')
    expect(chipText(byStatus(afterPassDesk.rows, 'test'))).toBe('Test owed')
  })
  it('tones: lime only on act and good', () => {
    expect(statusTone('do')).toBe('act')
    expect(statusTone('test')).toBe('wait')
    expect(statusTone('parked')).toBe('wait')
    expect(statusTone('built')).toBe('good')
    expect(statusTone('line')).toBe('line')
    for (const s of ['tested_no', 'covered', 'clean', 'repeat', 'ruled', 'off', 'moot', 'noted', 'proposed'] as const) expect(statusTone(s)).toBe('quiet')
    for (const s of ['unchecked', 'seen_only', 'dropped'] as const) expect(statusTone(s)).toBe('none')
  })
  it('confidence notes', () => {
    expect(confidenceNote('exact')).toBe('From an old pass note.')
    expect(confidenceNote('high')).toBe('From an old pass note.')
    expect(confidenceNote('rule')).toBe('Set by a rule. Not checked.')
    expect(confidenceNote('live')).toBeNull()
  })
})

describe('rowLine', () => {
  it('an open check shows what is owed, or the reason', () => {
    const test = dayOneDesk.rows.find(r => r.group === 'last' && r.eff_status === 'test') as IntelRow
    expect(rowLine(test)).toBe('Owed: Run 20 notes with the new opener')
    const noOwed: IntelRow = { ...test, check: { ...test.check!, owed: null } }
    expect(rowLine(noOwed)).toBe(test.check!.reason)
  })
  it('a line is quoted', () => {
    expect(rowLine(byStatus(afterPassDesk.rows, 'line'))).toBe('"Most replies come from the second message, not the first."')
  })
  it('built shows the finding, then the proof', () => {
    expect(rowLine(byStatus(afterPassDesk.rows, 'built'))).toBe('Shipped in the reply router. PR 12 in inbox')
    expect(rowLine(byStatus(dayOneDesk.rows, 'built'))).toBe('Shipped in the reply router.')
  })
  it('other checks show the reason', () => {
    const r = byStatus(dayOneDesk.rows, 'tested_no')
    expect(rowLine(r)).toBe(r.check!.reason)
    const p = byStatus(libraryKept.rows, 'proposed')
    expect(rowLine(p)).toBe(p.check!.reason)
  })
  it('a card with no check shows what is new, a drop shows why', () => {
    const u = byStatus(dayOneDesk.rows, 'unchecked')
    expect(rowLine(u)).toBe(u.what_new)
    expect(rowLine(libraryDropped.rows[0])).toBe('Off topic: advice on hiring, not on our three areas.')
  })
  it('a seen card with no check says when it was gone through and that the finding was not written down', () => {
    const s = byStatus(libraryKept.rows, 'seen_only')
    expect(rowLine(s)).toBe(`Gone through in the pass of ${dayLabel(s.seen_at)}. The finding was not written down then.`)
    expect(rowLine(s)).toMatch(/^Gone through in the pass of \d{1,2} [A-Z][a-z]{2}\. /)
    expect(rowLine(s)).not.toMatch(/no finding|nothing/i)
    expect(seenLine({ ...s, n_notes: 1 })).toBe(`Gone through in the pass of ${dayLabel(s.seen_at)}. A note exists.`)
    expect(seenLine({ ...s, n_notes: 3 }).endsWith('3 notes exist.')).toBe(true)
    expect(seenLine({ ...s, seen_at: null })).toBe('Gone through in a pass. The finding was not written down then.')
  })
  it('is never empty', () => {
    expect(rowLine({ ...dayOneDesk.rows[0], what_new: null })).toBe('Not checked')
    expect(rowLine({ ...libraryDropped.rows[0], drop_reason: '  ' })).toBe('Dropped')
  })
})

describe('metaLine and rowThumb', () => {
  it('area only when a judge or a pass set it', () => {
    expect(metaLine(dayOneDesk.rows[0])).toBe('Sales process · Channel Two · YouTube')
    expect(metaLine(dayOneDesk.rows[3])).toBe('Blog Two · Blog')
    expect(metaLine({ ...dayOneDesk.rows[0], label_src: null })).toBe('Channel Two · YouTube')
    expect(metaLine({ ...dayOneDesk.rows[3], kind: 'newsletter', source_name: '' })).toBe('newsletter')
  })
  it('a video row draws its thumbnail from the external id', () => {
    expect(rowThumb(dayOneDesk.rows[0])).toBe('https://i.ytimg.com/vi/fxvideo0001/mqdefault.jpg')
    expect(rowThumb(dayOneDesk.rows.find(r => r.kind === 'kyle') as IntelRow)).toBeNull()
    expect(rowThumb({ ...dayOneDesk.rows[0], external_id: 'x:4' })).toBeNull()
    expect(rowThumb({ ...dayOneDesk.rows[0], external_id: 'yt:a/b?c' })).toBeNull()
    expect(rowThumb({ ...dayOneDesk.rows[0], kind: 'podcast' })).toBeNull()
  })
})

describe('ageLabel and dayLabel', () => {
  const ago = (days: number) => new Date(NOW - days * 86400000).toISOString()
  it('edges', () => {
    expect(ageLabel(null, NOW)).toBe('')
    expect(ageLabel('not a date', NOW)).toBe('')
    expect(ageLabel(ago(0), NOW)).toBe('today')
    expect(ageLabel(new Date(NOW + 3600000).toISOString(), NOW)).toBe('today')
    expect(ageLabel(ago(1), NOW)).toBe('yesterday')
    expect(ageLabel(ago(2), NOW)).toBe('2 days ago')
    expect(ageLabel(ago(13), NOW)).toBe('13 days ago')
    expect(ageLabel(ago(14), NOW)).toBe('2 weeks ago')
    expect(ageLabel(ago(20), NOW)).toBe('2 weeks ago')
    expect(ageLabel(ago(21), NOW)).toBe('3 weeks ago')
  })
  it('dayLabel', () => {
    expect(dayLabel('2026-12-03T12:00:00Z')).toBe('3 Dec')
    expect(dayLabel('2026-01-31T12:00:00Z')).toBe('31 Jan')
    expect(dayLabel(null)).toBe('')
    expect(dayLabel('nope')).toBe('')
  })
})

describe('proofLine', () => {
  it('reads the known keys', () => {
    expect(proofLine({ pr: 12, repo: 'x' })).toBe('PR 12 in x')
    expect(proofLine({ pr: '7' })).toBe('PR 7')
    expect(proofLine({ repo: 'x' })).toBe('x')
    expect(proofLine({ commit: 'abcdef0123456789', job: 'nightly', file: 'tools/a.py' })).toBe('commit abcdef0123, job nightly, tools/a.py')
    expect(proofLine({ url: 'https://example.com/proof' })).toBe('https://example.com/proof')
  })
  it('skips a dashboard-v2 url and anything it does not know', () => {
    expect(proofLine({ url: 'https://example.com/dashboard-v2/x' })).toBeNull()
    expect(proofLine({ pr: 3, url: 'https://example.com/dashboard-v2/x' })).toBe('PR 3')
    expect(proofLine({ other: 'x', pr: { n: 1 } })).toBeNull()
    expect(proofLine({})).toBeNull()
    expect(proofLine(null)).toBeNull()
  })
})

describe('rowLink', () => {
  const base = dayOneDesk.rows[0]
  it('works the link out from the feed id, and a call card has none', () => {
    expect(rowLink(base)).toBe('https://www.youtube.com/watch?v=fxvideo0001')
    expect(rowLink({ ...base, kind: 'reddit', external_id: 'rd:fx0010' })).toBe('https://www.reddit.com/comments/fx0010')
    expect(rowLink({ ...base, kind: 'github', external_id: 'gh:fixture-org/repo-0002' })).toBe('https://github.com/fixture-org/repo-0002')
    expect(rowLink({ ...base, kind: 'github', external_id: 'gh:issue:fixture-org/repo-0002#41' })).toBe('https://github.com/fixture-org/repo-0002/issues/41')
    expect(rowLink({ ...base, kind: 'blog', external_id: 'rss:https://example.com/fixture/post-0004' })).toBe('https://example.com/fixture/post-0004')
    expect(rowLink({ ...base, kind: 'kyle', external_id: 'kyle:fixture-0006' })).toBeNull()
    expect(rowLink({ ...base, kind: 'kyle', external_id: 'yt:fxvideo0001' })).toBeNull()
  })
  it('gives no link for an id it does not know, script text or the old dashboard', () => {
    for (const external_id of ['podcast:fixture-0012', 'x:4', 'yt:a/b?c', 'rss:javascript:alert(1)', 'rss:https://example.com/dashboard-v2/x', 'gh:not a repo', ''])
      expect(rowLink({ ...base, kind: 'blog', external_id })).toBeNull()
  })
  it('a card detail carries its own url, and that one wins', () => {
    const withUrl = { ...base, url: 'https://example.com/fixture/the-real-address' } as IntelRow
    expect(rowLink(withUrl)).toBe('https://example.com/fixture/the-real-address')
  })
})

describe('copyForPass', () => {
  const two = [dayOneDesk.rows[0], dayOneDesk.rows.find(r => r.group === 'last' && r.eff_status === 'test') as IntelRow]
  const FIXED = [
    COPY_HEAD,
    '',
    '1. [aaaa0001] Card about cold notes',
    '   Channel Two \u00b7 YouTube \u00b7 https://www.youtube.com/watch?v=fxvideo0001',
    '   Not checked',
    '   New: A walk through cold notes with the numbers shown on screen.',
    '   Try: Replay last week through cold notes and read ten results by hand.',
    '   Applies to: Content',
    '2. [aaaa0024] Card about booking page copy',
    '   Channel One \u00b7 YouTube \u00b7 https://www.youtube.com/watch?v=fxvideo0024',
    '   Test owed (Claude), checked yesterday',
    '   New: One team cut booking page copy down to a single idea and counted replies for two weeks.',
    '   Try: Run 20 sends with the new take on booking page copy and compare replies.',
    '   Applies to: Inbound',
    '   Owed: Run 20 notes with the new opener',
    '   Found: Checked booking page copy against what we run. We do not test this yet.',
    '',
    COPY_TAIL,
  ].join('\n')
  const cards = (text: string): string[] => text.slice(COPY_HEAD.length + 2, text.length - COPY_TAIL.length - 2).split('\n')
  it('equals a fixed string for two fixture rows', () => {
    expect(copyForPass(two, NOW)).toBe(FIXED)
  })
  it('starts with the one head line and ends with the instruction', () => {
    const text = copyForPass(two, NOW)
    expect(text.startsWith(`${COPY_HEAD}\n\n1. `)).toBe(true)
    expect(text.endsWith(`\n\n${COPY_TAIL}`)).toBe(true)
    expect(COPY_HEAD.split('\n')).toHaveLength(1)
  })
  it('the instruction is true: check against the live system, end with intel-pass record, the row shape, where the status words are', () => {
    expect(COPY_TAIL).toContain('Check each card against the live system')
    expect(COPY_TAIL).toContain('If asked to record')
    expect(COPY_TAIL).toContain('--dry-run')
    expect(COPY_TAIL).toContain('~/.claude/intel-feed/bin/intel-pass record <verdicts.json> --asked "<the words Ivan used>"')
    expect(COPY_TAIL).toContain('[{"id": "<8-character id>", "status": "<status word>", "reason": "')
    expect(COPY_TAIL).toContain('~/.claude/intel-feed/focus.md under "Card passes"')
    expect(COPY_TAIL).toContain('one numbered list with these numbers')
    // It claims nothing about what `intel-pass open` lists (that line was false: open skips the older cards without --all).
    expect(`${COPY_HEAD}\n${COPY_TAIL}`).not.toMatch(/intel-pass open/)
    expect(`${COPY_HEAD}\n${COPY_TAIL}`).not.toContain('\u2014')
    expect(COPY_TAIL.split('\n').length).toBeLessThanOrEqual(7)
  })
  it('the Desk list holds EVERY not-checked card, new then older, numbered from 1 with no gap', () => {
    const rows = passRows(dayOneDesk.rows)
    const unchecked = dayOneDesk.rows.filter(r => r.eff_status === 'unchecked')
    expect(unchecked).toHaveLength(20)
    expect(rows.slice(0, 20).map(r => r.id)).toEqual(unchecked.map(r => r.id))
    expect(rows.slice(0, 8).every(r => !r.stale) && rows.slice(8, 20).every(r => r.stale)).toBe(true)
    expect(rows.slice(20).map(r => r.id8)).toEqual(['aaaa0024', ...dayOneDesk.rows.filter(r => r.group === 'owed').map(r => r.id8)])
    expect(new Set(rows.map(r => r.id)).size).toBe(rows.length)
    const text = copyForPass(rows, NOW)
    const heads = [...text.matchAll(/^(\d+)\. \[([0-9a-f]{8})\] (.+)$/gm)]
    expect(heads.map(m => Number(m[1]))).toEqual(rows.map((_r, i) => i + 1))
    expect(heads.map(m => m[2])).toEqual(rows.map(r => r.id8))
    expect(heads.map(m => m[3])).toEqual(rows.map(r => r.title))
  })
  it('each card names its source and gives the link when it has one; a call card has none; an older card shows its date', () => {
    const rows = passRows(dayOneDesk.rows)
    const lines = cards(copyForPass(rows, NOW))
    const block = (id8: string): string[] => {
      const from = lines.findIndex(l => l.includes(`[${id8}]`))
      const to = lines.findIndex((l, i) => i > from && /^\d+\. \[/.test(l))
      return lines.slice(from, to < 0 ? undefined : to)
    }
    for (const r of rows) expect(block(r.id8)[1]).toContain(r.source_name)
    expect(block('aaaa0002')[1]).toBe('   Repo Three \u00b7 GitHub \u00b7 https://github.com/fixture-org/repo-0002')
    expect(block('aaaa0004')[1]).toBe('   Blog Two \u00b7 Blog \u00b7 https://example.com/fixture/post-0004')
    const call = rows.find(r => r.kind === 'kyle') as IntelRow
    expect(block(call.id8)[1]).not.toContain('http')
    expect(block(call.id8).join('\n')).not.toMatch(/https?:/)
    for (const r of rows.slice(0, 8)) expect(block(r.id8)[2]).toBe('   Not checked')
    for (const r of rows.slice(8, 20)) expect(block(r.id8)[2]).toBe(`   Not checked, older: in the feed since ${dayLabel(r.created_at)}`)
    expect(block('aaaa0009')[2]).toBe('   Not checked, older: in the feed since 10 Dec')
  })
  it('carries each 8-character id and no button label', () => {
    const rows = [...dayOneDesk.rows, ...afterPassDesk.rows]
    const text = copyForPass(rows, NOW)
    for (const r of rows) expect(text).toContain(`[${r.id8}]`)
    for (const label of ['Copy for T3', 'Try again', 'Close', 'Old lists', 'Read the full write-up', 'Useful', 'Noise', 'Mute']) expect(text).not.toContain(label)
  })
  it('a closed check shows what was found, with its age', () => {
    const built = byStatus(afterPassDesk.rows, 'built')
    expect(cards(copyForPass([built], NOW))).toEqual([
      `1. [bbbb0002] ${built.title}`,
      '   Repo Three \u00b7 GitHub \u00b7 https://github.com/fixture-org/repo-0042',
      '   Built, checked today',
      '   Found: Shipped in the reply router.',
    ])
    const yours = afterPassDesk.rows[0]
    expect(cards(copyForPass([yours], NOW))[2]).toBe('   Do (Ivan), checked today')
  })
  it('skips empty parts', () => {
    const bare: IntelRow = { ...dayOneDesk.rows[0], what_new: null, try_this: '', applies_to: null, source_name: '', kind: '', external_id: '' }
    expect(cards(copyForPass([bare], NOW))).toEqual(['1. [aaaa0001] Card about cold notes', '   Not checked'])
    expect(copyForPass([], NOW)).toBe(`${COPY_HEAD}\n\n${COPY_TAIL}`)
  })
})

describe('searchRows', () => {
  const rows = [...dayOneDesk.rows, ...libraryDropped.rows]
  it('an empty query returns the rows as they are', () => {
    expect(searchRows(rows, '')).toBe(rows)
    expect(searchRows(rows, '   ')).toBe(rows)
  })
  it('every word must be found, case ignored', () => {
    expect(searchRows(rows, 'COLD notes').map(r => r.id8)).toEqual(['aaaa0001'])
    expect(searchRows(rows, 'cold zebra')).toEqual([])
    expect(searchRows(rows, 'channel two cold').map(r => r.id8)).toEqual(['aaaa0001'])
  })
  it('finds a card by the 8-character id a pass reports, and folds accents and curly quotes', () => {
    const row = libraryKept.rows[4]
    expect(searchRows(libraryKept.rows, row.id8).map(r => r.id)).toEqual([row.id])
    const accented: IntelRow = { ...row, id: 'x', id8: 'xxxxxxxx', title: 'Caf\u00e9 notes that don\u2019t pitch' }
    expect(searchRows([accented], 'cafe')).toHaveLength(1)
    expect(searchRows([accented], "don't PITCH")).toHaveLength(1)
    expect(searchRows([accented], 'CAF\u00c9')).toHaveLength(1)
  })
  it('searches the check text and the drop reason', () => {
    expect(searchRows(rows, 'new opener 20').map(r => r.id8)).toContain('aaaa0024')
    expect(searchRows(rows, 'shipped router').map(r => r.id8)).toEqual(['aaaa0021'])
    expect(searchRows(rows, 'hiring').map(r => r.id8)).toEqual(['dddd0001'])
    expect(searchRows(afterPassDesk.rows, 'second message').map(r => r.eff_status)).toContain('line')
  })
})

describe('parseLibQuery and libQueryPatch', () => {
  it('reads the known keys and drops unknown values', () => {
    expect(parseLibQuery(q('view=library&scope=drops&status=open&bucket=none&kind=github&notes=1&q=cold%20notes')))
      .toEqual({ scope: 'drops', status: 'open', bucket: 'none', kind: 'github', notes: true, q: 'cold notes' })
    expect(parseLibQuery(q('scope=everything&status=best&bucket=lane&kind=A%20B&notes=yes&q=%20'))).toEqual({})
    expect(parseLibQuery(q(''))).toEqual({})
    expect(parseLibQuery(q('status=proposed&bucket=sales'))).toEqual({ status: 'proposed', bucket: 'sales' })
  })
  it('defaults map to null', () => {
    expect(libQueryPatch({})).toEqual({ scope: null, status: null, bucket: null, kind: null, notes: null, q: null })
    expect(libQueryPatch({ scope: 'keeps', status: null, bucket: null, notes: false, q: ' ' }))
      .toEqual({ scope: null, status: null, bucket: null, kind: null, notes: null, q: null })
  })
  it('round trip', () => {
    const args = { scope: 'all' as const, status: 'seen_only' as const, bucket: 'content' as const, kind: 'kyle', notes: true, q: 'reply router' }
    const patch = libQueryPatch(args)
    const back = new URLSearchParams()
    for (const [k, v] of Object.entries(patch)) if (v !== null) back.set(k, v)
    expect(parseLibQuery(back)).toEqual(args)
  })
})
