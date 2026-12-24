// The pane's banners (mock `.df-ban`): owner question, dated follow-up + one-tap suggestion,
// owed with no draft, waiting on them, pushed to later, context gap (+ Ask Mattan/Davorin).
import { useEffect, useState } from 'react'
import { clientOwner, deferredCheckbackAt, eventTime, isReplyRetryExhausted, isReplyRetryPending, queuedReactionDm1, type Thread } from '../../lib/inbox'
import { fetchFollowUp, followUpSuggestion, type FollowUp } from '../../lib/followUp'
import { fetchCheckState, readCheckWait, type CheckState } from '../../lib/checkWait'
import { fetchScanHold, type ScanHold } from '../../lib/scanHold'
import { fetchBuildRaw, firstName, readFreshReply, readIvanBuild, readSwishBuild, type BuildRaw } from '../../lib/buildStatus'
import { formatReturn, returnsIn } from '../../lib/pushLater'
import { seatOf } from '../seats'
import { Btn } from '../ui/Key'
import { DIcon } from '../ui/icons'
import { Failed } from '../ui/states'
import { warsawDm, warsawDow, warsawHm } from '../ui/time'
import { owedSince } from './model'
import type { DmVerbs } from './verbs'

/** `read` every 60 s while the tab is visible. A tick that lands while it is hidden is skipped, and runs once when the tab is visible again. */
function everyMinuteWhileVisible(read: () => void): () => void {
  let skipped = false
  const iv = setInterval(() => { if (document.visibilityState === 'hidden') skipped = true; else read() }, 60_000)
  const onVisible = () => { if (skipped && document.visibilityState === 'visible') { skipped = false; read() } }
  document.addEventListener('visibilitychange', onVisible)
  return () => { clearInterval(iv); document.removeEventListener('visibilitychange', onVisible) }
}

const firstOf = (t: Thread) => firstName(t.prospect_name) || t.prospect_name

export function OwnerHoldBanner({ t, verbs, onNote, onRetry }: { t: Thread; verbs: DmVerbs; onNote: () => void; onRetry: () => void }) {
  const hold = t.ownerConfirmation
  if (!hold) return null
  const owner = clientOwner(t.client_id)?.owner ?? 'the owner'
  const retry = isReplyRetryPending(hold)
  const manualReply = isReplyRetryExhausted(hold)
  return (
    <div className="dm-ban dm-ban-hl" role="note">
      <b><DIcon name="person" />{manualReply ? 'Write this reply yourself' : retry ? 'Drafting retries on its own' : `Confirm with ${owner}`}</b>
      <p>{hold.context_gap?.question || (retry ? 'The reply drafter will try again shortly.' : 'The drafter has a question only the owner can answer.')}</p>
      {hold.context_gap?.why && <p className="dm-meta">{hold.context_gap.why} · {manualReply ? 'no reply is queued' : 'internal question, no reply is queued'}</p>}
      {!retry && <div className="dm-ban-row">
        {!manualReply && <Btn verb="hold-release" title="You have the answer: write the reply yourself" onClick={() => { void verbs.holdRelease(t) }}>Release hold</Btn>}
        {!manualReply && <Btn verb="hold-note" onClick={onNote}>Add the answer as a note</Btn>}
        <Btn verb="retry" onClick={onRetry}>Retry</Btn>
        <Btn verb="hold-discard" onClick={() => { void verbs.holdDiscard(t) }}>Discard</Btn>
      </div>}
    </div>
  )
}

/** Rise and Arch: the dated follow-up on this person (Change / Clear), or the planner's one-tap
 *  suggestion while a draft is open. Setting a date on a draftless thread is the Later key now
 *  (later.ts): the separate "Follow up on a date" key and form are gone. `tick` re-reads the date
 *  after the Later key wrote one. */
