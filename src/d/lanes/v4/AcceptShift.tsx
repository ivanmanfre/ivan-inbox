/* Acceptance and posters, per seat: the Mac menu's Accept 3d / Posters / Accept 7d columns on the phone and the web.
   Read-only (operator_menu_seat_activity, or preloaded instantaneously via lanes_live_bundle_v1).
   An arrow and a colour appear only on a real change (acceptShift.ts). */
import { useState } from 'react'
import { Failed } from '../../ui/states'
import { useRetryRead } from '../useRead'
import type { Slot } from '../useLanesData'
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

export function AcceptShift({
  seats,
  preloaded,
  onRetry,
  compact = false,
}: {
  seats: { key: string; name: string }[]
  preloaded?: Slot<SeatActivity[]>
  onRetry?: () => void
  compact?: boolean
}) {
  const [showHelp, setShowHelp] = useState(false)
  const useLiveFetch = preloaded === undefined
  const [read, retryLocal] = useRetryRead(useLiveFetch ? fetchSeatActivity : null, 'operator_menu_seat_activity')
  if (seats.length === 0) return null

  const state: { kind: 'loading' } | { kind: 'failed'; message: string } | { kind: 'ready'; data: SeatActivity[] } =
    preloaded !== undefined
      ? preloaded.value
        ? { kind: 'ready', data: preloaded.value }
        : preloaded.failed
          ? { kind: 'failed', message: preloaded.failed }
          : { kind: 'loading' }
      : read

  const retry = onRetry ?? retryLocal

  return (
    <section className={`dl4-seat dl4-acc${compact ? ' dl4-acc-compact' : ''}`} data-band="accept-shift" aria-label="Acceptance and posters">
      <div className="dl4-acc-head">
        <h2 className="dl4-more-head">Acceptance and posters</h2>
        <button
          type="button"
          className="dl5-info-btn"
          aria-expanded={showHelp}
          onClick={() => setShowHelp(v => !v)}
          title="How Accept 3d, Posters, and Accept 7d are calculated"
        >
          {showHelp ? 'Hide definitions' : 'How it’s measured'}
        </button>
      </div>
      {showHelp && (
        <p className="dl4-acc-note">Accept 3d: accepted within 24h of invites sent 1-4 days ago, ↑ or ↓ against the seat's usual. Posters: invitees who posted in the 30 days before the invite. Accept 7d: accepted within 72h, invites 3-10 days old, ↑ or ↓ against the 30 days before the seat's last change.</p>
      )}
      {state.kind === 'failed' ? <Failed compact what="acceptance" detail={state.message} onRetry={retry} />
        : state.kind === 'loading' ? <p className="dl4-acc-wait"><span className="ols-skeleton" aria-label="Reading acceptance" /></p>
        : <ul className="dl4-acc-rows">
            {seats.map(x => {
              const s = state.data.find(r => r.seat_key === x.key)
              return s ? <AcceptRow key={x.key} name={x.name} s={s} /> : null
            })}
          </ul>}
    </section>
  )
}
