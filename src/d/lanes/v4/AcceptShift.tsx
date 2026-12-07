/* Acceptance and posters, per seat: the Mac menu's Accept 3d / Posters / Accept 7d columns on the phone and the web.
   Read-only (operator_menu_seat_activity). An arrow and a colour appear only on a real change (acceptShift.ts). */
import { Failed } from '../../ui/states'
import { useRetryRead } from '../useRead'
import {
  acceptPct, arrow, changeLine, changeShift, fetchSeatActivity, posterLine, posterPct, recentPct, recentShift, usualPct,
  type SeatActivity, type Shift,
} from '../acceptShift'

const tone = (x: Shift) => (x < 0 ? 'dl4-acc-down' : x > 0 ? 'dl4-acc-up' : undefined)

function Cell({ label, value, shift, sub }: { label: string; value: number | null; shift?: Shift; sub?: string | null }) {
  const x = shift ?? 0
  return (
    <div className="dl4-acc-cell">
      <small>{label}</small>
      <b className={tone(x)}>{value == null ? '—' : `${value}%`}{x !== 0 && <span aria-label={x > 0 ? ' up' : ' down'}> {arrow(x)}</span>}</b>
      {sub && <span className="dl4-acc-sub">{sub}</span>}
    </div>
  )
}

export function AcceptRow({ name, s }: { name: string; s: SeatActivity }) {
  const usual = usualPct(s)
  const posters = posterPct(s)
  const lines = [posterLine(s), changeLine(s)].filter((l): l is string => l != null)
  return (
    <li className="dl4-acc-row" data-acc-seat={s.seat_key}>
      <span className="dl4-acc-name">{name}</span>
      <Cell label="Accept 3d" value={recentPct(s)} shift={recentShift(s)} sub={usual != null ? `usual ${usual}%` : null} />
      <Cell label="Posters" value={posters} sub={posters == null ? (s.poster_checked ? `${s.poster_checked} checked` : 'none checked') : null} />
      <Cell label="Accept 7d" value={acceptPct(s)} shift={changeShift(s)} />
      {lines.length > 0 && <p className="dl4-acc-lines">{lines.map(l => <span key={l}>{l}</span>)}</p>}
    </li>
  )
}

export function AcceptShift({ seats }: { seats: { key: string; name: string }[] }) {
  const [read, retry] = useRetryRead(fetchSeatActivity, 'operator_menu_seat_activity')
  if (seats.length === 0) return null
  return (
    <section className="dl4-seat dl4-acc" data-band="accept-shift" aria-label="Acceptance and posters">
      <h2 className="dl4-more-head">Acceptance and posters</h2>
      {read.kind === 'failed' ? <Failed compact what="acceptance" detail={read.message} onRetry={retry} />
        : read.kind === 'loading' ? <p className="dl4-acc-wait"><span className="ols-skeleton" aria-label="Reading acceptance" /></p>
        : <ul className="dl4-acc-rows">
            {seats.map(x => {
              const s = read.data.find(r => r.seat_key === x.key)
              return s ? <AcceptRow key={x.key} name={x.name} s={s} /> : null
            })}
          </ul>}
      <p className="dl4-acc-note">Accept 3d: accepted within 24h of invites sent 1-4 days ago, ↑ or ↓ against the seat's usual. Posters: invitees who posted in the 30 days before the invite. Accept 7d: accepted within 72h, invites 3-10 days old, ↑ or ↓ against the 30 days before the seat's last change.</p>
    </section>
  )
}
