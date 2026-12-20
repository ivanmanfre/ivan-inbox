import { Fragment, useEffect, useMemo, useState } from 'react'
import { xFlagItems, type XFlagItem } from '../../lib/xReview'
import { dHash } from '../route'
import { XLogo } from './glyphs'
import { useXReview } from './useXReview'
import './x.css'

// THE X FLAG (Ivan 2026-10-11: "I don't want it to be just a task. It should be like a flag").
// A dark plate at the top of Home and the X tab whenever an X article or quote post waits on him,
// one row per item with its title, and the count. Publishing-now items show below it as
// quiet status lines. Scheduled, posted and failed items never show here (Ivan 2026-10-15,
// 2026-10-22): the calendar carries them.
// Renders nothing when there is nothing to say. Every hook runs before that return.

const xReviewHref = (id: string) => dHash('content', 'x', { id })

const KIND: Record<XFlagItem['kind'], string> = { article: 'X article to review', quote: 'X quote post to review', quick: 'Quick X post' }

function StatusLine({ i }: { i: XFlagItem }) {
  const what = i.kind === 'article' ? 'Article' : i.kind === 'quick' ? 'Post' : 'Quote post'
  if (i.state === 'live') {
    return (
      <div className="xf-st xf-st-live" data-x-status="live">
        <span className="xf-st-ico"><XLogo size={12} /></span>
        <span className="xf-st-t"><b>{what} live on X</b><span>{i.title}</span></span>
        {i.url && <a className="xf-st-go" href={i.url} target="_blank" rel="noreferrer">Open ↗</a>}
      </div>
    )
  }
  const moving = i.state === 'moving'
  return (
    <a className={`xf-st xf-st-${i.state}`} data-x-status={i.state} href={xReviewHref(i.id)}>
      <span className="xf-st-ico"><XLogo size={12} /></span>
      <span className="xf-st-t">
        <b>{moving ? (i.kind === 'article' ? 'Publishing on X…' : 'Posting on X…') : `${what} did not go out`}</b>
        <span>{!moving && i.error ? i.error : i.title}</span>
      </span>
      <span className="xf-chev" aria-hidden="true">›</span>
    </a>
  )
}

export function XFlag({ className, detailed = false }: { className?: string; detailed?: boolean }) {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!detailed) return
    const interval = window.setInterval(() => setTick(n => n + 1), 60_000)
    return () => window.clearInterval(interval)
  }, [detailed])
  const x = useXReview()
  const items = useMemo(() => xFlagItems(x.list), [x.list, tick])
  const waiting = items.filter(i => i.state === 'waiting')
  const expiry = (id: string) => x.list?.quicks.find(k => k.id === id)?.expires_at
  const time = (id: string) => Date.parse(expiry(id) || '') || Infinity
  const ordered = detailed ? [...waiting].sort((a, b) => Number(a.kind === 'article') - Number(b.kind === 'article') || time(a.id) - time(b.id)) : waiting
  const rest = items.filter(i => i.state !== 'waiting')
  if (items.length === 0) return null
  return (
    <section className={`xf${className ? ' ' + className : ''}`} aria-label="X review" data-x-flag>
      {waiting.length > 0 && (
        <div className="xf-flag" data-x-waiting={waiting.length}>
          <div className="xf-head">
            <span className="xf-mark"><XLogo size={14} /></span>
            <span className="xf-h">To review on X</span>
            <b className="xf-n" aria-label={`${waiting.length} waiting`}>{waiting.length}</b>
          </div>
          {ordered.map((i, index) => {
            const expires = expiry(i.id)
            const when = detailed && i.kind === 'quick' && expires && Number.isFinite(time(i.id))
              ? new Date(expires).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }) : null
            return <Fragment key={i.id}>
            {detailed && i.kind === 'article' && ordered[index - 1]?.kind !== 'article' && <h3 style={{ margin: '12px 16px 4px', fontSize: 14 }}>Long-form articles</h3>}
            <a key={i.id} className={`xf-row${i.kind === 'quick' ? ' xf-row-quick' : ''}`} href={xReviewHref(i.id)} data-x-item={i.id}>
              <span className="xf-row-t"><small style={detailed ? { whiteSpace: 'normal' } : undefined}>{KIND[i.kind]}{when ? ` · ${i.note?.startsWith('moves') ? 'Rolls if unopened by' : 'Expires'} ${when}` : i.note ? ` · ${i.note}` : ''}</small><b>{detailed && i.kind === 'quick' ? i.title.split('\n')[0] : i.title}</b></span>
              <span className="xf-chev" aria-hidden="true">›</span>
            </a>
          </Fragment>
          })}
        </div>
      )}
      {rest.map(i => <StatusLine key={i.id} i={i} />)}
    </section>
  )
}
