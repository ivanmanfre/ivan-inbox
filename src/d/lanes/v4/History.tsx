import { fetchDayLedgerStrict } from '../../../lib/kpis'
import { fetchSeatRollups, type SeatScope } from '../../../lib/sends'
import type { SeatKey } from '../../seatGroups'
import type { BandCtx } from '../bandCells'
import type { Seat } from '../../seats'
import { seriesOf, type Bar } from '../model'
import { accSeries } from '../Trend'
import { useRead } from '../useRead'
import { DateRates } from '../DateRates'
import { Skeleton } from '../../ui/states'

function Line({ label, bars }: { label: string; bars: Bar[] }) {
  const known = bars.filter(b => b.v != null), max = Math.max(1, ...known.map(b => b.v!))
  const today = bars.find(b => b.today)?.v
  return <div className="dl4-history-line"><b>{label}</b><div className="dl4-history-bars">{bars.map(b => <button key={b.day} type="button" title={`${b.day}: ${b.v ?? 'no reading'}`} aria-label={`${label}, ${b.day}: ${b.v ?? 'no reading'}`} className={b.today ? 'dl4-now' : undefined}>
    <i className={b.v == null ? 'dl4-nil' : undefined} style={{ height: `${b.v == null ? 2 : b.v > 0 ? Math.max(3,b.v / max * 100) : 0}%` }} />
  </button>)}</div><small>today {today ?? '?'} · 14d {known.length ? known.reduce((a, b) => a + b.v!, 0) : '?'}</small></div>
}
/** `scope`: one LinkedIn seat of a split client: the monitor's series for that seat's account (cc03 keys it by seat)
 *  and that seat's own accepted count (operator_seat_send_rollups). */
export function History({ seat, ctx, scope }: { seat: Seat; ctx: BandCtx; scope?: SeatScope }) {
  const ledger = useRead(scope ? async () => (await fetchSeatRollups(scope.seatKey)).ledger : fetchDayLedgerStrict, scope ? `ledger:${scope.seatKey}` : 'ledger')
  const p = ctx.d.cc.value
  const key: SeatKey = (scope?.seatKey as SeatKey | undefined) ?? seat
  const inv = seriesOf(p, key, ctx.now, 'invitation')
  return <section className="dl4-panel dl4-history" data-bx-block><h2>Last 14 days <small>all account activity</small></h2>
    {!p ? ctx.d.cc.failed ? <p>The send monitor could not be read.</p> : <Skeleton lines={4} /> : <>
      <Line label="Invites sent" bars={inv} />
      <Line label="Accepted" bars={accSeries(ledger.kind === 'ready' ? ledger.data : null, seat, inv)} />
      <Line label="DMs sent" bars={seriesOf(p, key, ctx.now, 'dm')} />
      <Line label="Replied" bars={seriesOf(p, key, ctx.now, 'dm', 'replies_people')} />
    </>}
  </section>
}
export function Rates({ seat, ctx }: { seat: Seat; ctx: BandCtx }) {
  return <DateRates seat={seat} range={ctx.range} now={ctx.now} />
}
