// @vitest-environment jsdom
// Seat groups follow-up, cross review r2 reproducers (Codex gpt-6.2-sol), kept as regressions.
import { useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, waitFor } from '@testing-library/react'
import { renderInFrame } from '../../test-utils'
import { parseDHash } from '../../route'
import { __resetSkinForTests } from '../../../ds/skin'
import OpsPage from '../index'
import type { OpsDraft } from '../../../lib/ops'
vi.mock('../../../hooks/useOps', () => ({ useOps: () => ({ drafts, loading, error, loadedAt: 1791410000000, saved: false, refresh, markDone: vi.fn() }) }))
vi.mock('../../../hooks/useCommentQueue', () => ({ useCommentQueue: () => ({ held: new Map(), feed: new Map(), waiting: [], cappedToday: false, positionOf: () => -1, record: vi.fn() }) }))
vi.mock('../../../hooks/useReactions', () => ({ useReactions: () => ({ ...useReactionFixture() }) }))
vi.mock('../../../lib/ops', async orig => ({ ...await orig<typeof import('../../../lib/ops')>(), approveOpsDraft: vi.fn(async () => {}), discardOpsDraft: vi.fn(async () => {}) }))
function useReactionFixture() {
  const [bodies, setBodies] = useState<Record<string, string>>({})
  return { rows: reactions, bodies, loading: false, error: '', nextSlot: new Date().toISOString(), refresh: vi.fn(), setBody: (id: string, body: string) => setBodies(old => ({ ...old, [id]: body })) }
}
let reactions: import('../../../lib/reactions').ReactionRow[] = []
const refresh = vi.fn()
const a: OpsDraft = { id: 'a', kind: 'update', client_id: 'ivan', body: 'First', context: { prospect_name: 'Ada' }, slack_channel: '', created_at: new Date().toISOString(), approved_at: null, sent_at: null, send_blocked_reason: null }
const b = { ...a, id: 'b', context: { prospect_name: 'Ben' } }
const rise = { ...a, id: 'rise', client_id: 'risedtc', kind: 'comment_reply' as const, context: { author_name: 'Randall Nguyen', comment_id: 'c' } }
let drafts = [a, b, rise]
let loading = false, error = ''
function Page({ phone = false }: { phone?: boolean }) {
  const [hash, setHash] = useState(phone ? '#exp/d/ops?card=a' : '#exp/d/ops')
  const [, redraw] = useState(0)
  return <><button data-reload onClick={() => redraw(x => x + 1)}>Read</button><OpsPage layout={phone ? 'phone' : 'desktop'} route={parseDHash(hash)} navigate={setHash} /></>
}
beforeEach(() => { Object.defineProperty(globalThis, 'CSS', { configurable: true, value: { escape: (s: string) => s } }); drafts = [a, b, rise]; error = ''; loading = false; reactions = []; vi.clearAllMocks(); __resetSkinForTests(new Set(['ops'])) })
afterEach(() => { cleanup(); __resetSkinForTests() })
const dispatch = vi.hoisted(() => ({ approve: vi.fn(), discard: vi.fn() }))
vi.mock('../../../wb/ops/batchActs', async orig => ({
  ...await orig<object>(), dispatchApprove: dispatch.approve, dispatchDiscard: dispatch.discard,
}))

it('locks an already running lane batch when returning to the lane', async () => {
  drafts = [{ ...a, kind: 'manual_invite' }, { ...b, kind: 'manual_invite' }, rise]
  let finish!: (value: {ok: boolean}) => void
  const pending = new Promise<{ok: boolean}>(resolve => { finish = resolve })
  dispatch.approve.mockImplementation(() => pending)
  renderInFrame(<Page />)
  const click = (selector: string) => fireEvent.click(document.querySelector(selector)!)
  try {
    click('.op4-batch-tools summary')
    click('[data-verb=batch-approve]')
    click('.d-confirm [data-verb=confirm]')
    await waitFor(() => expect(dispatch.approve).toHaveBeenCalledTimes(1))
    expect(document.querySelector<HTMLButtonElement>('[data-verb=batch-discard]')!.disabled).toBe(true)
    click('.op4-chip[data-chip=anna]')
    expect(document.querySelector('[data-queue-lane]')?.getAttribute('data-queue-lane')).toBe('anna')
    click('.op4-chip[data-chip=ivan]')
    expect(document.querySelector('[data-queue-lane]')?.getAttribute('data-queue-lane')).toBe('ivan')
    // Back on Iván's lane the approval is still in flight: discard stays locked and never runs on those cards.
    const discard = document.querySelector<HTMLButtonElement>('[data-verb=batch-discard]')
    expect(discard?.disabled ?? true).toBe(true)
    if (discard) fireEvent.click(discard)
    const ok = document.querySelector('.d-confirm [data-verb=confirm]')
    if (ok) fireEvent.click(ok)
    await new Promise(r => setTimeout(r, 50))
    expect(dispatch.discard).not.toHaveBeenCalled()
  } finally { finish({ok: true}) }
})
