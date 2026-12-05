// @vitest-environment jsdom
// Invented fixtures only: no real names, ids, brands, images or message text.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { webcrypto } from 'node:crypto'

const rpc = vi.hoisted(() => ({ calls: [] as { fn: string; args: { p_message_id: string; p_i: number } }[], slots: {} as Record<string, Record<number, unknown>> }))
vi.mock('../../lib/supabase', () => ({ supabase: {
  auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }), getSession: async () => ({ data: { session: null }, error: null }) },
  rpc: async (fn: string, args: { p_message_id: string; p_i: number }) => {
    if (fn !== 'rise_reviewad_review_image') return { data: null, error: null }
    rpc.calls.push({ fn, args })
    return { data: rpc.slots[args.p_message_id]?.[args.p_i] ?? null, error: null }
  },
} }))
import { History } from './History'
import { BubbleEdit } from './Draft'
import { msg, threads } from './fixtures'

if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto })
let blobs = 0
Object.assign(URL, { createObjectURL: () => `blob:ad-${++blobs}`, revokeObjectURL: () => {} })

const png = (fill: number) => { const b = new Uint8Array(new ArrayBuffer(64)); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); b.fill(fill, 8); return b }
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b))
const hex = async (b: Uint8Array<ArrayBuffer>) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b)), x => x.toString(16).padStart(2, '0')).join('')
async function slot(i: number, fill: number, lie = false) {
  const bytes = png(fill)
  return { i, sha256: lie ? 'f'.repeat(64) : await hex(bytes), bytes: bytes.length, png_base64: b64(bytes) }
}

const TEXT = "Hey Sam :) made 3 ads for Example Tonic, here's one\n---\n[ad image]\n---\nwant the other 2?"
let n = 0
const draftRow = (over: Parameters<typeof msg>[0]) => msg({ ai_model: 'rise_dm5_reviewad_v1', message_text: TEXT, unipile_chat_id: 'chat-x', ...over })

beforeEach(() => { rpc.calls = []; rpc.slots = {} })
afterEach(() => cleanup())

describe('RISE review-ad draft: the ad bubble shows the ad', () => {
  it('a held DM5 in the conversation shows the stored ad between its two text bubbles', async () => {
    const id = `00000000-0000-4000-8000-0000000000${10 + ++n}`
    rpc.slots[id] = { 1: await slot(1, 5) }
    const theirs = msg({ prospect_id: 'p-ad', prospect_name: 'Sam Example', direction: 'inbound', sent_at: '2026-12-01T09:00:00Z', message_text: 'sounds good' })
    const held = draftRow({ id, prospect_id: 'p-ad', prospect_name: 'Sam Example', created_at: '2026-12-04T10:00:00Z',
      send_blocked_at: '2026-12-04T11:00:00Z', send_blocked_reason: 'held_reviewad_copy_rewrite_example' })
    const { container } = render(<History t={threads([theirs, held])[0]} />)
    const img = await screen.findByRole('img', { name: 'Ad 1 in this message' })
    expect(img.getAttribute('src')).toMatch(/^blob:ad-/)
    const body = container.querySelector(`[data-msg="${id}"] .dm-b-body`)!
    expect(body.textContent).toContain("made 3 ads for Example Tonic")
    expect(body.textContent).toContain('want the other 2?')
    expect(body.textContent).not.toContain('[ad image]')
    expect(rpc.calls.map(c => c.args.p_i).sort()).toEqual([1, 2, 3])
    expect(rpc.calls.every(c => c.fn === 'rise_reviewad_review_image' && c.args.p_message_id === id)).toBe(true)
  })

  it('the editable draft card shows the ad in place of the [ad image] box and keeps the text exactly', async () => {
    const id = `00000000-0000-4000-8000-0000000000${10 + ++n}`
    rpc.slots[id] = { 1: await slot(1, 6) }
    const onChange = vi.fn()
    const { container } = render(<BubbleEdit row={draftRow({ id, prospect_id: 'p-ed' })} value={TEXT} onChange={onChange} label="The draft" max={240} />)
    await screen.findByRole('img', { name: 'Ad 1 in this message' })
    const boxes = [...container.querySelectorAll<HTMLTextAreaElement>('textarea.dm-edit')].map(t => t.value)
    expect(boxes).toEqual(["Hey Sam :) made 3 ads for Example Tonic, here's one", 'want the other 2?'])
    expect(container.querySelectorAll('.dm-bub-ed')).toHaveLength(3)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('the ad bubble has no remove key; a text bubble edits like any draft and the [ad image] line stays', async () => {
    const id = `00000000-0000-4000-8000-0000000000${10 + ++n}`
    rpc.slots[id] = { 1: await slot(1, 4) }
    const onChange = vi.fn()
    const { container } = render(<BubbleEdit row={draftRow({ id, prospect_id: 'p-x' })} value={TEXT} onChange={onChange} label="The draft" max={240} />)
    await screen.findByRole('img', { name: 'Ad 1 in this message' })
    const keys = [...container.querySelectorAll('.dm-bub-ed')].map(b => !!b.querySelector('[data-verb="remove-bubble"]'))
    expect(keys).toEqual([true, false, true])
    const box = container.querySelectorAll<HTMLTextAreaElement>('textarea.dm-edit')[1]
    fireEvent.change(box, { target: { value: 'want to see the other 2?' } })
    expect(onChange).toHaveBeenLastCalledWith("Hey Sam :) made 3 ads for Example Tonic, here's one\n---\n[ad image]\n---\nwant to see the other 2?")
  })

  it('"the other 2" shows both ads in the staged order', async () => {
    const id = `00000000-0000-4000-8000-0000000000${10 + ++n}`
    const a2 = await slot(2, 7), a3 = await slot(3, 8)
    rpc.slots[id] = { 2: a2, 3: a3 }
    const row = draftRow({ id, prospect_id: 'p-more', ai_model: 'rise_dm5_reviewad_more_v1', message_text: '[ad image]\n---\n[ad image 2]',
      draft_evidence: { reviewad: { images: [a3.sha256, a2.sha256] } } as never })
    render(<BubbleEdit row={row} value={row.message_text!} onChange={() => {}} label="The draft" max={240} />)
    const first = await screen.findByRole('img', { name: 'Ad 1 in this message' })
    const second = await screen.findByRole('img', { name: 'Ad 2 in this message' })
    expect(first.getAttribute('data-ad-sha')).toBe(a3.sha256)
    expect(second.getAttribute('data-ad-sha')).toBe(a2.sha256)
  })

  it('an image whose bytes do not match its digest is not shown', async () => {
    const id = `00000000-0000-4000-8000-0000000000${10 + ++n}`
    rpc.slots[id] = { 1: await slot(1, 9, true) }
    render(<BubbleEdit row={draftRow({ id, prospect_id: 'p-bad' })} value={TEXT} onChange={() => {}} label="The draft" max={240} />)
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'The ad image could not be loaded.')
    expect(screen.queryByRole('img')).toBeNull()
  })

  it('any other draft keeps "[ad image]" as plain text and reads no image', async () => {
    const row = msg({ prospect_id: 'p-other', ai_model: 'rise_reply_draft_v1', message_text: TEXT })
    const { container } = render(<BubbleEdit row={row} value={TEXT} onChange={() => {}} label="The draft" max={240} />)
    await waitFor(() => expect(container.querySelectorAll('textarea.dm-edit')).toHaveLength(3))
    expect(container.querySelectorAll('textarea.dm-edit')[1]).toHaveProperty('value', '[ad image]')
    expect(screen.queryByRole('img')).toBeNull()
    expect(rpc.calls).toHaveLength(0)
  })
})
