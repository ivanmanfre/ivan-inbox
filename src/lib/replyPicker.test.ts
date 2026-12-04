import { describe, expect, it, vi } from 'vitest'
vi.mock('./supabase', () => ({ supabase: {} }))
import { chanceLine, leaveItLine, toAlternate } from './replyPicker'

const row = { message_id: 'm1', b_text: 'Other reply text', probs: { A: 55.4, B: 30, none: 14.6 }, pick: 'A', status: 'ready', chosen: null }

describe('reply picker', () => {
  it('reads a ready row and rounds the chances', () => {
    expect(toAlternate(row)).toEqual({ messageId: 'm1', bText: 'Other reply text', probs: { A: 55, B: 30, none: 15 }, pick: 'A', chosen: null })
  })
  it('shows nothing for a failed, empty or malformed row', () => {
    expect(toAlternate({ ...row, status: 'picker_failed' })).toBeNull()
    expect(toAlternate({ ...row, status: 'working' })).toBeNull()
    expect(toAlternate({ ...row, b_text: '  ' })).toBeNull()
    expect(toAlternate({ ...row, probs: null })).toBeNull()
    expect(toAlternate({ ...row, probs: { A: 50, B: 'x', none: 50 } })).toBeNull()
    expect(toAlternate({ ...row, pick: null })).toBeNull()
    expect(toAlternate(null)).toBeNull()
  })
  it('says the chances in plain words', () => {
    expect(chanceLine({ A: 60, B: 30, none: 10 })).toBe('Chance you send it as written: this reply 60% · other reply 30% · no reply 10%')
  })
  it('suggests leaving it only at 70% and up', () => {
    expect(leaveItLine({ A: 20, B: 11, none: 69 })).toBeNull()
    expect(leaveItLine({ A: 20, B: 10, none: 70 })).toBe('Probably no reply needed (70%). Discard if you agree.')
  })
})
