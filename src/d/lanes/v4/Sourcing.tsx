import { useEffect, useState } from 'react'
import { supabase } from '../../../lib/supabase'
import './sourcing.css'
import { AuthorYield } from './AuthorYield'

const names: Record<string,string> = { risedtc:'RISE', swishdm:'SwishDM', ivan:'Ivan’s team' }
const senders: Record<string,string> = { risedtc:'Mattan', swishdm:'Jonathan', swishdm_zeke:'Zeke', ivan:'Ivan', anna:'Anna', leah:'Leah' }
type Seat = {seat:string, sent:number, goal:number, ceiling:number, enabled:boolean, needed_today:number, pause_until?:string}
type Quality = {src:string, c7:number,n7:number,p21:number,n21:number,b60:number,n60:number}
export type Summary = {
  client:string, at:string, expires:string, next:string, action:string, reason:string, mode:string, warning:boolean,
  sent:number, goal:number, ceiling:number, gap:number, need:number, seats:Seat[], sources:Record<string,number>,
  quality:Quality[], quality_at:string, exception_until?:string, daily:number, weekly:number, monthly:number, fixed?:number,
  forecast?:{low?:number,high?:number,basis:string,active:number,weeks:number,uncertain:boolean}
  ordinary_review?:string[], weekday_target?:number, warm_remaining?:number, backup_reliance?:boolean, shadow_room?:number, peak?:number
  stock:{warm:number,backups?:number,pending:number,provider?:string},
  verification?:{checked?:string,ok:boolean,closed:number,historical_pending:number,historical_held:number}
  checks?:{weekdays:number, weekend:boolean}, exceptions?:boolean, enforce?:boolean,
  quality_pass?:boolean, route_ready?:boolean, batch_feasible?:boolean, free_exhausted?:boolean
  spend:{legacy_usd?:number,legacy_count?:number,day:number, week:number, month:number, held?:number, old?:number, outside?:number, label?:string, breakdown?:Record<string,number>}
}
const time = (stamp:string) => new Date(stamp).toLocaleTimeString([], { hour:'2-digit', minute:'2-digit' })
const cash = (n?:number) => Number.isFinite(n) ? '$'+n!.toFixed(2) : '—'
const rate = (x:number,n:number) => n ? (100*x/n).toFixed(1)+'% ('+x+'/'+n+')' : '—'
const stale = (row:Summary, now:number) => !(Date.parse(row.expires)>now) || Date.parse(row.at)>now+60000

const verified = (v:Summary['verification'],now:number) => {
  const age=now-Date.parse(v?.checked ?? '')
  return v?.ok && age>=0 && age<=660000
}