export function FollowUpBanner({ t, verbs, tick }: { t: Thread; verbs: DmVerbs; tick: number }) {
  const supported = seatOf(t.client_id) === 'risedtc' || seatOf(t.client_id) === 'arch'
  const [fu, setFu] = useState<FollowUp | null>(null)
  const [state, setState] = useState<'loading' | 'ok' | 'failed'>('loading')
  const [busy, setBusy] = useState(false)
  const [n, setN] = useState(0)
  useEffect(() => {
    if (!supported) return
    let live = true
    fetchFollowUp(t.prospect_id).then(f => { if (live) { setFu(f); setState('ok') } }).catch(() => { if (live) setState('failed') })
    return () => { live = false }
  }, [t.prospect_id, supported, tick, n])
  if (!supported || state === 'loading') return null
  if (state === 'failed') return <Failed compact what="the follow-up date" onRetry={() => setN(x => x + 1)} />
  const first = firstOf(t)
  const stamp = async (at: string | null, note: string) => {
    setBusy(true)
    if (await verbs.followUp(t, at, note)) setN(x => x + 1)
    setBusy(false)
  }
  if (fu) {
    return (
      <div className="dm-ban">
        <b><DIcon name="time" />Later: a follow-up drafts {formatReturn(fu.at)}</b>
        <p>{returnsIn(fu.at)}{fu.note ? ` · ${fu.note}` : ''} · if {first} writes first, the date is dropped.</p>
        <div className="dm-ban-row">
          <Btn verb="follow-up-date" disabled={busy} onClick={() => { void stamp(null, fu.note ?? '') }}>Change</Btn>
          <Btn verb="follow-up-clear" disabled={busy} onClick={async () => { setBusy(true); if (await verbs.followUpClear(t)) setFu(null); setBusy(false) }}>Clear</Btn>
        </div>
      </div>
    )
  }
  const sug = followUpSuggestion(t.draft?.draft_evidence)
  if (!sug) return null
  return (
    <div className="dm-ban dm-ban-hl">
      <b><DIcon name="time" />{first} asked to hear from you again later{sug.dated ? `, around ${formatReturn(sug.at)}` : ''}.</b>
      <p>{sug.why ? <q>{sug.why}</q> : null} Send the reply now; on that date a follow-up is drafted for you to approve. If {first} writes first, the date is dropped.</p>
      <div className="dm-ban-row">
        <Btn verb="follow-up" disabled={busy} onClick={() => { void stamp(sug.at, sug.why) }}>Follow up {warsawDow(sug.at)} {warsawDm(sug.at)}</Btn>
        <Btn verb="follow-up-date" disabled={busy} onClick={() => { void stamp(null, sug.why) }}>Another date</Btn>
      </div>
    </div>
  )
}

