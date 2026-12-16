import { DecisionHistory } from '../../components/DecisionHistory'
import { DecisionNote } from '../../components/DecisionNote'
import { when } from '../../lib/decisionEvidence'
import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchHotNow, hotNowProof, skipHotNow, type HotNowCard } from '../../lib/hotNow'
import { onResume } from '../../lib/resume'
import { useDConfirm } from '../ui/confirm'
import { Failed } from '../ui/states'
import { useToast } from '../ui/toast'
import { warsawHm } from '../ui/time'
import { HotNowReview } from './HotNowReview'
import './hotnow.css'
export function useHotNow() {
 const [cards,setCards]=useState<HotNowCard[]>([]),[now,setNow]=useState(Date.now),[failed,setFailed]=useState(false)
 // `good`: a read has landed (an empty list is a good copy). `inflight`/`again`: one read at a time; a reload
 // asked for while one runs (after a skip, a Refresh review, a wb-rows-changed) runs once more when it ends,
 // so a write is never read around. Polls and returns skip instead (the read in flight answers them).
 const good=useRef(false),inflight=useRef(false),again=useRef(false),alive=useRef(true)
 const load=useCallback((soft=false)=>{
  if(inflight.current){if(soft!==true)again.current=true;return}
  inflight.current=true
  fetchHotNow().then(c=>{if(!alive.current)return;good.current=true;setCards(c);setFailed(false)},e=>{
   // the last good cards stay; a failed read is said, never shown as "nothing hot"
   console.warn('[d] hot now read failed',e)
   if(alive.current)setFailed(true)
  }).finally(()=>{inflight.current=false;if(again.current){again.current=false;if(alive.current)load()}})
 },[])
 const reload=useCallback(()=>load(),[load])
 useEffect(()=>{
  alive.current=true
  load()
  const poll=setInterval(()=>{if(document.visibilityState==='hidden')return;load(true)},120000),tick=setInterval(()=>setNow(Date.now()),30000)
  const off=onResume(()=>load(true))
  window.addEventListener('wb-rows-changed',reload)
  return()=>{alive.current=false;clearInterval(poll);clearInterval(tick);off();window.removeEventListener('wb-rows-changed',reload)}
 },[load,reload])
 return {cards:cards.filter(c=>Date.parse(c.post_by)>now && now-Date.parse(c.validation.validated_at)<=3600000),now,reload,unread:failed&&!good.current,retry:reload}
}
export function HotNow() {
 const {cards,now,reload,unread,retry}=useHotNow(),[selected,setSelected]=useState<{card:HotNowCard;evidence:boolean}|null>(null),[all,setAll]=useState(false),[busy,setBusy]=useState<string|null>(null)
 const closeReview=useCallback(()=>setSelected(null),[])
 const confirm=useDConfirm(),toast=useToast()
 async function skip(c:HotNowCard){if(!await confirm({title:'Skip this hot post?',message:'The draft is archived and the story will not appear again.',confirmText:'Skip',verb:'confirm',danger:true}))return;setBusy(c.draft_id);try{await skipHotNow(c);reload();window.dispatchEvent(new Event('wb-rows-changed'))}catch(e){toast.show({message:e instanceof Error?e.message:'Skip failed.',tone:'failed'});reload()}finally{setBusy(null)}}
 return <>{unread&&<Failed compact what="the hot stories" onRetry={retry}/>}{cards.length>0&&<section aria-label="Hot now" className="hn-list">{(all?cards:cards.slice(0,2)).map(c=><article className="hn" key={c.event_id} data-hot-now data-lane={c.lane} aria-busy={busy===c.draft_id}>
 <div className="hn-top"><strong>Hot now</strong><span>SwishDM <span className="hn-person">for Jonathan</span></span><time dateTime={c.post_by} title={`Review by ${warsawHm(c.post_by)} Warsaw`} aria-label={`Review by ${warsawHm(c.post_by)} Warsaw`}>By {warsawHm(c.post_by)}</time></div>
 <h2>{c.headline}</h2><p className="hn-why">{c.validation.buyer_reason}</p>
 <DecisionNote title="Why this story now" decision={{
   rows: [
     ['Source check', when(c.validation.validated_at)],
     ['People and discussions', c.validation.independent_people + ' independent people across ' + c.validation.original_threads + ' threads. ' + c.validation.qualified_people + ' were identified as buyers or practitioners.'],
     ['Timing signal', c.validation.traction_route === 'growing_people' ? 'More people joined the discussion between checks.' : c.validation.traction_route === 'substantive_replies' ? 'At least five people contributed substantive replies in one thread.' : c.validation.traction_route === 'above_baseline' ? 'The discussion exceeded its usual engagement baseline.' : null],
     ['Limit', 'Current attention cannot establish buying intent. The evidence check lasts one hour.'],
   ],
   change: 'A correction in the sources or an expired check calls for fresh evidence. The review deadline is ' + when(c.post_by) + '.',
 }}><DecisionHistory surface="story" client={c.lane} id={c.event_id} /></DecisionNote>
 <div className="hn-bottom"><span className="hn-proof">{hotNowProof(c.validation)}</span><div className="hn-acts"><button className="d-btn hn-quiet" onClick={()=>setSelected({card:c,evidence:true})}>View evidence</button><button className="d-btn hn-quiet" disabled={busy===c.draft_id} onClick={()=>skip(c)}>Skip</button><button className="d-btn d-btn-p" onClick={()=>setSelected({card:c,evidence:false})}>Review post</button></div></div>
 </article>)}{cards.length>2&&<button className="d-btn hn-quiet" onClick={()=>setAll(!all)}>{all?'Show fewer':`View all ${cards.length} stories`}</button>}</section>}
 {selected&&<HotNowReview card={selected.card} evidenceFirst={selected.evidence} now={now} onClose={closeReview} onChanged={reload}/>}</>
}
