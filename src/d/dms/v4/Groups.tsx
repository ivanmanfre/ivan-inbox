// Grouped DMs chrome (seatGroups, Ivan 2026-12-01): four group tabs (Ivan · SwishDM · ARCH · RISE) and,
// inside a group with more than one seat, a chip row: All | Iván | Anna | Leah. Every chip carries its own
// seat's number; a group tab's number is the sum of its seats' "needs you" (the only thing ever added).
// Presentational: picks go through Dms()'s guarded navigator.
import { useLayoutEffect, useRef, type CSSProperties } from 'react'
import type { SeatNumbers } from '../../seats'
import { groupSum, type GroupDef, type SeatKey, type SeatPick } from '../../seatGroups'
import { Count } from '../../ui/Count'
import { useMotionLevel } from '../../../ds/motionLevel'
import type { DmSeatCount } from '../../counts/dmDrafts'
import type { Slice } from '../../counts/useFrameCounts'

const badge = (n: number | null | undefined, failed = false) => (
  <em className={`dx-badge ${n == null ? 'dx-badge-unk' : n ? 'dx-badge-hot' : 'dx-badge-zero'}`} aria-hidden="true" title={n == null && failed ? 'Could not read this count' : undefined}>
    {n == null ? '?' : <Count value={n} duration={480} />}
  </em>
)

const people = (g: GroupDef) => g.seats.map(s => s.name).join(', ')

export function GroupSeg({ groups, pick, setPick, needs, phone = false }: {
  groups: readonly GroupDef[]; pick: SeatPick; setPick: (p: SeatPick) => void; needs: SeatNumbers; phone?: boolean
}) {
  const level = useMotionLevel()
  const track = useRef<HTMLDivElement>(null)
  const previous = useRef(pick.group)
  useLayoutEffect(() => {
    if (previous.current !== pick.group && level !== 'off' && track.current) {
      track.current.classList.remove('dx-thumb-jump'); void track.current.offsetWidth; track.current.classList.add('dx-thumb-jump')
    }
    previous.current = pick.group
  }, [pick.group, level])
  const i = Math.max(0, groups.findIndex(g => g.key === pick.group))
  return (
    <div ref={track} className={`dx-seats dx-groups${phone ? ' dx-seats-phone' : ''}`} role="tablist" aria-label="Clients" data-groups={groups.map(g => g.key).join(' ')} style={{ '--i': i, '--seat-count': groups.length } as CSSProperties}>
      <span className="dx-seats-thumb" aria-hidden="true"><span /></span>
      {groups.map(g => {
        const n = groupSum(g, needs)
        const tip = `${g.label}: ${people(g)} · ${n == null ? 'needs you unknown' : `${n} need${n === 1 ? 's' : ''} you`}`
        return (
          <button key={g.key} type="button" role="tab" aria-selected={g.key === pick.group} data-group={g.key} className={`dm-sq dx-seat${g.key === pick.group ? ' dm-on' : ''}`}
            title={tip} aria-label={tip} onClick={() => setPick({ group: g.key, seat: 'all' })}>
            <b>{g.label}</b>
            {badge(n)}
          </button>
        )
      })}
    </div>
  )
}

/** The seats of the picked group. Nothing is drawn for a one-seat group (its name is the tab). */
export function SeatChips({ group, pick, setPick, byKey, ownersKnown, ownersFailed }: {
  group: GroupDef | null; pick: SeatPick; setPick: (p: SeatPick) => void
  byKey: Record<SeatKey, Slice<DmSeatCount>>; ownersKnown: boolean; ownersFailed: boolean
}) {
  if (!group || group.seats.length < 2) return null
  const total = group.seats.reduce<number | null>((a, s) => { const v = byKey[s.key]?.value?.needs; return a == null || v == null ? null : a + v }, 0)
  const chip = (id: SeatKey | 'all', label: string, n: number | null, title: string, failed = false) => (
    <button key={id} type="button" role="tab" aria-selected={pick.seat === id} data-chip={id} className={`dx-chip${pick.seat === id ? ' dx-chip-on' : ''}`}
      title={title} aria-label={title} onClick={() => setPick({ group: group.key, seat: id })}>
      <span>{label}</span>{badge(n, failed)}
    </button>
  )
  return (
    <div className="dx-chips" role="tablist" aria-label={`${group.label} seats`} data-group={group.key}>
      {chip('all', 'All', total, `All of ${group.label}: ${people(group)}`)}
      {group.seats.map(s => {
        const sl = byKey[s.key]
        const n = sl?.value?.needs ?? null
        const why = n == null ? (ownersFailed && !ownersKnown ? 'could not read which conversations are whose' : 'reading') : `${n} need${n === 1 ? 's' : ''} you`
        return chip(s.key, s.name, n, `${s.full} · ${why}${sl?.value ? ` · ${sl.value.drafts} drafted` : ''}`, Boolean(sl?.failed))
      })}
    </div>
  )
}
