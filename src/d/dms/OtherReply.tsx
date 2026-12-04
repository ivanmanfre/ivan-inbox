// Under an Ivan warm draft: the chance he sends each reply as written, "See other reply" (B) with
// "Use this one", and "Probably no reply needed" at 70%+. Nothing here sends or discards; using B only
// puts its text in the draft box (autosave keeps it) and stamps chosen=B. All hooks sit above the only
// return (09-09 rule).
import { useEffect, useState } from 'react'
import type { InboxMessage, Thread } from '../../lib/inbox'
import { chanceLine, fetchAlternate, leaveItLine, stampChosen, type Alternate } from '../../lib/replyPicker'
import { seatOf } from '../seats'

export function OtherReply({ t, draft, edited, onUse }: { t: Thread; draft: InboxMessage; edited: string; onUse: (text: string) => void }) {
  const on = seatOf(t.client_id) === 'ivan'
  const [alt, setAlt] = useState<{ id: string; a: Alternate | null; first: string } | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  useEffect(() => {
    setOpen(false); setErr('')
    if (!on) return
    let live = true
    // The draft text when this draft opened is the first reply; autosave later overwrites message_text with B.
    const first = draft.message_text
    fetchAlternate(draft.id).then(a => { if (live) setAlt({ id: draft.id, a, first }) }, () => { if (live) setAlt({ id: draft.id, a: null, first }) })
    return () => { live = false }
  }, [on, draft.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const a = alt?.id === draft.id ? alt.a : null
  if (!on || !a) return null
  const usingB = edited.trim() === a.bText.trim()
  const first = alt?.first ?? ''
  const canGoBack = first.trim() !== '' && first.trim() !== a.bText.trim()
  const leave = leaveItLine(a.probs)
  const pick = async (text: string, chosen: 'B' | null) => {
    setBusy(true); setErr('')
    onUse(text)
    try { await stampChosen(draft.id, chosen); setAlt(s => (s && s.id === draft.id ? { ...s, a: { ...a, chosen } } : s)) }
    catch { setErr('The text is in the draft, but the choice was not recorded.') }
    finally { setBusy(false) }
  }
  return (
    <div className="dm-src dm-test" data-other-reply={draft.id}>
      <div className="dm-src-g">
        <small>Reply picker</small>
        <div className="dm-test-r">{chanceLine(a.probs)}</div>
        {leave && <div className="dm-test-r"><b>{leave}</b></div>}
        {usingB
          ? canGoBack
            ? <button type="button" className="dm-test-t" disabled={busy} onClick={() => void pick(first, null)}>Using the other reply · go back to the first one</button>
            : <div className="dm-test-r">Using the other reply</div>
          : <>
            <button type="button" className="dm-test-t" aria-expanded={open} onClick={() => setOpen(o => !o)}>{open ? 'Hide other reply' : 'See other reply'}</button>
            {open && <>
              <p className="dm-test-q">{a.bText}</p>
              <button type="button" className="dm-test-t" disabled={busy} onClick={() => void pick(a.bText, 'B')}>{busy ? 'Working…' : 'Use this one'}</button>
            </>}
          </>}
        {err && <p className="dm-test-w">{err}</p>}
      </div>
    </div>
  )
}
