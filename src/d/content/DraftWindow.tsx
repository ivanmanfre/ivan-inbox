import { BrainDraftBadge } from './BrainDraftBadge'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { currentUserId } from '../../lib/swr'
import { useDraftDetail } from '../../hooks/useContent'
import { useUnsavedNavigation } from '../../hooks/useUnsavedNavigation'
import { useDConfirm } from '../ui/confirm'
import {
  STAGE_LABEL, boardGroupOf, canPromote, canUnpromote, clientDeletable, clientEditable, clientStageLabel,
  pictureEditable, reviewActionable, stageOf, type ContentDraftDetail,
} from '../../lib/content'
import { DIcon } from '../ui/icons'
import { warsawDayTime } from '../ui/time'
import { Btn, Key } from '../ui/Key'
import { Empty, Failed, Skeleton } from '../ui/states'
import { Evidence } from './Evidence'
import { CopyReadiness } from './CopyReadiness'
import { useDraftReadiness } from './useDraftReadiness'
import { ClientFixRow, FixRow } from './FixMenu'
import { LANE_NAME, OWNER, POSS, canSchedule, nextFreeWeekday, scheduleOpenByDefault, splitTitleTag, titleOf, type Lane, type WallDay } from './model'
import { Conflict, Preview } from './Preview'
import { PictureRow } from './PictureRow'
import { AboveThePost, clientWhyNot, internalOnly, postsChip } from './DraftNotes'
import { ScheduleRow, localInput } from './ScheduleRow'
import { useDraftVerbs } from './useDraftVerbs'
import { EarlyReadChip } from './EarlyReadChip'
import { useEarlyReads } from './useEarlyReads'
import { useJudged, retryVerdict, markShown } from './verdictStore'
import { useVerdicts } from './useVerdicts'
import { brainNeedsVerdict } from '../../lib/brainVerdictGate'
import { sourceTag } from './v2/sourceTag'
import { usePanelLink } from './panelLink'
import { laneOfRow } from './weekModel'
import './draft-panel.css'

// THE DRAFT WINDOW. Desktop: docked right of the wall. Phone: the page itself
// (takeover), keys at the foot of the content. j/k walk the queue, Esc closes.
type Props = {
  id: string; lane: Lane; queue: string[]
  onPick: (id: string) => void; onClose: () => void; refresh: () => void
  days: WallDay[]; armed: Set<string> | null; armedFailed: boolean
  /** Titles of the queue's rows, for the queue rail (today's persisted `wb-draft-rail`). */
  titles?: Record<string, string>
  /** Brief 4 review desk: `e` opens the post with its editor already open (today's startEdit, UI only). */
  startInEdit?: boolean
}

type WindowProps = Omit<Props, 'lane'> & { lane: Lane | null }

export function DraftWindow(p: WindowProps) {
  return <ScopedWindow key={JSON.stringify([currentUserId(), p.lane, p.id])} {...p} />
}

function ScopedWindow(p: WindowProps) {
  const [reload, setReload] = useState(0)
  const { detail, missing, error } = useDraftDetail(p.id, reload)
  const retry = useCallback(() => setReload(n => n + 1), [])
  const refresh = useCallback(() => { p.refresh(); setReload(n => n + 1) }, [p])
  const matches = detail?.id === p.id && detail.client_id !== undefined && laneOfRow(detail) === p.lane
  const verified = !error && !missing && p.lane && matches ? detail : null
  // Guarded drafts clear during focus/realtime checks. Retain the editor's
  // state and navigation guard, but remove the entire post from the DOM.
  const [previous, setPrevious] = useState<ContentDraftDetail | null>(null)
  useLayoutEffect(() => { if (verified) setPrevious(verified) }, [verified])
  const paused = (close: () => void) => (
    <section className="cn-dw" aria-label="Draft">
      <div className="cn-dwh"><div className="cn-who"><b>{p.lane ? LANE_NAME[p.lane] + ' draft' : 'Draft'}</b></div><button type="button" className="cn-x" aria-label="Close" onClick={close}><DIcon name="x" /></button></div>
      <div className="cn-dwb">
        {error ? <Failed what="this draft" detail={error} onRetry={retry} />
          : missing ? <Empty title="This draft is gone." reason="It was deleted or moved out of reach since the list loaded." />
            : !detail || detail.id !== p.id ? <Skeleton lines={8} label="Reading the draft" />
              : <Empty title="This draft doesn’t match the selected client." reason="Choose the post again from the correct client’s list."
                  action={<Btn onClick={close}>Back to posts</Btn>} />}
      </div>
    </section>
  )
  const row = verified ?? previous
  if (!row || !p.lane) return paused(p.onClose)
  return <Loaded {...p} lane={p.lane} detail={row} refresh={refresh} paused={verified ? null : paused} />
}

