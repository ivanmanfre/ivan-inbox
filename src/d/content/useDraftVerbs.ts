import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ClientRpcError, DraftSaveConflict, deleteClientDraft, saveClientDraftBody, saveDraftBody,
  setBoardVisible, type ContentDraftDetail, type SaveConflict,
} from '../../lib/content'
import { useDConfirm } from '../ui/confirm'
import { useToast } from '../ui/toast'
import { OWNER, POSS, armedReceipt, canSchedule, isPastSchedule, titleOf, type Lane } from './model'
import { scheduleGuarded } from './writes'
import { HOLD_MS, holdDecision, undoDecision } from './decisions'
import { VERDICT_HOLD_MS, judge, undoVerdict } from './verdictStore'
import type { Verdict } from '../../lib/verdicts'

// The draft window's writes. Every write is today's function with today's
// payload (lib/content, lib/studioActions); every confirm keeps today's words.
// `advance` walks to the next row in the queue (or closes) after a decision.
export function useDraftVerbs(d: ContentDraftDetail, lane: Lane, advance: () => void, refreshOwn: () => void) {
  // Today's contract: after a write, whatever list is mounted refetches (wb-rows-changed).
  const refresh = useCallback(() => { refreshOwn(); window.dispatchEvent(new Event('wb-rows-changed')) }, [refreshOwn])
  const confirm = useDConfirm()
  const toast = useToast()
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(d.post_body ?? '')
  const [shown, setShown] = useState(d.post_body ?? '')
  const base = useRef(d.post_body ?? '')
  const [conflict, setConflict] = useState<SaveConflict | null>(null)
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)
  const [err, setErr] = useState('')
  const [visible, setVisible] = useState(d.board_visible === true)

  // The body just saved and the detail it replaced: until the refetch lands, d.post_body is still the old text, and re-seating from it
  // would flash the old copy and hand the next edit a stale compare base (a false "changed in the database").
  const justSaved = useRef<{ id: string; prior: string } | null>(null)
  // A refetch (an engine rewrite) re-seats the read view, never mid-edit.
  useEffect(() => {
    if (editing) return
    if (justSaved.current?.id === d.id && justSaved.current.prior === (d.post_body ?? '')) return
    justSaved.current = null
    setShown(d.post_body ?? ''); setText(d.post_body ?? ''); base.current = d.post_body ?? ''
  }, [d.id, d.post_body, editing])
  useEffect(() => { setVisible(d.board_visible === true) }, [d.id, d.board_visible])

  // A PostgREST error is a plain object, not an Error: its message is the database's own reason (2026-10-30).
  const fail = (e: unknown, what: string) => setErr(e instanceof ClientRpcError || e instanceof Error ? e.message
    : typeof (e as { message?: unknown })?.message === 'string' && (e as { message: string }).message ? (e as { message: string }).message : `Could not ${what}.`)

  const startEdit = useCallback(() => { setText(shown); setEditing(true); setErr(''); setConflict(null) }, [shown])
  const cancelEdit = useCallback(() => { if (saving.current || busy) return; setEditing(false); setText(shown); setConflict(null); setErr('') }, [shown, busy])

  const save = useCallback(async (body: string = text) => {
    if (saving.current || busy) return
    saving.current = true
    setBusy(true); setErr(''); setConflict(null)
    try {
      await (lane === 'ivan'
        ? saveDraftBody(d.id, body, d.taxonomy, base.current, d.updated_at)
        : saveClientDraftBody(d.id, body, d.taxonomy, base.current, d.updated_at, lane))
      justSaved.current = { id: d.id, prior: d.post_body ?? '' }
      base.current = body; setShown(body); setEditing(false)
      toast.show({ message: 'Saved.', sub: 'Marked as edited by you, so a regeneration will not overwrite it.' })
      refresh()
    } catch (e) {
      if (e instanceof DraftSaveConflict) setConflict(e.detail)
      else fail(e, 'save')
    } finally { saving.current = false; setBusy(false) }
  }, [busy, d.id, d.post_body, d.taxonomy, d.updated_at, lane, refresh, text, toast])

  const takeTheirs = useCallback(() => {
    const t = conflict?.theirs ?? ''
    base.current = t; setShown(t); setText(t); setEditing(false); setConflict(null); refresh()
  }, [conflict, refresh])
  const keepMine = useCallback(async () => {
    base.current = conflict?.theirs ?? ''
    setConflict(null)
    await save(text)
  }, [conflict, save, text])

  // Approve and Skip are one tap: the decision is held for the life of its Undo
  // toast and written when it ends (decisions.ts), and the window walks on at
  // once. The one confirm left is the QA override: approving a draft QA refused.
  const decide = useCallback(async (kind: 'approve' | 'skip') => {
    if (editing || busy) return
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
  }, [advance, busy, confirm, d.id, d.status, editing, refresh, toast])

  const schedule = useCallback(async (at: Date) => {
    if (editing || busy) return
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
    if (!ok) return
    setBusy(true); setErr('')
    try {
      const stored = await scheduleGuarded(d.id, at.toISOString())
      toast.show(armedReceipt(at, stored))
      refresh(); if (!already) advance()
    } catch (e) { fail(e, 'schedule it') } finally { setBusy(false) }
  }, [advance, busy, confirm, d, editing, refresh, toast])

  // Put on board asks first (it reaches the client). Taking it off is one tap on
  // Rise: the receipt carries Undo, which puts it straight back. Arch keeps
  // today's take-off confirm unchanged (Ivan manages Arch from here as before).
  const board = useCallback(async (next: boolean) => {
    if (busy) return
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
    setBusy(true); setErr(''); setVisible(next)
    const id = d.id
    const flip = (to: boolean) => setBoardVisible(id, to)
      .then(() => { toast.show({ message: to ? `Back on ${POSS[lane]} board.` : `Off ${POSS[lane]} board again.` }); refresh() })
      .catch(e => toast.show({ tone: 'failed', message: e instanceof Error ? e.message : 'Could not change the board.' }))
    try {
      await setBoardVisible(id, next, ...(d.client_id === 'swishdm' ? [d] as const : []))
      toast.show({
        message: next ? `On ${POSS[lane]} board.` : `Off ${POSS[lane]} board.`, sub: next ? `${OWNER[lane]} decides from there.` : 'Nothing was deleted.',
        action: lane === 'swishdm' ? undefined : { label: 'Undo', verb: 'undo-board', run: () => { void flip(!next) } },
      })
      refresh(); if (next) advance()
    } catch (e) { setVisible(!next); fail(e, 'change the board') } finally { setBusy(false) }
  }, [advance, busy, confirm, d, lane, refresh, toast])

  // APPROVE / DROP on a brain draft (run 39). One tap, held for the Undo window and
  // then written by verdictStore (one database call: the verdict, then today's
  // approve or delete). Ivan-lane Approve on an errored draft asks the same QA
  // override first. The window walks on at once, like decide().
  const verdict = useCallback(async (kind: Verdict) => {
    if (editing || busy) return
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
  }, [advance, board, busy, confirm, d, editing, lane, refresh, toast])

  const removeClient = useCallback(async () => {
    if (busy) return
    const ok = await confirm({
      title: 'Delete this draft?', message: `${OWNER[lane]} has never seen it, and this removes it permanently.`,
      confirmText: 'Delete', verb: 'confirm', danger: true,
    })
    if (!ok) return
    setBusy(true); setErr('')
    try { await deleteClientDraft(d.id, d.taxonomy); toast.show({ message: 'Deleted.' }); refresh(); advance() }
    catch (e) { fail(e, 'delete') } finally { setBusy(false) }
  }, [advance, busy, confirm, d.id, d.taxonomy, lane, refresh, toast])

  const dismissConflict = useCallback(() => setConflict(null), [])
  return { editing, text, setText, shown, conflict, busy, err, visible, startEdit, cancelEdit, save, takeTheirs, keepMine, dismissConflict, decide, verdict, schedule, board, removeClient }
}
