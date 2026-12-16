import { useId, useState } from 'react'
import type { CardItem, NoteValue, ReviewScope, Segment } from './types'

const labels: Record<NoteValue, string> = {
  implement: 'Worth implementing', test: 'Worth testing', know: 'Worth knowing', remember: 'Worth remembering',
}
const text = (v: unknown) => typeof v === 'string' ? v.trim() : ''
const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
const hasNote = (s?: Segment): s is Segment => !!s && !!(text(s.at) || text(s.who) || text(s.detail) || text(s.call))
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
  const limits = Array.isArray(scope.limitations) ? scope.limitations.map(text).filter(Boolean) : []
  if (scope.visuals === 'sampled') {
    // Older reviews identified previews only in the coverage limits.
    const previewLimit = limits.some(limit => limit.startsWith('Only public preview stills were available.'))
    const preview = scope.visual_source === 'preview' || previewLimit
    const unit = preview ? 'public preview still' : scope.visual_method === 'storyboard' ? 'storyboard image' : scope.visual_source === 'timed' ? 'timestamped video frame' : 'sampled video frame'
    const frames = scope.visual_frames
    if (count(frames) && frames > 0) parts.push(`${frames} ${unit}${frames === 1 ? '' : 's'} checked`)
    if (preview && !previewLimit) limits.push('Only public preview stills were available. They have no reliable timestamps.')
  }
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

function Observation({ s, videoUrl, repeated }: { s: Segment; videoUrl: string | null; repeated?: boolean }) {
  return <>
    <p>
      {repeated && <span className="itp-quiet">Repeated note · </span>}
      {text(s.at) && <Time at={text(s.at)} url={videoUrl} />} {text(s.who) && <b>{text(s.who)}</b>} {text(s.detail)}
    </p>
    {(value(s) || text(s.call)) && <p className="itp-quiet">{[value(s), text(s.call)].filter(Boolean).join(' · ')}</p>}
  </>
}

export function SourceNotes({ item, videoUrl }: { item: CardItem; videoUrl: string | null }) {
  const [selectedTopic, setTopic] = useState('')
  const [selectedValue, setValue] = useState('')
  const [showRepeats, setShowRepeats] = useState(false)
  const listId = useId()
  const segments = Array.isArray(item.segments) ? item.segments : []
  const rows = segments.flatMap((s, index) => {
    if (!hasNote(s)) return []
    // Resolve before any filtering. Only a direct reference to a saved primary is safe to fold.
    const primary = count(s.repeat_of) ? segments[s.repeat_of] : undefined
    const repeated = hasNote(primary) && primary.repeat_of == null
    return [{ ...s, index, repeated }]
  })
  const scope = item.review_scope
  if (!rows.length && !scope) return null

  const evidence = count(scope?.evidence_index) ? segments[scope.evidence_index] : undefined
  const later = scope?.explanation === 'retrospective'
  const evidenceLabel = later ? 'Evidence matched later' : 'Evidence for this decision'
  const topics = [...new Set(rows.map(topic))]
  const uses = [...Object.values(labels), ''].filter(label => rows.some(s => value(s) === label))
  const matching = rows.filter(s =>
    (!selectedTopic || topic(s) === topics[Number(selectedTopic)]) &&
    (!selectedValue || value(s) === uses[Number(selectedValue)]))
  const repeats = matching.filter(s => s.repeated).length
  const visible = showRepeats ? matching : matching.filter(s => !s.repeated)
  const heading = scope || topics.some(Boolean) || uses.some(Boolean) ? 'Source notes' : 'Moments weighed'
  return <section className="itp-sec" aria-label={heading}>
    <h3>{heading}<i aria-live="polite">{rows.length === visible.length ? rows.length : `${visible.length} of ${rows.length}`}</i></h3>
    {scope?.explanation === 'summary only' && item.verdict === 'keep' &&
      <p className="itp-quiet">Only a summary was saved for the decision to keep this card.</p>}
    {hasNote(evidence) && (later || scope?.explanation === 'linked') &&
      <div role="group" aria-label={evidenceLabel} className="itp-evidence">
        <b>{evidenceLabel}</b>
        <Observation s={evidence} videoUrl={videoUrl} />
      </div>}
    {later && <p className="itp-quiet">The evidence was checked after the original decision.</p>}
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
    {repeats > 0 && <button type="button" className="itp-more" aria-controls={listId} aria-expanded={showRepeats}
      onClick={() => setShowRepeats(open => !open)}>
      {showRepeats ? 'Hide' : 'Show'} {repeats} repeated {repeats === 1 ? 'note' : 'notes'}
    </button>}
    {!matching.length && <p className="itp-quiet">{rows.length ? 'No notes match these filters.' : 'No source notes were saved.'}</p>}
    <ul id={listId} className="itp-checks">
      {visible.map((s, i) => (
        <li key={s.index}>
          {topics.some(Boolean) && (i === 0 || topic(s) !== topic(visible[i - 1])) && <h4>{topic(s) || 'No topic'}</h4>}
          <Observation s={s} videoUrl={videoUrl} repeated={s.repeated} />
        </li>
      ))}
    </ul>
  </section>
}
