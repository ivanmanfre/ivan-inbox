import { describe, it, expect } from 'vitest'
import { describeWhen, isRealBooking, isStartingSoon, reconcileCalendarEvents, resolveMeetingType, type CalendarEvent, isCancelled, isLiveBooking } from './nextCall'

const NOW = new Date('2026-08-22T12:00:00Z')

const ev = (over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: 'e1', title: 'Call with a prospect', start_time: '2026-08-22T13:00:00Z',
  end_time: '2026-08-22T13:30:00Z', attendees: [], meeting_url: null,
  is_all_day: false, is_test: null, meeting_type: null, source: null,
  referral_token: null, booking_source_path: null, ...over,
})

describe('resolveMeetingType', () => {
  it('trusts a stored value that IS one of the five real keys', () => {
    expect(resolveMeetingType(ev({ meeting_type: 'technical_audit' }))).toBe('technical_audit')
  })
  it('does not trust Calendly free text as a key (bug 1), falls back to the title', () => {
    expect(resolveMeetingType(ev({ meeting_type: '30 Minute Meeting', title: 'Discovery call with Acme' })))
      .toBe('discovery_sales')
  })
  it('returns null, not "unknown", when nothing resolves: no chip to render', () => {
    expect(resolveMeetingType(ev({ meeting_type: '30 Minute Meeting', title: 'Untitled event' }))).toBeNull()
  })
  it('classifies straight from the title when meeting_type is absent', () => {
    expect(resolveMeetingType(ev({ meeting_type: null, title: 'Client kickoff, Acme' }))).toBe('client_kickoff')
  })
})

describe('describeWhen', () => {
  it('labels a same-day event Today', () => {
    const w = describeWhen(ev({ start_time: '2026-08-22T18:00:00Z' }), NOW)
    expect(w.day).toBe('Today')
    expect(w.today).toBe(true)
  })
  it('labels the next calendar day Tomorrow', () => {
    const w = describeWhen(ev({ start_time: '2026-08-23T13:00:00Z' }), NOW)
    expect(w.day).toBe('Tomorrow')
  })
  it('falls back to a weekday/month/day label further out', () => {
    const w = describeWhen(ev({ start_time: '2026-08-27T13:00:00Z' }), NOW)
    expect(w.day).not.toBe('Today')
    expect(w.day).not.toBe('Tomorrow')
  })
})

describe('isRealBooking', () => {
  // Bug 2 in the source: `is_test` is flagged by the webhook but never
  // filtered on read. The fix must not introduce the sibling NULL-drop trap:
  // `.eq('is_test', false)` server-side would exclude every row where the
  // column is NULL (any non-Calendly, e.g. Google-Calendar-sourced row never
  // writes it at all), which is why the filter runs client-side against
  // `=== true` specifically.
  it('excludes a row explicitly flagged is_test', () => {
    expect(isRealBooking({ is_test: true })).toBe(false)
  })
  it('keeps a row where is_test is NULL, most rows never write the column', () => {
    expect(isRealBooking({ is_test: null })).toBe(true)
  })
  it('keeps a row explicitly flagged false', () => {
    expect(isRealBooking({ is_test: false })).toBe(true)
  })
})

describe('isStartingSoon', () => {
  it('true inside the 60-minute window', () => {
    const w = describeWhen(ev({ start_time: '2026-08-22T12:30:00Z' }), NOW)
    expect(isStartingSoon(w)).toBe(true)
  })
  it('false once the event has already started', () => {
    const w = describeWhen(ev({ start_time: '2026-08-22T11:30:00Z' }), NOW)
    expect(isStartingSoon(w)).toBe(false)
  })
  it('false more than 60 minutes out', () => {
    const w = describeWhen(ev({ start_time: '2026-08-22T15:00:00Z' }), NOW)
    expect(isStartingSoon(w)).toBe(false)
  })
})

describe('isCancelled / isLiveBooking', () => {
  it('reads the "Canceled:" prefix Calendly writes when a slot is cancelled', () => {
    expect(isCancelled({ title: 'Canceled: Someone and Ivan Manfredi' })).toBe(true)
    expect(isCancelled({ title: 'CANCELLED: Someone and Ivan Manfredi' })).toBe(true)
    expect(isCancelled({ title: 'Someone and Ivan Manfredi' })).toBe(false)
    // Only the prefix: a call ABOUT cancellations is still a call.
    expect(isCancelled({ title: 'Cancelled orders review' })).toBe(false)
    expect(isCancelled({ title: null })).toBe(false)
  })

  it('a live booking is neither a test nor a cancelled slot', () => {
    expect(isLiveBooking({ is_test: null, title: 'Paolo and Ivan Manfredi' })).toBe(true)
    expect(isLiveBooking({ is_test: true, title: 'Paolo and Ivan Manfredi' })).toBe(false)
    expect(isLiveBooking({ is_test: null, title: 'Canceled: Paolo and Ivan Manfredi' })).toBe(false)
  })
})

describe('reconcileCalendarEvents', () => {
  const demo = ev({ id: 'demo', title: 'Inbound On Steroids - Demo Call', attendees: ['person@example.com', 'im@ivanmanfredi.com'], referral_token: 'ref' })
  const named = ev({ id: 'named', title: 'Jamie Guest and Ivan Manfredi', attendees: ['PERSON@example.com'], meeting_url: 'https://meet.google.com/example' })

  it('leaves availability blocks, test events and unattended webinars out of the call list', () => {
    const rows = reconcileCalendarEvents([
      ev({ title: 'Out of office', attendees: ['ivan@ivanmanfredi.com'] }),
      ev({ title: 'OOO — travel' }),
      ev({ title: '[Revenue Camp] Workshop', attendees: [] }),
      ev({ title: 'Birthday', is_all_day: true }),
      ev({ title: 'Test booking', is_test: true }),
      named,
    ])
    expect(rows).toEqual([named])
    const guest = ev({ title: 'Out of office', attendees: ['guest@example.com'] })
    expect(reconcileCalendarEvents([guest])).toEqual([guest])
  })

  it('keeps the named invite, call link and booking metadata', () => {
    const reconciled = reconcileCalendarEvents([demo, named])
    expect(reconciled).toEqual([expect.objectContaining({ id: 'named', referral_token: 'ref', meeting_url: named.meeting_url })])
    expect(resolveMeetingType(reconciled[0])).toBe('discovery_sales')
  })

  it('removes the same booking when its named invite was canceled', () => {
    expect(reconcileCalendarEvents([{ ...named, title: 'Canceled: ' + named.title }, demo])).toEqual([])
  })

  it('retains separate bookings, including when only the owner email matches', () => {
    const unrelated = { ...named, attendees: ['other@example.com', 'im@ivanmanfredi.com'] }
    const nextDay = { ...named, id: 'later', start_time: '2026-08-23T13:00:00Z', end_time: '2026-08-23T13:30:00Z' }
    expect(reconcileCalendarEvents([demo, unrelated, nextDay]).map(e => e.id)).toEqual(['demo', 'named', 'later'])
  })
})
