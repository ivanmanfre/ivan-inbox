import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { Skeleton } from '../ui/states'
import { withTimeout } from '../ui/timeout'
import { useOnFront } from './useIntelLive'
import './weekly.css'

const seats = { ivan: 'Ivan', risedtc: 'RISE', swishdm: 'SwishDM' }
const preferences = {
  multiple_questions: 'Keep follow-ups like this to one question at most',
  long_followup: 'Cut long follow-ups like this by at least a quarter',
}
const topics = { price: 'pricing', proof: 'proof or case studies', deliver: 'the requested item', overview: 'the campaign overview' }
type Item = { id: string; lane: keyof typeof seats; decision?: string; before?: string; after?: string } & (
  { kind: 'edit'; focus: keyof typeof preferences } | { kind: 'reply'; focus: keyof typeof topics }
)
type Batch = { week: string; items: Item[] }

function valid(batch: Batch | null): batch is Batch {
  return !!batch && typeof batch.week === 'string' && Array.isArray(batch.items) && batch.items.length <= 4 &&
    batch.items.every(i => i && typeof i.id === 'string' && Object.hasOwn(seats, i.lane) &&
      (i.kind === 'edit' ? Object.hasOwn(preferences, i.focus) : i.kind === 'reply' && Object.hasOwn(topics, i.focus)) &&
      (i.decision ? typeof i.decision === 'string' :
        (typeof i.before === 'string' && !!i.before && (i.kind === 'reply' && i.after == null || typeof i.after === 'string' && !!i.after))))
}

function ReviewItem({ item, saving, submit }: { item: Item; saving: boolean; submit: (answer: string) => void }) {
  const [picked, pick] = useState('')
  const edit = item.kind === 'edit'
  const question = edit ? 'Why did you change this draft?' : item.after
    ? 'Did our reply cover ' + topics[item.focus] + '?'
    : 'Did we need to address ' + topics[item.focus] + ' in this reply?'
  const choices = edit ? [
    ['preference', preferences[item.focus]], ['one_off', 'Just for this conversation'],
    ['fact', 'I corrected a fact'], ['strategy', 'I changed the sales approach'],
  ] : item.after ? [['covered', 'Yes, covered'], ['missing', 'No, still owed']]
    : [['required', 'Yes, needed here'], ['optional', 'It could wait']]
  return <form onSubmit={event => { event.preventDefault(); if (picked) submit(picked) }}>
    <h2>{question}</h2>
    <div className="iw-pair">
      <section><h3>{edit ? 'AI draft' : 'Buyer’s message'}</h3><p dir="auto">{item.before}</p></section>
      {item.after && <section><h3>{edit ? 'What you sent' : 'Our reply'}</h3><p dir="auto">{item.after}</p></section>}
    </div>
    <fieldset disabled={saving} aria-label={question}>
      {choices.map(([value, label]) => <label key={value}>
        <input type="radio" name="choice" value={value} checked={picked === value} onChange={() => pick(value)} />{label}
      </label>)}
    </fieldset>
    <div className="iw-actions">
      <button type="submit" disabled={!picked || saving}>{saving ? 'Saving…' : picked === 'required' ? 'Save and show reply' : 'Save and continue'}</button>
      <button type="button" disabled={saving} onClick={() => submit('skip')}>Skip</button>
    </div>
    <p className="iw-note">Skip if you’re unsure. Skips don’t count as feedback. Your answers stay private and never send a message.</p>
  </form>
}

export default function WeeklyReview() {
  const [batch, setBatch] = useState<Batch | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const control = useRef({ seq: 0, writing: false })
  const root = useRef<HTMLDivElement>(null)
  const load = useCallback(async (id?: string, answer?: string) => {
    const request = control.current
    if (request.writing) return
    const seq = ++request.seq
    request.writing = !!id
    setSaving(!!id)
    setError('')
    try {
      const result = await withTimeout(supabase.rpc('intel_weekly_v1', id ? { p_id: id, p_choice: answer } : {}))
      if (seq !== request.seq) return
      if (result.error || !valid(result.data)) throw new Error('Review unavailable')
      setBatch(result.data)
      if (id && root.current) {
        root.current.focus({ preventScroll: true })
        if (root.current.parentElement) root.current.parentElement.scrollTop = 0
      }
    } catch {
      if (seq === request.seq) {
        setBatch(null)
        setError(id ? 'Couldn’t confirm the save. Reload to check your progress.' : 'Couldn’t load your weekly review.')
      }
    } finally {
      if (seq === request.seq) { request.writing = false; setSaving(false) }
    }
  }, [])
  useOnFront(() => void load())
  useEffect(() => {
    const request = control.current
    void load()
    return () => { request.seq++; request.writing = false }
  }, [load])

  if (error) return <div className="iw-review" role="alert">{error} <button type="button" onClick={() => void load()}>Reload review</button></div>
  if (!batch) return <Skeleton lines={6} label="Reading weekly review" />
  const items = batch.items
  const item = items.find(row => !row.decision)
  const done = items.filter(row => row.decision).length
  const skipped = items.filter(row => row.decision === 'skip').length
  return <div ref={root} tabIndex={-1} className="iw-review">
    {item ? <>
      <div className="iw-progress" role="status">
        <span>{seats[item.lane]} · {item.kind === 'edit' ? 'Follow-up edit' : 'Buyer request'}</span>
        <span>Example {done + 1} of {items.length}</span>
      </div>
      <ReviewItem key={item.id + !!item.after} item={item} saving={saving} submit={answer => void load(item.id, answer)} />
    </> : <div role="status">
      <h2>{done ? 'You’re done for this week' : 'No examples to review yet'}</h2>
      {done > 0 && <p>{done - skipped} answered · {skipped} skipped</p>}
      <p className="iw-note">You’ll get a notice in Inbox when there’s a new batch. Reviews start on Sundays at 9 am Warsaw time.</p>
    </div>}
  </div>
}
