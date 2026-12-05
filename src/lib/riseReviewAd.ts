// RISE review-ad drafts (DM5 and "the other 2"): each "[ad image]" bubble shows the stored ad, read through
// rise_reviewad_review_image and checked against its SHA-256 and PNG header. These drafts are approved and discarded
// like any other draft (Ivan 12-05: "should just be normal"); the rise_reviewad_approval_guard trigger checks the
// row server-side and stamps the receipt.
import { supabase } from './supabase'

export const AD_LINES = ['[ad image]', '[ad image 2]', '[ad image 3]']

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

// The conversation draft card and the held bubble show the ads in place of each "[ad image]" line. Every stored slot
// is asked for: the RPC returns only the assets this draft was staged with.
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