function Loaded({ detail, lane, queue, onPick: pick, onClose: close, refresh, days, armed, armedFailed, startInEdit = false, paused }:
  Props & { detail: ContentDraftDetail; paused: ((close: () => void) => React.ReactNode) | null }) {
  const at = queue.indexOf(detail.id)
  const advance = useCallback(() => {
    const next = at >= 0 && at + 1 < queue.length ? queue[at + 1] : null
    if (next) pick(next); else close()
  }, [at, close, pick, queue])
  const v = useDraftVerbs(detail, lane, advance, refresh)
  const d = v.row
  const confirm = useDConfirm()
  const dirty = v.editing && (v.text !== v.shown || v.busy || !!v.pending)
  const confirmDiscard = useCallback(() => v.busy ? Promise.resolve(false) : confirm({
    title: 'Discard unsaved edits?',
    message: v.pending ? 'The last save is unconfirmed. Leaving discards your local text.' : 'Your changed copy has not been saved. Keep editing to save it, or discard these changes.',
    confirmText: 'Discard edits', cancelText: 'Keep editing', danger: true,
  }), [confirm, v.busy, v.pending])
  const { canLeave } = useUnsavedNavigation(dirty || v.busy, confirmDiscard)
  const onClose = useCallback(() => {
    if (v.busy) return
    if (!dirty) close()
    else void canLeave().then(ok => { if (ok) close() })
  }, [canLeave, close, dirty, v.busy])
  const onPick = useCallback((id: string) => {
    if (v.busy) return
    if (!dirty) pick(id)
    else void canLeave().then(ok => { if (ok) pick(id) })
  }, [canLeave, dirty, pick, v.busy])
  const onCancel = () => {
    if (!dirty) v.cancelEdit()
    else void confirmDiscard().then(ok => { if (ok) v.cancelEdit() })
  }
  const editOnce = useRef(startInEdit)
  useEffect(() => {
    if (!editOnce.current || paused) return
    editOnce.current = false
    if (lane === 'ivan' || clientEditable(d.status, lane)) v.startEdit()
  }, [d.status, lane, paused, v])
  const [dateOpen, setDateOpen] = useState(() => scheduleOpenByDefault(d))
  const [chosen, setChosen] = useState<{ value: string; prior: string | null } | null>(null)
  useEffect(() => { setChosen(null) }, [d.scheduled_at])
  const slot = useMemo(() => (armed ? nextFreeWeekday(armed) : armedFailed ? nextFreeWeekday(new Set()) : null), [armed, armedFailed])
  const custom = chosen?.prior === d.scheduled_at
  const when = custom ? chosen.value : localInput(d.scheduled_at ? new Date(d.scheduled_at) : (slot ?? nextFreeWeekday(new Set())).at)
  if (paused) return paused(onClose)
  return <Pane {...{ d, v, at, lane, queue, onPick, onClose, refresh, days, armed, armedFailed, dirty, advance, onCancel, dateOpen, setDateOpen, slot, custom, when }}
    setWhen={value => setChosen({ value, prior: d.scheduled_at })} />
}