export function SourcingRows({rows,now,failed,onSpend}:{rows:Summary[],now:number,failed:boolean,onSpend?:()=>void}) {
  const attention = rows.filter(r=>failed || stale(r,now) || (r.verification && !verified(r.verification,now)) || r.warning || r.spend?.old || r.backup_reliance || r.exception_until)
  return <details className="dl4-sourcing dl4-panel">
    <summary>Sourcing <span className={attention.length || failed ? 'attention' : ''}>
      {failed ? 'Update unavailable' : !rows.length ? 'No recent snapshot' : attention.length ?
        attention.map(r=>names[r.client]).join(' · ')+' · check' : 'Up to date'}
    </span></summary>
    {rows.map(r=><article key={r.client}>
      <header><b>{names[r.client]}</b><span>{r.mode} · {time(r.at)}</span></header>
      {failed || stale(r,now) || r.action==='error' ? <p className="attention">Snapshot unavailable or stale. Last check {time(r.at)}.</p> : <>
        <div className="src-metrics">
          <div><small>Weekly invites</small><b>{r.sent} / {r.goal}</b></div>
          <div><small>Reachable at most</small><b>{r.ceiling}</b></div>
          <div><small>Warm ready / need</small><b>{r.stock.warm} / {r.need}</b></div>
          <div><small>Warm gap</small><b>{r.gap}</b></div>
        </div>
        <div className="src-track"><i style={{width:100*r.sent/Math.max(r.goal,1)+'%'}}/><i style={{width:100*(r.ceiling-r.sent)/Math.max(r.goal,1)+'%'}}/></div>
        {r.forecast && <p>{r.forecast.uncertain ? 'Too little history for a range' :
          <b>Weekly range {r.forecast.low}–{r.forecast.high}</b>} · {r.forecast.basis} · {r.forecast.active} of {r.forecast.weeks} prior weeks active</p>}
        {r.warm_remaining!=null && <p>Weekday target {r.weekday_target} · {r.warm_remaining} short of an all-post week{r.backup_reliance && <span className="attention"> · Backups above 10%</span>}</p>}
        <p><b>{r.action}</b> · {r.reason} · next {time(r.next)}</p>
        <p>Pending {r.stock.pending} · Backups {r.stock.backups ?? '—'}{r.stock.provider && ' · '+r.stock.provider.replaceAll('_',' ')}</p>
        <p>Day {cash(r.spend.day)} · 7 days {cash(r.spend.week)} · 30 days {cash(r.spend.month)}</p>
        {r.spend.label && <small>{r.spend.label}</small>}
        {r.client==='risedtc' && <p className={r.spend.old?'attention':''}>Tracked costs above · {cash(r.spend.held)} reserved · {r.spend.old} old holds · fixed costs {cash(r.fixed)}</p>}
        {r.client==='risedtc' && r.shadow_room!=null && <p>24h including holds {cash(r.spend.day+(r.spend.held??0))} · Ordinary room, at most {cash(r.shadow_room)}</p>}
        {r.exception_until && <p className="attention">Extra allowance until {time(r.exception_until)}</p>}
        {r.client==='risedtc' && <AuthorYield/>}
        <details><summary>Senders, sources and outcomes</summary>
          {r.seats.map(s=><p key={s.seat}><b>{senders[s.seat]}</b> {s.sent}/{s.goal} · ceiling {s.ceiling} · {!s.enabled || s.pause_until ? 'Paused' : s.needed_today+' needed today to reach ceiling'}</p>)}
          <p>Sent this week · {Object.entries(r.sources).map(([k,v])=>k.replaceAll('_',' ')+' '+v).join(' · ') || 'None'}</p>
          {r.daily!=null && <p>{r.mode==='observation'?'Proposed limits':'Limits'} · {cash(r.daily)} daily · {cash(r.weekly)} weekly{r.monthly!=null && <> · {cash(r.monthly)} over 30 days</>}{r.peak!=null && r.peak>r.daily && <> · {cash(r.peak)} exceptional day</>}</p>}
          {!!r.ordinary_review?.length && <p>Before activation · {r.ordinary_review.join(' · ')}</p>}
          {r.client==='risedtc' && r.checks && <>
            {r.verification && <>
              {verified(r.verification,now)
                ? <p>Variable costs checked at {time(r.verification.checked!)} · {r.verification.closed} Apify receipts matched · Direct costs from usage logs</p>
                : <p className="attention">Variable costs unverified · Automatic increases blocked</p>}
              {r.verification.historical_pending>0 && <p>Included in reserves · {cash(r.verification.historical_held)} for {r.verification.historical_pending} older provider estimates</p>}
            </>}
            <p>Observation · {Math.min(r.checks.weekdays,3)}/3 weekdays · {r.checks.weekend?'Weekend complete':'Full weekend pending'}</p>
            <p>Exceptional spending {r.exceptions?'enabled':'off'} · {r.quality_pass && r.route_ready?'Quality and cost verified':'Quality and cost evidence pending'} · {r.free_exhausted?'Free sources checked':'Free sources pending'} · {r.batch_feasible?'Batch verified':'Batch check pending'}</p>
            {r.spend.legacy_usd!=null && r.spend.legacy_usd>0 && <p>Historical estimate · {cash(r.spend.legacy_usd)} across {r.spend.legacy_count} old requests at maximum cost. Outside the last 30 days.</p>}
            {r.spend.outside!=null && <p>Included in 30 days · {cash(r.spend.outside)} outside the main reservation system</p>}
          </>}
          {r.spend.breakdown && <p>30-day costs · {Object.entries(r.spend.breakdown).map(([k,v])=>k+' '+cash(v)).join(' · ')}</p>}
          <small>Mature 30-day cohorts · {new Date(r.quality_at).toLocaleDateString()}</small>
          {r.quality.map(q=><p key={q.src}>{q.src} · Connected 7d {rate(q.c7,q.n7)} · Positive 21d {rate(q.p21,q.n21)} · Booked 60d {rate(q.b60,q.n60)}</p>)}
        </details>
      </>}
    </article>)}
    {onSpend && <button type="button" onClick={onSpend}>Spend &amp; Cost →</button>}
  </details>
}

export function Sourcing({scope,onSpend}:{scope:string,onSpend?:()=>void}) {
  const [rows,setRows]=useState<Summary[]>([])
  const [failed,setFailed]=useState(false)
  const [now,setNow]=useState(Date.now)
  useEffect(()=>{
    let live=true, busy=false
    async function read(){
      if (busy || document.hidden) return
      busy=true
      try {
        const {data,error}=await supabase.rpc('operator_sourcing_v1')
        if(error || !Array.isArray(data)) throw Error('unavailable')
        if(live){ setRows(data);setFailed(false) }
      } catch { if(live) setFailed(true) }
      finally { busy=false;if(live)setNow(Date.now()) }
    }
    void read()
    const timer=window.setInterval(()=>void read(),120000)
    document.addEventListener('visibilitychange',read)
    return ()=>{live=false;window.clearInterval(timer);document.removeEventListener('visibilitychange',read)}
  },[])
  const visible=rows.filter(r=>Object.hasOwn(names,r.client) && (scope==='all'||r.client===scope))
  return <SourcingRows key={scope} rows={visible} failed={failed} now={now} onSpend={onSpend}/>
}
