/* ==========================================================================
   src/wb/draft/actions.tsx — the draft window's writes (S16-12 to S16-30,
   S16-37), on the design system.

   Ported from src/exp/v2c/DraftPane.tsx. Every write, every confirm, every
   guard, every busy label and every string is the one that was there. What
   changed is that each of these is now a ds Button, a ds Chip and a Banner
   rather than seven hand-rolled button classes that measured identical and
   varied only in fill.
   ========================================================================== */
import { useEffect, useState } from 'react'
import { brainNeedsVerdict } from '../../lib/brainVerdictGate'
import { Banner, Button, Chip, Icon, Input, Kbd, Textarea } from '../../ds'
import { useConfirm } from '../chrome/ConfirmSheet'
import {
  LANE_OWNER, LANE_POSSESSIVE, clientDeletable, deleteClientDraft, deleteDraft, fetchIvanArmedDays, listStills,
  localDay, normalizeImageUrls, restartDraftToIdea, searchStills, setDraftImage, singlePhoto, STILL_FOLDERS,
  type ContentDraft, type ContentDraftDetail, type ContentLane, type Still, type StillFolder,
} from '../../lib/content'
import { scheduleGuarded } from '../../d/content/writes'
import { appendAgentNote, clearHumanEdit, planRegen, regenerateDraft } from '../../lib/studioActions'
import { absTime } from '../../exp/v2c/fmt'
import './draft.css'

/** A note the bar makes about what just happened, or refused to. */
function Say({ tone, children }: { tone?: 'attention' | 'urgent'; children: React.ReactNode }) {
  return <div className="a-dw-say" data-tone={tone}>{children}</div>
}

// ---------------------------------------------------------------------------
// REGENERATE (S16-27). It states the two conflicts instead of resolving them
// behind Ivan's back:
//  1. THE IMAGE. post-gen only writes image_urls when include_image='Yes', so
//     the default here is copy-only and a hand-pinned photo SURVIVES; asking
//     for a new image is a second, explicit button.
//  2. THE GUARD. db/025 stops a service_role write from overwriting a
//     human-edited body, so a regen on an edited row runs for ~8 minutes and
//     lands nothing. The window says so up front and offers the documented
//     escape hatch as its own deliberate act.
// ---------------------------------------------------------------------------
export function RegenDraft({ d, onDone, disabled, label }: {
  d: ContentDraftDetail; onDone: () => void; disabled?: boolean
  /** The key's words (D Content says what it does: "Rewrite the copy"). Default: today's "Regenerate". */
  label?: string
}) {
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [note, setNote] = useState('')
  const plan = planRegen(d as unknown as ContentDraft)
  const hasImage = normalizeImageUrls(d.image_urls).length > 0
  // An `idea`-status row has never been generated, so "Regenerate" is the wrong
  // word for it.
  const first = d.status === 'idea' || d.status === 'suggestion'

  const run = async (withImage: boolean, clearGuard: boolean) => {
    setBusy(true); setErr(''); setNote('')
    try {
      if (clearGuard) await clearHumanEdit(d as unknown as ContentDraft)
      const p = await regenerateDraft(d as unknown as ContentDraft, withImage)
      setNote(
        `Firing ${p.postFormat}${p.includeImage === 'Yes' ? ' with a new image' : ' (copy only)'}. `
        + `The run takes minutes, the row sits in Generating until it lands.`,
      )
      setAsking(false)
      onDone()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not start the regeneration')
    } finally { setBusy(false) }
  }

  return (
    <>
      {note && <div className="a-dw-shelfrow"><Say>{note}</Say></div>}
      {err && <div className="a-dw-shelfrow"><Say tone="urgent">{err}</Say></div>}
      <Button variant="quiet" disabled={disabled} aria-expanded={asking} onClick={() => setAsking(a => !a)}>
        {first ? 'Generate' : label ?? 'Regenerate'}
      </Button>
      {asking && (
        <div className="a-dw-shelfrow a-dw-inline">
          <span className="a-dw-q">
            {first ? 'Run' : 'Re-run'} the pipeline for this {plan.postFormat.toLowerCase()}?
            {!first && ' It replaces the copy.'}
            {hasImage && !first && ' Your pinned image is kept unless you pick the image option.'}
          </span>
          {plan.blockedByGuard && (
            <Banner tone="attention" icon="alert">
              You edited this draft by hand, so the database guard will refuse to overwrite your
              words — the run would land nothing. “Replace my edit” clears that protection first.
            </Banner>
          )}
          <div className="a-dw-inline-a">
            <Button variant="quiet" size="sm" disabled={busy} onClick={() => setAsking(false)}>Cancel</Button>
            <Button size="sm" busy={busy} onClick={() => run(false, false)}>
              {busy ? 'Firing…' : 'Copy only'}
            </Button>
            {d.type === 'single_image' && (
              <Button size="sm" disabled={busy} onClick={() => run(true, false)}>Copy + new image</Button>
            )}
            {plan.blockedByGuard && (
              <Button variant="danger" size="sm" disabled={busy} onClick={() => run(false, true)}>
                Replace my edit
              </Button>
            )}
          </div>
        </div>
      )}
    </>
  )
}

