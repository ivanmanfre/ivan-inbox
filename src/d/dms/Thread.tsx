import { AnnaTools } from './AnnaTools'
import { parseEmailCc } from '../../lib/emailCc'
// The open conversation (desktop right pane / phone full page).
// Hooks first, always: no hook sits after an early return (09-09).
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { requestDmDraft } from '../../lib/dmDraft'
import { useDCommands } from '../shell/commands'
import type { WbCommand } from '../../exp/v2c/commandSource'
import { draftSendVia, type DraftSendVia, canComposeEmail, canDraftAgain, emailReplyTarget, isReplyRetryExhausted, isSwishdmReply, markThreadRead, messageChannel, threadBucket, unansweredWaitSince, type InboxMessage, type Thread as T, threadEmailSender } from '../../lib/inbox'
import type { PreReadHandle } from '../../exp/v2c/chat/usePreRead'
import { chatLink } from '../../components/CopyChatLink'
import { isStudioSeat, seatOf } from '../seats'
import { Btn, Key } from '../ui/Key'
import { laterPath } from './later'
import { useAutosave } from './useAutosave'
import { Banners, DraftStrips } from './ThreadBanners'
import { Draft } from './Draft'
import { ScheduleSheet, ScheduledSends, type ScheduleTarget } from './Schedule'
import { ForwardEmailSheet } from './ForwardEmail'
import { deliverySnapshot, scheduleHeld } from '../../lib/dmSchedule'

import { canMarkSolved } from './solved'
import { DraftWhy } from './DraftWhy'
import { OtherReply } from './OtherReply'
import { ReferralCard } from './ReferralCard'
import { SwishReferral } from './SwishReferral'
import { CalendarPanel } from './Calendar'
import { History, type HeldEditThen } from './History'
import type { CameBackSignal } from '../../wb/dms/cameBackData'
import type { ReportOpen } from './reportOpens'
import { Composer } from './Keys'
import { ThreadMenu, type MenuAct } from './Menu'
import { AgentSheet, ContextSheet } from './Sheets'
import { RestoreStrip } from './Restore'
import { RedraftAsk, RedraftStatus } from './Redraft'
import { ThreadHead } from './ThreadHead'
import type { DmVerbs, Edits } from './verbs'
import { HeadV4 } from './v4/HeadV4'
import { ThreadV4 } from './v4/ThreadV4'
import { useStickToEnd } from './v4/motion'
import { useToast } from '../ui/toast'
import { draftJobOf, holdPane, paneBusy, setDraftJob, useDraftJob, usePaneBusy } from './paneBusy'
import { useEmailDetails } from './useEmailDetails'
import { useDmAttachments } from './useDmAttachments'
import { EmailComposer } from './EmailComposer'
import { splitEmailDraft } from '../../lib/emailSubject'
import type { EmailReplyTarget } from '../../lib/inbox'
import { sameEmailComposition } from '../../lib/emailCompositionSave'
import { buildEmailComposition } from '../../lib/emailCompositionDraft'
import { renderEmailComposition, renderEmailDocument, type EmailComposition } from '../../lib/emailRichText'

const FROM: Record<string, string> = { ivan: 'you', risedtc: 'Mattan', arch: 'Davorin', swishdm: 'Jonathan', anna: 'Anna', leah: 'Leah' }

function seed(t: T): Edits {
  return { main: t.draft?.message_text ?? '', email: t.draft?.email_mirror_text ?? null, companion: t.companionDraft?.message_text ?? null,
    mainComposition: t.draft?.draft_evidence?.email_composition ?? null,
    emailComposition: t.draft?.draft_evidence?.email_mirror_composition ?? null,
    companionComposition: t.companionDraft?.draft_evidence?.email_composition ?? null,
    cc: t.draft?.recipient_email ? (t.draft.email_cc ?? t.draft.draft_evidence?.email_cc ?? []).join(', ') : undefined, companionCc: t.companionDraft?.recipient_email ? (t.companionDraft.email_cc ?? t.companionDraft.draft_evidence?.email_cc ?? []).join(', ') : undefined }
}

const hasDraftNow = (t: T) => t.draft !== null
const stamped = new Set<string>()
/** markThreadRead once per (thread, newest inbound): the same PATCH today sends, never twice. */
export function stampReadOnce(pid: string, lastInbound: string) {
  const k = `${pid}:${lastInbound}`
  if (stamped.has(k)) return
  stamped.add(k)
  markThreadRead(pid).catch(() => { stamped.delete(k) })
}

export async function copyText(s: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(s); return true } catch { window.prompt('Copy this link', s); return false }
}

