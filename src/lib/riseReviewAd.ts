// RISE review-ad DMs to review (Mattan's seat). Each held DM5 (and each "the other 2" reply) shows its bubbles in send
// order with the exact stored ad images. The approval sends back the fingerprint shown and the SHA-256 of every image
// computed here from the bytes on screen; any change after that makes the database refuse it. A generic inbox approve
// does not send these: only this approval does.
import { supabase } from './supabase'

export const AD_LINES = ['[ad image]', '[ad image 2]', '[ad image 3]']

export type ReviewAdItem = {
  id: string
  kind: 'dm5' | 'more'
  bubbles: string[]
  images: string[]
  image_meta: { i: number; sha256: string; bytes: number }[]
  preview_sha256: string
  name: string
  company: string | null
  headline: string | null
  linkedin_url: string | null
  created_at: string
  product: string | null
  mode: 'off' | 'held' | 'auto'
}

export type VerifiedAd = { i: number; url: string; sha256: string; bytes: number }

export async function fetchReviewAdQueue(): Promise<ReviewAdItem[]> {
  const { data, error } = await supabase.rpc('rise_reviewad_review_queue')
  if (error) throw error
  return (Array.isArray(data) ? data : []) as ReviewAdItem[]
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('')
}

function fromBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64)
  const out = new Uint8Array(new ArrayBuffer(bin.length))
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

/** Reads every stored ad of the draft and returns them only when each digest equals the one the draft was staged with. */
export async function fetchVerifiedAds(item: ReviewAdItem): Promise<VerifiedAd[]> {
  if (!item.images.length || item.image_meta.length !== item.images.length) throw new Error('The images of this draft are missing. Refresh.')
  const out: VerifiedAd[] = []
  try {
    for (const [k, sha] of item.images.entries()) {
      const meta = item.image_meta.find(m => m.sha256 === sha)
      if (!meta) throw new Error('The images of this draft are missing. Refresh.')
      const { data, error } = await supabase.rpc('rise_reviewad_review_image', { p_message_id: item.id, p_i: meta.i })
      if (error) throw error
      const row = data as { i?: number; sha256?: string; bytes?: number; png_base64?: string } | null
      if (!row?.png_base64) throw new Error('An image is no longer available. Refresh.')
      const bytes = fromBase64(row.png_base64)
      const digest = await sha256Hex(bytes)
      if (digest !== sha || digest !== row.sha256 || bytes.length !== meta.bytes || PNG.some((v, j) => bytes[j] !== v)) {
        throw new Error('An image does not match the draft. Refresh before approving.')
      }
      out.push({ i: k, url: URL.createObjectURL(new Blob([bytes], { type: 'image/png' })), sha256: digest, bytes: bytes.length })
    }
  } catch (e) { for (const v of out) URL.revokeObjectURL(v.url); throw e }
  return out
}

export async function approveReviewAd(item: ReviewAdItem, ads: readonly { sha256: string }[]): Promise<void> {
  if (ads.length !== item.images.length) throw new Error('Look at every image first.')
  const { error } = await supabase.rpc('rise_reviewad_review_approve', {
    p_message_id: item.id, p_preview_sha256: item.preview_sha256, p_image_sha256s: ads.map(a => a.sha256),
  })
  if (error) throw error
}

export async function discardReviewAd(item: ReviewAdItem): Promise<void> {
  const { error } = await supabase.rpc('rise_reviewad_review_discard', { p_message_id: item.id, p_preview_sha256: item.preview_sha256 })
  if (error) throw error
}

// The conversation draft card and the held bubble show the same ads in place of each "[ad image]" line. They do not
// carry image_meta, so every stored slot is asked for: the RPC returns only the assets this draft was staged with.
export const REVIEWAD_MODELS = ['rise_dm5_reviewad_v1', 'rise_dm5_reviewad_more_v1']
export const isReviewAdDraft = (m: { ai_model?: string | null }) => REVIEWAD_MODELS.includes(m.ai_model ?? '')
export const isAdLine = (s: string) => AD_LINES.includes(s.trim())
export type DraftAd = { url: string; sha256: string }

