// Which banners a thread shows, in the mock's order.
import { canSendRejectedDm } from '../../lib/rejectedDm'
import type { Thread } from '../../lib/inbox'
import { CheckBackBanner, FollowUpBanner, GapBanner, NoDraftBanner, OwnerHoldBanner, PushedBanner, WaitingBanner } from './Banners'
import type { DmVerbs } from './verbs'
import { blockedFollowup } from './upcoming'
import { ClientQuestion } from './ClientQuestion'
import type { RefObject } from 'react'

export function Banners({ t, verbs, now, owed, hasDraft, onNote, reload, fuTick, onSendAnyways, sending, v4 = false, questionDirty }: {
  t: Thread; verbs: DmVerbs; now: number; owed: boolean; hasDraft: boolean; onNote: () => void; reload: () => void; fuTick: number
  /** Brief 4: Pushed and Gap ride inside the draft card (DraftStrips); Waiting is a centred system line. */
  onSendAnyways?: () => void; sending?: boolean
  v4?: boolean
  questionDirty?: RefObject<boolean>
}) {
  if (t.spam) return null
  const blocked = blockedFollowup(t)
  const override = t.draft && canSendRejectedDm(t.draft) && onSendAnyways && <div className="dm-ban-row"><button type="button" className="dm-email-reply dm-send-anyways" disabled={sending} onClick={onSendAnyways}>Send anyway</button></div>
  if (v4) return <>
    {override}
    <ClientQuestion key={t.prospect_id} t={t} verbs={verbs} questionDirty={questionDirty} />
    <OwnerHoldBanner t={t} verbs={verbs} onNote={onNote} onRetry={reload} />
    <FollowUpBanner t={t} verbs={verbs} tick={fuTick} />
    {blocked && <div className="dm-ban dm-ban-hl dx-ban-bad" role="note"><b>Follow-up blocked</b><p>{blocked.reason}. The message was not sent.</p><p>Read the thread, send the rejected draft anyway, or write a replacement below.</p></div>}
    {!hasDraft && !t.ownerConfirmation && !blocked && (owed ? <NoDraftBanner t={t} now={now} /> : <div className="dx-sys"><WaitingBanner t={t} /></div>)}
  </>
  return <>
    {override}
    <ClientQuestion key={t.prospect_id} t={t} verbs={verbs} questionDirty={questionDirty} />
    <OwnerHoldBanner t={t} verbs={verbs} onNote={onNote} onRetry={reload} />
    <FollowUpBanner t={t} verbs={verbs} tick={fuTick} />
    {blocked && <div className="dm-ban dm-ban-hl" role="note"><b>Follow-up blocked</b><p>{blocked.reason}. The message was not sent.</p><p>Read the thread, send the rejected draft anyway, or write a replacement below.</p></div>}
    {!hasDraft && !t.ownerConfirmation && !blocked && (owed ? <NoDraftBanner t={t} now={now} /> : <WaitingBanner t={t} />)}
    {hasDraft && <CheckBackBanner t={t} />}
    {hasDraft && <PushedBanner t={t} verbs={verbs} />}
    {hasDraft && <GapBanner t={t} verbs={verbs} />}
  </>
}

/** Brief 4: the draft's own strips (CheckBack, Pushed, Gap), attached inside the draft card. Same components. */
export function DraftStrips({ t, verbs }: { t: Thread; verbs: DmVerbs }) {
  if (t.spam || !t.draft) return null
  return <>
    <CheckBackBanner t={t} />
    <PushedBanner t={t} verbs={verbs} />
    <GapBanner t={t} verbs={verbs} />
  </>
}
