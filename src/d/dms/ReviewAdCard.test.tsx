// @vitest-environment jsdom
// The conversation draft card approves and discards a RISE review-ad draft through the same image-checked RPCs as
// the "Review-ad DMs to review" panel; the generic approve (which the database refuses for these rows) is never used.
// Invented fixtures only: no real names, ids, brands, images or message text.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { webcrypto } from 'node:crypto'
import { renderInFrame } from '../test-utils'

type Call = { fn: string; args: Record<string, unknown> }
const rpc = vi.hoisted(() => ({ calls: [] as Call[], slots: {} as Record<number, unknown>, queue: [] as unknown[], fail: {} as Record<string, string> }))
vi.mock('../../lib/supabase', () => ({ supabase: {
  auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }), getSession: async () => ({ data: { session: null }, error: null }) },
  rpc: async (fn: string, args: Record<string, unknown>) => {
    rpc.calls.push({ fn, args })
    if (rpc.fail[fn]) return { data: null, error: { message: rpc.fail[fn], code: 'P0001' } }
    if (fn === 'rise_reviewad_review_image') return { data: rpc.slots[args.p_i as number] ?? null, error: null }
    if (fn === 'rise_reviewad_review_queue') return { data: rpc.queue, error: null }
    return { data: { ok: true }, error: null }
  },
} }))
vi.mock('../../lib/inbox', async orig => ({
  ...(await orig<typeof import('../../lib/inbox')>()),
  approveDraft: vi.fn(async () => {}), saveDraftText: vi.fn(async () => {}), discardLegs: vi.fn(async () => []),
  markThreadRead: vi.fn(async () => {}), readSendState: vi.fn(async () => []), findLandedReply: vi.fn(async () => null),
}))
vi.mock('../../lib/followUp', async orig => ({ ...(await orig<typeof import('../../lib/followUp')>()), fetchFollowUp: vi.fn(async () => null) }))
vi.mock('../../lib/context', async orig => ({ ...(await orig<typeof import('../../lib/context')>()), fetchProspectContext: vi.fn(async () => ({ location: 'Exampleville' })) }))
vi.mock('../../lib/emailDetails', () => ({ fetchEmailDetails: vi.fn(async () => []) }))
import * as lib from '../../lib/inbox'
import { DmAsks } from './asks'
import { NOW, msg, threads } from './fixtures'
import { ThreadPane } from './Thread'
import { useDmVerbs } from './verbs'
import { stopWatching } from './sendWatch'
import { resetDraftJobs, resetPaneBusy } from './paneBusy'
import { REVIEWAD_CHANGED } from '../../lib/riseReviewAd'
import type { Thread } from '../../lib/inbox'
import type { PreReadHandle } from '../../exp/v2c/chat/usePreRead'

if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto })
let blobs = 0
Object.assign(URL, { createObjectURL: () => `blob:card-${++blobs}`, revokeObjectURL: () => {} })

const png = (fill: number) => { const b = new Uint8Array(new ArrayBuffer(48)); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); b.fill(fill, 8); return b }
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b))
const hex = async (b: Uint8Array<ArrayBuffer>) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b)), x => x.toString(16).padStart(2, '0')).join('')

const TEXT = "Hey Robin, made 3 ads for Sample Socks, here's one\n---\n[ad image]\n---\nwant the other 2?"
const PREVIEW = 'a'.repeat(64)
const pre: PreReadHandle = { get: () => ({ s: 'none' }), run: () => {}, busy: false, spent: 0, capped: false }
const ctx = { refresh: vi.fn(), patch: vi.fn() }
function Pane({ t }: { t: Thread }) {
  const verbs = useDmVerbs(ctx)
  return <ThreadPane t={t} all={[t]} phone={false} verbs={verbs} now={NOW} onBack={() => {}} onAsk={() => {}} onMenu={() => {}} staleN={0} pre={pre} reload={() => {}} />
}
const key = (v: string) => document.querySelector(`[data-verb="${v}"]`) as HTMLElement

