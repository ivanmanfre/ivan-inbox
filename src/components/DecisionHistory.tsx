import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { when, words } from '../lib/decisionEvidence'

type Surface = 'prospect' | 'intent' | 'draft' | 'action' | 'triage' | 'idea' | 'post' | 'review' | 'call' | 'story'
type Props = { surface: Surface; client: string; id: string; title?: string }
type Entry = { at: string; decision: string; reason: string | null; evidence: Record<string, unknown> }
const fields = {
  score: 'Score', input: 'Their request', timing: 'Timing', limit: 'Limit', angle: 'Angle',
  signal: 'Signal', interaction: 'Interaction', author: 'Post author', query: 'Search', selection: 'Why this post',
  buyer: 'Buyer fit', screen: 'Screening', check: 'Check', profile_available: 'Profile available',
  original_verdict: 'First verdict', need: 'Need', objection: 'Objection', next: 'Next step',
  fit: 'Fit', heat: 'Heat', reach: 'Reach', gap: 'Gap', purpose: 'Purpose', format: 'Format', people: 'People',
  threads: 'Threads', step: 'Sequence step', route: 'Route', channel: 'Channel', revision: 'Conversation revision',
  sources: 'Sources', input_time: 'Input time', source_time: 'Source time', due: 'Due', version: 'Model or rule',
}
function parse(raw: unknown) {
  if (!Array.isArray(raw)) throw Error('Invalid history')
  return raw.map((entry): Entry => {
    if (!entry || !when(entry.at) || !words(entry.decision) || typeof entry.evidence !== 'object' ||
      !entry.evidence || Array.isArray(entry.evidence)) throw Error('Invalid record')
    return { at: entry.at, decision: entry.decision, reason: words(entry.reason), evidence: entry.evidence }
  })
}
function value(field: string, raw: unknown) {
  if (field === 'screen' && raw === 'exec_nonowner') return 'The role looked executive, but the screen found no sign of ownership.'
  if (field === 'screen' && raw === 'bizdev_nonbuyer') return 'The screen classified this business development role as a non-buyer.'
  if (typeof raw === 'number' || typeof raw === 'boolean') return String(raw)
  if (['source_time','due','input_time'].includes(field)) return when(raw)
  return ['interaction','channel','route','signal','format'].includes(field) ? words(raw)?.replace(/_/g,' ') : words(raw)
}
function Snapshot({ entry }: { entry: Entry }) {
  const post = words(entry.evidence.post)
  return <div className="decision-snapshot">
    <strong>{entry.decision.replace(/_/g,' ')}</strong>
    <time dateTime={entry.at}>{when(entry.at)}</time>
    {(entry.reason || !words(entry.evidence.screen)) && <p>{entry.reason ?? 'The automation saved the outcome without a separate reason.'}</p>}
    {Object.entries(fields).map(([field,label]) => {
      const shown = value(field,entry.evidence[field])
      return shown && <div key={field}><b>{label}</b> {shown}</div>
    })}
    {post && /^https:\/\/(?:www\.)?linkedin\.com\/(?:posts|feed\/update)\/[^\s]+$/i.test(post) &&
      <a href={post} target="_blank" rel="noopener noreferrer">Open original post ↗</a>}
  </div>
}

function Lookup({ surface, client, id }: Props) {
  const [attempt, retry] = useState(0)
  const [rows, setRows] = useState<Entry[] | null>()
  useEffect(() => {
    const controller = new AbortController()
    async function read() {
      const { data,error } = await supabase.rpc('inbox_decision_history',{
        p_client: client, p_surface: surface, p_subject: id,
      }).abortSignal(controller.signal)
      if (!controller.signal.aborted) setRows(error ? null : parse(data))
    }
    void read().catch(() => { if (!controller.signal.aborted) setRows(null) })
    return () => controller.abort()
  }, [client, id, surface, attempt])
  if (rows === undefined) return <span role="status">Reading saved decisions…</span>
  if (rows === null) return <div>Couldn’t load the decision history. <button type="button" className="d-btn" onClick={() => { setRows(undefined); retry(n => n + 1) }}>Try again</button></div>
  if (!rows.length) return <div>No saved history for this record. Capture began on 16 December 2026.</div>
  return <div>{rows.length === 10 && <small>Showing the ten most recent decisions.</small>}
    {rows.map((entry,i) => <Snapshot key={i} entry={entry} />)}</div>
}
function Disclosure(props: Props) {
  const [open,setOpen] = useState(false)
  return <details className="decision-note decision-history" onToggle={e => setOpen(e.currentTarget.open)}
    onClick={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}>
    <summary>{props.title ?? 'Decision history'}</summary>
    {open && <Lookup {...props} />}
  </details>
}
export function DecisionHistory(props: Props) {
  if (!props.client || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(props.id)) return null
  return <Disclosure key={[props.client,props.surface,props.id].join('/')} {...props} />
}
