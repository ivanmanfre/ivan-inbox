import { useEffect, useRef, useState } from 'react'
import { motion } from 'motion/react'
import { callTopics, people, talkLine, type CallRow, type ReviewPattern } from '../../../lib/transcripts'
import type { MotionStudioEngine } from '../../../ds/motionStudio'
import { Review } from './Review'
import { CallActions, Text, Said } from '../CallWindow'
import { CallRoom, callWhen } from '../CallRoom'
import { otherPerson } from './model'
import { archiveActions, clientRecorder } from '../archive'

type FocusTab = 'all' | 'coaching' | 'followup' | 'notes'

/** `sendsRecorded`: some call on record has follow_up_sent true. Nothing writes that flag today (0 of 24 drafts), so
 *  "Not sent" would be on every draft; the pill shows only once something records sends (review 2026-11-06). */
export function Window({ row, at, of, onStep, layout, missing, sendsRecorded = false, pattern = null, motionEngine }: {
  row: CallRow | null; at: number; of: number; onStep: (d: 1 | -1) => void; layout: 'phone' | 'desktop'; missing?: boolean; sendsRecorded?: boolean; pattern?: ReviewPattern | null; motionEngine?: MotionStudioEngine
}) {
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState('')
  const [focus, setFocus] = useState<FocusTab>('all')
  const timer = useRef<number | null>(null)
  useEffect(() => { setCopied(false); setCopyError(''); return () => { if (timer.current != null) window.clearTimeout(timer.current) } }, [row?.id])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const el = document.activeElement as HTMLElement | null
      if (el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.isContentEditable)) return
      if (e.key === 'j' || e.key === 'k') {
        e.preventDefault(); onStep(e.key === 'j' ? 1 : -1)
      } else if (e.key === '1') setFocus('all')
      else if (e.key === '2') setFocus('coaching')
      else if (e.key === '3') setFocus('followup')
      else if (e.key === '4') setFocus('notes')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onStep])
  async function copy() {
    try {
      await navigator.clipboard.writeText(row?.follow_up_draft ?? '')
      setCopied(true); setCopyError('')
      if (timer.current != null) window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setCopied(false), 1600)
    } catch { setCopyError('Could not copy. Select the draft text to copy it.') }
  }
  if (missing) return <div className="sl4-window" data-call-missing><p className="sl4-empty">This call didn't load. It is not in the archive that was read. Pick one from calls on record.</p></div>
  if (!row) return <div className="sl4-window"><p className="sl4-empty">No call open. Pick one from calls on record.</p></div>
  const items = archiveActions(row), b = row.brief, who = people(row.participants), topics = callTopics(row)
  const talk = talkLine(row)
  const speakers = Object.entries(row.talk_stats?.words ?? {}).sort((a, b) => b[1] - a[1])
  const objections = (b?.objections ?? []).map(x => (x ?? '').trim()).filter(Boolean)
  const repeats = (b?.repeated_points ?? []).filter(r => r && typeof r.point === 'string' && r.point.trim() && Number.isInteger(r.times) && r.times >= 2)
  const ivanPct = row.talk_stats?.ivan_pct ?? null
  const show = (tab: Exclude<FocusTab, 'all'>) => focus === 'all' || focus === tab
  const spring = motionEngine?.spring ?? { type: 'spring' as const, stiffness: 380, damping: 32 }
  return <div className={`sl4-window sl4-window-${layout}`} data-open-call={row.id}>
    <header className="sl4-window-head"><div className="sl4-eyebrow">Call · {callWhen(row.date)}</div>
      <nav aria-label="Step through calls"><button type="button" data-verb="prev-call" disabled={at <= 1} aria-label="Previous call (k)" title="Previous call · k" onClick={() => onStep(-1)}>‹</button><button type="button" data-verb="next-call" disabled={at >= of} aria-label="Next call (j)" title="Next call · j" onClick={() => onStep(1)}>›</button><small>{at} of {of}</small></nav>
      <h2>{otherPerson(row)}</h2><small>{[clientRecorder(row), row.duration_minutes ? `${row.duration_minutes} min` : 'length not recorded', who.join(', ')].filter(Boolean).join(' · ')}</small>
      {talk && (
        <section className="sl4-talk sl5-talk-bar" data-talk>
          <div className="sl5-talk-top">
            <span className={talk.warn ? 'sl4-warn' : undefined}>{talk.text}</span>
            <div className="sl5-talk-speakers">{speakers.map(([n, w]) => <small key={n}>{n} {w} words</small>)}</div>
          </div>
          {ivanPct != null && (
            <div className="sl5-talk-track" aria-hidden="true">
              <motion.div
                className={`sl5-talk-fill${talk.warn ? ' sl5-talk-warn' : ''}`}
                initial={false}
                animate={{ width: `${Math.min(100, Math.max(4, ivanPct))}%` }}
                transition={spring}
              />
            </div>
          )}
        </section>
      )}
      <div className="sl5-focus-tabs" role="tablist" aria-label="Call briefing focus">
        {([
          ['all', 'All'],
          ['coaching', 'Coaching'],
          ['followup', 'Follow-up'],
          ['notes', 'Notes & Transcript'],
        ] as const).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={focus === id}
            className={`sl5-ftab${focus === id ? ' sl5-ftab-on' : ''}`}
            onClick={() => setFocus(id)}
          >
            {focus === id && motionEngine?.effective !== 'off' && (
              <motion.span layoutId="sl5-ftab-bg" className="sl5-ftab-bg" transition={spring} />
            )}
            <span>{label}</span>
          </button>
        ))}
      </div>
    </header>
    <div className="sl4-window-body">
      {show('coaching') && <CallActions items={items} />}
      {show('coaching') && <Text head="Next step" text={b?.next_step} />}
      {show('coaching') && <Review row={row} pattern={pattern} />}
      {show('coaching') && repeats.length > 0 && <div className="sl-cb" data-repeats><div className="sl-cbh">Said more than once</div><ul className="sl-dots">{repeats.map((r,i) => <li key={i}>{r.times} times: {r.point.trim()}</li>)}</ul></div>}
      {show('followup') && row.follow_up_draft?.trim() && <section className="sl4-follow"><div className="sl4-follow-head"><h3 className="sl4-eyebrow">Follow-up draft</h3>{(row.follow_up_sent || sendsRecorded) && <span className={`sl4-pill${row.follow_up_sent ? ' sl4-sent' : ''}`}>{row.follow_up_sent ? 'Sent' : 'Not sent'}</span>}<button type="button" data-verb="copy" onClick={() => void copy()} className={copied ? 'sl4-copied' : undefined}><span key={copied ? 'check' : 'copy'} className={copied ? 'sl4-check-pop' : undefined}>{copied ? '✓ Copied' : 'Copy'}</span></button></div><p>{row.follow_up_draft}</p>{copyError && <small role="alert">{copyError}</small>}</section>}
      {show('followup') && objections.length > 0 && <div className="sl-cb"><div className="sl-cbh">They pushed back on</div><ul className="sl-dots">{objections.map((o,i) => <li key={i}>{o}</li>)}</ul></div>}
      {show('followup') && <Text head="The hook to open a proposal with" text={b?.proposal_hook} />}
      {show('notes') && <Text head="Summary" text={row.summary} />}
      {show('notes') && topics.length > 0 && <section className="sl4-topics" data-call-topics><h3 className="sl4-eyebrow">Content pulled out ({topics.length})</h3><div>{topics.slice(0,6).map((t,i) => <span key={i}>{t.title}{t.format && <small> · {t.format}</small>}</span>)}</div>{topics.length > 6 && <details><summary>{topics.length - 6} more topics</summary>{topics.slice(6).map((t,i) => <p key={i}>{t.title} · {t.format}</p>)}</details>}</section>}
      {show('notes') && <Said key={row.id} id={row.id} />}
      {show('notes') && b && <CallRoom key={row.id} row={row} clean />}
    </div>
  </div>
}
