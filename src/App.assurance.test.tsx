// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import App from './App'

const fake = vi.hoisted(() => ({
  auth: {
    getSession: vi.fn(), getUser: vi.fn(), onAuthStateChange: vi.fn(), signOut: vi.fn(),
    mfa: { challengeAndVerify: vi.fn() },
  },
  push: vi.fn(),
}))
vi.mock('./lib/supabase', () => ({ supabase: { auth: fake.auth } }))
vi.mock('./lib/push', () => ({ reconcilePush: fake.push }))
vi.mock('./lib/swr', () => ({ currentUserId: () => 'owner' }))
vi.mock('./providers', () => ({ default: ({ children }: { children: ReactNode }) => children }))
vi.mock('./d/Shell', () => ({ default: () => <div>Private inbox</div> }))
vi.mock('./wb/login', () => ({ default: () => <div>Email login</div> }))

const user = { id: 'owner', factors: [{ id: 'id', factor_type: 'totp', status: 'verified' }] }
const make = (level: string, sid = 'login') => ({
  user, access_token: 'header.' + btoa(JSON.stringify({ sub: 'owner', session_id: sid, aal: level })) + '.signature',
})
let change: (event: string, session: ReturnType<typeof make> | null) => void

beforeEach(() => {
  vi.resetAllMocks()
  fake.auth.getSession.mockResolvedValue({ data: { session: make('aal1') } })
  fake.auth.onAuthStateChange.mockImplementation(cb => {
    change = cb
    return { data: { subscription: { unsubscribe: () => {} } } }
  })
  fake.auth.signOut.mockResolvedValue({ error: null })
  history.replaceState(null, '', '/')
})
afterEach(() => cleanup())

describe('Inbox owner app boundary', () => {
  it('holds a magic-link session and cached data through a wrong code until the MFA event', async () => {
    history.replaceState(null, '', '/#access_token=fixture')
    fake.auth.mfa.challengeAndVerify.mockResolvedValueOnce({ error: { message: 'bad code' } })
    render(<App />)
    expect(screen.queryByText('Private inbox')).toBeNull()
    const field = await screen.findByLabelText('Verification code', {}, { timeout: 5000 })
    expect(field.getAttribute('autocomplete')).toBe('one-time-code')
    expect(fake.push).not.toHaveBeenCalled()
    fireEvent.change(field, { target: { value: '001 234' } })
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }))
    await screen.findByRole('alert')
    expect(fake.auth.mfa.challengeAndVerify).toHaveBeenCalledWith({ factorId: 'id', code: '001234' })
    expect(screen.queryByText('Private inbox')).toBeNull()
    await act(async () => change('MFA_CHALLENGE_VERIFIED', make('aal2')))
    await screen.findByText('Private inbox')
    await waitFor(() => expect(fake.push).toHaveBeenCalledTimes(1))
  })
  it('cancels only this login and never sends the code under a replacement session', async () => {
    render(<App />)
    const field = await screen.findByLabelText('Verification code', {}, { timeout: 5000 })
    fake.auth.getSession.mockResolvedValue({ data: { session: make('aal1', 'other') } })
    fireEvent.change(field, { target: { value: '001234' } })
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }))
    await screen.findByRole('alert')
    expect(fake.auth.mfa.challengeAndVerify).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Back to sign-in' }))
    await screen.findByText(/login changed in another window/)
    expect(fake.auth.signOut).not.toHaveBeenCalled()
    fake.auth.getSession.mockResolvedValue({ data: { session: make('aal1') } })
    fireEvent.click(screen.getByRole('button', { name: 'Back to sign-in' }))
    await waitFor(() => expect(fake.auth.signOut).toHaveBeenCalledWith({ scope: 'local' }))
    expect(fake.push).not.toHaveBeenCalled()
  })
  it('keeps a failed factor lookup closed and retries without signing out', async () => {
    fake.auth.getSession.mockResolvedValue({ data: { session: { ...make('aal1'), user: { id: 'owner' } } } })
    fake.auth.getUser.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ data: { user: { id: 'owner' } } })
    render(<App />)
    const retry = await screen.findByRole('button', { name: 'Try again' })
    expect(screen.queryByText('Private inbox')).toBeNull()
    fireEvent.click(retry)
    await screen.findByText('Private inbox')
    expect(fake.auth.signOut).not.toHaveBeenCalled()
  })
  it('restores an already verified session without another code', async () => {
    fake.auth.getSession.mockResolvedValue({ data: { session: make('aal2') } })
    render(<App />)
    await screen.findByText('Private inbox')
    expect(fake.auth.getUser).not.toHaveBeenCalled()
    expect(fake.auth.mfa.challengeAndVerify).not.toHaveBeenCalled()
  })
})
