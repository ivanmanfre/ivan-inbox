import { useCallback, useRef, useState } from 'react'
import {
  ClientRpcError, DraftSaveConflict, deleteClientDraft, fetchDraftDetail, saveClientDraftBody, saveDraftBody,
  setBoardVisible, type ContentDraftDetail, type SaveConflict,
} from '../../lib/content'
import { useDConfirm } from '../ui/confirm'
import { useToast } from '../ui/toast'
import { OWNER, POSS, armedReceipt, canSchedule, isPastSchedule, titleOf, type Lane } from './model'
import { dateUncertain } from './calWhy'
import { scheduleGuarded } from './writes'
import { HOLD_MS, holdDecision, undoDecision } from './decisions'
import { VERDICT_HOLD_MS, judge, undoVerdict } from './verdictStore'
import type { Verdict } from '../../lib/verdicts'

type Attempt = { row: ContentDraftDetail } & (
  | { kind: 'save'; body: string }
  | { kind: 'board'; next: boolean }
  | { kind: 'schedule'; at: Date }
)

// Postgres timestamps keep microseconds. Date.parse drops the last three
// digits, which can hide another write made in the same millisecond.
function later(a: string, b: string) {
  const ms = Date.parse(a) - Date.parse(b)
  if (ms !== 0) return ms > 0
  const fraction = (s: string) => (s.match(/\.(\d+)/)?.[1] ?? '').padEnd(6, '0')
  return fraction(a) > fraction(b)
}

async function readSameDraft(reviewed: ContentDraftDetail) {
  try {
    const row = await fetchDraftDetail(reviewed.id)
    return row?.updated_at && row.id === reviewed.id && row.client_id === reviewed.client_id ? row : null
  } catch { return null }
}

