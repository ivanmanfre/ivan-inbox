// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'

const push = vi.hoisted(() => ({ state: 'off' as string, enable: vi.fn(async () => true), disable: vi.fn(async () => true) }))
vi.mock('../../lib/push', () => ({
  getPushState: vi.fn(async () => push.state),
  enablePush: push.enable,
  disablePush: push.disable,
}))
const auth = vi.hoisted(() => ({ signOut: vi.fn(async (_o?: { scope?: string }) => ({ error: null as unknown })) }))
const calls = vi.hoisted(() => [] as string[])
vi.mock('../../lib/supabase', () => {
  const q = () => {
    const chain: Record<string, unknown> = {}
    for (const k of ['select', 'order', 'in', 'eq', 'not']) chain[k] = () => chain
    chain.then = (r: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(r)
    return chain
  }
  const from = (t: string) => { calls.push(t); const c = q() as Record<string, unknown>; const eq = c.eq as () => unknown; c.eq = (col: string, v: unknown) => { calls.push(`${t}.eq.${col}=${String(v)}`); return eq() }; return c }
  return { supabase: { from, auth } }
})
const mrr = vi.hoisted(() => ({ rows: [] as unknown[] }))
vi.mock('../../lib/money', async orig => ({ ...(await orig()), fetchMrrRows: async () => mrr.rows, fetchCashConfig: async () => ({ cashOnHandUsd: null, cashAsOfDate: null, observedAt: null }) }))

const moneyView = vi.hoisted(() => ({ broken: false }))
vi.mock('../../wb/money', () => ({ MoneyView: () => {
  if (moneyView.broken) throw new Error('test render failure')
  return <div data-testid="money-view">old money view</div>
} }))
import { renderInFrame } from '../test-utils'
import { parseDHash } from '../route'
import { pushBlocked } from './prefs'
import { __resetSkinForTests } from '../../ds/skin'
import { setSkinHere } from './skinSwitch'
import SettingsPage from './index'
import { MoneyCells } from './parts'
import { render } from '@testing-library/react'

const props = () => ({ layout: 'desktop' as const, route: parseDHash('#exp/d/settings'), navigate: vi.fn() })
beforeEach(() => { mrr.rows = []; push.state = 'off'; push.enable.mockClear(); push.disable.mockClear(); auth.signOut.mockClear() })
afterEach(() => { cleanup(); localStorage.clear() })

describe('Settings keys', () => {
  it('keeps Money errors local with working retry and Back controls', async () => {
    const { navigate } = props()
    const toolsSlot = document.body.appendChild(document.createElement('div'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      moneyView.broken = true
      renderInFrame(<SettingsPage {...props()} route={parseDHash('#exp/d/settings/money')} navigate={navigate} />, { frame: { toolsSlot } })
      expect(await screen.findByText('Could not read Money.')).toBeTruthy()
      moneyView.broken = false
      fireEvent.click(screen.getByText('Retry'))
      expect(await screen.findByTestId('money-view')).toBeTruthy()
      fireEvent.click(screen.getByText('Back to Settings'))
      expect(navigate).toHaveBeenCalledWith('#exp/d/settings')
    } finally { moneyView.broken = false; log.mockRestore(); toolsSlot.remove() }
  })

  it('labels work email without offering a second push or theme control on iPhone', async () => {
    document.documentElement.classList.add('inbox-native-ios')
    try {
      renderInFrame(<SettingsPage {...props()} layout="phone" />)
      expect(await screen.findByText('Work email alerts')).toBeTruthy()
      expect(screen.getByText(/Manage app alerts from the bell/)).toBeTruthy()
      expect(document.querySelector('[data-verb="push-on"]')).toBeNull()
      expect(document.querySelector('[data-verb="appearance-light"]')).toBeNull()
    } finally { document.documentElement.classList.remove('inbox-native-ios') }
  })

  it('Push On calls today\'s enablePush once, and the pressed key follows', async () => {
    renderInFrame(<SettingsPage {...props()} />)
    const on = await waitFor(() => { const k = document.querySelector('[data-verb="push-on"]') as HTMLButtonElement; expect(k.disabled).toBe(false); return k })
    fireEvent.click(on)
    await waitFor(() => expect(push.enable).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(document.querySelector('[data-verb="push-on"]')!.getAttribute('aria-pressed')).toBe('true'))
    expect(push.disable).not.toHaveBeenCalled()
  })

  it('Push Off calls disablePush when this device is on', async () => {
    push.state = 'on'
    renderInFrame(<SettingsPage {...props()} />)
    await waitFor(() => expect(document.querySelector('[data-verb="push-on"]')!.getAttribute('aria-pressed')).toBe('true'))
    fireEvent.click(document.querySelector('[data-verb="push-off"]')!)
    await waitFor(() => expect(push.disable).toHaveBeenCalledTimes(1))
  })

  it('the /next/ preview never subscribes push: the keys are blocked with the reason', () => {
    expect(pushBlocked('off', true)).toMatch(/preview never turns push on or off/)
    expect(pushBlocked('off', false)).toBeNull()
    expect(pushBlocked('denied', false)).toMatch(/blocked for this site/)
  })

  it('sound and density write only their localStorage keys', async () => {
    renderInFrame(<SettingsPage {...props()} />)
    fireEvent.click(document.querySelector('[data-verb="sound-off"]')!)
    expect(localStorage.getItem('inbox-chime')).toBe('off')
    fireEvent.click(document.querySelector('[data-verb="density-compact"]')!)
    expect(localStorage.getItem('inbox-density')).toBe('compact')
    expect(document.documentElement.dataset.density).toBe('compact')
    fireEvent.click(document.querySelector('[data-verb="density-comfortable"]')!)
    expect(localStorage.getItem('inbox-density')).toBe('comfortable')
    expect(push.enable).not.toHaveBeenCalled()
  })

  it('Sign out asks first and signs out only on confirm', async () => {
    renderInFrame(<SettingsPage {...props()} />)
    fireEvent.click(document.querySelector('[data-verb="sign-out"]')!)
    fireEvent.click(await screen.findByText('Cancel').catch(() => document.querySelector('[data-verb="cancel"]') as HTMLElement))
    await new Promise(r => setTimeout(r, 0))
    expect(auth.signOut).not.toHaveBeenCalled()
    fireEvent.click(document.querySelector('[data-verb="sign-out"]')!)
    await waitFor(() => expect(document.querySelector('[data-verb="confirm"]')).not.toBeNull())
    fireEvent.click(document.querySelector('[data-verb="confirm"]')!)
    await waitFor(() => expect(auth.signOut).toHaveBeenCalledTimes(1))
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' })
  })

  it('a failed sign out says so instead of staying silent', async () => {
    auth.signOut.mockResolvedValueOnce({ error: new Error('network') })
    renderInFrame(<SettingsPage {...props()} />)
    fireEvent.click(document.querySelector('[data-verb="sign-out"]')!)
    await waitFor(() => expect(document.querySelector('[data-verb="confirm"]')).not.toBeNull())
    fireEvent.click(document.querySelector('[data-verb="confirm"]')!)
    expect(await screen.findByText('Could not sign out. Try again.')).toBeTruthy()
  })

  it('no lime on saved preferences: the selected key is pressed, never primary', () => {
    renderInFrame(<SettingsPage {...props()} />)
    expect(document.querySelectorAll('.ds2-pair .d-key-p')).toHaveLength(0)
  })
})

describe('Settings parity pass 2', () => {
  it('a stored Light theme from the old app shows Reset, which stores dark and flips the page back', async () => {
    localStorage.setItem('inbox-theme', 'light')
    renderInFrame(<SettingsPage {...props()} />)
    const k = await waitFor(() => document.querySelector('[data-verb="theme-reset"]') as HTMLButtonElement)
    fireEvent.click(k)
    expect(localStorage.getItem('inbox-theme')).toBe('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
    await waitFor(() => expect(document.querySelector('[data-verb="theme-reset"]')).toBeNull())
  })
  it('in Daily Brief the Theme row reads the STORED theme, never the page attribute Brief forces', async () => {
    // Brief's bridge writes data-theme=light on its light-only page; nothing is stored.
    document.documentElement.classList.add('brief-native')
    document.documentElement.dataset.theme = 'light'
    try {
      renderInFrame(<SettingsPage {...props()} />)
      await waitFor(() => expect(document.querySelector('[data-verb="density-compact"]')).not.toBeNull())
      expect(document.querySelector('[data-verb="theme-reset"]')).toBeNull()
      expect(screen.queryByText(/still stores Light/)).toBeNull()
    } finally { document.documentElement.classList.remove('brief-native'); delete document.documentElement.dataset.theme }
  })
  it('in Daily Brief a stored Light never offers Reset to dark, and Brief is never flipped dark', async () => {
    localStorage.setItem('inbox-theme', 'light')
    document.documentElement.classList.add('brief-native')
    document.documentElement.dataset.theme = 'light'
    try {
      renderInFrame(<SettingsPage {...props()} />)
      await waitFor(() => expect(document.querySelector('[data-verb="density-compact"]')).not.toBeNull())
      expect(document.querySelector('[data-verb="theme-reset"]')).toBeNull()
      expect(document.documentElement.dataset.theme).toBe('light')
    } finally { document.documentElement.classList.remove('brief-native'); delete document.documentElement.dataset.theme }
  })
  it('the theme reset, if reached inside Brief, stores dark but leaves Brief\'s light page attribute alone', async () => {
    const { useStoredTheme } = await import('./prefs')
    const { renderHook, act } = await import('@testing-library/react')
    localStorage.setItem('inbox-theme', 'light')
    document.documentElement.classList.add('brief-native')
    document.documentElement.dataset.theme = 'light'
    try {
      const h = renderHook(() => useStoredTheme())
      expect(h.result.current[0]).toBe('light')
      act(() => h.result.current[1]())
      expect(localStorage.getItem('inbox-theme')).toBe('dark')
      expect(document.documentElement.dataset.theme).toBe('light')
      expect(h.result.current[0]).toBe('dark')
    } finally { document.documentElement.classList.remove('brief-native'); delete document.documentElement.dataset.theme }
  })
  it('the device list reads only this app\'s push rows', async () => {
    renderInFrame(<SettingsPage {...props()} />)
    await waitFor(() => expect(calls).toContain('push_subscriptions.eq.device_label=ivan-inbox'))
  })
  it('sign-out names both ways back in', async () => {
    renderInFrame(<SettingsPage {...props()} />)
    fireEvent.click(document.querySelector('[data-verb="sign-out"]')!)
    await waitFor(() => expect(screen.getByText(/6-digit code or the email link/)).toBeTruthy())
  })
})

describe('Money inside D', () => {
  it('#exp/d/settings/money mounts today\'s Money view under one D title, with a way back', async () => {
    const nav = vi.fn()
    renderInFrame(<SettingsPage layout="desktop" route={parseDHash('#exp/d/settings/money')} navigate={nav} />)
    await waitFor(() => expect(screen.getByTestId('money-view')).toBeTruthy())
    expect(document.querySelector('.ds2-moneyview')).toBeTruthy()
  })
})

describe('Task 10.1: Money cells hide placeholders', () => {
  const empty = { mrr: [], cash: null, cashAsOf: null }
  it('renders nothing when every cell is a placeholder', () => {
    const { container } = render(<MoneyCells m={empty} />)
    expect(container.innerHTML).toBe('')
  })
  it('renders exactly the one cell that has a real value', () => {
    const arch = { clientId: 'arch', amountRow: { amount_usd: 3000, verified: true, currency: 'USD', occurred_on: '2026-08-31', source_kind: 'stripe', source_ref: null, observed_at: new Date().toISOString() }, latestRow: { note: null } }
    const { container } = render(<MoneyCells m={{ ...empty, mrr: [arch] as never }} />)
    const cells = container.querySelectorAll('.ds2-money > div')
    expect(cells).toHaveLength(1)
    expect(cells[0].textContent).toContain('Arch MRR')
    expect(cells[0].textContent).toContain('$3,000')
    expect(container.textContent).not.toMatch(/not recorded|no MRR row on file|not computed/)
  })
  it('the Settings home shows no placeholder text with empty money data', async () => {
    renderInFrame(<SettingsPage {...props()} />)
    await waitFor(() => expect(document.querySelector('[data-verb="push-on"]')).not.toBeNull())
    await waitFor(() => expect(document.body.textContent).not.toMatch(/Reading money/))
    expect(document.body.textContent).not.toMatch(/not recorded|no MRR row on file|not computed/)
    expect(document.querySelector('.ds2-money')).toBeNull()
  })
})

describe('Money plate in plain English (final gate 09-27)', () => {
  it('never prints memory_claim, a file path or MEMORY.md; keeps unverified and stale', async () => {
    const old = new Date(Date.now() - 25 * 86_400_000).toISOString()
    mrr.rows = [
      { id: 'a1', client_id: 'arch', kind: 'mrr', amount_usd: 3000, currency: 'USD', occurred_on: '2026-08-31', source_kind: 'memory_claim', source_ref: 'memory/arch-billing-date-moved-2026-08-31.md', observed_at: old, verified: false, note: null },
      { id: 'r1', client_id: 'risedtc', kind: 'mrr', amount_usd: null, currency: 'USD', occurred_on: '2026-08-30', source_kind: 'memory_claim', source_ref: 'memory/rise-first-closed-wons-2026-08-30.md', observed_at: old, verified: false, note: 'resolve live: no memory file states the amount; MEMORY.md core-refs says "MATTAN PAID 07-17 = 1st client $3k" (a mention, not a reading).' },
    ]
    renderInFrame(<SettingsPage {...props()} />)
    const plate = await waitFor(() => { const m = document.querySelector('.ds2-money'); expect(m).not.toBeNull(); return m! })
    const text = plate.textContent ?? ''
    expect(text).not.toMatch(/memory_claim|\.md|MEMORY|core-refs|_/)
    expect(text).toContain('$3,000')
    expect(text).toContain('unverified, waiting on a Stripe read · from a note, not a Stripe reading · observed 25 days ago · stale')
    expect(text).not.toContain('Rise MRR')
  })
})

describe('Brief 4 Settings (settings section)', () => {
  afterEach(() => { __resetSkinForTests(new Set()) })
  it('grouped list with the same keys: push, sound, density, the switch, sign out; no primary on a saved pref', async () => {
    __resetSkinForTests(new Set(['settings', 'tokens', 'type', 'motion', 'shell']))
    renderInFrame(<SettingsPage {...props()} />)
    await waitFor(() => expect(document.querySelector('.ds4')).not.toBeNull())
    for (const g of ['notifications', 'appearance', 'boards', 'money', 'account']) expect(document.querySelector(`[data-group="${g}"]`), g).not.toBeNull()
    for (const v of ['push-on', 'push-off', 'sound-on', 'sound-off', 'density-comfortable', 'density-compact', 'skin-on', 'skin-off', 'sign-out']) expect(document.querySelector(`[data-verb="${v}"]`), v).not.toBeNull()
    expect(document.querySelectorAll('.ds2-pair .d-key-p')).toHaveLength(0)
    expect(document.querySelector('[data-verb="skin-on"]')!.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(document.querySelector('[data-verb="density-compact"]')!)
    expect(localStorage.getItem('inbox-density')).toBe('compact')
  })
  it('sign out still asks first in the grouped list', async () => {
    __resetSkinForTests(new Set(['settings', 'tokens', 'type', 'motion', 'shell']))
    renderInFrame(<SettingsPage {...props()} />)
    fireEvent.click(await waitFor(() => document.querySelector('[data-verb="sign-out"]') as HTMLElement))
    await waitFor(() => expect(document.querySelector('[data-verb="confirm"]')).not.toBeNull())
    expect(auth.signOut).not.toHaveBeenCalled()
  })
  it('in Brief the grouped list never offers Reset to dark either', async () => {
    __resetSkinForTests(new Set(['settings', 'tokens', 'type', 'motion', 'shell']))
    localStorage.setItem('inbox-theme', 'light')
    document.documentElement.classList.add('brief-native')
    try {
      renderInFrame(<SettingsPage {...props()} />)
      await waitFor(() => expect(document.querySelector('.ds4')).not.toBeNull())
      expect(document.querySelector('[data-verb="theme-reset"]')).toBeNull()
    } finally { document.documentElement.classList.remove('brief-native') }
  })
  it('the switch: Off stores off for this device and reloads; On removes it; legacy shows the way back only after Off', async () => {
    const reload = vi.fn()
    sessionStorage.setItem('ds-skin', 'brief:all')
    setSkinHere(false, reload)
    expect(localStorage.getItem('ds-skin')).toBe('off'); expect(sessionStorage.getItem('ds-skin')).toBeNull(); expect(reload).toHaveBeenCalledTimes(1)
    renderInFrame(<SettingsPage {...props()} />)
    await waitFor(() => expect(document.querySelector('[data-verb="skin-on"]')).not.toBeNull())
    cleanup()
    setSkinHere(true, reload)
    expect(localStorage.getItem('ds-skin')).toBeNull()
    renderInFrame(<SettingsPage {...props()} />)
    await waitFor(() => expect(document.querySelector('[data-verb="density-compact"]')).not.toBeNull())
    expect(document.querySelector('[data-verb="skin-on"]')).toBeNull()
  })
})
