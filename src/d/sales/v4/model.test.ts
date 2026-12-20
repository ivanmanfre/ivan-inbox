import { describe, expect, it } from 'vitest'
import { callsByWeek, inCallWeek, fortnightDays, nameFromTitle, otherPerson } from './model'
import { packIndex, readFortnight } from '../model'
import type { CallRow } from '../../../lib/transcripts'
const row: CallRow = { id:'a', title:'Meeting title', date:'2026-10-25T23:30:00Z', duration_minutes:31, participants:['Ivan Manfredi','Ada'], talk_stats:null, summary:null,action_items:null,topics:null,follow_up_draft:null,follow_up_sent:false,source:null,meeting_type:null,brief:null }
it('uses fourteen Warsaw civil days across DST and UTC midnight', () => {
  const now = new Date('2026-10-25T23:30:00Z')
  const days = fortnightDays(readFortnight([], packIndex([]), [], now), now)
  expect(days).toHaveLength(14)
  expect(days[0].day).toBe('2026-10-26')
  expect(days[13].day).toBe('2026-11-08')
  expect(days.filter(d=>d.today)).toHaveLength(1)
})
it.each([
  ['2026-10-19', '2026-10-26', '2026-10-25T22:59:59Z', '2026-10-25T23:00:00Z'],
  ['2026-03-23', '2026-03-30', '2026-03-29T21:59:59Z', '2026-03-29T22:00:00Z'],
])('splits the week of %s at Monday midnight in Warsaw', (before, after, sunday, monday) => {
  expect(inCallWeek(sunday, before)).toBe(true)
  expect(inCallWeek(sunday, after)).toBe(false)
  expect(inCallWeek(monday, before)).toBe(false)
  expect(inCallWeek(monday, after)).toBe(true)
  expect(inCallWeek(null, before)).toBe(false)
})

it('eight weekly buckets distinguish no duration from a failed archive', () => {
  const now = new Date('2026-10-26T10:00:00Z')
  expect(callsByWeek([],now,'failed')).toBeNull()
  const weeks = callsByWeek([row],now)!
  expect(weeks).toHaveLength(8)
  expect(weeks[7]).toMatchObject({n:1,avg:31,current:true})
  expect(weeks[0].avg).toBeNull()
})
it('names the other participant with a title fallback', () => {
  expect(otherPerson(row)).toBe('Ada')
  expect(otherPerson({...row,participants:['Ivan Manfredi']})).toBe('Meeting title')
})

describe('nameFromTitle', () => {
  it('reads the other person off Ivan calendar titles', () => {
    expect(nameFromTitle('Meet - 30 min with Ivan (Derek Chinners)')).toBe('Derek Chinners')
    expect(nameFromTitle('Meet - Paolo and Ivan Manfredi')).toBe('Paolo')
    expect(nameFromTitle('Meet - Mattan x Ivan - IOS Biweekly')).toBe('Mattan')
    expect(nameFromTitle('Meet - Ivan x Jonathan - Discovery InboundOnSteroids')).toBe('Jonathan')
    expect(nameFromTitle('Meet - Onboarding - Davorin x Ivan')).toBe('Davorin')
  })
  it('keeps titles that name no pair', () => {
    expect(nameFromTitle('Manual recording')).toBe('Manual recording')
    expect(nameFromTitle('Participants')).toBe('Participants')
    expect(nameFromTitle(null)).toBe('Untitled call')
  })
})

describe('otherPerson never shows an email', () => {
  it('skips an email address and uses the title', () => {
    expect(otherPerson({ ...row, participants: ['davorinsmit@arch.agency', 'Ivan Manfredi'], title: 'Davorin / Marianna' })).toBe('Davorin / Marianna')
  })
  it('falls back to the local part when the title is empty', () => {
    expect(otherPerson({ ...row, participants: ['davorinsmit@arch.agency'], title: '' })).toBe('davorinsmit')
  })
})
it('never shows Ivan own email as the other person', () => {
  const r = { ...row, title: '', participants: ['ivan@example.com', 'client@example.com'] }
  expect(otherPerson(r)).toBe('client')
  expect(otherPerson({ ...r, participants: ['ivan@example.com'] })).toBe('ivan')
})