let n = 0
async function setup(over: { text?: string; queueText?: string; model?: string } = {}) {
  const id = `00000000-0000-4000-8000-00000000c${String(++n).padStart(3, '0')}`
  const bytes = png(10 + n)
  const sha = await hex(bytes)
  rpc.slots = { 1: { i: 1, sha256: sha, bytes: bytes.length, png_base64: b64(bytes) } }
  rpc.queue = [{ id, kind: 'dm5', bubbles: (over.queueText ?? over.text ?? TEXT).split('\n---\n'), images: [sha], image_meta: [{ i: 1, sha256: sha, bytes: bytes.length }],
    preview_sha256: PREVIEW, name: 'Robin Example', company: 'Sample Socks', headline: null, linkedin_url: null, created_at: '2026-09-27T08:00:00Z', product: null, mode: 'held' }]
  const pid = `p-card-${n}`
  const [t] = threads([
    msg({ prospect_id: pid, prospect_name: 'Robin Example', client_id: 'risedtc', direction: 'outbound', sent_at: '2026-09-25T09:00:00Z', created_at: '2026-09-25T09:00:00Z', message_text: 'Hi Robin' }),
    msg({ prospect_id: pid, prospect_name: 'Robin Example', client_id: 'risedtc', direction: 'inbound', sent_at: '2026-09-26T09:00:00Z', created_at: '2026-09-26T09:00:00Z', message_text: 'sure' }),
    msg({ id, prospect_id: pid, prospect_name: 'Robin Example', client_id: 'risedtc', direction: 'outbound', created_at: '2026-09-27T08:00:00Z',
      ai_model: over.model ?? 'rise_dm5_reviewad_v1', unipile_chat_id: 'chat-invented', message_text: over.text ?? TEXT, draft_evidence: { reviewad: { images: [sha] } } as never }),
  ])
  renderInFrame(<DmAsks><Pane t={t} /></DmAsks>, { hash: '#exp/d/dms' })
  return { id, sha }
}
/** The card's <img> is drawn: jsdom never loads images, so the load is fired by hand. */
async function showAd() {
  const img = await waitFor(() => { const el = document.querySelector('[data-draft] img[data-ad-image="ok"]'); if (!el) throw new Error('no ad yet'); return el })
  fireEvent.load(img)
}
const calls = (fn: string) => rpc.calls.filter(c => c.fn === fn)

beforeEach(() => { stopWatching(); resetPaneBusy(); resetDraftJobs(); vi.clearAllMocks(); rpc.calls = []; rpc.fail = {} })
afterEach(() => { cleanup(); stopWatching() })

