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

export async function approveReviewAd(item: ReviewAdItem, ads: VerifiedAd[]): Promise<void> {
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
