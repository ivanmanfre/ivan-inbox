// @vitest-environment jsdom
// Seat groups follow-up, cross review r3 reproducers (Codex gpt-6.2-sol), kept as regressions.
import { useState } from 'react'
import { Batch } from '../Batch'
vi.mock('../../useSeatGroups', async () => {
  const { FALLBACK_GROUPS } = await import('../../seatGroups')
  return { useSeatGroups: () => ({ on: true, groups: FALLBACK_GROUPS }) }
})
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


it('retains the active batch rows independently for concurrent lanes', async () => {
  drafts = [
    { ...a, kind: 'manual_invite' }, { ...b, kind: 'manual_invite' },
    { ...a, kind: 'manual_invite', id: 'an1', client_id: 'anna' },
    { ...b, kind: 'manual_invite', id: 'an2', client_id: 'anna' },
  ]
  let finishIvan!: (value: {ok: boolean}) => void
  let finishAnna!: () => void
  const ivan = new Promise<{ok: boolean}>(resolve => { finishIvan = resolve })
  const anna = new Promise<void>(resolve => { finishAnna = resolve })
  dispatch.approve.mockImplementation(() => ivan)
  dispatch.discard.mockImplementation(() => anna)
  renderInFrame(<Page />)
  const click = (selector: string) => fireEvent.click(document.querySelector(selector)!)
  try {
    click('.op4-batch-tools summary')
    click('[data-verb=batch-approve]')
    click('.d-confirm [data-verb=confirm]')
    await waitFor(() => expect(dispatch.approve).toHaveBeenCalledTimes(1))
    click('.op4-chip[data-chip=anna]')
    click('[data-verb=batch-discard]')
    click('.d-confirm [data-verb=confirm]')
    await waitFor(() => expect(dispatch.discard).toHaveBeenCalledTimes(1))
    click('.op4-chip[data-chip=ivan]')
    expect(document.querySelector('[data-queue-lane]')?.getAttribute('data-queue-lane')).toBe('ivan')
    expect(document.querySelector<HTMLButtonElement>('[data-verb=batch-discard]')!.disabled).toBe(true)
    const actualIvanLabel = document.querySelector('[data-verb=batch-open]')!.textContent
    finishIvan({ok: true})
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
    click('.op4-chip[data-chip=anna]')
    expect(document.querySelector<HTMLButtonElement>('[data-verb=batch-discard]')!.disabled).toBe(true)
    const actualAnnaLabel = document.querySelector('[data-verb=batch-open]')!.textContent
    expect.soft(actualIvanLabel).toMatch(/Approving 1 of 2/)
    expect.soft(actualAnnaLabel).toMatch(/Discarding 1 of 2/)
  } finally { finishIvan({ok: true}); finishAnna() }
})

it('keeps a completed receipt off lanes with a matching suffix', async () => {
  const lane = 'studio:anna'
  const cards = [{ ...a, kind: 'manual_invite' as const, client_id: lane }, { ...b, kind: 'manual_invite' as const, client_id: lane }]
  dispatch.approve.mockResolvedValue({ ok: true })
  function LaneSwitch() {
    const [active, setActive] = useState(lane)
    return <><button data-test-switch onClick={() => setActive('anna')}>Anna</button>
      <Batch lane={active} cards={active === lane ? cards : []} refresh={() => {}} look="v4" /></>
  }
  renderInFrame(<LaneSwitch />)
  const click = (selector: string) => fireEvent.click(document.querySelector(selector)!)
  click('[data-verb=batch-approve]')
  click('.d-confirm [data-verb=confirm]')
  await waitFor(() => expect(document.querySelector('[data-batch-result]')?.textContent).toBe('2 approved.'))
  click('[data-test-switch]')
  expect(document.querySelector('[data-batch-result]')?.textContent).toBeUndefined()
})