export function NoDraftBanner({ t, now }: { t: Thread; now: number }) {
  const rise = seatOf(t.client_id) === 'risedtc'
  const [hold, setHold] = useState<ScanHold | null>(null)
  useEffect(() => {
    setHold(null)
    if (!rise) return
    let live = true
    fetchScanHold(t.prospect_id).then(h => { if (live) setHold(h) }).catch(() => {})
    return () => { live = false }
  }, [t.prospect_id, rise])
  // SwishDM: a reply before the first message waits for the search check that runs after the accept
  const swish = seatOf(t.client_id) === 'swishdm'
  const [check, setCheck] = useState<CheckState | null>(null)
  const lastId = t.last.id   // a new message on the thread re-reads the check
  useEffect(() => { setCheck(null) }, [t.prospect_id])
  useEffect(() => {
    if (!swish) return
    let live = true
    // re-read every minute: the check finishing changes the prospect row, never the thread. A failed read
    // keeps what the pane last knew and is tried again on the next tick.
    const read = () => { fetchCheckState(t.prospect_id).then(c => { if (live) setCheck(c) }).catch(() => {}) }
    read()
    const stop = everyMinuteWhileVisible(read)
    return () => { live = false; stop() }
  }, [t.prospect_id, swish, lastId])
  // Ivan + SwishDM: the scan/report/audit build after a yes. Re-read every minute like the check above:
  // the build moving on changes the prospect row, never the thread.
  const ivan = seatOf(t.client_id) === 'ivan'
  const [build, setBuild] = useState<BuildRaw | null>(null)
  useEffect(() => { setBuild(null) }, [t.prospect_id])
  useEffect(() => {
    if (!swish && !ivan) return
    let live = true
    const read = () => { fetchBuildRaw(t.prospect_id).then(b => { if (live) setBuild(b) }).catch(() => {}) }
    read()
    const stop = everyMinuteWhileVisible(read)
    return () => { live = false; stop() }
  }, [t.prospect_id, swish, ivan, lastId])
  const wait = swish ? readCheckWait(check, t.messages, now) : null
  const since = owedSince(t)
  if (!since) return null
  // the minute re-read re-renders, so Date.now() keeps 'N min ago' and the fresh-reply window current even if `now` is the load time
  const ctx = { first: firstOf(t), since, now: Math.max(now, Date.now()), hm: warsawHm }
  const built = (build ? (swish ? readSwishBuild(build.sw, ctx) : ivan ? readIvanBuild(build.sb, ctx) : null) : null)
    ?? (swish ? readFreshReply(ctx, 15, build?.readAt) : ivan ? readFreshReply(ctx, 5) : null)
  const days = Math.max(0, Math.round((now - Date.parse(since)) / 86_400_000))
  if (t.client_id === 'anna' || t.client_id === 'leah') return <div className="dm-ban dm-ban-hl"><b>{firstOf(t)} is waiting for a reply.</b><p>Write your reply below, or use Draft it to prepare a reply for review.</p></div>
  if (wait) return (
    <div className="dm-ban" data-ban="check-wait">
      <b><DIcon name="time" />{firstOf(t)} replied before the first message. The ChatGPT and Gemini check on {t.prospect_company || 'their brand'} is still running{wait.startedAt ? ` (started ${warsawHm(wait.startedAt)})` : ''}.</b>
      <p>The reply drafts itself here once the check finishes, usually within the hour. You can also write it yourself below.</p>
    </div>
  )
  if (built) return (
    <div className={built.tone === 'alert' ? 'dm-ban dm-ban-hl' : 'dm-ban'} data-ban="build-status">
      <b><DIcon name={built.tone === 'alert' ? 'alert' : 'time'} />{built.head}</b>
      <p>{built.body}</p>
      {built.url && <div className="dm-ban-row"><a className="d-link" href={built.url} target="_blank" rel="noreferrer" data-verb="build-page">Open the page</a></div>}
    </div>
  )
  if (hold?.correction) return (
    <div className="dm-ban dm-ban-hl" data-ban="company-correction">
      <b><DIcon name="alert" />{firstOf(t)} says the company changed. No scan or draft goes out.</b>
      <p>{hold.reason} Write a reply below, or mark it solved if there is nothing to send.</p>
    </div>
  )
  if (hold?.owed) return (
    <div className="dm-ban">
      <b><DIcon name="time" />The scan for {firstOf(t)} is in progress.</b>
      <p>The reply draft will appear here once the scan passes review.{hold.reason ? ` Last step: ${hold.reason}` : ''}</p>
    </div>
  )
  if (hold) return (
    <div className="dm-ban dm-ban-hl">
      <b><DIcon name="alert" />The reply for {firstOf(t)} is waiting on the scan.</b>
      <p>{hold.reason || 'The scan is on hold.'} {hold.url ? 'Review the held page or write a reply below.' : 'You can write a reply below while the scan is unavailable.'}</p>
      {hold.url && <div className="dm-ban-row"><a className="d-link" href={hold.url} target="_blank" rel="noreferrer" data-verb="scan-hold-page">Open the held page</a></div>}
    </div>
  )
  return (
    <div className="dm-ban dm-ban-hl">
      <b><DIcon name="alert" />{firstOf(t)} is owed a reply: {days === 0 ? 'today' : `${days} day${days === 1 ? '' : 's'}`}, no draft.</b>
      <p>{days > 14 && <span>Past two weeks the drafter stops. </span>}<span className="dm-hint">Write it yourself, ask Claude for a draft, or press Later to follow up on a date.</span></p>
    </div>
  )
}