// ---------------------------------------------------------------------------
// RESTART TO IDEA (S16-29). Regenerate re-runs the pipeline ON this row; this
// sends it back to the START, status='idea', so the whole chain re-derives it.
// The write, the Ivan-lane scope and the warning live in content.ts, which
// takes the confirm as an ARGUMENT — this component cannot skip the sheet.
// ---------------------------------------------------------------------------
export function RestartDraft({ d, onDone, disabled }: {
  d: ContentDraftDetail; onDone: () => void; disabled?: boolean
}) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [note, setNote] = useState('')
  const confirm = useConfirm()

  const run = async () => {
    setBusy(true); setErr(''); setNote('')
    try {
      const did = await restartDraftToIdea(d, confirm)
      if (did) {
        setNote('Back at Idea. The pipeline re-derives it from there, the row sits at Idea until it does.')
        onDone()
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not send it back to idea')
    } finally { setBusy(false) }
  }

  return (
    <>
      {note && <div className="a-dw-shelfrow"><Say>{note}</Say></div>}
      {err && <div className="a-dw-shelfrow"><Say tone="urgent">{err}</Say></div>}
      <Button variant="quiet" busy={busy} disabled={disabled} onClick={run}>
        {busy ? 'Sending back…' : 'Back to idea'}
      </Button>
    </>
  )
}