describe('RISE review-ad draft card', () => {
  it('Send approves through rise_reviewad_review_approve with the queue fingerprint and the image shown', async () => {
    const { id, sha } = await setup()
    const changed = vi.fn()
    window.addEventListener(REVIEWAD_CHANGED, changed)
    await showAd()
    fireEvent.click(key('send'))
    await screen.findByText(/the text, then the ad, then the question, exactly as shown/)
    fireEvent.click(key('confirm-send'))
    await waitFor(() => expect(calls('rise_reviewad_review_approve')).toHaveLength(1))
    expect(calls('rise_reviewad_review_approve')[0].args).toEqual({ p_message_id: id, p_preview_sha256: PREVIEW, p_image_sha256s: [sha] })
    expect(lib.approveDraft).not.toHaveBeenCalled()
    await waitFor(() => expect(ctx.patch).toHaveBeenCalledWith([id], expect.objectContaining({ approved_at: expect.any(String) })))
    expect(changed).toHaveBeenCalled()
    window.removeEventListener(REVIEWAD_CHANGED, changed)
  })

  it('shows the RPC refusal in plain words and leaves the draft in place', async () => {
    const { id } = await setup()
    rpc.fail.rise_reviewad_review_approve = 'The draft changed after you opened it. Refresh and look again.'
    await showAd()
    fireEvent.click(key('send'))
    fireEvent.click(await waitFor(() => key('confirm-send')))
    expect(await screen.findByText('Not approved: The draft changed after you opened it. Refresh and look again.')).toBeTruthy()
    expect(ctx.patch).not.toHaveBeenCalledWith([id], expect.objectContaining({ approved_at: expect.any(String) }))
    expect(lib.approveDraft).not.toHaveBeenCalled()
  })

  it('does not approve before the ad image has shown on the card', async () => {
    await setup()
    await waitFor(() => expect(document.querySelector('[data-draft] img[data-ad-image="ok"]')).not.toBeNull())
    fireEvent.click(key('send'))
    fireEvent.click(await waitFor(() => key('confirm-send')))
    expect(await screen.findByText('Not approved: Wait until every ad image shows on the draft, then approve.')).toBeTruthy()
    expect(calls('rise_reviewad_review_approve')).toHaveLength(0)
    expect(lib.approveDraft).not.toHaveBeenCalled()
  })

  it('refuses when the queue text differs from the text on the card', async () => {
    await setup({ queueText: "Hey Robin, made 3 ads for Sample Socks, here's one\n---\n[ad image]\n---\nwant the other two?" })
    await showAd()
    fireEvent.click(key('send'))
    fireEvent.click(await waitFor(() => key('confirm-send')))
    expect(await screen.findByText('Not approved: The draft changed after you opened it. Refresh and look again.')).toBeTruthy()
    expect(calls('rise_reviewad_review_approve')).toHaveLength(0)
  })

  it('the text cannot be edited, and says so in one line', async () => {
    await setup()
    await showAd()
    const card = document.querySelector('[data-draft]')!
    expect(card.querySelectorAll('textarea')).toHaveLength(0)
    expect(card.querySelectorAll('[data-verb="remove-bubble"]')).toHaveLength(0)
    expect(card.textContent).toContain('want the other 2?')
    expect(card.textContent).not.toContain('[ad image]')
    expect(screen.getByText('Review-ad DMs cannot be edited. Approve sends exactly this text and these ads.')).toBeTruthy()
  })

  it('Discard goes through rise_reviewad_review_discard, never the generic discard', async () => {
    const { id } = await setup()
    await showAd()
    fireEvent.click(key('discard'))
    await screen.findByText(/gets no DM6 or DM7 after it/)
    fireEvent.click(key('confirm-discard'))
    await waitFor(() => expect(calls('rise_reviewad_review_discard')).toHaveLength(1))
    expect(calls('rise_reviewad_review_discard')[0].args).toEqual({ p_message_id: id, p_preview_sha256: PREVIEW })
    expect(lib.discardLegs).not.toHaveBeenCalled()
    await waitFor(() => expect(ctx.patch).toHaveBeenCalledWith([id], expect.objectContaining({ send_blocked_reason: 'discarded_by_ivan' })))
  })

  it('"the other 2" card approves both images in the staged order', async () => {
    const id = `00000000-0000-4000-8000-00000000d${String(++n).padStart(3, '0')}`
    const b2 = png(70), b3 = png(71)
    const s2 = await hex(b2), s3 = await hex(b3)
    rpc.slots = { 2: { i: 2, sha256: s2, bytes: b2.length, png_base64: b64(b2) }, 3: { i: 3, sha256: s3, bytes: b3.length, png_base64: b64(b3) } }
    const text = '[ad image]\n---\n[ad image 2]'
    rpc.queue = [{ id, kind: 'more', bubbles: text.split('\n---\n'), images: [s3, s2], image_meta: [], preview_sha256: PREVIEW,
      name: 'Robin Example', company: null, headline: null, linkedin_url: null, created_at: '2026-09-27T08:00:00Z', product: null, mode: 'held' }]
    const [t] = threads([
      msg({ prospect_id: 'p-more', prospect_name: 'Robin Example', client_id: 'risedtc', direction: 'inbound', sent_at: '2026-09-26T09:00:00Z', created_at: '2026-09-26T09:00:00Z', message_text: 'yes please' }),
      msg({ id, prospect_id: 'p-more', prospect_name: 'Robin Example', client_id: 'risedtc', direction: 'outbound', created_at: '2026-09-27T08:00:00Z',
        ai_model: 'rise_dm5_reviewad_more_v1', unipile_chat_id: 'chat-invented', message_text: text, draft_evidence: { reviewad: { images: [s3, s2] } } as never }),
    ])
    renderInFrame(<DmAsks><Pane t={t} /></DmAsks>, { hash: '#exp/d/dms' })
    await waitFor(() => expect(document.querySelectorAll('[data-draft] img[data-ad-image="ok"]')).toHaveLength(2))
    document.querySelectorAll('[data-draft] img[data-ad-image="ok"]').forEach(img => fireEvent.load(img))
    fireEvent.click(key('send'))
    fireEvent.click(await waitFor(() => key('confirm-send')))
    await waitFor(() => expect(calls('rise_reviewad_review_approve')).toHaveLength(1))
    expect(calls('rise_reviewad_review_approve')[0].args.p_image_sha256s).toEqual([s3, s2])
    expect(lib.approveDraft).not.toHaveBeenCalled()
  })
})
