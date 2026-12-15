import { replyDecision } from '../../lib/replyDecision'
/* ==========================================================================
   src/wb/thread/Conversation.tsx — S14 / S34, Direction A.

   Rebuilt from src/exp/v2c/ThreadPeer.tsx (the ladder and the pane head) and
   src/screens/ThreadScreen.tsx (the conversation itself). Every write, every
   confirm sheet, the half-send report, the both-legs-or-neither discard, the
   edit-then-push save order, the read stamp, the pin-to-newest scroll, the
   textarea auto-grow, the dispatcher-mirroring bubble split and every string are
   the ones that were there.

   What changed is the view:
     · the pane head and the thread's own nav are ONE compact sticky head, so the
       name, the avatar and the close are said once instead of twice,
     · the stage ladder is the system's Stepper (done / current / todo),
     · THE OTHER PARTY IS NOT BOXED. Their words sit on the canvas; only what we
       drafted or sent carries a box, because the box is what marks our own turn,
     · every message carries a mono time, and a day is a DayHeader.
   ========================================================================== */
import { useEffect, useRef, useState } from 'react'
import { OwnerConfirmation } from '../../components/OwnerConfirmation'
import { DraftExplanation } from '../../components/DraftExplanation'
import { Banner, Button, Chip, Composer, DayHeader, EmptyState, Icon, IconButton, Popover, PopoverItem, Stepper, Textarea } from '../../ds'
import { Bar, Body, Group, Head, Screen } from '../kit'
import { ChatLink, Face } from '../dms/parts'
import { RestoreStrip } from './RestoreStrip'
import { FollowUpStrip } from './FollowUpStrip'
import { ContextSheet } from '../sheets/Context'
import { Linkified } from '../chrome/Linkified'
import { useConfirm } from '../chrome/ConfirmSheet'
import { formatReturn, returnsIn, usePushLater } from '../../lib/pushLater'
import {
  approveDraft, channelFamilies, canComposeEmail, composeReply, discardLegs, draftLegs, legFailureText, holdReason, isEngineRetired, isHiddenRetired, isIntentionalStop, retiredLabel, stopLabel, dismissConfirmation, clientOwner, escalateDraftToClient, isReplyRetryPending, isInternalConfirmation, isDraft, isPendingSend, pendingSendLabel, sentThenPending, shownTime, isFollowUp, isMixedChannel,
  reviewedEmailMirror, saveDraftEmail, saveDraftText, snoozeDraft, unsnoozeDraft,
  markThreadRead, messageChannel, threadChatId, ladderSteps, sendFailed, isUnreachableSend, unreachableLabel,
  offersReplyMyself, REPLY_MYSELF, type DiscardMode,
  type InboxMessage, type MsgChannel, type Thread, eventTime, emailSenderLabel, threadEmailSender } from '../../lib/inbox'
import { copyRouteTag, label, threadLaneLabel } from '../../lib/labels'
import { deleteThread, markNotSpam, markSpam } from '../../lib/inbox'
import { askAbout } from '../ask/askAbout'
import './thread.css'

function clientName(id: string): string {
  if (id === 'risedtc') return 'Rise'
  if (id === 'arch') return 'Arch'
  if (id === 'ivan') return 'Ivan'
  return id.charAt(0).toUpperCase() + id.slice(1)
}

// How a leg is named to Ivan: by the pipe it rides, which is the only thing that
// distinguishes the two rows he is approving. legPipe is the header form (the
// address is already on the card); legName carries it for the confirm sheets,
// where the sheet is the last thing he reads before both messages go out.
function legPipe(m: InboxMessage): string {
  const c = messageChannel(m)
  if (c === 'email') return 'email'
  if (c === 'inmail') return 'InMail'
  if (c === 'invite') return 'connection note'
  return 'DM'
}

function legName(m: InboxMessage): string {
  const c = messageChannel(m)
  if (c === 'email') return m.recipient_email ? `email to ${m.recipient_email}` : 'email'
  if (c === 'inmail') return 'InMail'
  if (c === 'invite') return 'connection note'
  return 'LinkedIn DM'
}

// The scan-delivery model the sender mails a scan link for even without
// email_mirror_text (Outreach - Send Messages, mirror branch).
const SCAN_DELIVERY_MODEL = 'rise_dm2_scan_delivery_v1'

// A stall bump, as opposed to a dated or hand follow-up: the bump lane is one
// per person, ever, and never redrafts a discarded one.
function isBump(m: InboxMessage): boolean {
  return /stall_bump|_bump_|bump_v|^swishdm_reply_stall_v1$/.test(m.ai_model ?? '')
}

function dayLabel(iso: string): string {
  const d = new Date(iso)
  if (d.toDateString() === new Date().toDateString()) return 'Today'
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
}

/** The clock on a message. A time, in mono, on every one of them. */
function clockTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
}

// Micro-label shown above an outbound message. Truthful about queue/send state.
// The channel it rode is carried by the chip beside it, not by this text.
function outLabel(m: InboxMessage, stage: string): { text: string; failed: boolean } {
  // E1: the SAME predicate the ladder's failed rung reads (lib/inbox), so the
  // rung and the message under it can never disagree about whether a send
  // failed. It was `send_blocked_at && reason !== 'discarded_in_inbox'` here,
  // which also caught a race hold and a lint hold — both recoverable, both one
  // tap from being sent, and neither a failure.
  // LinkedIn will not deliver to this person (Ivan 10-21): muted, never "Send failed".
  if (isUnreachableSend(m)) return { text: unreachableLabel(m), failed: false }
  if (sendFailed(m)) {
    return { text: `Send failed: ${label(m.send_blocked_reason)}`, failed: true }
  }
  if (isIntentionalStop(m)) return { text: stopLabel(m), failed: false }
  // Approved and not sent (a SwishDM DM1 waits for the accept, anything else is queued): never worded as a send.
  if (isPendingSend(m)) return { text: pendingSendLabel(m), failed: false }
  // manual_mirror = the human typed it in the LinkedIn app; the sync mirrored it in.
  const manual = m.ai_model === 'manual_mirror' ? ' · typed on LinkedIn' : ''
  if (m.message_type === 'connection_note') {
    return stage === 'connection_sent'
      ? { text: 'Not accepted yet', failed: false }
      : { text: `Sent${manual}`, failed: false }
  }
  return { text: `Sent${manual}`, failed: false }
}