// ---------------------------------------------------------------------------
// SCHEDULE (S16-25).
//
// 🔴 This is the one affordance in this window that ARMS A PUBLISHER.
// status='scheduled' + scheduled_at is exactly what the n8n bridge picks up to
// put a post on LinkedIn, so the confirm says that in those words rather than
// calling it "scheduling". Ivan lane only, like every other write in this file.
// ---------------------------------------------------------------------------
function localInput(t: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${localDay(t)}T${p(t.getHours())}:${p(t.getMinutes())}`
}

// THE POSTING SLOT. Ivan's armed rows over the last 60 days cluster at 10:45
// local (measured 2026-09-08: 10:45 x4, 17:00 x4, the rest 10:00-10:46), and
// the standing rule is a 3-5 day buffer, never same-day. The default is
// therefore the first day at least three days out that his queue does not
// already hold, at 10:45 — one click arms it, and the field stays editable for
// the times that are not that.
const SLOT_H = 10
const SLOT_M = 45
const BUFFER_DAYS = 3

function nextFreeSlot(taken: Set<string>): Date {
  const t = new Date()
  t.setHours(SLOT_H, SLOT_M, 0, 0)
  t.setDate(t.getDate() + BUFFER_DAYS)
  // Bounded: a queue cannot be more than 500 rows deep (the read's own limit).
  for (let i = 0; i < 366 && taken.has(localDay(t)); i++) t.setDate(t.getDate() + 1)
  return t
}

export function ScheduleDraft({ d, onDone, onArmed }: {
  d: ContentDraftDetail
  onDone: () => void
  /** A FRESH arm landed (not a move). The window walks on from here. */
  onArmed?: () => void
}) {
  const already = d.status === 'scheduled'
  const [when, setWhen] = useState(() => (d.scheduled_at
    ? localInput(new Date(d.scheduled_at))
    : localInput(nextFreeSlot(new Set()))))
  // The free-day default needs one read; until it lands the field holds the
  // buffer day, which is only wrong when that day is already taken.
  useEffect(() => {
    if (d.scheduled_at) return
    let live = true
    fetchIvanArmedDays()
      .then(days => { if (live) setWhen(localInput(nextFreeSlot(days))) })
      .catch(() => { /* the buffer-day default stands */ })
    return () => { live = false }
  }, [d.id, d.scheduled_at])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [note, setNote] = useState('')
  const confirm = useConfirm()

  const run = async () => {
    const at = new Date(when)
    if (Number.isNaN(at.getTime())) { setErr('That is not a time.'); return }
    const ok = await confirm({
      title: already ? 'Move this post?' : 'Put this post on LinkedIn?',
      // No raw status code on screen (blueprint FIX): the sentence says what
      // happens and when, and that it is real.
      message: `The publisher posts this on ${at.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })} `
        + `at ${at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}. `
        + 'This is not an internal mark, it goes out on LinkedIn.',
      confirmText: already ? 'Reschedule' : 'Schedule it',
    })
    if (!ok) return
    setBusy(true); setErr(''); setNote('')
    try {
      const stored = await scheduleGuarded(d.id, at.toISOString(), d)
      setNote(`Armed for ${new Date(stored).toLocaleString()}.`)
      onDone()
      if (!already) onArmed?.()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not schedule it')
    } finally { setBusy(false) }
  }

  return (
    <div className="a-dw-sched">
      {err && <Say tone="urgent">{err}</Say>}
      {note && <Say>{note}</Say>}
      <div className="a-dw-sched-r">
        <Input
          type="datetime-local"
          label="Publish at"
          labelHidden
          mono
          value={when}
          onChange={e => setWhen(e.target.value)}
        />
        <Button busy={busy} onClick={run}>
          {busy ? 'Arming…' : already ? 'Reschedule' : 'Schedule'}
        </Button>
      </div>
      {d.scheduled_at && <Say>Currently set for {absTime(d.scheduled_at)}.</Say>}
    </div>
  )
}

// ---------------------------------------------------------------------------
// SWAP IMAGE (S16-28) — pick the post's photo out of the still library. It
// unfolds INSIDE the shelf, like the other confirms: a picker that opened its
// own modal on top of a modal would be the third layer of window on this
// screen.
// ---------------------------------------------------------------------------
export function SwapImage({ d, onDone, disabled }: {
  d: ContentDraftDetail; onDone: () => void; disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [folder, setFolder] = useState<StillFolder>(STILL_FOLDERS[0])
  const [stills, setStills] = useState<Still[] | null>(null)
  // Tag search over content_photos. Empty box = the folder browse, unchanged.
  const [q, setQ] = useState('')
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const current = normalizeImageUrls(d.image_urls)[0] ?? null

  // Load on open, and again per folder. Not on mount: an operator who never
  // opens the picker should never pay three storage LISTs for it.
  useEffect(() => {
    if (!open) return
    let live = true
    setStills(null); setErr('')
    ;(query ? searchStills(query) : listStills(folder))
      .then(s => { if (live) setStills(s) })
      .catch(e => { if (live) setErr(e instanceof Error ? e.message : 'Could not read the library.') })
    return () => { live = false }
  }, [open, folder, query])

  // One RPC per pause in typing, not per keystroke.
  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 250)
    return () => clearTimeout(t)
  }, [q])

  const pick = async (url: string | null) => {
    setBusy(url ?? 'none'); setErr('')
    try {
      await setDraftImage(d.id, url)
      setOpen(false)
      onDone()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'The swap failed.')
    } finally {
      setBusy('')
    }
  }

  // 🔴 THE CAROUSEL WIPE, refused at the component too, not only by its mounts:
  // one pinned picture replaces a carousel's whole deck. AFTER every hook above
  // (a hook below an early return blanks the app; see the 09-09 P0).
  if (!singlePhoto(d.type)) return null

  return (
    <>
      <Button variant="quiet" disabled={disabled} aria-expanded={open} onClick={() => setOpen(o => !o)}>
        {current ? 'Change picture' : 'Add picture'}
      </Button>
      {/* One tap, no picker: removing is its own act, not a choice inside the library. */}
      {current && (
        <Button variant="quiet" disabled={disabled || !!busy} onClick={() => pick(null)}>
          {busy === 'none' ? 'Removing…' : 'Remove picture'}
        </Button>
      )}
      {!open && err && <Say tone="urgent">{err}</Say>}
      {open && (
        <div className="a-dw-shelfrow a-dw-swap">
          <Input
            label="Search photos"
            labelHidden
            icon="search"
            type="search"
            placeholder="Search photos: warsaw night street…"
            value={q}
            onChange={e => setQ(e.target.value)}
          />
          <div className="a-dw-swap-h">
            {STILL_FOLDERS.map(f => (
              <Chip key={f} selected={!query && f === folder} onClick={() => { setQ(''); setQuery(''); setFolder(f) }}>{f}</Chip>
            ))}
          </div>
          {err && <Say tone="urgent">{err}</Say>}
          {!stills && !err && <Say>Reading the library…</Say>}
          {stills && stills.length === 0 && <Say>{query ? 'No photo is tagged with all of that.' : 'Nothing in this folder.'}</Say>}
          {stills && stills.length > 0 && (
            <div className="a-dw-swap-g">
              {stills.map(s => (
                <button
                  key={s.url}
                  type="button"
                  aria-label={`Pin ${s.name}`}
                  title={s.name}
                  disabled={!!busy}
                  className="a-dw-tile"
                  data-on={s.url === current ? '' : undefined}
                  onClick={() => pick(s.url)}
                >
                  <img
                    src={s.thumb}
                    alt={s.name}
                    loading="lazy"
                    // The render endpoint is a paid storage feature. If it is
                    // ever off, the tile shows the original rather than a
                    // broken-image glyph in a picker.
                    onError={e => {
                      const el = e.currentTarget
                      if (el.src !== s.url) el.src = s.url
                    }}
                  />
                  {busy === s.url && <span className="a-dw-tile-b">Pinning…</span>}
                </button>
              ))}
            </div>
          )}
          {/* 🔴 The photo is not sticky. A regeneration clears image_urls, so a
              swap made BEFORE a regen is discarded by it. */}
          <Say>A regeneration clears the pinned image, so pin the photo after the copy is final.</Say>
        </div>
      )}
    </>
  )
}

// ---------------------------------------------------------------------------
// DELETE (S16-30). Distinct from Skip: skip archives a review-stage row
// visibly; delete removes it from the surface entirely, at any stage. Ivan lane
// only; deleteDraft() carries the hard-DELETE-then-fallback contract. It rides
// at the far end of the shelf — the corner diagonally opposite Approve, so it
// is reachable without being where the thumb lands.
// ---------------------------------------------------------------------------
export function DeleteDraft({ d, onDone, disabled }: {
  d: ContentDraftDetail; onDone: () => void; disabled?: boolean
}) {
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  // Run 39: Drop is the delete for a brain draft in review or error.
  if (brainNeedsVerdict(d)) return null

  const run = async () => {
    setBusy(true); setErr('')
    try {
      await deleteDraft(d.id, d.taxonomy)
      onDone()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not delete')
      setBusy(false)
    }
  }

  return (
    <>
      {err && <div className="a-dw-shelfrow"><Say tone="urgent">{err}</Say></div>}
      {/* Verb plus noun: a bare "Delete" beside six other verbs does not say
          what it removes. */}
      <Button variant="danger" disabled={disabled} aria-expanded={confirming}
        onClick={() => setConfirming(c => !c)}>
        Delete draft
      </Button>
      {confirming && (
        <div className="a-dw-shelfrow a-dw-inline">
          <span className="a-dw-q">Delete this draft? This removes it permanently.</span>
          <div className="a-dw-inline-a">
            <Button variant="quiet" size="sm" disabled={busy} onClick={() => setConfirming(false)}>Cancel</Button>
            <Button variant="danger" size="sm" busy={busy} onClick={run}>
              {busy ? 'Deleting…' : 'Delete'}
            </Button>
          </div>
        </div>
      )}
    </>
  )
}

// ---------------------------------------------------------------------------
// DELETE, on the CLIENT lane (S16-18).
//
// 🔴 The one place a delete can reach a paying client. The board's queue is a
// denormalised copy of the promoted drafts and only operator_set_board_visible
// rebuilds it, so deleting a row that is ON the board removes it from our side
// and leaves a full copy of it on his, with nothing scheduled to clean it up.
// deleteClientDraft refuses that case server-side; this component refuses it on
// the surface AND says why, because an affordance that is simply absent is what
// produced Ivan's message in the first place.
// ---------------------------------------------------------------------------
export function DeleteClientDraft({ d, lane, onDone }: {
  d: ContentDraftDetail; lane: ContentLane; onDone: () => void
}) {
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  // Run 39: Drop is the delete for a brain draft in review or error.
  if (brainNeedsVerdict(d)) return null

  if (!clientDeletable(lane, d.board_visible)) {
    return (
      <Say>
        On {LANE_POSSESSIVE[lane]} board, so it can’t be deleted from here. His board keeps its own copy of
        every promoted post, and only taking it off the board rebuilds that copy. Take it off
        first, then delete.
      </Say>
    )
  }

  const run = async () => {
    setBusy(true); setErr('')
    try {
      await deleteClientDraft(d.id, d.taxonomy, d)
      onDone()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not delete')
      setBusy(false)
    }
  }

  return (
    <div className="a-dw-delzone">
      {err && <Say tone="urgent">{err}</Say>}
      {confirming ? (
        <div className="a-dw-inline">
          <span className="a-dw-q">
            Delete this draft? {LANE_OWNER[lane]} has never seen it, and this removes it permanently.
          </span>
          <div className="a-dw-inline-a">
            <Button variant="quiet" size="sm" disabled={busy} onClick={() => setConfirming(false)}>Cancel</Button>
            <Button variant="danger" size="sm" busy={busy} onClick={run}>
              {busy ? 'Deleting…' : 'Delete'}
            </Button>
          </div>
        </div>
      ) : (
        <Button variant="quiet" size="sm" onClick={() => setConfirming(true)}>Delete draft</Button>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// THE NOTE COMPOSER (S16-37) — `append_agent_log`. The generation register is
// written BY agents; this is the one place a human writes back into it, which
// is what makes it a log rather than a transcript.
//
// 🔴 It is a SECONDARY control. It measured 331x50 as a full-width lime slab,
// 4.6x the area of Approve, spent on one of the least important acts on the
// screen. Adding a note takes the secondary weight and the width of its label.
// ---------------------------------------------------------------------------
export function NoteComposer({ id, onDone }: { id: string; onDone: () => void }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const send = async () => {
    const body = text.trim()
    if (!body) return
    setBusy(true); setErr('')
    try {
      await appendAgentNote('carousel_drafts', id, body)
      setText('')
      onDone()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not add the note')
    } finally { setBusy(false) }
  }
  return (
    <div className="a-dw-note-c">
      {err && <Say tone="urgent">{err}</Say>}
      <Textarea
        label="Add a note to the generation register"
        labelHidden
        value={text}
        placeholder="Add a note for future-you…"
        onChange={e => setText(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send() } }}
      />
      <div className="a-dw-inline-a">
        <Button size="sm" busy={busy} disabled={!text.trim()} onClick={send}>
          {busy ? 'Posting…' : 'Post note'}
        </Button>
        {/* The key pair lived inside the placeholder, and a placeholder is a
            string attribute that cannot hold a drawn key. Same hint, same two
            keys, said beside the control that takes them. */}
        <span className="a-dw-keys">
          <Kbd><Icon name="cmd" size={16} label="Command" /></Kbd>
          <Kbd><Icon name="enter" size={16} label="Return" /></Kbd> posts
        </span>
      </div>
    </div>
  )
}
