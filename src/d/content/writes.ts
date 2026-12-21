import { supabase } from '../../lib/supabase'
import { setScheduleDateAt, type ContentDraft } from '../../lib/content'
import { SCHEDULABLE, canSchedule, isPastSchedule } from './model'

// Changing a live schedule must also retime the publisher queue.
// Only the initial arm writes the draft directly, with an exact revision filter.
type ScheduleReview = Pick<ContentDraft, 'id' | 'client_id' | 'status' | 'published_at' | 'scheduled_at' | 'updated_at'>
export async function scheduleGuarded(id: string, scheduledAtIso: string, reviewed: ScheduleReview,
  onReceipt?: (row: ScheduleReview) => void): Promise<string> {
  if (!Number.isFinite(Date.parse(scheduledAtIso))) throw new Error('Pick a valid time.')
  if (isPastSchedule(scheduledAtIso)) throw new Error('That time has already passed. Pick a later time.')
  if (!reviewed?.updated_at || reviewed.id !== id || reviewed.client_id !== null || !canSchedule(reviewed)) {
    throw new Error('Not scheduled. Refresh the draft and review its current status first.')
  }
  if (reviewed.status === 'scheduled') {
    return setScheduleDateAt(id, scheduledAtIso, {
      lane: 'ivan', expectedDate: reviewed.scheduled_at, expectedVersion: reviewed.updated_at, onReceipt,
    })
  }
  let write = supabase.from('carousel_drafts')
    .update({ status: 'scheduled', scheduled_at: scheduledAtIso })
    .eq('id', id).is('client_id', null)
    .in('status', [...SCHEDULABLE]).is('published_at', null)
    .eq('updated_at', reviewed.updated_at).eq('status', reviewed.status)
  write = reviewed.scheduled_at === null ? write.is('scheduled_at', null) : write.eq('scheduled_at', reviewed.scheduled_at)
  const { data, error, status } = await write.select('id, client_id, status, published_at, scheduled_at, updated_at').abortSignal(AbortSignal.timeout(12000))
  if (status === 0 || status >= 500 || (!error && !Array.isArray(data))) throw new Error('Couldn’t confirm the schedule.')
  if (error) throw error
  if (!data || data.length === 0) {
    throw new Error('Not scheduled. This draft changed since you reviewed it. Check its current copy and date.')
  }
  const row = data[0]
  if (data.length !== 1 || row?.id !== id || row.client_id !== null || row.status !== 'scheduled' || row.published_at !== null ||
      typeof row.updated_at !== 'string' || !Number.isFinite(Date.parse(row.updated_at)) || row.updated_at === reviewed.updated_at || !row.scheduled_at || !Number.isFinite(Date.parse(row.scheduled_at))) {
    throw new Error('Couldn’t confirm the schedule.')
  }
  onReceipt?.(row)
  return row.scheduled_at
}

/**
 * GOING STALE (review 2026-11-06 #30): Archive for an undated review draft of Ivan's seat. Nothing is deleted, the
 * row only moves to 'archived'. The filter refuses a draft that moved on since it loaded (dated, approved,
 * published); an empty `.select()` is that refusal. Called once the Undo window has passed (decisions.ts).
 */
export async function archiveStaleDraft(id: string): Promise<void> {
  const { data, error } = await supabase.from('carousel_drafts')
    .update({ status: 'archived' })
    .eq('id', id).is('client_id', null).eq('status', 'review')
    .is('published_at', null).is('scheduled_at', null)
    .select('id')
  if (error) throw error
  if (!data || data.length === 0) throw new Error('Not archived: this draft changed since it loaded.')
}
