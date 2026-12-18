import { useState, useEffect } from 'react'
import { supabase } from '../../../lib/supabase'

type Author = {
 slug:string, profiles:number, draws:number, failed:number, qualified:number, size_held:number,
 missing:number, ready:number, sent:number, accepted:number, booked:number
}
type Report = {since:string, last:string, unattributed:number, rows:Author[]}
const stamp=(x:string)=>new Date(x).toLocaleString(undefined,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'})
const yieldOf=(a:Author)=>a.profiles ? (100*(a.ready+a.sent)/a.profiles).toFixed(2)+'%' : '—'

export function AuthorYield(){
 const [open,setOpen]=useState(false)
 const [query,setQuery]=useState('')
 const [limit,setLimit]=useState(15)
 const [data,setData]=useState<Report>()
 const [error,setError]=useState(false)
 const [retry,setRetry]=useState(0)
 useEffect(()=>{
   if(!open)return
   let active=true
   async function load(){
     setError(false)
     try {
       const r=await supabase.rpc('operator_rise_yield_v1')
       if(r.error||!Array.isArray(r.data?.rows)) throw Error()
       if(active)setData(r.data)
     }catch{if(active)setError(true)}
   }
   void load()
   return ()=>{active=false}
 },[open,retry])
 const hits=data?.rows.filter(a=>a.slug.toLowerCase().includes(query.trim().toLowerCase()))??[]
 const count=(key:'profiles'|'ready'|'sent'|'missing')=>hits.reduce((s,a)=>s+a[key],0)
 return <details onToggle={e=>setOpen(e.currentTarget.open)} className="src-authors">
  <summary>Author yield and store checks</summary>
  {open && (error ? <p role="alert">Author data unavailable. <button onClick={()=>setRetry(x=>x+1)}>Retry</button></p> :
    !data ? <p>Loading authors…</p> : !data.rows.length ? <p>No recent author collections.</p> : <>
    <p>Collections from {stamp(data.since)} to {stamp(data.last)} · up to 7 days</p>
    <p>Yield is the share of newly queued profiles now ready or already invited. Recent collections are still being screened.</p>
    <input type="search" value={query} placeholder="Find an author" aria-label="Find an author" onChange={e=>{setQuery(e.target.value);setLimit(15)}}/>
    <p>{hits.length} authors · {count('profiles')} queued · {count('ready')} ready · {count('sent')} invited · {count('missing')} missing size</p>
    <div className="src-scroll" tabIndex={0} role="region" aria-label="Author results">
     <table><thead><tr>{['Author','Yield','Ready','Invited','Accepted','Booked','Queued','Qualified','Size holds','Missing size','Draws','Failed'].map(k=><th key={k} scope="col">{k}</th>)}</tr></thead>
     <tbody>{hits.slice(0,limit).map(a=><tr key={a.slug}>
      <th scope="row">{a.slug}</th><td>{yieldOf(a)}</td><td>{a.ready}</td><td>{a.sent}</td><td>{a.accepted}</td><td>{a.booked}</td><td>{a.profiles}</td><td>{a.qualified}</td><td>{a.size_held}</td><td>{a.missing}</td><td>{a.draws}</td><td>{a.failed}</td>
     </tr>)}</tbody></table>
    </div>
    {hits.length>limit && <button onClick={()=>setLimit(n=>n+25)}>Show more authors</button>}
    <p>Missing size is included in size holds. {data.unattributed} qualified or invited profiles could not be matched to a collection.</p>
    <button onClick={()=>setRetry(x=>x+1)}>Refresh results</button>
    </>)}
 </details>
}
