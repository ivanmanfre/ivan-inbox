import { describe, expect, it } from 'vitest'
import { readScanHold } from './scanHold'

describe('readScanHold', () => {
  it('an owed scan wins over a legacy hold and is never a manual task', () => {
    expect(readScanHold({ status: 'needs_review', reason: 'Held: x' }, { status: 'building', reason: 'Automatic repair round 2 started | y' }))
      .toEqual({ reason: 'Automatic repair round 2 started', url: null, owed: true })
  })
  it('keeps the legacy held banner', () => {
    expect(readScanHold({ status: 'needs_review', reason: 'Held: thin | z', report_url: 'u' }, null)).toEqual({ reason: 'thin', url: 'u' })
    expect(readScanHold(null, null)).toBeNull()
  })
  it('a company correction review wins over an owed scan while its note is still up', () => {
    const review = { v: 1, notice: 'COMPANY CORRECTION REVIEW: Company correction needs a verified current company.' }
    expect(readScanHold(null, { status: 'building', reason: 'Building' }, review, review.notice + '\n\nolder note'))
      .toEqual({ reason: 'Company correction needs a verified current company.', url: null, correction: true })
  })
  it('ignores a company correction review once its note line is gone', () => {
    const review = { v: 1, notice: 'COMPANY CORRECTION REVIEW: x' }
    expect(readScanHold(null, { status: 'building', reason: 'Building' }, review, 'Ivan edited this'))
      .toEqual({ reason: 'Building', url: null, owed: true })
  })
})