/** A sent came-back follow-up permanently stops the scripted ladder (DM Sequence _cbHold). */
export function hasSentCamebackFollowup(t: Pick<Thread, 'messages'>): boolean {
  return t.messages.some(m => m.direction === 'outbound' && Boolean(m.sent_at) && /cameback_followup/i.test(m.ai_model ?? ''))
}

export function CheckBackBanner({ t }: { t: Thread }) {
  const checkbackAt = deferredCheckbackAt(t)
  if (!checkbackAt) return null
  return (
    <div className="dm-ban" role="note">
      <b><DIcon name="time" />Check back {warsawDow(checkbackAt)} {warsawDm(checkbackAt)}</b>
      <p>A follow-up is due for drafting on this date. If {firstOf(t)} writes first, the new reply takes priority.</p>
    </div>
  )
}

export function WaitingBanner({ t }: { t: Thread }) {
  const checkbackAt = deferredCheckbackAt(t)
  if (checkbackAt) return <CheckBackBanner t={t} />
  const queued = queuedReactionDm1(t)
  if (queued) return (
    <div className="dm-ban" role="note" data-ban="first-dm-queued">
      <b><DIcon name="time" />The first message to {firstOf(t)} sends by itself.</b>
      <p className="dm-hint">It is approved{queued.reactionQueueCheck ? ` and waits for the ChatGPT and Gemini check on ${t.prospect_company || 'their brand'}` : ''}. Messages go out from 10:00 to 20:00 Warsaw time. Nothing is owed.</p>
    </div>
  )
  const lo = t.messages.filter(m => m.direction === 'outbound' && m.sent_at).at(-1)
  const dated = seatOf(t.client_id) !== 'ivan'
  const cbDone = !dated && hasSentCamebackFollowup(t)
  if (t.client_id === 'anna' || t.client_id === 'leah') return <div className="dm-ban"><b>Waiting on {firstOf(t)}.</b><p className="dm-hint">You can write another reply below.</p></div>
  return (
    <div className="dm-ban">
      <b><DIcon name="time" />Waiting on {firstOf(t)}{lo ? ` since ${warsawDow(eventTime(lo))} ${warsawDm(eventTime(lo))}` : ''}.</b>
      <p className="dm-hint">Nothing is owed. {cbDone ? 'No more scripted messages after the follow-up. A new reaction gets a draft here.' : <>Write again, or {dated ? 'press Later and a follow-up is drafted on that date' : 'leave it; the ladder sends the next step'}.</>}</p>
    </div>
  )
}

export function PushedBanner({ t, verbs }: { t: Thread; verbs: DmVerbs }) {
  if (!t.draftSnoozedUntil) return null
  return (
    <div className="dm-ban">
      <b><DIcon name="time" />Pushed to {formatReturn(t.draftSnoozedUntil)}.</b>
      <p>Out of your queue until then, {returnsIn(t.draftSnoozedUntil)}. It comes back sooner if {firstOf(t)} writes.</p>
      <div className="dm-ban-row"><Btn verb="bring-back-now" onClick={() => { void verbs.bringBackNow(t) }}>Bring back now</Btn></div>
    </div>
  )
}

export function GapBanner({ t }: { t: Thread; verbs: DmVerbs }) {
  const gap = t.draft?.context_gap
  if (!gap) return null
  const owner = clientOwner(t.client_id)
  return (
    <div className="dm-ban dm-ban-warn">
      <b><DIcon name="alert" />This answers something {owner ? `${owner.owner}'s` : 'our own'} notes do not cover.</b>
      {gap.why && <p>{gap.why}</p>}
      {gap.question && <p>{owner ? `For ${owner.owner}: ` : ''}<q>{gap.question}</q></p>}
      <div className="dm-ban-row">
        {gap.chat_url && <a className="d-link" href={gap.chat_url} target="_blank" rel="noreferrer" data-verb="gap-chat">open the conversation</a>}
        <span className="dm-meta dm-hint">Optional. You can send this draft as it is.</span>
      </div>
    </div>
  )
}
