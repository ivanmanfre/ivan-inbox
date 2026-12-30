import { describe, expect, it } from 'vitest'
import type { User, Session } from '@supabase/supabase-js'
import { ownerClaims, ownerStatus, verificationCode } from './ownerAssurance'

const user = (status?: string, type = 'totp', id = 'owner') => ({
  id, factors: status ? [{ id: 'factor-1', factor_type: type, status }] : undefined,
} as User)
const session = (aal: string, account = user(), sid = 'login-1') => ({
  user: account,
  access_token: 'header.' + btoa(JSON.stringify({ aal, sub: 'owner', session_id: sid })).replace(/=+$/, '') + '.signature',
} as Session)

describe('Inbox owner verification', () => {
  it('holds email and magic-link sessions until the owner is checked', () => {
    expect(ownerStatus(session('aal1')).kind).toBe('check')
    expect(ownerStatus(session('aal1'), user()).kind).toBe('allow')
    expect(ownerStatus(session('aal1'), user('unverified')).kind).toBe('allow')
    expect(ownerStatus(session('aal1'), user('verified')).kind).toBe('challenge')
  })
  it('requires a code on restore or refresh and preserves a verified session', () => {
    const verified = user('verified')
    expect(ownerStatus(session('aal1', verified))).toEqual({
      kind: 'challenge', choices: [{ id: 'factor-1', name: 'Authenticator' }],
    })
    expect(ownerStatus(session('aal2', verified)).kind).toBe('allow')
  })
  it('blocks other verified methods, bad levels, session changes and malformed claims', () => {
    expect(ownerStatus(session('aal1', user('verified', 'phone'))).kind).toBe('unsupported')
    expect(ownerStatus(session('aal0')).kind).toBe('unavailable')
    expect(ownerStatus(session('aal2', user(undefined, 'totp', 'someone-else'))).kind).toBe('unavailable')
    expect(ownerStatus(session('aal1'), user(undefined, 'totp', 'someone-else')).kind).toBe('unavailable')
    expect(ownerClaims(session('aal1', user(), ''))).toBeNull()
    expect(ownerClaims({ access_token: 'not-a-session', user: user() })).toBeNull()
    expect(ownerClaims(session('aal1'))?.login).not.toEqual(ownerClaims(session('aal1', user(), 'new'))?.login)
  })
  it('accepts a six-digit code from Passwords, including leading zeroes', () => {
    expect(verificationCode('00 1234')).toBe('001234')
    for (const value of ['12345678', '1234', 'code123456', '１２３４５６']) expect(verificationCode(value)).toBeNull()
  })
})
