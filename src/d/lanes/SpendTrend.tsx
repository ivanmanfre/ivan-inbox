import { useEffect, useState } from 'react'
import { relAge } from '../../lib/money'
import { fetchSpendTrend, orderedLanes, SPEND_LANE_NAME, type SpendLane, type SpendTrend as Feed } from './spendTrendData'
import './spendTrend.css'

export const spendUsd = (n: number) => n > 0 && n < 0.005 ? '<$0.01' : `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const signedUsd = (n: number) => `${n > 0 ? '+' : n < 0 ? '-' : ''}${spendUsd(Math.abs(n))}`
const dow = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' })

function Change({ title, cur, prev, delta, pct }: { title: string; cur: number; prev: number; delta: number; pct: number | null }) {
  const dir = delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat'
  const arrow = dir === 'up' ? '▲' : dir === 'down' ? '▼' : '–'
  const big = pct === null ? (prev === 0 && cur > 0 ? 'new' : 'n/a') : `${Math.abs(pct).toLocaleString('en-US', { maximumFractionDigits: 1 })}%`
  return <div className="dl-sp-chg" data-dir={dir}>
    <span className="dl-sp-k">{title}</span>
    <b>{pct === null && big === 'n/a' ? 'n/a' : <>{arrow} {dir === 'down' ? 'down' : dir === 'up' ? 'up' : 'flat'} {big}</>}</b>
    <span className="dl-sp-sub">{spendUsd(cur)} vs {spendUsd(prev)} · {signedUsd(delta)}</span>
  </div>
}

function Bars({ l }: { l: SpendLane }) {
  const max = Math.max(...l.days.map(d => d.usd), 0.0001)
  return <div className="dl-sp-bars" role="img" aria-label={`Last 7 days: ${l.days.map(d => `${dow(d.day)} ${spendUsd(d.usd)}`).join(', ')}`}>
    {l.days.map(d => <i key={d.day} title={`${d.day} UTC ${spendUsd(d.usd)}`} style={{ height: `${Math.max(d.usd / max * 100, d.usd > 0 ? 6 : 2)}%` }} />)}
  </div>
}

function LaneRow({ l, mtdDays }: { l: SpendLane; mtdDays: number }) {
  const name = SPEND_LANE_NAME[l.lane] ?? l.lane
  return <div className="dl-sp-row" data-lane={l.lane}>
    <div className="dl-sp-top">
      <b className="dl-sp-name">{name}</b>
      <div className="dl-sp-now"><span className="dl-sp-k">Yesterday</span><strong>{spendUsd(l.yesterday)}</strong></div>
      <div className="dl-sp-now"><span className="dl-sp-k">Today so far</span><strong>{spendUsd(l.today)}</strong></div>
      <Bars l={l} />
    </div>
    <div className="dl-sp-chgs">
      <Change title="Week vs last week" cur={l.last7} prev={l.prev7} delta={l.last7_delta} pct={l.last7_pct} />
      {mtdDays > 0
        ? <Change title={`Month vs last month (${mtdDays}d)`} cur={l.mtd} prev={l.mtd_prev} delta={l.mtd_delta} pct={l.mtd_pct} />
        : <div className="dl-sp-chg"><span className="dl-sp-k">Month vs last month</span><b>n/a</b><span className="dl-sp-sub">no full day yet this month</span></div>}
      <Change title="30 days vs prior 30" cur={l.last30} prev={l.prev30} delta={l.last30_delta} pct={l.last30_pct} />
    </div>
  </div>
}

export function SpendTrend() {
  const [state, setState] = useState<{ feed: Feed | null; loadedAt: number | null; error: string | null; reading: boolean }>({ feed: null, loadedAt: null, error: null, reading: true })
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let live = true
    let current: AbortController | null = null
    let sequence = 0
    const refresh = () => {
      if (document.visibilityState === 'hidden') return
      current?.abort()
      const controller = new AbortController()
      current = controller
      const mine = ++sequence
      setState(p => ({ ...p, reading: true }))
      fetchSpendTrend(controller.signal).then(feed => {
        if (live && mine === sequence) { setState({ feed, loadedAt: Date.now(), error: null, reading: false }) }
      }).catch(error => {
        if (live && mine === sequence && !controller.signal.aborted) setState(p => ({ ...p, error: error instanceof Error ? error.message : 'Spend read failed', reading: false }))
      })
    }
    refresh()
    const interval = window.setInterval(refresh, 120000)
    const visible = () => { if (document.visibilityState === 'visible') refresh() }
    document.addEventListener('visibilitychange', visible)
    return () => { live = false; current?.abort(); window.clearInterval(interval); document.removeEventListener('visibilitychange', visible) }
  }, [retry])
  const { feed } = state
  return <div className="dl-sp">
    <p className="dl-sp-note">Days are UTC. Today is partial, so week and month changes use complete days only. Scraper spend (Apify and HarvestAPI) by who it is attributed to; Unassigned is spend no client could be tied to.</p>
    {state.error && <p className="dl-sp-error" role="alert">Spend read failed: {state.error}. {feed ? 'Last good read remains visible.' : 'Nothing to show yet.'} <button type="button" onClick={() => setRetry(v => v + 1)}>Retry</button></p>}
    {!feed ? <p className="dl-sp-empty" role="status">{state.reading ? 'Reading spend…' : 'Spend unavailable.'}</p> : <>
      <div className="dl-sp-list">{orderedLanes(feed).map(l => <LaneRow key={l.lane} l={l} mtdDays={feed.mtd_days} />)}</div>
      <p className="dl-sp-read">Read {state.loadedAt ? relAge(new Date(state.loadedAt).toISOString()) : 'unknown'} · through {feed.as_of} UTC{state.reading ? ' · refreshing' : ''}</p>
    </>}
  </div>
}
