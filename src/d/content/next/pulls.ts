import { useSyncExternalStore } from 'react'
import type { PullTarget } from '../../../lib/contentNext'
import { currentUserId } from '../../../lib/swr'

// A pull can remove its own row before the RPC answers. Keep its status outside
// that row, and save only identifiers and the slot in this user's tab. Closing
// the page mid-request also leaves an unconfirmed action, never a write to replay.
export type Pull = PullTarget & { owner: string | null; state: 'pending' | 'uncertain' | 'confirmed' }
const byOwner = new Map<string | null, Pull[]>()
const listeners = new Set<() => void>()
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }
const storageKey = (owner: string) => 'content-next-pulls:' + owner

function read(owner: string | null): Pull[] {
  const cached = byOwner.get(owner)
  if (cached) return cached
  const pulls: Pull[] = []
  if (owner) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey(owner)) ?? '[]')
      if (Array.isArray(saved)) for (const p of saved) {
        if (typeof p?.draft_id === 'string' && typeof p.queue_id === 'string' &&
            typeof p.slot_at === 'string' && Number.isFinite(Date.parse(p.slot_at))) {
          pulls.push({ owner, draft_id: p.draft_id, queue_id: p.queue_id, slot_at: p.slot_at, state: 'uncertain' })
        }
      }
    } catch { /* Memory still covers navigation in private browsing. */ }
  }
  byOwner.set(owner, pulls)
  return pulls
}

function publish(owner: string | null, pulls: Pull[]) {
  byOwner.set(owner, pulls)
  if (owner) {
    try {
      const saved = pulls.filter(p => p.state !== 'confirmed').map(({ draft_id, queue_id, slot_at }) => ({ draft_id, queue_id, slot_at }))
      if (saved.length) sessionStorage.setItem(storageKey(owner), JSON.stringify(saved))
      else sessionStorage.removeItem(storageKey(owner))
    } catch { /* Keep the warning in memory when tab storage is unavailable. */ }
  }
  for (const listener of listeners) listener()
}

const snapshot = () => read(currentUserId())
export const useNextPulls = () => useSyncExternalStore(subscribe, snapshot, snapshot)

export function startPull({ draft_id, queue_id, slot_at }: PullTarget, owner: string | null): Pull | null {
  const pulls = read(owner)
  if (owner !== currentUserId() || pulls.some(p => p.draft_id === draft_id)) return null
  const attempt: Pull = { owner, draft_id, queue_id, slot_at, state: 'pending' }
  publish(owner, [...pulls, attempt])
  return attempt
}

export function settlePull(attempt: Pull, state: 'uncertain' | 'confirmed' | 'clear') {
  const pulls = read(attempt.owner)
  if (!pulls.includes(attempt)) return
  const next = pulls.filter(p => p !== attempt)
  if (state !== 'clear') next.push({ ...attempt, state })
  publish(attempt.owner, next)
}

// A stale or failed post-write read must not re-enable an already cancelled slot.
export function clearConfirmedPulls(posts: readonly PullTarget[]) {
  const pulls = snapshot()
  const next = pulls.filter(p => p.state !== 'confirmed' || posts.some(row => row.queue_id === p.queue_id && row.slot_at === p.slot_at))
  if (next.length !== pulls.length) publish(currentUserId(), next)
}

export function resetPullsForTest() { byOwner.clear() }
