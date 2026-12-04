// @vitest-environment jsdom
// Invented fixtures only: no real names, ids, brands or message text.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { webcrypto } from 'node:crypto'

const rpc = vi.hoisted(() => ({ calls: [] as { fn: string; args: unknown }[], answers: {} as Record<string, unknown> }))
vi.mock('../../lib/supabase', () => ({ supabase: { rpc: async (fn: string, args?: unknown) => {
  rpc.calls.push({ fn, args })
  const a = rpc.answers[fn]
  if (a instanceof Error) return { data: null, error: a }
  return { data: typeof a === 'function' ? (a as (x: unknown) => unknown)(args) : a ?? null, error: null }
} } }))

import { RiseReviewAd, RiseReviewAdSheet } from './RiseReviewAd'
import type { ReviewAdItem } from '../../lib/riseReviewAd'

if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto })
if (!URL.createObjectURL) Object.assign(URL, { createObjectURL: () => 'blob:test', revokeObjectURL: () => {} })

const pngBytes = (n: number, fill = 7) => { const b = new Uint8Array(new ArrayBuffer(n)); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); b.fill(fill, 8); return b }
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b))
const hex = async (b: Uint8Array<ArrayBuffer>) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b)), x => x.toString(16).padStart(2, '0')).join('')
const folds = { isOpen: () => true, toggle: () => {} }

async function dm5(bytes = pngBytes(3000)): Promise<ReviewAdItem> {
  const sha = await hex(bytes)
  return {
    id: '00000000-0000-4000-8000-0000000000b1', kind: 'dm5',
    bubbles: ["Hey Sam :) made 3 ads for Example Tonic, here's one", '[ad image]', 'want the other 2?'],
    images: [sha], image_meta: [{ i: 1, sha256: sha, bytes: bytes.length }], preview_sha256: 'e'.repeat(64),
    name: 'Sam Example', company: 'Example Goods', headline: 'Founder at Example Goods', linkedin_url: null,
    created_at: '2026-12-04T15:00:00Z', product: 'Example Tonic 250ml', mode: 'held',
  }
}
const imageAnswer = (bytes: Uint8Array, sha: string) => () => ({ i: 1, sha256: sha, bytes: bytes.length, png_base64: b64(bytes) })

beforeEach(() => { cleanup(); rpc.calls = []; rpc.answers = {} })

describe('RISE review-ad review', () => {
  it('shows nothing when no review-ad draft waits', async () => {
    rpc.answers.rise_reviewad_review_queue = []
    const { container } = render(<RiseReviewAd folds={folds} />)
    await waitFor(() => expect(rpc.calls.some(c => c.fn === 'rise_reviewad_review_queue')).toBe(true))
    expect(container).toBeEmptyDOMElement()
  })

  it('approves only after the verified image rendered, sending its digest', async () => {
    const bytes = pngBytes(3000), it0 = await dm5(bytes)
    rpc.answers.rise_reviewad_review_image = imageAnswer(bytes, it0.images[0])
    rpc.answers.rise_reviewad_review_approve = { ok: true }
    const done = vi.fn()
    render(<RiseReviewAdSheet item={it0} onClose={() => {}} onDone={done} />)
    const btn = screen.getByRole('button', { name: 'Approve this DM5' })
    expect(btn).toBeDisabled()
    const img = await screen.findByAltText('Ad 1 that will be sent')
    expect(btn).toBeDisabled()
    fireEvent.load(img)
    await waitFor(() => expect(btn).toBeEnabled())
    fireEvent.click(btn)
    await waitFor(() => expect(done).toHaveBeenCalled())
    const call = rpc.calls.find(c => c.fn === 'rise_reviewad_review_approve')
    expect(call?.args).toEqual({ p_message_id: it0.id, p_preview_sha256: it0.preview_sha256, p_image_sha256s: [it0.images[0]] })
  })

  it('refuses an image whose bytes do not match the draft', async () => {
    const it0 = await dm5()
    const other = pngBytes(3000, 9)
    rpc.answers.rise_reviewad_review_image = imageAnswer(other, it0.images[0])
    render(<RiseReviewAdSheet item={it0} onClose={() => {}} onDone={() => {}} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('does not match')
    expect(screen.getByRole('button', { name: 'Approve this DM5' })).toBeDisabled()
    expect(rpc.calls.some(c => c.fn === 'rise_reviewad_review_approve')).toBe(false)
  })

  it('needs both ads of "the other 2" on screen before approving', async () => {
    const a = pngBytes(2000, 3), b = pngBytes(2500, 4)
    const sa = await hex(a), sb = await hex(b)
    const more: ReviewAdItem = { ...(await dm5()), id: '00000000-0000-4000-8000-0000000000b2', kind: 'more', bubbles: ['[ad image 2]', '[ad image 3]'],
      images: [sa, sb], image_meta: [{ i: 2, sha256: sa, bytes: a.length }, { i: 3, sha256: sb, bytes: b.length }] }
    rpc.answers.rise_reviewad_review_image = (x: unknown) => {
      const i = (x as { p_i: number }).p_i
      return i === 2 ? { i, sha256: sa, bytes: a.length, png_base64: b64(a) } : { i, sha256: sb, bytes: b.length, png_base64: b64(b) }
    }
    rpc.answers.rise_reviewad_review_approve = { ok: true }
    render(<RiseReviewAdSheet item={more} onClose={() => {}} onDone={() => {}} />)
    const btn = screen.getByRole('button', { name: 'Approve the 2 ads' })
    fireEvent.load(await screen.findByAltText('Ad 1 that will be sent'))
    expect(btn).toBeDisabled()
    fireEvent.load(await screen.findByAltText('Ad 2 that will be sent'))
    await waitFor(() => expect(btn).toBeEnabled())
    fireEvent.click(btn)
    await waitFor(() => expect(rpc.calls.some(c => c.fn === 'rise_reviewad_review_approve')).toBe(true))
    expect(rpc.calls.find(c => c.fn === 'rise_reviewad_review_approve')?.args).toMatchObject({ p_image_sha256s: [sa, sb] })
  })

  it('discards with the fingerprint shown', async () => {
    const bytes = pngBytes(3000), it0 = await dm5(bytes)
    rpc.answers.rise_reviewad_review_image = imageAnswer(bytes, it0.images[0])
    rpc.answers.rise_reviewad_review_discard = { ok: true }
    const done = vi.fn()
    render(<RiseReviewAdSheet item={it0} onClose={() => {}} onDone={done} />)
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(done).toHaveBeenCalled())
    expect(rpc.calls.find(c => c.fn === 'rise_reviewad_review_discard')?.args).toEqual({ p_message_id: it0.id, p_preview_sha256: it0.preview_sha256 })
  })
})