export function ThreadPane({ t: sourceThread, senderName, auto = false, all, phone, verbs, now, onBack, onAsk, onDraftStart, onMenu, staleN, pre, reload, signal, engagements, reportOpens, v4 = false, registerGuard, reading = false }: {
  t: T; /** Who writes our side, when the client's one name is not enough (Layouts.tsx). */ senderName?: string; auto?: boolean; all: readonly T[]; phone: boolean; verbs: DmVerbs; now: number
  onBack: () => void; onAsk: () => void
  onDraftStart?: () => void
  onMenu: (a: MenuAct) => void; staleN: number; pre: PreReadHandle; reload: () => void
  /** The came-back tag beside the name, with its Dismiss (cameBack.ts). */
  signal?: ReactNode
  /** The posts they reacted to or commented on, shown in the timeline at their dates. */
  engagements?: readonly CameBackSignal[] | null
  /** Ivan 11-26: the days they opened the report we sent, shown in the timeline at the first open's time. */
  reportOpens?: readonly ReportOpen[] | null
  /** Brief 4 (skin section `dms`): the v4 view, picked at the final return only. */
  v4?: boolean
  /** Brief 4: where this pane registers its unsaved check (SPEC-dms §3.4). Only given under v4. */
  registerGuard?: (f: (() => boolean) | null) => void
  /** Only the newest page of the inbox is on screen (the full read is still running). */
  reading?: boolean
}) {
  const { thread: t, loading: emailLoading, settling: emailSettling, error: emailDetailsError, retry: retryEmailDetails } = useEmailDetails(sourceThread)
  // The visible thread loads its LinkedIn files even when the desktop picked it automatically.
  const attachments = useDmAttachments(sourceThread)
  const [edits, setEdits] = useState<Edits>(() => seed(t))
  const [reply, setReply] = useState('')
  const [replyComposition, setReplyComposition] = useState<EmailComposition | null>(null)
  const [schedule, setSchedule] = useState<ScheduleTarget | null>(null)
  const [forwardEmail, setForwardEmail] = useState<InboxMessage | null>(null)
  const [scheduleFailure, setScheduleFailure] = useState('')
  const [emailReplyFor, setEmailReplyFor] = useState<string | null>(null)
  const [emailReplySource, setEmailReplySource] = useState<string | null>(null)
  // Reply-all Cc for a hand email reply: prefilled from the target, editable before Send.
  const [replyCc, setReplyCc] = useState('')
  const [revealMessageId, setRevealMessageId] = useState<string | null>(null)
  const [emailTarget, setEmailTarget] = useState<{ key: string; address?: string; target?: EmailReplyTarget; error?: string } | null>(null)
  const [emailRetry, setEmailRetry] = useState(0)
  // 2026-10-27 (Lou Fasulo): with an email draft waiting, the full hand-reply sheet filled the dock and left the
  // history a sliver. It stays folded to one line until he opens it or has typed into it.
  const [handEmailOpen, setHandEmailOpen] = useState(false)
  const dock = useRef<HTMLDivElement>(null)
  // Per prospect, not per pane (paneBusy.ts): a write still running on another thread never greys this one.
  const draftJob = useDraftJob(t.prospect_id)
  const overrideBusy = useRef(false)
  const busy = usePaneBusy(t.prospect_id)
  const toast = useToast()
  const [menu, setMenu] = useState<'top' | 'keys' | null>(null)
  const [sheet, setSheet] = useState<'context' | 'agent' | null>(null)
  const [copied, setCopied] = useState(false)
  const [redraftFor, setRedraftFor] = useState<string | null>(null)
  const [fuTick, setFuTick] = useState(0)
  const seeded = useRef({ id: '', text: '', email: null as string | null, companionId: '', companion: null as string | null,
    mainComposition: null as EmailComposition | null, emailComposition: null as EmailComposition | null, companionComposition: null as EmailComposition | null,
    cc: undefined as string | undefined, companionCc: undefined as string | undefined })
  const scroll = useRef<HTMLDivElement>(null)
  const draftId = t.draft?.id ?? ''
  const draftText = t.draft?.message_text ?? ''
  const draftEmail = t.draft?.email_mirror_text ?? null
  const companionId = t.companionDraft?.id ?? ''
  const companionText = t.companionDraft?.message_text ?? null
  const recipients = seed(t)
  const sender = threadEmailSender(t)
  const badComposition = (value: string | null, composition: EmailComposition | null | undefined, transport: 'native' | 'mirror') => {
    if (!composition) return false
    if (value == null || composition.source_text !== value) return true
    try { buildEmailComposition(value, sender, { transport, composition }); return false } catch { return true }
  }
  const draftFormattingError = badComposition(edits.main, edits.mainComposition, 'native')
    || badComposition(edits.email, edits.emailComposition, 'mirror')
    || badComposition(edits.companion, edits.companionComposition, 'native')
    || badComposition(t.draft?.message_text ?? null, t.draft?.draft_evidence?.email_composition, 'native')
    || badComposition(t.draft?.email_mirror_text ?? null, t.draft?.draft_evidence?.email_mirror_composition, 'mirror')
    || badComposition(t.companionDraft?.message_text ?? null, t.companionDraft?.draft_evidence?.email_composition, 'native')

  // Refresh each untouched leg when its saved copy arrives or changes.
  useEffect(() => {
    const was = seeded.current
    if (draftId !== was.id) setEdits(seed(t))
    else setEdits(e => ({ ...e,
      main: e.main === was.text && sameEmailComposition(e.mainComposition, was.mainComposition) ? draftText : e.main,
      mainComposition: e.main === was.text && sameEmailComposition(e.mainComposition, was.mainComposition) ? recipients.mainComposition : e.mainComposition,
      email: e.email === was.email && sameEmailComposition(e.emailComposition, was.emailComposition) ? draftEmail : e.email,
      emailComposition: e.email === was.email && sameEmailComposition(e.emailComposition, was.emailComposition) ? recipients.emailComposition : e.emailComposition,
      companion: companionId !== was.companionId || e.companion === was.companion && sameEmailComposition(e.companionComposition, was.companionComposition) ? companionText : e.companion,
      companionComposition: companionId !== was.companionId || e.companion === was.companion && sameEmailComposition(e.companionComposition, was.companionComposition) ? recipients.companionComposition : e.companionComposition,
      cc: e.cc === was.cc ? recipients.cc : e.cc, companionCc: e.companionCc === was.companionCc ? recipients.companionCc : e.companionCc }))
    seeded.current = { id: draftId, text: draftText, email: draftEmail, companionId, companion: companionText,
      mainComposition: recipients.mainComposition ?? null, emailComposition: recipients.emailComposition ?? null, companionComposition: recipients.companionComposition ?? null,
      cc: recipients.cc, companionCc: recipients.companionCc }
  }, [draftId, draftText, draftEmail, companionId, companionText, recipients.cc, recipients.companionCc, recipients.mainComposition, recipients.emailComposition, recipients.companionComposition]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setReply(''); setReplyComposition(null); setEmailReplyFor(null); setEmailReplySource(null); setEmailTarget(null); setRevealMessageId(null); setMenu(null); setSheet(null); setSchedule(null); setForwardEmail(null); setScheduleFailure(''); setHandEmailOpen(false) }, [t.prospect_id])
  useLayoutEffect(() => {
    if (emailReplyFor !== t.prospect_id) return
    const focus = () => dock.current?.querySelector<HTMLElement>('[aria-label="Email reply"], textarea')?.focus()
    focus()
    const timer = window.setTimeout(focus, 0)
    return () => window.clearTimeout(timer)
  }, [emailReplyFor, t.prospect_id])
  // Open at the newest message on both layouts; the conversation owns its scroll.
  useEffect(() => { const el = scroll.current; if (el) el.scrollTop = el.scrollHeight }, [t.prospect_id, phone])
  // Sanctioned read stamp on real inbound rows, as today. Once per thread and unread set: a remount
  // (the phone page, React's dev double effect) must not PATCH read_at a second time.
  const lastIn = t.messages.filter(m => m.direction === 'inbound').at(-1)?.id ?? ''
  useEffect(() => { if (!auto && t.unread > 0) stampReadOnce(t.prospect_id, lastIn) }, [auto, t.prospect_id, t.unread, lastIn])
  const saver = useAutosave(t, edits, seed(t), verbs.autosave)
  // Reply picker "Use this one": the other reply goes into the draft box like a typed edit, and autosave keeps it.
  // Same as typing in the plain editor (Draft.tsx): new text drops the saved rich composition.
  const useText = (text: string) => setEdits(e => ({ ...e, main: text, mainComposition: null }))
  // A thread nobody opened (desktop auto-open) can be swapped for another one by a refresh. Typing a reply
  // makes it his thread: pin it to the link, so the pane is not remounted under the text.
  useEffect(() => { if (auto && reply.trim()) onDraftStart?.() }, [auto, reply]) // eslint-disable-line react-hooks/exhaustive-deps
  // Brief 4 unsaved guard (SPEC-dms §3.4, placed right after the saver, H1): dirty = a typed reply, an
  // edit still waiting to save, a save in flight or a save that failed. Read through a ref, so the
  // registration never goes stale. beforeunload covers a reload and Brief's own canLeave().
  const dirty = useRef<() => boolean>(() => false)
  const questionDirty = useRef(false)
  dirty.current = () => questionDirty.current || reply.trim() !== '' || saver.isPending() || saver.state === 'saving' || saver.state === 'failed'
  useLayoutEffect(() => {
    if (!registerGuard) return
    registerGuard(() => dirty.current())
    const onUnload = (e: BeforeUnloadEvent) => { if (dirty.current()) { e.preventDefault(); e.returnValue = '' } }
    window.addEventListener('beforeunload', onUnload)
    return () => { registerGuard(null); window.removeEventListener('beforeunload', onUnload) }
  }, [registerGuard])

  const seat = seatOf(t.client_id)
  const from = senderName ?? (seat ? FROM[seat] : 'Unknown seat')
  const first = t.prospect_name.split(' ')[0] || t.prospect_name
  const owed = threadBucket(t, now) !== 'waiting' || unansweredWaitSince(t) !== null
  const hasDraft = t.draft !== null
  const lp = laterPath(t)
  const manualReply = Boolean(t.ownerConfirmation && isReplyRetryExhausted(t.ownerConfirmation))
  const replyThread = emailReplyFor === t.prospect_id ? { ...t, channel: 'email' as const } : t
  const replyingByEmail = replyThread.channel === 'email'
  const lastEmail = t.messages.filter(m => m.direction === 'inbound' && messageChannel(m) === 'email').at(-1)
  const emailKey = `${t.prospect_id}:${emailReplySource ?? 'latest'}:${emailRetry}`
  const resolvedEmail = emailTarget?.key === emailKey ? emailTarget : null
  const latestChanged = !!(resolvedEmail?.target && resolvedEmail.target.selection !== 'specific' && lastEmail?.id && resolvedEmail.target.source_message_id && resolvedEmail.target.source_message_id !== lastEmail.id)
  let replyFormattingError = false
  if (replyingByEmail && replyComposition) {
    try { renderEmailComposition(replyComposition); replyFormattingError = renderEmailDocument(replyComposition.body).text.trim() !== reply.trim() } catch { replyFormattingError = true }
  }
  let replyCcList: string[] | null = []
  try { replyCcList = parseEmailCc(replyCc) } catch { replyCcList = null }
  const emailBlocked = replyingByEmail && (!resolvedEmail?.address || latestChanged || emailLoading || !!emailDetailsError || replyFormattingError || !replyCcList)
  const replyFrom = resolvedEmail?.target?.instantly_reply?.eaccount ?? threadEmailSender(t)
  const composeNote = replyingByEmail ? `From ${replyFrom} · ${resolvedEmail?.address ? `To ${resolvedEmail.address}` : resolvedEmail?.error ? 'Email address unavailable' : 'Loading email recipient…'}` : undefined
  const composeLabel = replyingByEmail ? 'Send email' : 'Send'
  useEffect(() => {
    if (!replyingByEmail || !canComposeEmail(t)) return
    let current = true
    setEmailTarget(null)
    // A new target owns the Cc: clear it now, refill on resolve. The field is locked until then.
    setReplyCc('')
    void emailReplyTarget(t.prospect_id, emailReplySource ?? undefined).then(target => {
      if (current) {
        // The operator may have typed before the recipient/subject resolved, or changed
        // reply source deliberately. Only this explicit target transition rebases local copy.
        setReplyComposition(existing => {
          if (!existing) return null
          try {
            const body = renderEmailDocument(existing.body).text
            return existing.source_text.endsWith(`\n\n${body}`) ? { ...existing, source_text: target.message_text_prefix + body } : existing
          } catch { return existing }
        })
        setReplyCc((target.cc ?? []).join(', '))
        setEmailTarget({ key: emailKey, address: target.recipient_email, target })
      }
    }).catch(e => {
      if (current) setEmailTarget({ key: emailKey, error: e instanceof Error ? e.message : 'Could not load the email recipient.' })
    })
    return () => { current = false }
  }, [replyingByEmail, t.prospect_id, t.client_id, emailKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const scheduledPending = t.messages.some(m => scheduleHeld(m.send_blocked_reason) && !m.sent_at && !m.approved_at)
  const composeOff = !seat ? 'The sender for this conversation is unknown.' : scheduledPending ? 'A DM is scheduled. Cancel the scheduled send to write another reply.'
    : replyingByEmail && !canComposeEmail(t) ? 'Email compose is on for Arch threads only. Approving email drafts works here.'
      : !replyingByEmail && t.stage === 'engaged' ? 'Not connected yet. A reply here would go out as a connection invite, so compose is off for this thread.'
        : t.client_id === 'swishdm' ? `${from}\u2019s seat sends through its own sender, so a reply typed here would never go out. Its reply drafts are staged here automatically: edit and approve one, or answer on LinkedIn.` : null
  const openEmailReply = (message: InboxMessage) => {
    setEmailReplyFor(t.prospect_id)
    setEmailReplySource(message.id === lastEmail?.id ? null : message.id)
    setEmailTarget(null)
    setEmailRetry(n => n + 1)
    dock.current?.querySelector<HTMLElement>('[aria-label="Email reply"], textarea')?.focus()
  }
  const replyToLatest = () => { setEmailReplySource(null); setEmailTarget(null); setEmailRetry(n => n + 1) }

  const draftIt = async () => {
    if (!seat) return
    const pid = t.prospect_id
    if (draftJobOf(pid)?.running) return
    onDraftStart?.()
    setDraftJob(pid, { running: true, error: null })
    try {
      await requestDmDraft(t)
      setDraftJob(pid, { running: false, error: null })
      reload()
    } catch (e) {
      setDraftJob(pid, { running: false, error: e instanceof Error ? e.message : 'Drafting failed. Try again.' })
    }
  }
  const draftRunning = Boolean(draftJob?.running)
  const draftError = draftJob?.error ?? null

  // Ivan 10-21 (Diane O'Brien): the keys always come back. Every database call settles (noAnswer.ts), a
  // verb that throws is reported instead of swallowed, and the hold is released whatever happens.
  const run = async (fn: () => Promise<unknown>) => {
    const release = holdPane(t.prospect_id)
    try { await fn() } catch (e) {
      const m = e instanceof Error ? e.message : e && typeof e === 'object' && typeof (e as { message?: unknown }).message === 'string' ? (e as { message: string }).message : ''
      toast.show({ message: `That did not finish${m ? `: ${m.replace(/^(AbortError|TimeoutError): /, '')}` : '.'}`, sub: 'Look at the thread before you try again.', tone: 'failed' })
    } finally { release() }
  }
  const updateDraftFile = async (change: File | { action: 'remove'; file_id: string }) => {
    if (paneBusy(t.prospect_id)) throw new Error('Wait for the current draft action to finish.')
    const release = holdPane(t.prospect_id)
    try { await verbs.updateDraftFile(t, change) }
    finally { release() }
  }
  // A press that cannot start says so (it used to do nothing at all while a send was stuck).
  const stillBusy = () => {
    if (!overrideBusy.current && !paneBusy(t.prospect_id)) return false
    toast.show({ message: `Still working on the last action for ${t.prospect_name}.`, sub: 'Nothing new was sent. Try again in a moment.' })
    return true
  }
  // ⌘K "Push this conversation to later" (today's CommandLayer), while a pushable draft is open.
  const canPush = hasDraftNow(t) && !t.spam && !t.ownerConfirmation && t.draftSnoozedUntil === null
  const editsRef = useRef(edits); editsRef.current = edits
  useDCommands(useMemo<WbCommand[]>(() => canPush ? [{
    id: 'dms.later', title: 'Push this conversation to later', group: 'Thread', icon: 'time', key: null,
    hint: `${t.prospect_name}: nothing is sent, it comes back on the day you pick.`, ready: true,
    run: () => { void verbs.later(t, editsRef.current) },
  }] : [], [canPush, t, verbs]))
  // Brief 4: the thread stays at its end while the dock grows (H1: here, after the last existing hook).
  useStickToEnd(scroll, v4)
  const copy = async () => { const l = chatLink(t.chat_provider_id, t.linkedin_url); if (l && await copyText(l.href)) { setCopied(true); window.setTimeout(() => setCopied(false), 1600) } }
  // A verb that writes the draft itself carries the text on screen; a pending autosave is dropped.
  const sendAnyways = async (m: InboxMessage) => {
    if (stillBusy()) return
    overrideBusy.current = true
    try { await run(async () => { if (t.draft?.id === m.id) await saver.flush(); else saver.cancel(); await verbs.sendAnyways(t, m) }) }
    finally { overrideBusy.current = false }
  }
  // Ivan 10-21 (Leighton Penrose): save the edited held message (it stays held), then send it now through
  // the same Send anyway, or schedule it through the existing scheduler when that takes the row.
  const editHeld = async (m: InboxMessage, text: string, then: HeldEditThen): Promise<boolean> => {
    if (stillBusy()) return false
    overrideBusy.current = true
    let saved = false
    try {
      await run(async () => {
        const next = await verbs.editHeld(t, m, text, { quiet: then === 'send' })
        if (!next) return
        saved = true
        if (then === 'send') await verbs.sendAnyways(t, next)
        else if (then === 'later') { setScheduleFailure(''); setSchedule({ ids: [next.id], texts: [next.message_text], expectedDelivery: [deliverySnapshot(next)] }) }
      })
    } finally { overrideBusy.current = false }
    return saved
  }
  const sendVia = (mode: DraftSendVia) => { if (busy) return; void run(async () => {
    await saver.flush()
    if (saver.isPending()) return
    if (await verbs.sendVia(t, mode)) setEdits(e => ({ ...e, cc: mode === 'dm' ? undefined : e.cc ?? '' }))
  }) }
  const send = () => { if (busy || emailLoading || emailSettling || emailDetailsError || draftFormattingError) return; return run(async () => { if (scheduledPending) return; const hadEdit = saver.isPending(); saver.cancel(); await verbs.send(t, edits, () => { if (hadEdit) saver.retry() }) }) }
  const openSchedule = () => run(async () => {
    if (t.draft?.draft_evidence?.dm_attachment) return
    saver.cancel(); setScheduleFailure('')
    if (reply.trim()) { setSchedule({ ids: [], texts: [reply.trim()], manual: true }); return }
    if (!t.draft) return
    if (t.draft.email_stamp_unavailable || t.companionDraft?.email_stamp_unavailable) { setScheduleFailure('Refresh to check the email recipients before scheduling.'); return }
    const failure = await verbs.autosave(t, edits)
    if (typeof failure === 'string' && failure) { setScheduleFailure(failure); return }
    const legs = t.companionDraft ? [t.draft, t.companionDraft] : [t.draft]
    setSchedule({ ids: legs.map(m => m.id), texts: legs.map((m, i) => i === 0 ? draftSendVia(m) === 'email' && messageChannel(m) !== 'email' ? edits.email ?? m.email_mirror_text ?? '' : edits.main : edits.companion ?? m.message_text),
      expectedDelivery: legs.map((m, i) => deliverySnapshot({ ...m, email_mirror_text: i === 0 ? edits.email ?? m.email_mirror_text : m.email_mirror_text, email_cc: i === 0 && edits.cc !== undefined ? parseEmailCc(edits.cc) : i === 1 && edits.companionCc !== undefined ? parseEmailCc(edits.companionCc) : m.email_cc })) })
  })
  const later = () => run(async () => { saver.cancel(); await verbs.later(t, edits); setFuTick(x => x + 1) })
  const compose = () => run(async () => { if (!composeOff && !emailBlocked && await verbs.compose(replyThread, reply, replyingByEmail && resolvedEmail?.target ? { ...resolvedEmail.target, cc: replyCcList ?? [] } : undefined, replyingByEmail ? replyComposition : undefined)) { setReply(''); setReplyComposition(null) } })
  const menuRun = (a: MenuAct) => {
    if (a === 'context') setSheet('context')
    else if (a === 'agent') setSheet('agent')
    else if (a === 'copy-chat') void copy()
    else if (a === 'sum') pre.run(t)
    else if (a === 'ask') onAsk()
    else onMenu(a)
  }
  const ps = pre.get(t.prospect_id)

  // One compact row under the draft (Ivan 09-27: "The buttons are super big"): small secondary keys,
  // Send the one full-size lime key. Nothing was removed; Follow up on a date is Later now.
  const more = <Btn verb="more" className="dm-k dm-k-more" aria-label="More for this conversation" aria-expanded={menu === 'keys'} onClick={() => setMenu(m => (m ? null : 'keys'))}>⋯</Btn>
  const solvedKey = <Btn verb="solved" className="dm-k" disabled={busy} onClick={() => run(async () => { saver.cancel(); await verbs.solved(t) })}>{phone ? 'Solved' : 'Mark as solved'}</Btn>
  const laterKey = lp && <Btn verb="later" className="dm-k" disabled={busy} title={lp === 'followup' ? 'A follow-up is drafted on the day you pick' : 'Out of your queue until the day you pick'} onClick={() => void later()}>Later</Btn>
  // Jonathan's seat: the verb releases one held reply to his own sender, so it is "Approve", never "Send".
  const swishReply = !!t.draft && isSwishdmReply(t.draft)
  const sendLabel = swishReply ? 'Approve' : t.companionDraft ? 'Send both' : t.draft && (t.draft.email_delivery_recipient || t.draft.email_mirror_text && t.draft.recipient_email || messageChannel(t.draft) === 'email') ? draftSendVia(t.draft) === 'email' ? 'Send email' : draftSendVia(t.draft) === 'both' ? 'Send both' : 'Send DM' : 'Send'
  let small, primary
  if (t.spam) {
    small = <>
      <Btn verb="not-spam" className="dm-k" disabled={busy} onClick={() => run(() => verbs.notSpam(t))}>Not spam</Btn>
      {t.chat_provider_id && <Btn verb="delete-seat" disabled={busy} className="dm-k dm-k-warn" onClick={() => run(async () => { if (await verbs.deleteSeat(t)) onBack() })}>Delete from seat</Btn>}
    </>
  } else if (hasDraft && !t.ownerConfirmation) {
    small = <>
      {canDraftAgain(t) && <Btn verb="draft-again" className="dm-k" disabled={busy} aria-expanded={redraftFor === t.prospect_id} title="Write a different follow-up" onClick={() => setRedraftFor(p => (p === t.prospect_id ? null : t.prospect_id))}>Draft again</Btn>}
      <Btn verb="discard" className="dm-k" disabled={busy} onClick={() => run(async () => { saver.cancel(); await verbs.discard(t) })}>Discard</Btn>
      {laterKey}
      {solvedKey}
    </>
    primary = <Key primary verb="send" className="dm-send" disabled={busy || scheduledPending || emailLoading || !!emailDetailsError || draftFormattingError} onClick={() => void send()}>{replyingByEmail && (!v4 || handEmailOpen) ? `Draft: ${sendLabel}` : sendLabel}</Key>
  } else {
    small = <>
      {t.ownerConfirmation && !manualReply
        ? <Btn verb="ask-owner-link" className="dm-k" onClick={() => void copy()} title="copies the chat link">{seat === 'ivan' ? 'Copy chat link' : `Ask ${from}`}</Btn>
        : owed && !scheduledPending && t.client_id !== 'swishdm' && (!isStudioSeat(t.client_id) || t.channel !== 'email') && <Btn verb="draft-it" className="dm-k" disabled={Boolean(draftJob?.running)} onClick={() => void draftIt()} title="Create a reply draft">{draftRunning ? 'Drafting…' : 'Draft it'}</Btn>}
      {laterKey}
      {canMarkSolved(t) && solvedKey}
    </>
    if (!composeOff) primary = <Key primary verb="compose-send" aria-label={composeLabel} className="dm-send" disabled={busy || emailBlocked || !reply.trim()} onClick={() => void compose()}>{composeLabel}</Key>
  }

  const calendar = !t.spam && (isStudioSeat(t.client_id) ? <AnnaTools seat={t.client_id} prospectId={t.prospect_id} onInsert={text => setReply(value => value.trim() ? `${value.trim()}\n\n${text}` : text)} /> : <CalendarPanel key={'calendar:' + t.prospect_id} prospectId={t.prospect_id} clientId={t.client_id} onInsert={text => { setReply(value => value.trim() ? `${value.trim()}\n\n${text}` : text); setReplyComposition(null); dock.current?.querySelector<HTMLElement>('[aria-label="Email reply"], textarea')?.focus() }}  />)

  const referredLead = t.messages.some(m => m.ai_model === 'arch_referral_package_v1')
  const referral = <ReferralCard key={'referral:' + t.prospect_id} t={t} onStaged={reload} onUseAcknowledgement={text => {
    setReply(text)
    setReplyComposition(null)
    if (t.ownerConfirmation) void verbs.holdRelease(t)
    dock.current?.querySelector('textarea')?.focus()
  }} />
  const history = <History v4={v4} senderName={senderName} reading={reading} onSendAnyways={isStudioSeat(t.client_id) ? undefined : m => void sendAnyways(m)} onDiscardHeld={m => { if (!busy) void run(() => verbs.discardHeld(t, m)) }} onEditHeld={isStudioSeat(t.client_id) ? undefined : editHeld} heldLater={!isStudioSeat(t.client_id) && !scheduledPending} sending={busy} t={t} cap={phone ? 6 : 12} now={now} engagements={engagements} reportOpens={reportOpens} attachments={attachments} onReplyEmail={canComposeEmail(t) && !t.spam && !busy ? openEmailReply : undefined}
    revealMessageId={revealMessageId} activeEmailReplyId={resolvedEmail?.target?.source_message_id ?? null}
    onForwardEmail={['arch', 'risedtc'].includes(t.client_id) && !busy ? setForwardEmail : undefined} />
  const historyView = referredLead && !t.messages.some(m => m.direction === 'inbound')
    ? <details className="dm-referral-history"><summary>Sent messages</summary>{history}</details> : history
  const emailError = emailDetailsError && <p className="dm-meta" role="alert">{emailDetailsError} <Btn className="dm-k" onClick={retryEmailDetails}>Refresh email details</Btn></p>
  const composer = (noSend: boolean) => replyingByEmail
    ? <EmailComposer from={replyFrom} to={resolvedEmail?.address ?? null}
        subject={resolvedEmail?.target?.subject ?? splitEmailDraft(resolvedEmail?.target?.message_text_prefix ?? '').subject}
        replyToMessageId={resolvedEmail?.target?.email_headers?.['In-Reply-To']} value={reply} setValue={value => { setReply(value); setReplyComposition(null) }}
        composition={replyComposition} onRichChange={(value, composition) => { setReply(value); setReplyComposition(composition) }}
        replyContext={resolvedEmail?.target?.context ? { ...resolvedEmail.target.context, isLatest: resolvedEmail.target.context.isLatest && !latestChanged } : undefined}
        onViewOriginal={() => setRevealMessageId(resolvedEmail?.target?.source_message_id ?? null)} onReplyLatest={replyToLatest}
        busy={busy} disabled={composeOff || latestChanged ? (latestChanged ? 'A newer email arrived. Review the latest reply target before sending.' : composeOff) : null} noSend={noSend} error={resolvedEmail?.error}
        onRetry={() => setEmailRetry(n => n + 1)} onSend={() => void compose()} cc={replyCc} onCcChange={setReplyCc} />
    : <Composer to={first} from={from} big={emailReplyFor === t.prospect_id} noSend={noSend} note={composeNote} sendLabel={composeLabel} disabled={composeOff} value={reply} setValue={setReply} busy={busy || emailBlocked} onSend={() => void compose()} />

  const scheduleKey = !t.draft?.draft_evidence?.dm_attachment && !t.spam && !isStudioSeat(t.client_id) && !swishReply && !scheduledPending && !composeOff && !replyingByEmail && (hasDraft || reply.trim())
    ? <Btn verb="schedule-send" className="dm-k dm-schedule-key" disabled={busy} onClick={() => void openSchedule()}>{reply.trim() ? 'Schedule reply' : 'Schedule send'}</Btn> : null
  if (v4) {
    // Same closures, same keys; only the arrangement and the one-primary rule differ (SPEC-dms §2.5):
    // a stale draft, or a draft with his own words in the composer, draws Send outlined.
    const canSendDraft = hasDraft && !t.ownerConfirmation && !t.spam
    const sendV4 = canSendDraft
      ? <Key primary={!t.draftStale && !reply.trim()} verb="send" className="dm-send" disabled={busy || scheduledPending || emailLoading || !!emailDetailsError || draftFormattingError} onClick={() => void send()}>{replyingByEmail && (!v4 || handEmailOpen) ? `Draft: ${sendLabel}` : sendLabel}</Key>
      : primary
    return <ThreadV4 name={t.prospect_name} phone={phone} pid={t.prospect_id} scrollRef={scroll} dockRef={dock}
      head={<HeadV4 t={t} phone={phone} onBack={onBack} onCopy={() => void copy()} copied={copied} onAsk={onAsk} onMore={() => setMenu(m => (m ? null : 'top'))} moreOpen={menu === 'top'}
        onWho={() => setSheet('context')} onDelete={t.chat_provider_id && !t.spam ? () => void run(async () => { if (await verbs.deleteSeat(t)) onBack() }) : undefined} deleting={busy}
        onSpam={!t.spam && seat !== 'ivan' ? () => void run(() => verbs.spam(t)) : undefined} signal={signal} />}
      sum={ps.s !== 'none' && <div className="dm-sum" role="status"><span className={ps.s === 'running' ? 'dx-busy' : undefined}>{ps.s === 'done' ? ps.line : ps.s === 'running' ? 'Reading it…' : ps.why}</span></div>}
      conv={<>
        {referredLead && referral}
        {historyView}
        {draftRunning && <div className="dm-b dm-b-in dx-typing" aria-hidden="true"><div className="dm-b-body"><i /><i /><i /></div></div>}
        <Banners v4 questionDirty={questionDirty} t={t} verbs={verbs} now={now} owed={owed} hasDraft={hasDraft} onNote={() => setSheet('context')} reload={reload} fuTick={fuTick} sending={busy} onSendAnyways={t.draft && !isStudioSeat(t.client_id) ? () => void sendAnyways({ ...t.draft!, message_text: edits.main }) : undefined} />
        {!referredLead && referral}
        {t.client_id === 'swishdm' && <SwishReferral key={'swish-referral:' + t.prospect_id} t={t} />}
        <Draft v4 phone={phone} onFileChange={updateDraftFile} onSendVia={sendVia} deliveryBusy={busy} emailLoading={emailLoading} emailUnavailable={!!emailDetailsError} t={t} edits={edits} setEdits={setEdits} save={saver.state} onBlur={() => void saver.flush()} onRetrySave={saver.retry} now={now} onRetry={reload}
          strips={<DraftStrips t={t} verbs={verbs} />}
          foot={t.draft && <><OtherReply t={t} draft={t.draft} edited={edits.main} onUse={useText} /><DraftWhy v4 t={t} draft={t.draft} edited={edits.main} onRetry={reload} /></>}
          onSend={canSendDraft ? () => { if (!busy && !scheduledPending) void send() } : undefined} />
        <RestoreStrip t={t} verbs={verbs} />
        <RedraftStatus t={t} now={now} reload={reload} />
        {scheduledPending && <ScheduledSends t={t} reload={reload} onEdit={setSchedule} />}
        {calendar}
        {redraftFor === t.prospect_id && hasDraft && canDraftAgain(t) && <RedraftAsk busy={busy} onCancel={() => setRedraftFor(null)}
          onSend={note => void run(async () => { saver.cancel(); if (!(await verbs.redraft(t, note, edits))) setRedraftFor(null) })} />}
      </>}
      status={<>
        {emailError}
        {draftRunning && <p className="dm-meta dx-status" role="status"><span className="dx-busy">Reading the conversation and writing a draft. It will appear here for review.</span></p>}
        {scheduleFailure && <p className="dm-meta" role="alert">{scheduleFailure}</p>}
        {draftError && <p className="dm-meta" role="alert">{draftError}</p>}
      </>}
      keys={<>{scheduleKey}{small}{more}</>}
      primary={sendV4}
      composer={!t.spam && (replyingByEmail && hasDraft && !handEmailOpen && !reply.trim()
        ? <button type="button" className="dx-hand-email" onClick={() => setHandEmailOpen(true)}>Write your own email reply</button>
        : composer(!hasDraft))}
      foot={t.spam && <div className="dm-foot">Filed as a vendor pitch.</div>}
      overlays={<>
        {menu && <ThreadMenu t={t} phone={phone} up={menu === 'keys'} withAsk={phone} staleN={staleN} onClose={() => setMenu(null)} run={menuRun} />}
        {schedule && <ScheduleSheet t={t} target={schedule} onClose={() => setSchedule(null)} onSaved={() => { if (schedule.manual) setReply(''); reload() }} />}
        {forwardEmail && <ForwardEmailSheet key={forwardEmail.id} message={forwardEmail} onClose={() => setForwardEmail(null)} />}
        {sheet === 'context' && <ContextSheet t={t} all={all} onClose={() => setSheet(null)} />}
        {sheet === 'agent' && <AgentSheet t={t} onClose={() => setSheet(null)} onChanged={reload} />}
      </>} />
  }
  return (
    <section className={`dm-pane${phone ? ' dm-pane-phone' : ''}`} aria-label={`Conversation with ${t.prospect_name}`}>
      <ThreadHead t={t} phone={phone} onBack={onBack} onCopy={() => void copy()} copied={copied} onAsk={onAsk} onMore={() => setMenu(m => (m ? null : 'top'))} moreOpen={menu === 'top'}
        onWho={() => setSheet('context')} onDelete={t.chat_provider_id && !t.spam ? () => void run(async () => { if (await verbs.deleteSeat(t)) onBack() }) : undefined} deleting={busy}
        onSpam={!t.spam && seat !== 'ivan' ? () => void run(() => verbs.spam(t)) : undefined} signal={signal} />
      {ps.s !== 'none' && <div className="dm-sum" role="status">{ps.s === 'done' ? ps.line : ps.s === 'running' ? 'Reading it…' : ps.why}</div>}
      <div className="dm-scroll" ref={scroll}>
        {referredLead && referral}
        {historyView}
        <Banners questionDirty={questionDirty} t={t} verbs={verbs} now={now} owed={owed} hasDraft={hasDraft} onNote={() => setSheet('context')} reload={reload} fuTick={fuTick} sending={busy} onSendAnyways={t.draft && !isStudioSeat(t.client_id) ? () => void sendAnyways({ ...t.draft!, message_text: edits.main }) : undefined} />
        {!referredLead && referral}
        {t.client_id === 'swishdm' && <SwishReferral key={'swish-referral:' + t.prospect_id} t={t} />}
        <Draft phone={phone} onFileChange={updateDraftFile} onSendVia={sendVia} deliveryBusy={busy} emailLoading={emailLoading} emailUnavailable={!!emailDetailsError} t={t} edits={edits} setEdits={setEdits} save={saver.state} onBlur={() => void saver.flush()} onRetrySave={saver.retry} now={now} onRetry={reload} />
        {t.draft && <OtherReply t={t} draft={t.draft} edited={edits.main} onUse={useText} />}
        {t.draft && <DraftWhy t={t} draft={t.draft} edited={edits.main} onRetry={reload} />}
        <RestoreStrip t={t} verbs={verbs} />
        <RedraftStatus t={t} now={now} reload={reload} />
        {scheduledPending && <ScheduledSends t={t} reload={reload} onEdit={setSchedule} />}
        {calendar}
        {redraftFor === t.prospect_id && hasDraft && canDraftAgain(t) && <RedraftAsk busy={busy} onCancel={() => setRedraftFor(null)}
          onSend={note => void run(async () => { saver.cancel(); if (!(await verbs.redraft(t, note, edits))) setRedraftFor(null) })} />}
      </div>
      <div className="dm-dock" ref={dock}>
        {emailError}
        {draftRunning && <p className="dm-meta" role="status">Reading the conversation and writing a draft. It will appear here for review.</p>}
        {scheduleFailure && <p className="dm-meta" role="alert">{scheduleFailure}</p>}
        {draftError && <p className="dm-meta" role="alert">{draftError}</p>}
        {!hasDraft && !t.spam && composer(true)}
        <div className="dm-keys">
          <div className="dm-keys-s">{scheduleKey}{small}{more}</div>
          {primary}
        </div>
        {hasDraft && !t.spam && composer(false)}
        {t.spam && <div className="dm-foot">Filed as a vendor pitch.</div>}
      </div>
      {menu && <ThreadMenu t={t} phone={phone} up={menu === 'keys'} withAsk={phone} staleN={staleN} onClose={() => setMenu(null)} run={menuRun} />}
      {schedule && <ScheduleSheet t={t} target={schedule} onClose={() => setSchedule(null)} onSaved={() => { if (schedule.manual) setReply(''); reload() }} />}
      {forwardEmail && <ForwardEmailSheet key={forwardEmail.id} message={forwardEmail} onClose={() => setForwardEmail(null)} />}
      {sheet === 'context' && <ContextSheet t={t} all={all} onClose={() => setSheet(null)} />}
      {sheet === 'agent' && <AgentSheet t={t} onClose={() => setSheet(null)} onChanged={reload} />}
    </section>
  )
}