const CHAN_TEXT: Record<MsgChannel, string> = {
  email: 'EMAIL', inmail: 'INMAIL', dm: 'DM', invite: 'INVITE',
}

/* A channel is a category, and a category is never a colour: the chip says which
   pipe it rode, in words, at the one chip size the system has. */
function ChanChip({ chan }: { chan: MsgChannel }) {
  return <Chip>{CHAN_TEXT[chan]}</Chip>
}

// Header line: what surfaces this conversation is actually running on.
// threadKind collapses to 'email' the moment ONE email exists, which read as
// "Email" on a thread that is 6 LinkedIn messages and 1 email.
function channelSummary(ms: InboxMessage[]): string {
  const name = { linkedin: 'LinkedIn', inmail: 'InMail', email: 'Email' }
  const fams = channelFamilies(ms)
  if (fams.length === 0) return 'LinkedIn'
  if (fams.length === 1) return name[fams[0]]
  return fams.map(f => (f === 'email' ? 'email' : name[f])).join(' + ')
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/* R1 · WHAT A CONVERSATION WITH NO MESSAGES SAYS.

   The message pane mapped `bubbles` and nothing else, so a thread whose only
   row is a pending draft (or whose every message was discarded) rendered an
   empty box between the ladder and the draft card — on the phone, a blank
   screen. The sub-line is the one fact that changes what the void means: a
   draft below is the first thing that will ever have been said here, and
   without one nothing has happened on this thread at all.

   Pure and exported so the branch is testable without mounting the pane. */
export function emptyCopy(thread: Pick<Thread, 'draft'>): { title: string; sub: string } {
  return {
    title: 'No messages yet.',
    sub: thread.draft
      ? 'The draft below is the first one.'
      : 'Nothing has been sent or received on this thread yet.',
  }
}

/* THE LADDER, as the system's Stepper. It is the one fact the thread's own
   header cannot express: that header prints the stage string, which says nothing
   about what came before or what comes next. An unknown stage still prints its
   label rather than a guessed position, and an off-pipeline stage says so.

   E1: every state comes from `ladderSteps(thread)` now — a pure derivation over
   real fields, unit-tested in lib/inbox.test.ts — so this function renders and
   decides nothing. The fourth state, `failed`, is drawn only where a field
   proves a send was blocked and is not coming back. */
function Ladder({ thread }: { thread: Thread }) {
  const view = ladderSteps(thread)
  const stage = thread.stage
  if (view.kind === 'off') {
    return (
      <span className="a-wrapline" title={`Stage: ${label(stage)}`}>
        <Icon name="blocked" size={16} />
        {/* It printed "Archived" for `disqualified` and `bounced` too, which are
            three different exits with three different meanings. */}
        <span className="a-meta">{label(stage)}</span>
      </span>
    )
  }
  if (view.kind === 'unknown') {
    // A stage this app has not been taught. Say so rather than draw a guess, and
    // say it in words, not the raw column.
    return <span className="a-meta a-dim">{stage ? label(stage) : 'no stage'}</span>
  }
  return (
    <span className="a-thread-ladder" title={`Stage: ${label(stage)}`}>
      <Stepper label="Stage" steps={view.steps} />
    </span>
  )
}

export function Conversation({ thread, refresh, onBack, onClose, onAsk, mobile }: {
  thread: Thread
  refresh: () => void
  onBack: () => void
  onClose: () => void
  onAsk: () => void
  mobile: boolean
}) {
  const draft = thread.draft
  const [edited, setEdited] = useState(draft?.message_text ?? '')
  // Collapsed by default: the composer sits BELOW the scrollable message pane
  // inside an overflow:hidden shell, so anything that grows it can push
  // Approve/Discard off-screen with no way to scroll to them.
  const [showEmail, setShowEmail] = useState(false)
  const [editedEmail, setEditedEmail] = useState(draft?.email_mirror_text ?? '')
  // The other leg (Thread.companionDraft): a second pending row on a different
  // channel, staged as one intent with this one. Its own box, its own edits, and
  // it rides EVERY decision below — a DM promising an email must not be sendable
  // without the email that backs it, and vice versa.
  const companion = thread.companionDraft
  const [editedCompanion, setEditedCompanion] = useState(companion?.message_text ?? '')
  // Answerability gate: optional escalation. Never gates Approve & send.
  const [askNote, setAskNote] = useState('')
  const [asking, setAsking] = useState(false)
  const [draftErr, setDraftErr] = useState('')
  const [reply, setReply] = useState('')
  const [composeErr, setComposeErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [showCtx, setShowCtx] = useState(false)
  const [moreOpen, setMoreOpen] = useState<{ top: number; right: number } | null>(null)
  const [routeWhy, setRouteWhy] = useState(false)
  const msgsRef = useRef<HTMLDivElement>(null)
  const editRef = useRef<HTMLDivElement>(null)
  const confirm = useConfirm()
  const pushLater = usePushLater()

  // Re-seed the editor when the draft row changes (e.g. after a refresh), AND
  // when the same row's text changes under an untouched editor. The saved copy
  // paints pending drafts with capability links redacted to "[link]"; seeding
  // only on a new id left that text in the box after the live read landed, one
  // tap from being approved (check3-drafts E1.13). An editor he has typed in is
  // never overwritten.
  const seeded = useRef({ id: '', text: '', email: '', cid: '', ctext: '' })
  useEffect(() => {
    const was = seeded.current
    const text = draft?.message_text ?? ''
    const email = draft?.email_mirror_text ?? ''
    if ((draft?.id ?? '') !== was.id) { setEdited(text); setEditedEmail(email) }
    else {
      setEdited(cur => (cur === was.text ? text : cur))
      setEditedEmail(cur => (cur === was.email ? email : cur))
    }
    seeded.current = { ...seeded.current, id: draft?.id ?? '', text, email }
  }, [draft?.id, draft?.message_text, draft?.email_mirror_text])
  useEffect(() => {
    const was = seeded.current
    const ctext = companion?.message_text ?? ''
    if ((companion?.id ?? '') !== was.cid) setEditedCompanion(ctext)
    else setEditedCompanion(cur => (cur === was.ctext ? ctext : cur))
    seeded.current = { ...seeded.current, cid: companion?.id ?? '', ctext }
  }, [companion?.id, companion?.message_text])

  // Grow the edit box to fit the draft (capped by max-height in CSS) so long
  // drafts are readable and editable without a tiny scroll window.
  useEffect(() => {
    const el = editRef.current?.querySelector('textarea')
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [edited, draft?.id])

  // Sanctioned: stamps read_at on REAL inbound rows. Fire and forget.
  useEffect(() => {
    if (thread.unread > 0) markThreadRead(thread.prospect_id).catch(console.error)
  }, [thread.prospect_id, thread.unread])

  // Keep the conversation pinned to the newest message.
  useEffect(() => {
    const el = msgsRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [thread.messages.length, thread.prospect_id])

  async function onApprove() {
    if (!draft) return
    const ok = await confirm({
      title: `Send to ${thread.prospect_name}?`,
      message: companion
        ? `Both legs go out: the ${legName(draft)} and the ${legName(companion)}. `
          + 'The sender picks them up within about 2 minutes.'
        : 'The sender picks it up within about 2 minutes.',
      confirmText: companion ? 'Approve & send both' : 'Approve & send',
    })
    if (!ok) return
    setBusy(true); setDraftErr('')
    try {
      // Email first, deliberately: approveDraft stamps approved_at, and the email
      // save guards on that being null. Saving after would silently no-op and send
      // the pre-edit copy to their inbox.
      if (draft.email_mirror_text != null && editedEmail !== draft.email_mirror_text) {
        await saveDraftEmail(draft.id, editedEmail)
      }
      await approveDraft(draft.id, edited, threadChatId(thread), { ...draft, email_mirror_text: reviewedEmailMirror(draft, editedEmail) })
      // The other leg is a SEPARATE row, so it is a separate approve — and the
      // first one has already gone. A failure here is reported as the half-send it
      // is, naming the leg that is still sitting there, rather than as "approve
      // failed" over a message that is already queued.
      if (companion) {
        try {
          await approveDraft(
            companion.id, editedCompanion,
            messageChannel(companion) === 'email' ? null : threadChatId(thread), companion,
          )
        } catch (e2) {
          setDraftErr(`The ${legName(draft)} is queued, but the ${legName(companion)} `
            + `did not go through: ${errText(e2)} It is still waiting here.`)
        }
      }
      refresh()
    }
    catch (e) { setDraftErr(errText(e)) }
    finally { setBusy(false) }
  }

  // The spam folder's two controls (Ivan, 2026-09-07). Filing is confirmed
  // because it closes the row for the engine too; unfiling is one tap, since
  // the cost of a wrong "spam" is a lost lead and the way back has to be cheap.
  async function onSpam() {
    const ok = await confirm({
      title: 'File as likely spam?',
      message: `${thread.prospect_name} leaves the inbox and the reply lane, and any pending draft is discarded. "Not spam" on the thread brings it back.`,
      confirmText: 'File as spam',
      danger: true,
    })
    if (!ok) return
    setBusy(true)
    try { await markSpam(thread); refresh(); onBack() } finally { setBusy(false) }
  }
  // Delete the conversation from the seat's LinkedIn inbox (Ivan, 2026-09-22). Confirmed,
  // because it cannot be undone and closes the person for every lane.
  async function onDelete() {
    const ok = await confirm({
      title: 'Delete from the seat on LinkedIn?',
      message: `The conversation with ${thread.prospect_name} is deleted from the seat's LinkedIn inbox and this person is closed for every lane. It cannot be undone, and ${thread.prospect_name} still has their own copy.`,
      confirmText: 'Delete from seat',
      danger: true,
    })
    if (!ok) return
    setBusy(true)
    try { await deleteThread(thread); refresh(); onBack() }
    catch (e) { window.alert(`Not deleted: ${e instanceof Error ? e.message : String(e)}`) }
    finally { setBusy(false) }
  }
  async function onNotSpam() {
    setBusy(true)
    try { await markNotSpam(thread); refresh() } finally { setBusy(false) }
  }

  // Retire the internal question by hand: the thread was already decided (a
  // "no" that was a no) and the drafter's question has nobody to answer it.
  async function onDismissHold() {
    const hold = thread.ownerConfirmation
    if (!hold) return
    const ok = await confirm({
      title: 'Discard this internal question?',
      message: 'No reply will be drafted for it. The thread stays reachable, and a new message from them starts a fresh draft.',
      confirmText: 'Discard',
      danger: true,
    })
    if (!ok) return
    setBusy(true); setDraftErr('')
    try {
      const done = await dismissConfirmation(hold.id)
      if (!done) setDraftErr('This question was already retired or answered. Nothing was changed.')
      refresh()
    } catch (e) { setDraftErr(errText(e)) }
    finally { setBusy(false) }
  }

  async function onDiscard() {
    if (!draft) return
    // One bump per person, ever: the bump lane never redrafts someone whose bump
    // was discarded. Later is the safe answer, so the sheet says so.
    const bump = isBump(draft)
    let mode: DiscardMode = null
    const ok = await confirm({
      title: companion ? 'Discard both drafts?' : bump ? 'Discard this follow-up?' : 'Discard this draft?',
      message: (companion
        ? `Neither the ${legName(draft)} nor the ${legName(companion)} will be sent.`
        : 'It will not be sent.')
        + (bump ? ` A discarded follow-up is never redrafted for ${thread.prospect_name.split(' ')[0]}. Later keeps it for another day.` : ''),
      confirmText: 'Discard',
      altText: offersReplyMyself(thread) ? "Discard, I'll reply myself" : undefined,
      onAlt: () => { mode = REPLY_MYSELF },
      danger: true,
    })
    if (!ok) return
    setBusy(true); setDraftErr('')
    try {
      // Both legs or neither, and A FALSE IS NOT A DISCARD on either leg.
      // Discarding an already-approved row used to leave the inbox while the
      // message still went out on the next tick; the write now refuses it and
      // every refused leg is named here. The companion's refusal used to be
      // swallowed.
      const failed = await discardLegs(draftLegs(thread), mode)
      if (failed.length) setDraftErr(failed.map(legFailureText).join(' '))
      refresh()
    } catch (e) { setDraftErr(errText(e)) }
    finally { setBusy(false) }
  }

  // "Later" — the decision that was missing between the two terminal ones. Any
  // edit he has already made in the box is saved with the push: he often fixes
  // the copy first and only then decides the timing is wrong, and losing that
  // work would teach him to discard instead.
  async function onPushLater() {
    if (!draft) return
    const until = await pushLater(thread.prospect_name)
    if (!until) return
    setBusy(true); setDraftErr('')
    try {
      if (edited !== draft.message_text) await saveDraftText(draft.id, edited)
      if (draft.email_mirror_text != null && editedEmail !== draft.email_mirror_text) {
        await saveDraftEmail(draft.id, editedEmail)
      }
      await snoozeDraft(draft.id, until)
      // The other leg travels with it — a push that parked only half of a pair
      // would leave the rest sendable on its own.
      if (companion) {
        if (editedCompanion !== companion.message_text) await saveDraftText(companion.id, editedCompanion)
        await snoozeDraft(companion.id, until)
      }
      refresh()
    } catch (e) { setDraftErr(errText(e)) }
    finally { setBusy(false) }
  }

  async function onBringBack() {
    if (!draft) return
    setBusy(true); setDraftErr('')
    try {
      await unsnoozeDraft(draft.id)
      if (companion) await unsnoozeDraft(companion.id)
      refresh()
    }
    catch (e) { setDraftErr(errText(e)) }
    finally { setBusy(false) }
  }

  // Approving a REVIEWED draft asked for confirmation while typing a fresh
  // message and sending it asked for none, which is backwards — the freehand path
  // is the one nothing has read. Same sheet, same wording as the approve path, so
  // the two consequential actions on this screen behave the same way.
  async function onSend() {
    const t = reply.trim()
    if (!t || busy) return
    const ok = await confirm({
      title: `Send this to ${thread.prospect_name}?`,
      message: 'Your own words, not a reviewed draft. The sender picks it up within about 2 minutes.',
      confirmText: 'Send it',
    })
    if (!ok) return
    setBusy(true); setComposeErr('')
    try {
      const failed = await composeReply(thread, t)
      setReply('')
      if (failed.length) setComposeErr(`Your reply is queued. ${failed.map(legFailureText).join(' ')}`)
      refresh()
    }
    catch (e) { setComposeErr(errText(e)) }
    finally { setBusy(false) }
  }

  // Messages: everything except discarded rows and unapproved drafts (drafts
  // live in the card).
  // Sent items in true send order, then every pending send after them.
  const bubbles = sentThenPending(thread.messages.filter(
    m => m.send_blocked_reason !== 'discarded_in_inbox' && !isDraft(m) && !isInternalConfirmation(m) && !isHiddenRetired(m),
  ))
  const onScreen = bubbles.filter(m => !isEngineRetired(m))
  // Judged on what is actually ON SCREEN — a pending email draft sitting in the
  // card below has not happened yet and must not relabel the conversation.
  const mixed = isMixedChannel(onScreen)
  // The header's own copy of the list row's lane/route tags (see the sub line
  // below): derived once so the JSX does not call the label functions twice.
  const laneLabel = threadLaneLabel(thread.lane, thread.campaignLane)
  const routeTag = copyRouteTag(thread.copyRoute)

  const emailDisabled = thread.channel === 'email' && !canComposeEmail(thread)
  const engagedDisabled = thread.stage === 'engaged'
  const composerNote = thread.ownerConfirmation
    ? isReplyRetryPending(thread.ownerConfirmation) ? 'Reply paused while drafting retries automatically.' : 'Reply paused while an internal fact is confirmed.'
    : emailDisabled
    ? 'Email compose lands in v1.1. Approving email drafts works now.'
    : engagedDisabled
      ? 'Not connected yet. A reply here would go out as a connection invite, so compose is off for this thread.'
      : ''

  let lastDay = ''

  return (
    <Screen className="a-thread">
      {/* ONE head. The name opens the context sheet, which is a real affordance
          and not chrome; the ladder, the draft marker, Ask Claude and the close
          are what the pane owns. */}
      <Head
        lead={<>
          <IconButton icon="back" label="Back" onClick={onBack} />
          <Face name={thread.prospect_name} />
        </>}
        title={
          <button type="button" className="a-plain a-thread-who" onClick={() => setShowCtx(true)}>
            <span className="a-nowrap">{thread.prospect_name}</span>
            <Icon name="person" size={16} label="Open the context for this person" />
          </button>
        }
        sub={<>
          {thread.prospect_company && <div className="a-thread-subline">{thread.prospect_company}</div>}
          {/* DMs rebuild: seat, lane, the ARCH copy route, channels and stage each on
              their own chip, on a line that WRAPS. Line 1 used to carry "Company · Seat ·
              channels · stage" and the phone cut it mid-word (2026-09-26 review). On the
              phone a tooltip never shows, so the route chip is a button that explains. */}
          <div className="a-thread-tags">
            <Chip>{clientName(thread.client_id)}</Chip>
            {laneLabel && <Chip>{laneLabel}</Chip>}
            {routeTag && (mobile
              ? <button type="button" className="wb-thread-route" aria-expanded={routeWhy} onClick={() => setRouteWhy(v => !v)}>
                  <Chip>{routeTag.label}</Chip>
                </button>
              : <Chip title={routeTag.title}>{routeTag.label}</Chip>)}
            <Chip>{channelSummary(onScreen)}</Chip>
            {label(thread.stage) && <Chip>{label(thread.stage)}</Chip>}
          </div>
          {mobile && routeWhy && routeTag && <div className="a-thread-routewhy">{routeTag.title}</div>}
        </>}
        tail={<>
          {/* DRAFT and Ask Claude are the PANE's marks, and the ledger has both
              as desktop (S14-2, S14-3). At 390 they cost the head its whole
              width: the name — the one control here that opens the context —
              was squeezed to nothing and the actions ran off the plate. On the
              phone the draft card is two lines below anyway, and Claude is his
              own place in the tab bar. */}
          {!mobile && thread.draft && <Chip icon="wand">Draft</Chip>}
          {/* The hand-off. The decision that a conversation needs Mattan is made
              HERE, reading it, so the link is one tap from the message that
              prompted it. */}
          <ChatLink
            chatProviderId={thread.chat_provider_id}
            url={thread.linkedin_url}
            name={thread.prospect_name}
          />
          {!mobile && <Button variant="quiet" icon="ask" onClick={onAsk}>Ask Claude</Button>}
          {!mobile && <IconButton icon="close" label="Close" onClick={onClose} />}
        </>}
      />
      <Bar>
        <Ladder thread={thread} />
        {mobile ? (
          /* Phone: the thread's own verbs (and Ask Claude, always there) sit behind ⋯ so the ladder keeps the bar. */
          <span className="wb-thread-morehost">
            <IconButton icon="more" label="More for this conversation" active={moreOpen !== null} onClick={e => {
              // Fixed to the viewport under the button: the bar clips anything that hangs out of it.
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
              setMoreOpen(v => v ? null : { top: r.bottom + 8, right: window.innerWidth - r.right })
            }} />
            <Popover open={moreOpen !== null} label="More for this conversation" className="wb-thread-more"
              style={moreOpen ? { position: 'fixed', top: moreOpen.top, right: moreOpen.right } : undefined}>
              {/* Rebuild: Claude opens WITH this person attached (askAbout.ts). Nothing is sent. */}
              <PopoverItem icon="ask" onClick={() => { setMoreOpen(null); askAbout(thread) }}>Ask Claude</PopoverItem>
              {thread.spam
                ? <PopoverItem icon="undo" disabled={busy} onClick={() => { setMoreOpen(null); void onNotSpam() }}>Not spam</PopoverItem>
                : thread.client_id !== 'ivan'
                  ? <PopoverItem icon="blocked" disabled={busy} onClick={() => { setMoreOpen(null); void onSpam() }}>Spam</PopoverItem>
                  : null}
              {thread.chat_provider_id && (
                <PopoverItem icon="discard" tone="danger" disabled={busy} onClick={() => { setMoreOpen(null); void onDelete() }}>Delete from seat</PopoverItem>
              )}
            </Popover>
          </span>
        ) : <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          {thread.spam
            ? <Button variant="quiet" size="sm" busy={busy} onClick={busy ? undefined : onNotSpam}>Not spam</Button>
            : thread.client_id !== 'ivan'
              ? <Button variant="quiet" size="sm" onClick={busy ? undefined : onSpam}>Spam</Button>
              : null}
          {thread.chat_provider_id && (
            <Button variant="danger" size="sm" icon="discard" busy={busy} onClick={busy ? undefined : onDelete} aria-label="Delete from seat">Delete</Button>
          )}
        </span>}
      </Bar>
      {showCtx && <ContextSheet thread={thread} onClose={() => setShowCtx(false)} />}

      <Body className="a-thread-msgs" innerRef={msgsRef}>
        {bubbles.length === 0 && (
          <EmptyState icon="inbox" {...emptyCopy(thread)} />
        )}
        {bubbles.map(m => {
          // Label the day the message was SENT. created_at is when we stored it,
          // so a reply backfilled the next morning was filed under TODAY despite
          // being written the day before.
          // A pending send is not on the day line and carries no clock (its approval time was never a send time).
          const pend = isPendingSend(m)
          const day = dayLabel(eventTime(m))
          const showDay = !pend && day !== lastDay
          if (!pend) lastDay = day
          const chan = messageChannel(m)
          const shown = shownTime(m)
          const at = shown ? clockTime(shown) : ''
          if (m.direction === 'inbound') {
            return (
              <div key={m.id} className="a-thread-turn" data-side="in">
                {showDay && <DayHeader label={day} />}
                <div className="a-thread-lbl">
                  {/* The channel chip only on a mixed thread. On a pure-LinkedIn
                      one there is nothing to disambiguate and a label over every
                      inbound message is noise. */}
                  {mixed && <><ChanChip chan={chan} /><span>Their reply</span></>}
                  <span className="a-mono">{at}</span>
                </div>
                {/* NOT BOXED. Their words are the page; ours are the reply. */}
                <div className="a-thread-said">
                  {chan === 'email' && m.prospect_email && (
                    <div className="a-meta">From {m.prospect_email}</div>
                  )}
                  <span className="a-pre"><Linkified text={m.message_text} /></span>
                </div>
              </div>
            )
          }
          // A draft the engine replaced never went anywhere: one quiet line,
          // never a red "Send failed" box (JeongHyun Bae had six).
          if (isEngineRetired(m)) {
            return (
              <div key={m.id} className="a-thread-turn" data-side="out">
                {showDay && <DayHeader label={day} />}
                <div className="a-thread-lbl a-dim" data-right="">
                  <span>{retiredLabel(m)}</span>
                  <span className="a-mono">{at}</span>
                </div>
              </div>
            )
          }
          const lbl = outLabel(m, thread.stage)
          return (
            <div key={m.id} className="a-thread-turn" data-side="out" data-pending={pend ? '' : undefined}>
              {showDay && <DayHeader label={day} />}
              <div className="a-thread-lbl" data-right="">
                <ChanChip chan={chan} />
                <span className={lbl.failed ? 'a-sev-urgent' : undefined}>{lbl.text}</span>
                {at && <span className="a-mono">{at}</span>}
              </div>
              {/* A reply Ivan or Mattan typed in the LinkedIn app carries a
                  different weight from one the engine sent, so it is MARKED and
                  not merely footnoted. It is also the only evidence the mirror
                  leaves of a hand-sent message. */}
              {/* The dispatcher stores a multi-bubble reply as ONE row whose parts
                  are joined by a delimiter line, but LinkedIn delivers one bubble
                  per segment. Render it the way the recipient actually saw it.
                  Split + trim MUST mirror the dispatcher: it splits on a
                  delimiter-only LINE and trims each part, so a draft written with
                  blank lines around the delimiter still sends clean. */}
              {(m.message_text ?? '').split(/^[ \t]*-{3,}[ \t\r]*$/m).map(p => p.trim()).filter(Boolean).map((part, i) => (
                <div
                  key={i}
                  className="a-thread-box"
                  data-manual={m.ai_model === 'manual_mirror' ? '' : undefined}
                >
                  {/* An email carries its recipient on its face. The DM above it
                      went to a LinkedIn chat, this one went to an address, and
                      that is the whole difference the operator is trying to see. */}
                  {chan === 'email' && i === 0 && (m.recipient_email || m.prospect_email) && (
                    <div className="a-meta">To {m.recipient_email || m.prospect_email}</div>
                  )}
                  <span className="a-pre"><Linkified text={part} /></span>
                </div>
              ))}
            </div>
          )
        })}
      </Body>

      {/* A draft that was thrown away had no surface anywhere: the bubble filter
          above drops this reason by name and the failed-send log excludes it too.
          The strip is the only place it is readable, and the only place a restore
          is offered. */}
      {/* 2026-09-23 (Ivan, Ofir Bello): these three stacked UNBOUNDED under the
          conversation. The owner-confirmation card alone ran taller than the pane,
          and the screen clips, so the messages were squeezed to a 30px sliver with
          no way to reach them. One dock, capped, scrolling inside itself. */}
      <div className="a-thread-dock">
        <RestoreStrip thread={thread} refresh={refresh} />

        {/* "Follow up on a date": a NEW message on a day he names, with or without a
            draft on the thread. Distinct from Later, which parks the draft below. */}
        <FollowUpStrip thread={thread} />

        {thread.ownerConfirmation && <OwnerConfirmation message={thread.ownerConfirmation} onAddNote={() => setShowCtx(true)} onRetry={refresh} onDismiss={busy ? undefined : onDismissHold} />}
      </div>

      {draft && (
        <div className="a-thread-draft">
          <Group
            label={<>
              {thread.draftSnoozedUntil !== null ? `Pushed to ${formatReturn(thread.draftSnoozedUntil)}`
                : thread.draftStale ? 'AI draft · you already replied'
                  : isFollowUp(draft) ? 'AI follow-up · waiting on you'
                    : 'AI draft · waiting on you'}
              {/* The pair is announced HERE, not only at the second box: that box
                  sits below the fold of a card capped at half the pane, so without
                  this the other leg is a scroll away from being noticed at all. */}
              {companion && <>{' '}· 2 messages: {legPipe(draft)} + {legPipe(companion)}</>}
            </>}
            foot={
              /* Three decisions, and Later sits between the two terminal ones on
                 purpose: it is the middle answer, not a secondary discard. The
                 loud button is the one that puts a message in front of a person. */
              <div className="a-thread-acts">
                <Button variant="quiet" onClick={busy ? undefined : onDiscard}>Discard</Button>
                {thread.draftSnoozedUntil === null && (
                  /* E4 · the palette's "Push this conversation to later" PRESSES
                     THIS BUTTON. Not a second snooze path: `onPushLater` above
                     saves whatever he has edited in the box before it parks the
                     draft, and it parks both legs of a pair — a palette that
                     called snoozeDraft itself would quietly do neither. The two
                     attributes are the whole seam: the button is in the DOM only
                     while there is something to push, so its presence IS the
                     verb's availability, and the name is the context line the
                     palette prints. */
                  <Button
                    variant="quiet"
                    data-wbcmd="snooze"
                    data-wbname={thread.prospect_name}
                    onClick={busy ? undefined : onPushLater}
                  >Later</Button>
                )}
                <span className="a-grow" />
                <Button variant="primary" icon="send" busy={busy} onClick={busy ? undefined : onApprove}>
                  {companion ? 'Send both' : 'Approve & send'}
                </Button>
              </div>
            }
          >
            {/* Everything between the header and the action bar scrolls INSIDE the
                card. The card itself is capped at half the pane so the
                conversation it is answering stays on screen. */}
            <div className="a-thread-dscroll">
              {thread.draftSnoozedUntil !== null && (
                <Banner
                  icon="time"
                  title={`Out of your queue until then, ${returnsIn(thread.draftSnoozedUntil)}. It comes `
                    + `back sooner if ${thread.prospect_name.split(' ')[0]} writes.`}
                  action={
                    <Button variant="quiet" disabled={busy} onClick={onBringBack}>Bring back now</Button>
                  }
                />
              )}
              {holdReason(draft) && (
                <Banner tone="attention" icon="alert">{holdReason(draft)}</Banner>
              )}
              {draft.email_stamp_unavailable && (
                <Banner tone="attention" icon="alert">
                  Could not check whether this draft also sends an email. Refresh before you approve.
                </Banner>
              )}
              {thread.draftStale && (
                <Banner tone="attention" icon="alert">
                  Your own reply went out after their last message — this draft is probably not needed.
                </Banner>
              )}
              {/* An email draft carries its recipient on its face, same as a sent
                  email does. Without it the card looks like a DM whose body
                  happens to start with "Subject:". */}
              {messageChannel(draft) === 'email' && draft.recipient_email && (
                <div className="a-meta">
                  Email to {draft.recipient_email} (from {threadEmailSender(thread)})
                </div>
              )}
              <div ref={editRef} className="a-thread-editbox">
                <Textarea
                  label="The draft"
                  labelHidden
                  className="a-thread-edit"
                  value={edited}
                  onChange={e => setEdited(e.target.value)}
                  disabled={busy}
                />
              </div>
              <DraftExplanation decision={replyDecision(thread, draft, edited)} messageId={draft.id} messageText={draft.message_text} editedText={edited} evidence={draft.draft_evidence} unavailable={draft.draft_evidence_unavailable} onRetry={refresh} />
              {draft.context_gap && (
                <Banner
                  tone="attention"
                  icon="alert"
                  title={`This answers something our ${clientOwner(thread.client_id)?.notes ?? 'own'} notes do not cover${draft.context_gap.why ? `: ${draft.context_gap.why}` : '.'}`}
                >
                  <span className="a-stack" data-tight>
                    {draft.context_gap.question && (
                      <span>{clientOwner(thread.client_id) ? `For ${clientOwner(thread.client_id)!.owner}: ` : ''}{draft.context_gap.question}</span>
                    )}
                    <span className="a-wrapline">
                      {/* Your own seat has nobody to ask (18 Sep: the right owner on
                          every question, your seat asks nobody). */}
                      {clientOwner(thread.client_id) && <Button
                        variant="quiet"
                        size="sm"
                        busy={asking}
                        onClick={asking || askNote ? undefined : () => {
                          setAsking(true); setAskNote('')
                          escalateDraftToClient(draft.id)
                            .then(n => setAskNote(n))
                            .catch(e => setAskNote(e?.message || 'Could not queue that.'))
                            .finally(() => setAsking(false))
                        }}
                        icon={askNote ? 'check' : undefined}
                      >{askNote ? 'Asked' : asking ? 'Queueing…' : `Ask ${clientOwner(thread.client_id)!.owner}`}</Button>}
                      {draft.context_gap.chat_url && (
                        <a className="a-link" href={draft.context_gap.chat_url} target="_blank" rel="noreferrer">
                          open the conversation
                        </a>
                      )}
                      <span className="a-meta">Optional. You can send this draft as it is.</span>
                    </span>
                    {askNote && <span className="a-meta">{askNote}</span>}
                  </span>
                </Banner>
              )}
              {draft.draft_evidence && Boolean(
                draft.draft_evidence.learned?.length || (!Array.isArray(draft.draft_evidence.facts) && draft.draft_evidence.facts)
                || draft.draft_evidence.store_fact || draft.draft_evidence.anchor || draft.draft_evidence.scan_finding
                || draft.draft_evidence.exemplars?.length
              ) && (
                <details className="a-thread-dev">
                  <summary className="a-thread-devs">Where this came from</summary>
                  <div className="a-stack" data-tight>
                    {draft.draft_evidence.learned && draft.draft_evidence.learned.length > 0 && (
                      <div className="a-thread-devg">
                        <span className="a-eyebrow">{clientOwner(thread.client_id) ? `Learned from ${clientOwner(thread.client_id)!.owner}` : 'Learned from your DMs'}</span>
                        {draft.draft_evidence.learned.map(f => (
                          <div key={f.id} className="a-thread-devr">
                            <span>{f.fact}</span>
                            <span className="a-mono a-dim">{clientOwner(thread.client_id) ? 'his' : 'your'} own DM{f.from ? ` to ${f.from}` : ''}, {(f.at || '').slice(0, 10)}</span>
                          </div>
                        ))}
                      </div>
                    )}
                    {draft.draft_evidence.facts && !Array.isArray(draft.draft_evidence.facts) && (
                      <div className="a-thread-devg">
                        <span className="a-eyebrow">{clientName(thread.client_id)} notes</span>
                        <div className="a-thread-devr">
                          <span>{draft.draft_evidence.facts.slug}</span>
                          <span className="a-mono a-dim">v{draft.draft_evidence.facts.version ?? '?'}</span>
                        </div>
                      </div>
                    )}
                    {(draft.draft_evidence.store_fact || draft.draft_evidence.anchor || draft.draft_evidence.scan_finding) && (
                      <div className="a-thread-devg">
                        <span className="a-eyebrow">Grounding</span>
                        {draft.draft_evidence.store_fact && <div className="a-thread-devr"><span>{draft.draft_evidence.store_fact}</span><span className="a-mono a-dim">their store</span></div>}
                        {draft.draft_evidence.anchor && <div className="a-thread-devr"><span>{draft.draft_evidence.anchor}</span><span className="a-mono a-dim">anchor client</span></div>}
                        {draft.draft_evidence.scan_finding && <div className="a-thread-devr"><span>{draft.draft_evidence.scan_finding}</span><span className="a-mono a-dim">their scan</span></div>}
                      </div>
                    )}
                    {draft.draft_evidence.exemplars && draft.draft_evidence.exemplars.length > 0 && (
                      <div className="a-thread-devg">
                        <span className="a-eyebrow">Voice copied from</span>
                        {draft.draft_evidence.exemplars.slice(0, 3).map((x, i) => (
                          <div key={i} className="a-thread-devr">
                            <span>{x.reply}</span>
                            <span className="a-mono a-dim">to {x.prospect || 'a lead'}, {(x.at || '').slice(0, 10)}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </details>
              )}
              {/* The other leg, in full, editable. Not a preview: this is a real
                  pending row and the buttons below send it. */}
              {companion && (
                <Textarea
                  label={`${messageChannel(companion) === 'email' ? 'Email' : 'LinkedIn DM'} · also goes out`
                    // The sender is only named on a native email row: that is the
                    // one whose pipe is the Gmail node. A LinkedIn row stamped
                    // with an address is the mirror, which the badge below names.
                    + (messageChannel(companion) === 'email' && companion.recipient_email
                      ? ` to ${companion.recipient_email} (from ${threadEmailSender(thread)})`
                      : '')}
                  className="a-thread-leg"
                  value={editedCompanion}
                  onChange={e => setEditedCompanion(e.target.value)}
                  disabled={busy}
                />
              )}
              {companion && <DraftExplanation decision={replyDecision(thread, companion, editedCompanion)} messageId={companion.id} messageText={companion.message_text} editedText={editedCompanion} evidence={companion.draft_evidence} unavailable={companion.draft_evidence_unavailable} onRetry={refresh} />}
              {/* Only on a row that is NOT itself the email. On an email draft the
                  body above IS what gets mailed, and "approving ALSO emails..."
                  read as a second, invisible send. */}
              {/* The sender mails a DM's rider only when it carries email text, or
                  it is a scan delivery (which writes its own email from the scan
                  link). A bare address stamp mails nothing, so it says nothing. */}
              {draft.recipient_email && messageChannel(draft) !== 'email'
                && (draft.email_mirror_text || draft.ai_model === SCAN_DELIVERY_MODEL) && (
                <div className="a-stack" data-tight>
                  <span className="a-meta">
                    {/* Your own seat has no email identity on the sender, so it
                        refuses the mirror (no_email_identity_for_client:ivan) and
                        only the DM goes. Said here, before approve. */}
                    {draft.email_mirror_text && !emailSenderLabel(thread.client_id)
                      ? <>This email does not send from your seat, only the DM goes. Copy it into Gmail to {draft.recipient_email} if you want it sent.</>
                      : draft.email_mirror_text
                      ? <>Approving also sends this email to {draft.recipient_email}{emailSenderLabel(thread.client_id)}</>
                      : <>Approving also emails the scan link to {draft.recipient_email}{emailSenderLabel(thread.client_id)}. The sender writes that email itself.</>}
                    {draft.email_mirror_text && (
                      <Button variant="quiet" size="sm" onClick={() => setShowEmail(v => !v)}>
                        {showEmail ? 'Hide email' : 'Show email'}
                      </Button>
                    )}
                  </span>
                  {showEmail && draft.email_mirror_text && (
                    <Textarea
                      label="The email that goes with it"
                      labelHidden
                      className="a-thread-leg"
                      value={editedEmail}
                      onChange={e => setEditedEmail(e.target.value)}
                      disabled={busy}
                    />
                  )}
                  {showEmail && draft.email_mirror_text && <DraftExplanation messageId={`${draft.id}:email`} messageText={draft.email_mirror_text} editedText={editedEmail} evidence={draft.draft_evidence?.email} unavailable={draft.draft_evidence_unavailable} onRetry={refresh} />}
                </div>
              )}
              {draftErr && <Banner tone="urgent" icon="error">{draftErr}</Banner>}
            </div>
          </Group>
        </div>
      )}

      {composerNote ? (
        <div className="a-thread-composer">
          <Banner icon="blocked">{composerNote}</Banner>
        </div>
      ) : (
        <div className="a-thread-composer">
          <Composer
            value={reply}
            onChange={setReply}
            onSend={onSend}
            placeholder="Write your own reply…"
            mode={reply.trim() ? 'ready' : 'empty'}
          />
        </div>
      )}
      {composeErr && (
        <div className="a-thread-composer">
          <Banner tone="urgent" icon="error">{composeErr}</Banner>
        </div>
      )}
    </Screen>
  )
}
