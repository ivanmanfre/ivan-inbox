// Ivan reply picker (2026-12-04, IVAN_REPLY_PICKER_V1): a worker writes a second reply (B) and the chance
// Ivan sends each one as written into outreach_draft_alternates, one row per held warm draft. The inbox
// reads the row and stamps only `chosen` (the table grants authenticated users update on chosen and
// chosen_at, nothing else). Sent and discarded are read later from outreach_messages, so only B is stamped.
import { supabase } from './supabase'

export type Probs = { A: number; B: number; none: number }
export type Alternate = { messageId: string; bText: string; probs: Probs; pick: 'A' | 'B' | 'none'; chosen: 'A' | 'B' | 'none' | null }

// "Leave it" shows at 70% and up (offline test 2026-12-04: 16 flagged, Ivan had left 13 alone).
export const LEAVE_IT_AT = 70

const pct = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : null)

export function toAlternate(r: { message_id: string; b_text: string | null; probs: unknown; pick: string | null; status: string; chosen: string | null } | null | undefined): Alternate | null {
  if (!r || r.status !== 'ready' || !r.b_text?.trim() || !r.probs || typeof r.probs !== 'object') return null
  const p = r.probs as Record<string, unknown>
  const A = pct(p.A), B = pct(p.B), none = pct(p.none)
  if (A === null || B === null || none === null) return null
  if (r.pick !== 'A' && r.pick !== 'B' && r.pick !== 'none') return null
  const chosen = r.chosen === 'A' || r.chosen === 'B' || r.chosen === 'none' ? r.chosen : null
  return { messageId: r.message_id, bText: r.b_text, probs: { A, B, none }, pick: r.pick, chosen }
}

export const chanceLine = (p: Probs) => `Chance you send it as written: this reply ${p.A}% · other reply ${p.B}% · no reply ${p.none}%`

export const leaveItLine = (p: Probs) => (p.none >= LEAVE_IT_AT ? `Probably no reply needed (${p.none}%). Discard if you agree.` : null)

export async function fetchAlternate(messageId: string): Promise<Alternate | null> {
  const { data, error } = await supabase.from('outreach_draft_alternates')
    .select('message_id,b_text,probs,pick,status,chosen').eq('message_id', messageId).maybeSingle()
  if (error) throw error
  return toAlternate(data)
}

export async function stampChosen(messageId: string, chosen: 'B' | null): Promise<void> {
  const { error } = await supabase.from('outreach_draft_alternates')
    .update({ chosen, chosen_at: chosen ? new Date().toISOString() : null }).eq('message_id', messageId)
  if (error) throw error
}