function Pane({ d, v, at, lane, queue, onPick, onClose, refresh, days, armed, armedFailed, dirty, advance, onCancel, dateOpen, setDateOpen, slot, custom, when, setWhen }:
  Omit<Props, 'id'> & {
    d: ContentDraftDetail; v: ReturnType<typeof useDraftVerbs>; at: number; dirty: boolean; advance: () => void; onCancel: () => void
    custom: boolean; dateOpen: boolean; setDateOpen: (open: boolean) => void; slot: ReturnType<typeof nextFreeWeekday> | null; when: string; setWhen: (when: string) => void
  }) {
  const panel = usePanelLink()
  const errorNote = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (!v.err || v.busy) return
    const frame = requestAnimationFrame(() => errorNote.current?.scrollIntoView?.({ block: 'nearest' }))
    return () => cancelAnimationFrame(frame)
  }, [v.err, v.busy])
  const earlyReads = useEarlyReads([{ ...d, post_body: v.shown }])
  // The Picture row's optimistic picture: shown in the preview from the tap
  // until the refetch lands (or the write fails and the row clears it).
  const [pic, setPic] = useState<string[] | undefined>(undefined)
  useEffect(() => { setPic(undefined) }, [d.image_urls])
  // TODAY'S SCHEDULE TOGGLE: open by default at review / approved, folded on
  // an armed row, and (27 Sep ruling) not offered at all on a draft that is
  // published, errored, generating, an idea or skipped.
  const schedulable = lane === 'ivan' && canSchedule(d)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || v.editing) return
      const el = e.target as HTMLElement | null
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return
      if (document.querySelector('.d-confirm, .d-sheet, .cn-media-viewer[open]')) return
      // The window owns j/k/Enter/Esc while it is open: the list's command layer under it must not also walk.
      const own = () => { e.preventDefault(); e.stopImmediatePropagation() }
      if (e.key === 'j') { own(); if (at >= 0 && at + 1 < queue.length) onPick(queue[at + 1]) }
      else if (e.key === 'k') { own(); if (at > 0) onPick(queue[at - 1]) }
      else if (e.key === 'Escape') { own(); onClose() }
      else if (e.key === 'Enter' && (lane === 'ivan' || clientEditable(d.status, lane)) && !(el && /^(BUTTON|A|SUMMARY)$/.test(el.tagName))) { own(); v.startEdit() }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [at, d.status, lane, onClose, onPick, queue, v])

  const stage = stageOf(d)
  const readiness = useDraftReadiness({ ...d, post_body: v.shown })
  const checksFirst = dirty || readiness.source.state === 'fail'
  // The quiet check lines ("No automated source check", "QA recorded. The stored score is historical") said nothing to act on.
  const checksSay = readiness.qa.state === 'stale' || readiness.qa.state === 'failed'
  const stateChip = lane === 'ivan' ? (d.status === 'review' ? 'Needs review' : STAGE_LABEL[stage])
    : clientStageLabel(stage, boardGroupOf({ board_visible: v.visible }))
  // The status line, key facts first (Ivan 2026-10-15: "all the same font, all the same grey"): the stage,
  // where it came from, when it posts, the board, QA; then the quiet ones.
  const src = sourceTag(d, OWNER[lane])
  const boardFact = lane !== 'ivan' ? (v.visible ? `On ${POSS[lane]} board` : `Not on ${POSS[lane]} board`) : null
  // On the board: the fact opens this post on the client's panel (panelLink.ts).
  const boardHref = v.visible ? panel(lane, d.id) : undefined
  const facts = [
    postsChip(d),
    boardFact,
    dirty ? 'QA needs recheck' : readiness.qa.state !== 'none' ? readiness.qa.label : null,
  ].filter((x): x is string => !!x)
  const actionable = reviewActionable(d.status, lane)
  // RUN 39: a brain draft in review or error is judged, never approved, skipped
  // or deleted. `entry` is this session's tap on it (held, saving, saved or failed).
  const judgeable = brainNeedsVerdict(d)
  // Time to verdict starts when the open post shows a draft to judge (first time only).
  const draftId = d.id
  useEffect(() => { if (judgeable) markShown(draftId) }, [judgeable, draftId])
  const entry = useJudged().get(d.id)
  // A verdict saved earlier (another tab, a reload) counts as judged too.
  const saved = useVerdicts(judgeable).map.get(d.id)
  const fresh = judgeable && !entry && !saved
  const dropKey = fresh && lane !== 'swishdm' ? <Key verb="dw-drop" onClick={() => void v.verdict('drop')} disabled={v.busy}>Drop</Key> : null
  const keepKey = fresh ? <Key primary verb="dw-keep" onClick={() => void v.verdict('keep')} disabled={v.busy} sub={lane === 'ivan' ? 'no date yet' : undefined}>Approve</Key> : null
  const verdictNote = !judgeable || (!entry && !saved) ? null : entry?.phase === 'failed'
    ? <Key primary verb="dw-verdict-retry" onClick={() => retryVerdict(d.id)}>Try again</Key>
    : <span className="cn-dim" data-verb="dw-verdict-done">{(entry ?? saved)?.verdict === 'drop' ? 'Dropped' : 'Approved'}</span>
  const whenAt = new Date(when)

  let keys: React.ReactNode
  let foot: React.ReactNode
  if (v.pending) {
    keys = <>
      {v.editing && <Key verb="cancel-edit" onClick={onCancel} disabled={v.busy}>Cancel</Key>}
      <Key primary verb="check-write" onClick={v.check} disabled={v.busy}>{v.busy ? 'Checking…' : 'Check again'}</Key>
    </>
    foot = null
  } else if (v.editing) {
    keys = <><Key verb="cancel-edit" onClick={onCancel} disabled={v.busy}>Cancel</Key><Key primary verb="save" onClick={() => v.save()} disabled={v.busy || !!v.conflict}>{v.busy ? 'Saving…' : 'Save'}</Key></>
    foot = null
  } else if (lane === 'ivan') {
    keys = <>
      {/* Skip and Approve only where they act (a draft in review); greyed keys on a scheduled post were noise. */}
      {judgeable ? dropKey : actionable && <Key verb="skip" onClick={() => v.decide('skip')} disabled={v.busy}>Skip</Key>}
      <Key verb="edit" onClick={v.startEdit} disabled={v.busy}>Edit</Key>
      {judgeable ? <>{keepKey}{verdictNote}</>
        : actionable && <Key primary={!schedulable} verb="approve" onClick={() => v.decide('approve')} disabled={v.busy} sub="no date yet">Approve</Key>}
      {schedulable && (dateOpen ? (
        <Key primary={!judgeable} verb="schedule" onClick={() => v.schedule(whenAt)} disabled={v.busy || Number.isNaN(whenAt.getTime())}
          sub={Number.isNaN(whenAt.getTime()) ? 'pick a time' : `${warsawDayTime(whenAt)} Warsaw`}>
          {d.status === 'scheduled' ? 'Reschedule' : 'Schedule'}
        </Key>
      ) : (
        <Key verb="schedule-open" onClick={() => setDateOpen(true)} disabled={v.busy} sub={d.scheduled_at ? 'change the time' : 'pick a time'}>
          {d.status === 'scheduled' ? 'Reschedule' : 'Schedule'}
        </Key>
      ))}
    </>
    foot = schedulable && dateOpen && d.status === 'scheduled' ? <button type="button" data-verb="schedule-hide" onClick={() => setDateOpen(false)}>Hide date</button> : null
  } else {
    const promotable = canPromote(d.status, lane) && !v.visible
    const why = clientWhyNot(d, lane, stage, { promotable, unpromotable: canUnpromote(lane, v.visible), editable: clientEditable(d.status, lane) })
    keys = <>
      {judgeable ? <>{dropKey}{keepKey}{verdictNote}</>
        : clientDeletable(lane, v.visible) && <Key verb="delete" onClick={v.removeClient} disabled={v.busy}>Delete</Key>}
      {clientEditable(d.status, lane) && <Key verb="edit" onClick={v.startEdit} disabled={v.busy}>Edit</Key>}
      {promotable && !(judgeable && lane === 'swishdm') && <Key primary verb="board-on" onClick={() => v.board(true)} disabled={v.busy} sub={`${OWNER[lane]} sees it`}>Put on {POSS[lane]} board</Key>}
      {canUnpromote(lane, v.visible) && <Key verb="board-off" onClick={() => v.board(false)} disabled={v.busy}>Take off {POSS[lane]} board</Key>}
    </>
    // The explanations under the keys are gone (Ivan 2026-10-30). The key labels say what they do.
    void why
    foot = null
  }

  return (
    <section className="cn-dw" aria-label="Draft">
      <div className="cn-dwh">
        {/* Title and close only (Ivan 2026-10-30: the avatar, the seat line, k/j and "26 of 27 · list" were noise). j/k still walk the queue from the keyboard. */}
        <div className="cn-who"><b title={titleOf(d)}>{splitTitleTag(titleOf(d)).text || titleOf(d)}</b></div>
        <button type="button" className="cn-x" aria-label="Close" data-verb="close" onClick={onClose}><DIcon name="x" /></button>
      </div>
      <div className="cn-chips"><span className={`cn-st${stage === 'error' || stage === 'stuck' ? ' cn-st-bad' : ''}`}>{stateChip}</span>
        <span className={`cn-srctag cn-srctag-${src.key}`} title={`Source: ${src.title}`} data-source={src.key}>{src.label}</span>
        {facts.map(f => f === boardFact && boardHref
          ? <a key={f} className="cn-fact cn-fact-link" href={boardHref} target="_blank" rel="noreferrer" data-verb="open-panel-post" title={`Open this post on ${POSS[lane]} panel`}>{f} ↗</a>
          : <span key={f} className="cn-fact">{f}</span>)}
        {internalOnly(d, stage) && <span className="cn-st cn-st-bad">Internal copy only · not approved for publication</span>}
        {v.editing && <span className="cn-st">Editing</span>}
        {earlyReads.get(d.id)?.state === 'ready' && <EarlyReadChip read={earlyReads.get(d.id)} lane={lane} unsaved={dirty} />}</div>
      <div className="cn-dwb">
        {/* The post comes first (Ivan 2026-10-30: "cant even see the copy easily"); a failing
            source check still sits above it, the quiet check lines go under the picture. */}
        {checksFirst && <CopyReadiness {...readiness} dirty={dirty} />}<AboveThePost d={d} stage={stage} lane={lane} picture={pictureEditable(d, lane)} />
        <BrainDraftBadge draft={d} />
        {lane !== 'ivan' && !v.pending && !v.visible && (stage === 'error' || stage === 'stuck') && <ClientFixRow d={d} lane={lane} onDone={refresh} disabled={v.editing || v.busy} />}
        <Preview d={pic ? { ...d, image_urls: pic } : d} lane={lane} body={v.shown} editing={v.editing} busy={v.busy} text={v.text} setText={v.setText} full
          onStartEdit={!v.pending && (lane === 'ivan' || clientEditable(d.status, lane)) ? v.startEdit : null} onCancel={onCancel} onSave={() => v.pending ? void v.check() : void v.save()} />
        {v.conflict && <Conflict c={v.conflict} busy={v.busy} onTheirs={v.takeTheirs} onMine={v.keepMine} onDismiss={v.dismissConflict} />}
        {/* THE PICTURE, NEXT TO THE POST IT BELONGS TO, on every lane (29 Sep:
            it sat inside "Fix or remove" on Ivan's lane and did not exist on the
            client lanes). Offered only where db/230 accepts the write, so never
            on a carousel: one pinned photo would replace the whole deck. */}
        {pictureEditable(d, lane) && !v.editing && !v.pending && (
          <PictureRow d={d} lane={lane} onShow={setPic} onDone={refresh} disabled={v.busy} />
        )}
        {!checksFirst && checksSay && <CopyReadiness {...readiness} dirty={dirty} />}
        {!v.editing && !v.pending && <Evidence d={d} qaLabel={readiness.qa.label} initial={lane === 'ivan' ? 'qa' : 'src'} noteable={lane === 'ivan'} onNote={refresh} />}
        {lane === 'ivan' && !v.editing && !v.pending && <FixRow d={d} onDone={refresh} onDeleted={() => { refresh(); advance() }} disabled={v.busy} />}
      </div>
      <div className="cn-dwbar">
        {schedulable && dateOpen && !v.editing && (
          <ScheduleRow custom={custom} disabled={v.busy || !!v.pending} slot={d.scheduled_at ? null : slot} when={when} setWhen={setWhen} days={days} taken={armed} armedFailed={armedFailed} current={d.status === 'scheduled' ? d.scheduled_at : null} />
        )}
        {v.err && <p ref={errorNote} className="cn-say cn-bad" role="alert">{v.err}</p>}
        {judgeable && entry?.phase === 'failed' && entry.error && <p className="cn-say cn-bad" role="alert">{entry.error}</p>}
        <div className="cn-acts">{keys}</div>
        {foot && <div className="cn-foot">{foot}</div>}
      </div>
    </section>
  )
}