// The draft window's writes.
// `advance` walks to the next row in the queue (or closes) after a decision.
export function useDraftVerbs(detail: ContentDraftDetail, lane: Lane, advance: () => void, refreshOwn: () => void) {
  // Today's contract: after a write, whatever list is mounted refetches (wb-rows-changed).
  const refresh = useCallback(() => { refreshOwn(); window.dispatchEvent(new Event('wb-rows-changed')) }, [refreshOwn])
  const confirm = useDConfirm()
  const toast = useToast()
  // Keep the text, taxonomy and revision together. A background refetch must
  // never give older words the authority to overwrite a newer revision.
  const [base, setBase] = useState<ContentDraftDetail | null>(null)
  const [receipt, setReceipt] = useState<ContentDraftDetail | null>(null)
  const d = receipt && later(receipt.updated_at, detail.updated_at) ? receipt : detail
  const editing = !!base
  const shown = (base ?? d).post_body ?? ''
  const [text, setText] = useState(shown)
  const [conflict, setConflict] = useState<SaveConflict | null>(null)
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)
  const [err, setErr] = useState('')
  const [pending, setPending] = useState<Attempt | null>(null)
  const visible = d.board_visible === true
  const fail = (e: unknown, what: string) => setErr(e instanceof ClientRpcError || e instanceof Error ? e.message
    : typeof (e as { message?: unknown })?.message === 'string' && (e as { message: string }).message ? (e as { message: string }).message : `Could not ${what}.`)

  const startEdit = useCallback(() => {
    if (saving.current || busy || pending || editing) return
    setBase(d); setText(shown); setErr(''); setConflict(null)
  }, [busy, d, editing, pending, shown])
  const cancelEdit = useCallback(() => {
    if (saving.current || busy) return
    setBase(null); setText(shown); setConflict(null); setErr('')
    if (pending) { setPending(null); refresh() }
  }, [shown, busy, pending, refresh])

  // An interrupted response may follow a committed write. Read the guarded
  // row before offering another submit. A second check never repeats the write.
  const verify = useCallback(async (attempt: Attempt) => {
    setPending(attempt)
    const row = await readSameDraft(attempt.row)
    if (!row) {
      setErr('Could not confirm the change. Check again when connected.')
      return
    }
    setPending(null)
    setReceipt(row)
    if (attempt.kind === 'save') {
      if (row.post_body === attempt.body && row.updated_at !== attempt.row.updated_at) {
        const corrected = text !== attempt.body
        setBase(corrected ? row : null)
        toast.show({ message: corrected ? 'Previous edit saved. Your latest changes are still in the editor.' : 'The saved copy matches your edit.' })
      } else if (row.updated_at !== attempt.row.updated_at || row.post_body !== attempt.row.post_body) {
        setConflict({ kind: 'conflict', theirs: row.post_body, theirUpdatedAt: row.updated_at })
      } else {
        setErr('The latest copy still shows the previous version. Review your edit before saving again.')
      }
    } else if (row.updated_at === attempt.row.updated_at || row.post_body !== attempt.row.post_body || row.published_at) {
      setErr('Could not verify this change against the post you reviewed. Check its current copy and status.')
    } else if (attempt.kind === 'schedule' && row.status === 'scheduled' &&
        row.scheduled_at && Date.parse(row.scheduled_at) === attempt.at.getTime()) {
      toast.show(armedReceipt(attempt.at, row.scheduled_at))
    } else if (attempt.kind === 'board' && (row.board_visible === true) === attempt.next) {
      toast.show({ message: attempt.next ? `On ${POSS[lane]} board.` : `Off ${POSS[lane]} board.` })
    } else {
      setErr('The latest post does not match that change. Review its current status before trying again.')
    }
    refresh()
  }, [lane, refresh, text, toast])

  const check = useCallback(async () => {
    if (saving.current || busy || !pending) return
    saving.current = true
    setBusy(true); setErr('')
    try { await verify(pending) } finally { saving.current = false; setBusy(false) }
  }, [busy, pending, verify])

  const save = useCallback(async (reviewed = base) => {
    if (saving.current || busy || pending || !reviewed || (conflict && reviewed === base)) return
    if (!reviewed.updated_at) { setErr('Refresh this draft to verify its version before saving.'); refresh(); return }
    saving.current = true
    setBusy(true); setErr(''); setConflict(null)
    const attempt: Attempt = { kind: 'save', row: reviewed, body: text }
    try {
      const stamp = lane === 'ivan'
        ? await saveDraftBody(reviewed.id, text, reviewed.taxonomy, reviewed.post_body, reviewed.updated_at)
        : await saveClientDraftBody(reviewed.id, text, reviewed.taxonomy, reviewed.post_body, reviewed.updated_at, lane)
      if (!stamp || stamp === reviewed.updated_at) { await verify(attempt); return }
      setReceipt({ ...reviewed, post_body: text, updated_at: stamp })
      setBase(null)
      toast.show({ message: 'Saved.', sub: 'Marked as edited by you, so a regeneration will not overwrite it.' })
      refresh()
    } catch (e) {
      if (e instanceof DraftSaveConflict) setConflict(e.detail)
      else if (dateUncertain(e)) await verify(attempt)
      else fail(e, 'save')
    } finally { saving.current = false; setBusy(false) }
  }, [base, busy, conflict, lane, pending, refresh, text, toast, verify])

  const resolveConflict = useCallback(async (mine: boolean) => {
    if (busy || saving.current || conflict?.kind !== 'conflict' || !conflict.theirUpdatedAt) return
    // A conflict may supply only body and timestamp. Never attach a newer
    // timestamp to old board, schedule or taxonomy fields.
    let reviewed = d
    if (d.updated_at !== conflict.theirUpdatedAt || d.post_body !== conflict.theirs) {
      saving.current = true
      setBusy(true); setErr('')
      const row = await readSameDraft(d)
      saving.current = false
      setBusy(false)
      if (!row) { setErr('Could not verify the latest copy. Check your connection and try again.'); return }
      reviewed = row
      setReceipt(row)
      if (row.updated_at !== conflict.theirUpdatedAt || row.post_body !== conflict.theirs) {
        setConflict({ kind: 'conflict', theirs: row.post_body, theirUpdatedAt: row.updated_at })
        setErr('The draft changed again. Review the latest copy before choosing.')
        return
      }
    }
    if (mine) await save(reviewed)
    else {
      setReceipt(reviewed); setText(conflict.theirs ?? ''); setBase(null); setConflict(null); setErr(''); refresh()
    }
  }, [busy, conflict, d, refresh, save])
  // Approve and Skip are one tap: the decision is held for the life of its Undo
  // toast and written when it ends (decisions.ts), and the window walks on at
  // once. The one confirm left is the QA override: approving a draft QA refused.
  const decide = useCallback(async (kind: 'approve' | 'skip') => {
    if (editing || busy || pending || saving.current) return
    if (kind === 'approve' && d.status === 'error') {
      const ok = await confirm({
        title: 'Approve this draft anyway?',
        message: 'QA refused this one. Approving overrides that verdict. Nothing publishes, scheduling is the separate act below.',
        confirmText: 'Approve', verb: 'confirm',
      })
      if (!ok) return
    }
    setErr('')
    const id = d.id
    holdDecision(id, kind, {
      onCommitted: refresh,
      onFailed: e => toast.show({ tone: 'failed', message: e instanceof Error ? e.message : `The ${kind} did not go through.`, sub: 'It is back in review.' }),
    })
    toast.show({
      id: `decide-${id}`, ms: HOLD_MS,
      message: kind === 'approve' ? 'Approved.' : 'Skipped.',
      sub: kind === 'approve' ? 'Nothing publishes until it is scheduled.' : 'It leaves the queue for good.',
      action: { label: 'Undo', verb: 'undo-decision', run: () => { if (!undoDecision(id)) toast.show({ message: 'Too late to undo: it was already written.' }) } },
    })
    advance()
  }, [advance, busy, confirm, d.id, d.status, editing, pending, refresh, toast])

  const schedule = useCallback(async (at: Date) => {
    if (editing || busy || pending || saving.current) return
    if (Number.isNaN(at.getTime())) { setErr('That is not a time.'); return }
    if (!canSchedule(d)) { setErr(`Not offered: this draft is ${d.published_at ? 'published' : d.status}. Only a draft in review, approved or already scheduled can be put on LinkedIn.`); return }
    if (isPastSchedule(at.toISOString())) { setErr('That time has already passed. Pick a later time.'); return }
    const already = d.status === 'scheduled'
    const ok = await confirm({
      title: already ? 'Move this post?' : 'Put this post on LinkedIn?',
      message: `The publisher posts this on ${at.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })} `
        + `at ${at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}. This is not an internal mark, it goes out on LinkedIn.`,
      confirmText: already ? 'Reschedule' : 'Schedule it', verb: 'confirm',
    })
    if (!ok || saving.current) return
    saving.current = true
    setBusy(true); setErr('')
    try {
      const stored = await scheduleGuarded(d.id, at.toISOString(), d, row => setReceipt({ ...d, ...row }))
      toast.show(armedReceipt(at, stored))
      refresh(); if (!already) advance()
    } catch (e) {
      if (dateUncertain(e)) await verify({ kind: 'schedule', row: d, at })
      else { fail(e, 'schedule it'); refresh() }
    } finally { saving.current = false; setBusy(false) }
  }, [advance, busy, confirm, d, editing, pending, refresh, toast, verify])

  // Put on board asks first (it reaches the client). Taking it off is one tap on
  // Rise: the receipt carries Undo, which puts it straight back. Arch keeps
  // today's take-off confirm unchanged (Ivan manages Arch from here as before).
  const board = useCallback(async (next: boolean) => {
    if (editing || busy || pending || saving.current) return
    if (next || lane === 'arch') {
      const ok = await confirm(next ? {
        title: `Put this on ${POSS[lane]} board?`,
        message: lane === 'swishdm' ? 'Jonathan sees this finished draft in his buffer for review. Nothing is scheduled or published.' : `${OWNER[lane]} sees it. This is the one action here that reaches a client, it fires his board’s `
          + 'own sync, so it lands on his board within moments, not at some later batch. From there '
          + 'the decisions are his: approve, edit, veto, schedule. '
          + 'Nothing publishes, this writes board visibility and never touches the publisher.',
        confirmText: 'Put it on his board', verb: 'confirm',
      } : {
        title: `Take this off ${POSS[lane]} board?`,
        message: 'It goes back to our side only and disappears from his board on the same sync. Nothing is '
          + 'deleted and no status changes, the draft stays here, and you can put it back.',
        confirmText: 'Take it off', verb: 'confirm',
      })
      if (!ok) return
    }
    if (saving.current) return
    saving.current = true
    setBusy(true); setErr('')
    const id = d.id
    const flip = (to: boolean, stamp: string) => setBoardVisible(id, to, { ...d, board_visible: next, updated_at: stamp })
      .then(updated => {
        if (!updated || updated === stamp) throw new Error('Couldn’t confirm the board change.')
        setReceipt({ ...d, updated_at: updated, board_visible: to })
        toast.show({ message: to ? `Back on ${POSS[lane]} board.` : `Off ${POSS[lane]} board again.` })
        refresh()
      })
      .catch(e => { refresh(); toast.show({ tone: 'failed', message: dateUncertain(e) ? 'Check the board before trying again.' : e instanceof Error ? e.message : 'Could not change the board.' }) })
    try {
      const stamp = await setBoardVisible(id, next, d)
      if (lane !== 'swishdm' && (!stamp || stamp === d.updated_at)) {
        await verify({ kind: 'board', row: d, next }); return
      }
      if (stamp) setReceipt({ ...d, board_visible: next, updated_at: stamp })
      toast.show({
        message: next ? `On ${POSS[lane]} board.` : `Off ${POSS[lane]} board.`, sub: next ? `${OWNER[lane]} decides from there.` : 'Nothing was deleted.',
        action: lane === 'swishdm' || !stamp ? undefined : { label: 'Undo', verb: 'undo-board', run: () => { void flip(!next, stamp) } },
      })
      refresh(); if (next) advance()
    } catch (e) {
      if (dateUncertain(e)) await verify({ kind: 'board', row: d, next })
      else { fail(e, 'change the board'); refresh() }
    } finally { saving.current = false; setBusy(false) }
  }, [advance, busy, confirm, d, editing, lane, pending, refresh, toast, verify])

  // APPROVE / DROP on a brain draft (run 39). One tap, held for the Undo window and
  // then written by verdictStore (one database call: the verdict, then today's
  // approve or delete). Ivan-lane Approve on an errored draft asks the same QA
  // override first. The window walks on at once, like decide().
  const verdict = useCallback(async (kind: Verdict) => {
    if (editing || busy || pending || saving.current) return
    if (lane === 'swishdm' && kind === 'drop') return
    if (lane === 'swishdm' && kind === 'keep') { await board(true); return }
    if (kind === 'keep' && lane === 'ivan' && d.status === 'error') {
      const ok = await confirm({
        title: 'Approve this draft anyway?',
        message: 'QA refused this one. Approving overrides that verdict. Nothing publishes, scheduling is the separate act below.',
        confirmText: 'Approve', verb: 'confirm',
      })
      if (!ok) return
    }
    setErr('')
    const id = d.id
    judge(id, kind, { lane, title: titleOf(d), onCommitted: refresh })
    toast.show({
      id: `verdict-${id}`, ms: VERDICT_HOLD_MS,
      message: kind === 'keep' ? 'Approved.' : 'Dropped.',
      sub: kind === 'drop' ? 'Add a reason on its card in Review, or move on.' : undefined,
      action: { label: 'Undo', verb: 'undo-verdict', run: () => { if (!undoVerdict(id)) toast.show({ message: 'Too late to undo: it was already written.' }) } },
    })
    advance()
  }, [advance, board, busy, confirm, d, editing, lane, pending, refresh, toast])

  const removeClient = useCallback(async () => {
    if (editing || busy || pending || saving.current) return
    const ok = await confirm({
      title: 'Delete this draft?', message: `${OWNER[lane]} has never seen it, and this removes it permanently.`,
      confirmText: 'Delete', verb: 'confirm', danger: true,
    })
    if (!ok) return
    setBusy(true); setErr('')
    try { await deleteClientDraft(d.id, d.taxonomy); toast.show({ message: 'Deleted.' }); refresh(); advance() }
    catch (e) { fail(e, 'delete') } finally { setBusy(false) }
  }, [advance, busy, confirm, d.id, d.taxonomy, editing, lane, pending, refresh, toast])

  const dismissConflict = useCallback(() => setConflict(null), [])
  return { row: d, pending, check, editing, text, setText, shown, conflict, busy, err, visible, startEdit, cancelEdit, save, takeTheirs: () => resolveConflict(false), keepMine: () => resolveConflict(true), dismissConflict, decide, verdict, schedule, board, removeClient }
}
