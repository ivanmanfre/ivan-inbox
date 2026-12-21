import { useRef, useState } from 'react'
import { setScheduleDateAt, type DateSnapshot } from '../../../lib/content'
import { moveSlotWeek, planDay, type PlanRead } from '../../../lib/contentPlan'
import { useToast } from '../../ui/toast'
import { dayIn, hmIn } from '../laneTime'
import { ACCT_NAME, tzOf, type PlanItem } from './planBrain'
import { moveError, moveKey, moveNeedsRefresh, type DropPlan } from './planDrag'

type Move = Exclude<DropPlan, { kind: 'none' }>
type Hold = { version: string; writing: boolean; recheck?: PlanRead }

// The panel, Weeks and Undo share the same lock. Keep it through a failed or
// stale automatic refresh. An explicit Check again starts a read, never a write.
export function usePlanMoveLocks() {
  const [held, setHeld] = useState(new Map<string, Hold>())
  const current = useRef(held)
  function mark(key: string, value?: Hold) {
    const next = new Map(current.current)
    if (value) next.set(key, value)
    else next.delete(key)
    current.current = next
    setHeld(next)
  }
  return { held, current, mark }
}
export type PlanMoveLocks = ReturnType<typeof usePlanMoveLocks>

function blocked(hold: Hold | undefined, revision: string, read: PlanRead) {
  if (hold?.writing) return 'Saving this move. Please wait.'
  if (hold?.version === revision && (!hold.recheck || hold.recheck === read)) return 'Check the latest plan before moving this post again.'
  return null
}

export function usePlanMoves(read: PlanRead, onChanged: (() => void) | undefined, shared?: PlanMoveLocks) {
  const local = usePlanMoveLocks()
  const { held, current, mark } = shared ?? local
  const toast = useToast()
  const acct = read.account, tz = tzOf(read)
  const keyOf = (it: PlanItem) => acct + ':' + it.key
  const waiting = (it: PlanItem) => blocked(held.get(keyOf(it)), moveKey(it), read)
  const check = (it: PlanItem) => {
    const key = keyOf(it), guard = current.current.get(key)
    if (guard?.writing) return
    if (guard) mark(key, { ...guard, recheck: read })
    onChanged?.()
  }
  const time = (at: string) => `${planDay(dayIn(at, tz.name))} · ${hmIn(at, tz.name)} ${tz.label}`
  const week = (at: string) => planDay(at).replace(/^\w+ /, '')

  async function move(it: PlanItem, p: Move, drag: boolean, undo?: DateSnapshot | string): Promise<boolean> {
    const key = keyOf(it)
    const version = moveKey(it, typeof undo === 'object' ? undo.updated_at : undo && p.kind === 'slot' ? p.week : undefined)
    if (blocked(current.current.get(key), version, read)) return false
    mark(key, { version, writing: true })
    const id = drag ? 'pl2-drop' : undefined
    const verb = drag ? 'plan-drag-undo' : 'plan-move-undo'
    try {
      if (p.kind === 'post') {
        let receipt: DateSnapshot | undefined
        const stored = await setScheduleDateAt(p.draftId, undo ? p.prev : p.when, typeof undo === 'object'
          ? { lane: acct, draft: undo }
          : { lane: acct, expectedDate: p.prev, expectedVersion: p.version, onReceipt: row => { receipt = row } })
        const after = receipt
        toast.show({
          id, message: `${undo ? 'Put back on' : 'Moved to'} ${time(stored)}.`,
          sub: !undo && dayIn(stored, tz.name) !== dayIn(p.when, tz.name) ? 'The database stored a different day.'
            : !undo && hmIn(p.when, tz.name) !== hmIn(p.prev, tz.name) ? 'Its time already went by today, so it posts in an hour.' : ACCT_NAME[acct],
          action: !after ? undefined : { label: 'Undo', verb, run: () => { void move(it, p, drag, after) } },
        })
      } else {
        const result = await moveSlotWeek(p.slotId, typeof undo === 'string' ? undo : p.week)
        toast.show({
          id, message: `${undo ? 'Put back in' : 'Moved to'} the week of ${week(result.to_week)}.`,
          sub: drag && !undo ? 'It gets its day when you approve it.' : ACCT_NAME[acct],
          action: undo ? undefined : { label: 'Undo', verb, run: () => { void move(it, p, drag, result.from_week || p.from) } },
        })
      }
    } catch (e) {
      const refresh = !!undo || moveNeedsRefresh(e)
      mark(key, refresh ? { version, writing: false } : undefined)
      toast.show({ id, message: moveError(e), tone: 'failed' })
      if (refresh) onChanged?.()
      return false
    }
    mark(key, { version, writing: false })
    onChanged?.()
    return true
  }
  return { move, waiting, check, busy: (it: PlanItem) => !!held.get(keyOf(it))?.writing }
}
