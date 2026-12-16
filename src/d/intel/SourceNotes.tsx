import { useState } from 'react'
import type { CardItem, NoteValue, ReviewScope, Segment } from './types'

const labels: Record<NoteValue, string> = {
  implement: 'Worth implementing', test: 'Worth testing', know: 'Worth knowing', remember: 'Worth remembering',
}
const text = (v: unknown) => typeof v === 'string' ? v.trim() : ''
const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
const topic = (s: Segment) => text(s.topic)
const value = (s: Segment) => s.value && Object.hasOwn(labels, s.value) ? labels[s.value] : ''

// These counts describe the input to extraction. A transcript can still miss a slide
// and the captured text of a thread can omit comments.
function Coverage({ scope, saved }: { scope: ReviewScope; saved: number }) {
  const { read_chars: read, available_chars: available, topics, topics_read: reviewed, topics_with_notes: noted } = scope
  const parts: string[] = []
  if (count(read) && count(available) && read <= available) {
    const medium = scope.medium === 'transcript' ? 'transcript' : 'text'
    parts.push(`${read.toLocaleString('en-US')} of ${available.toLocaleString('en-US')} supplied ${medium} characters reviewed`)
  }
  if (count(topics) && count(reviewed) && reviewed <= topics) parts.push(`${reviewed} of ${topics} topics reviewed`)
  if (count(noted) && (!count(topics) || noted <= topics)) parts.push(`${noted} ${noted === 1 ? 'topic' : 'topics'} with notes`)
  switch (scope.completeness) {
    case 'complete': parts.push('Completeness check finished'); break
    case 'partial': parts.push('Partial completeness check'); break
    case 'unavailable': parts.push('Completeness check unavailable'); break
    case 'not_run': parts.push('Completeness check skipped'); break
  }
  const added = scope.completeness_notes
  if (count(added) && (added || scope.completeness === 'complete')) parts.push(`${added} extra ${added === 1 ? 'note' : 'notes'} from the second review`)
  if (scope.visuals === 'sampled' && count(scope.visual_frames) && scope.visual_frames > 0) {
    parts.push(`${scope.visual_frames} sampled video ${scope.visual_frames === 1 ? 'frame' : 'frames'} checked`)
  }
  const limits = Array.isArray(scope.limitations) ? scope.limitations.map(text).filter(Boolean) : []
  if (scope.visuals === 'unavailable') limits.unshift('Video frames were unavailable.')
  if (count(scope.notes) && scope.notes > saved) {
    limits.push(`The review recorded ${scope.notes} ${scope.notes === 1 ? 'note' : 'notes'}. This card contains ${saved}.`)
  }
  if (!limits.length && !parts.length) return <p className="itp-quiet">No coverage details were saved.</p>
  return <>
    {parts.length > 0 && <p className="itp-quiet">{parts.join(' · ')}</p>}
    {limits.length > 0 && <div className="itp-limits">
      <b>Coverage limits</b>
      {limits.map((limit, i) => <p key={i}>{limit}</p>)}
    </div>}
  </>
}

function Time({ at, url }: { at: string; url: string | null }) {
  if (url && /^(?:\d{1,3}:[0-5]\d|\d{1,4}):[0-5]\d$/.test(at)) {
    const sec = at.split(':').reduce((n, part) => n * 60 + Number(part), 0)
    try {
      const link = new URL(url)
      link.searchParams.set('t', sec + 's')
      return <a className="itp-at" target="_blank" rel="noreferrer" href={link.href}>{at}</a>
    } catch { /* Keep the original timestamp when the source URL cannot be used. */ }
  }
  return <span className="itp-at">{at}</span>
}

export function SourceNotes({ item, videoUrl }: { item: CardItem; videoUrl: string | null }) {
  const [selectedTopic, setTopic] = useState('')
  const [selectedValue, setValue] = useState('')
  const rows = Array.isArray(item.segments)
    ? item.segments.filter(s => s && (text(s.at) || text(s.who) || text(s.detail) || text(s.call)))
    : []
  const scope = item.review_scope
  if (!rows.length && !scope) return null

  const topics = [...new Set(rows.map(topic))]
  const uses = [...Object.values(labels), ''].filter(label => rows.some(s => value(s) === label))
  const visible = rows.filter(s =>
    (!selectedTopic || topic(s) === topics[Number(selectedTopic)]) &&
    (!selectedValue || value(s) === uses[Number(selectedValue)]))
  const heading = scope || topics.some(Boolean) || uses.some(Boolean) ? 'Source notes' : 'Moments weighed'
  return <section className="itp-sec" aria-label={heading}>
    <h3>{heading}<i aria-live="polite">{rows.length === visible.length ? rows.length : `${visible.length} of ${rows.length}`}</i></h3>
    {scope ? <Coverage scope={scope} saved={rows.length} /> : <p className="itp-quiet">No coverage details were saved.</p>}
    {(topics.length > 1 || uses.length > 1) && <div className="itp-filters">
      {topics.length > 1 && <select aria-label="Filter by topic" value={selectedTopic} onChange={e => setTopic(e.target.value)}>
        <option value="">All topics</option>
        {topics.map((name, i) => <option key={i} value={i}>{name || 'No topic'}</option>)}
      </select>}
      {uses.length > 1 && <select aria-label="Filter by value" value={selectedValue} onChange={e => setValue(e.target.value)}>
        <option value="">All notes</option>
        {uses.map((name, i) => <option key={i} value={i}>{name || 'Unclassified'}</option>)}
      </select>}
    </div>}
    {!visible.length && <p className="itp-quiet">{rows.length ? 'No notes match these filters.' : 'No source notes were saved.'}</p>}
    <ul className="itp-checks">
      {visible.map((s, i) => (
        <li key={i}>
          {topics.some(Boolean) && (i === 0 || topic(s) !== topic(visible[i - 1])) && <h4>{topic(s) || 'No topic'}</h4>}
          <p>
            {text(s.at) && <Time at={text(s.at)} url={videoUrl} />} {text(s.who) && <b>{text(s.who)}</b>} {text(s.detail)}
          </p>
          {(value(s) || text(s.call)) && <p className="itp-quiet">{[value(s), text(s.call)].filter(Boolean).join(' · ')}</p>}
        </li>
      ))}
    </ul>
  </section>
}
