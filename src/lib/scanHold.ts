import { supabase } from './supabase'

/** RISE Reply Drafter (uee9FUFHxdRrhjMB) stamps enrichment_data.scan_delivery_hold when someone said
 *  yes to the scan but the page failed the ship gate. Since 10-25 it stamps scan_owed instead: the scan is
 *  being built and repaired automatically, and the reply with the link drafts itself once it passes. */
export type ScanHold = { reason: string; url: string | null; owed?: boolean; correction?: boolean }

type Raw = { status?: string; reason?: string; report_url?: string | null }
type Review = { v?: number; notice?: string }

const REVIEW_PREFIX = 'COMPANY CORRECTION REVIEW: '

/** The drafter holds a turn that says the person changed company (enrichment_data.company_correction_review)
 *  while the first line of operator_note is still its notice. That hold wins over an older scan_owed stamp:
 *  on 12-11 a prospect said "Thanks" (read as a scan yes) and then "I no longer work there", and the pane kept
 *  saying the scan was in progress while the drafter had stopped. */
export function readScanHold(hold: Raw | null, owed: Raw | null, review: Review | null = null, note: string | null = null): ScanHold | null {
  const notice = String(note ?? '').split('\n', 1)[0]
  if (review?.v === 1 && review.notice && notice === review.notice && notice.startsWith(REVIEW_PREFIX))
    return { reason: notice.slice(REVIEW_PREFIX.length).trim(), url: null, correction: true }
  if (owed && owed.status) return { reason: String(owed.reason ?? '').split(' | ')[0], url: null, owed: true }
  if (!hold || hold.status !== 'needs_review') return null
  return { reason: String(hold.reason ?? '').split(' | ')[0].replace(/^Held:\s*/, ''), url: hold.report_url ?? null }
}

export async function fetchScanHold(prospectId: string): Promise<ScanHold | null> {
  const { data, error } = await supabase.from('outreach_prospects')
    .select('hold:enrichment_data->scan_delivery_hold,owed:enrichment_data->scan_owed,review:enrichment_data->company_correction_review,operator_note').eq('id', prospectId).single()
  if (error) throw error
  const d = data as { hold: Raw | null; owed: Raw | null; review: Review | null; operator_note: string | null }
  return readScanHold(d.hold, d.owed, d.review, d.operator_note)
}