const draftAdCache = new Map<string, Promise<DraftAd[]>>()

/** The draft's ads in send order (its staged image list when known, else slot order), each digest-checked. */
export function fetchDraftAds(messageId: string, order?: readonly string[] | null): Promise<DraftAd[]> {
  const key = `${messageId}:${(order ?? []).join(',')}`
  const hit = draftAdCache.get(key)
  if (hit) return hit
  const p = (async () => {
    const got = await Promise.all([1, 2, 3].map(async i => {
      const { data, error } = await supabase.rpc('rise_reviewad_review_image', { p_message_id: messageId, p_i: i })
      if (error) throw error
      const row = data as { i?: number; sha256?: string; png_base64?: string } | null
      if (!row?.png_base64 || !row.sha256) return null
      const bytes = fromBase64(row.png_base64)
      if (PNG.some((v, j) => bytes[j] !== v) || await sha256Hex(bytes) !== row.sha256) throw new Error('An image does not match the draft.')
      return { i: row.i ?? i, sha256: row.sha256, bytes }
    }))
    const rows = got.filter((r): r is NonNullable<typeof r> => r !== null).sort((a, b) => a.i - b.i)
    const ordered = order?.length ? order.map(sha => rows.find(r => r.sha256 === sha)).filter((r): r is NonNullable<typeof r> => !!r) : rows
    return ordered.map(r => ({ url: URL.createObjectURL(new Blob([r.bytes], { type: 'image/png' })), sha256: r.sha256 }))
  })()
  draftAdCache.set(key, p)
  p.catch(() => draftAdCache.delete(key))
  return p
}

// Approve and Discard from the conversation draft card (Ivan 12-04: the card's generic approve was refused 5 times by
// the review-ad guard). The card goes through the same RPCs as the panel: the fingerprint comes from the review queue,
// the queue's text must equal the text on the card, and every image the RPC is told about must have been drawn on the
// card from bytes whose SHA-256 was checked here (markAdShown, called when the <img> loads).
const shownAds = new Map<string, Set<string>>()
export function markAdShown(messageId: string, sha256: string) {
  const s = shownAds.get(messageId) ?? new Set<string>()
  s.add(sha256)
  shownAds.set(messageId, s)
}

/** The panel and the conversation re-read when either side approves or discards one. */
export const REVIEWAD_CHANGED = 'rise-reviewad-changed'
const announce = () => { if (typeof window !== 'undefined') window.dispatchEvent(new Event(REVIEWAD_CHANGED)) }

const CHANGED = 'This draft changed or was already handled. Refresh.'
const TEXT_CHANGED = 'The draft changed after you opened it. Refresh and look again.'

type CardRow = { id: string; message_text: string }

async function queueItemFor(m: CardRow): Promise<ReviewAdItem> {
  const item = (await fetchReviewAdQueue()).find(r => r.id === m.id)
  if (!item) throw new Error(CHANGED)
  // The queue splits the stored text on the same "\n---\n" lines; joined back it is the stored text exactly.
  if (item.bubbles.join('\n---\n') !== m.message_text) throw new Error(TEXT_CHANGED)
  return item
}

export async function approveReviewAdDraft(m: CardRow): Promise<void> {
  const item = await queueItemFor(m)
  const shown = shownAds.get(m.id) ?? new Set<string>()
  if (!item.images.length || !item.images.every(sha => shown.has(sha))) throw new Error('Wait until every ad image shows on the draft, then approve.')
  await approveReviewAd(item, item.images.map(sha256 => ({ sha256 })))
  announce()
}

export async function discardReviewAdDraft(m: CardRow): Promise<void> {
  await discardReviewAd(await queueItemFor(m))
  announce()
}

/** The RPC's own sentence when it has one (they are written for Ivan), else a plain fallback. */
export function reviewAdErrorText(e: unknown): string {
  const msg = e instanceof Error ? e.message : e && typeof e === 'object' && typeof (e as { message?: unknown }).message === 'string' ? (e as { message: string }).message : ''
  if (/unauthorized/i.test(msg)) return 'This login cannot approve RISE review-ad DMs.'
  return msg.trim() || 'Not saved. Try again.'
}
