import { DecisionHistory } from '../../components/DecisionHistory'
import { DecisionNote } from '../../components/DecisionNote'
import { fitDecision } from '../../lib/decisionEvidence'
// Two sheets from the ⋯ menu: Context (fit, scan, your note + the coordinator's lane lines) and
// Conversation agent (owner, mode, state; Pause / Resume / Stop contact). Reads and writes are
// today's: fetchProspectContext / fetchScan / saveOperatorNote (lib/context) and
// conversation_agent_cards / conversation_agent_control (wb/dms/conversationAgentData).
import { useEffect, useRef, useState } from 'react'
import { fetchProspectContext, fetchScan, fetchStoreNumbers, saveOperatorNote, storeLine, type ProspectContext, type ScanInfo, type StoreNumbers } from '../../lib/context'
import { confirmationOwner, isOwnerConfirmation, type Thread } from '../../lib/inbox'
import { supabase } from '../../lib/supabase'
import { fetchConversationAgentCards, type ConversationAgentCard } from '../../wb/dms/conversationAgentData'
import { seatOf } from '../seats'
import { AgentEnrollment, AgentPanel } from './Agent'
import { Key } from '../ui/Key'
import { Sheet } from '../ui/Sheet'
import { Failed, Skeleton } from '../ui/states'
import { useToast } from '../ui/toast'
import { companyStopLine, inviteArmLine } from './nextLine'
import { dayMonth } from './threadRows'

async function readVertical(pid: string): Promise<string | null> {
  const { data, error } = await supabase.from('outreach_prospects')
    .select('copy_vertical:enrichment_data->>copy_vertical,vertical:enrichment_data->>vertical').eq('id', pid).single()
  if (error) throw error
  const r = data as { copy_vertical: string | null; vertical: string | null }
  return r.copy_vertical || r.vertical || null
}

/** Today's Context "ago" (src/wb/sheets/Context.tsx): today, yesterday, Nd ago, then a date. */
function ago(iso: string): string {
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000)
  if (days <= 0) return 'today'
  if (days === 1) return 'yesterday'
  if (days < 30) return `${days}d ago`
  return dayMonth(iso)
}

export function ContextSheet({ t, all, onClose }: { t: Thread; all: readonly Thread[]; onClose: () => void }) {
  const toast = useToast()
  const [ctx, setCtx] = useState<ProspectContext | null>(null)
  const [scan, setScan] = useState<ScanInfo | null>(null)
  const [store, setStore] = useState<StoreNumbers | null>(null)
  const [vertical, setVertical] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [n, setN] = useState(0)
  const noteRef = useRef<HTMLTextAreaElement>(null)
  const hold = t.ownerConfirmation && isOwnerConfirmation(t.ownerConfirmation) ? t.ownerConfirmation.id : null
  // Today: with an owner question open, the note is where the answer goes, so it takes the focus.
  useEffect(() => { if (ctx && hold) { noteRef.current?.focus(); noteRef.current?.scrollIntoView({ block: 'center' }) } }, [ctx, hold])
  useEffect(() => {
    let live = true
    setFailed(false); setCtx(null); setStore(null); setScan(null); setVertical(null)
    // Store numbers are a bonus row: a failed or empty read just leaves the row out.
    Promise.resolve().then(() => fetchStoreNumbers(t.prospect_id)).then(s => { if (live) setStore(s) }).catch(() => {})
    fetchProspectContext(t.prospect_id).then(async c => {
      if (!live) return
      setCtx(c); setNote(c.operator_note ?? '')
      const s = t.client_id === 'anna' || t.client_id === 'leah' ? null : await fetchScan(t.prospect_name, c.company_domain).catch(() => null)
      if (live) setScan(s)
    }).catch(() => { if (live) setFailed(true) })
    if (t.client_id === 'arch' && t.lane === 'company_expansion') readVertical(t.prospect_id).then(v => { if (live) setVertical(v) }).catch(() => {})
    return () => { live = false }
  }, [t.prospect_id, t.prospect_name, t.client_id, t.lane, n])
  const arm = inviteArmLine(t, vertical)
  const stop = companyStopLine(t, all)
  const dirty = ctx != null && note.trim() !== (ctx.operator_note ?? '').trim()
  const save = async () => {
    setSaving(true)
    try { await saveOperatorNote(t.prospect_id, note); setCtx(c => (c ? { ...c, operator_note: note.trim() || null } : c)); toast.show({ message: 'Note saved.', sub: 'The drafters read it on their next pass.' }) }
    catch (e) { toast.show({ message: `Not saved: ${e instanceof Error ? e.message : String(e)}`, tone: 'failed' }) }
    finally { setSaving(false) }
  }
  return (
    <Sheet open onClose={onClose} title={t.prospect_name} sub={[t.prospect_company, 'Context'].filter(Boolean).join(' · ')}
      foot={<><Key onClick={onClose} verb="cancel">Close</Key><Key primary disabled={!dirty || saving} onClick={save} verb="note-save">{saving ? 'Saving…' : 'Save note'}</Key></>}>
      <div className="dm-ctx">
        {failed ? <Failed what="this person's context" onRetry={() => setN(x => x + 1)} /> : !ctx ? <Skeleton lines={5} /> : <>
          {(arm || stop) && <div className="dm-ctx-lines">{arm && <p>{arm}</p>}{stop && <p>{stop}</p>}</div>}
          <DecisionNote title="Fit and timing" decision={fitDecision(ctx)}><DecisionHistory surface="prospect" client={t.client_id} id={t.prospect_id} /></DecisionNote>
          <dl>
            <div><dt>Fit</dt><dd>{ctx.icp_score != null ? `${ctx.icp_score} / 10` : 'not scored'}{ctx.icp_reasoning ? <small>{ctx.icp_reasoning}</small> : null}</dd></div>
            <div><dt>Role</dt><dd>{ctx.title || ctx.headline || 'unknown'}</dd></div>
            <div><dt>Where</dt><dd>{[ctx.location, ctx.industry].filter(Boolean).join(' · ') || 'unknown'}</dd></div>
            <div><dt>Scan</dt><dd>{scan ? <>{scan.report_url ? <a className="d-link" href={scan.report_url} target="_blank" rel="noreferrer">{scan.company_slug}</a> : scan.company_slug}{scan.automation_grade ? ` · grade ${scan.automation_grade}` : ''}{scan.completed_at ? ` · ${dayMonth(scan.completed_at)}` : ''}</> : 'no completed scan'}</dd></div>
            {store && <div><dt>Store</dt><dd>{storeLine(store)}</dd></div>}
            <div><dt>Sequence</dt><dd>{[ctx.connection_sent_at && `invited ${dayMonth(ctx.connection_sent_at)}`, ctx.connected_at && `connected ${dayMonth(ctx.connected_at)}`, ctx.dm_count != null && `${ctx.dm_count} messages`, ctx.reply_count != null && `${ctx.reply_count} replies`, ctx.last_reply_at && `last reply ${ago(ctx.last_reply_at)}`].filter(Boolean).join(' · ') || 'nothing recorded'}</dd></div>
            <div><dt>LinkedIn</dt><dd>{ctx.linkedin_url ? <a className="d-link" href={ctx.linkedin_url} target="_blank" rel="noreferrer" data-verb="open-linkedin">LinkedIn profile</a> : 'no profile link'}</dd></div>
            {ctx.notes && <div><dt>System notes</dt><dd>{ctx.notes}</dd></div>}
          </dl>
          <label className="dm-ctx-note"><span>Your note</span>
            {hold && <p className="dm-meta dm-guid">After checking with {confirmationOwner(t.client_id)}, add a new line beginning <b>Confirmed by {confirmationOwner(t.client_id)}:</b> followed by their confirmed answer. Keep existing notes. Save the note for reassessment on the next draft cycle, usually within 5 minutes. A new draft will still need approval.</p>}
            <textarea ref={noteRef} value={note} rows={3} onChange={e => setNote(e.target.value)} placeholder="Something the drafters should know about this person" />
          </label>
        </>}
      </div>
    </Sheet>
  )
}

export function AgentSheet({ t, onClose, onChanged }: { t: Thread; onClose: () => void; onChanged?: () => void }) {
  const [card, setCard] = useState<ConversationAgentCard | null | undefined>(undefined)
  const [why, setWhy] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const load = () => {
    setWhy(null); setFailed(false)
    return fetchConversationAgentCards().then(f => {
      if (f.kind !== 'ready') { setWhy(f.reason); setFailed(f.kind === 'error'); setCard(null); return }
      setCard(f.cards.find(c => c.prospect_id === t.prospect_id) ?? null)
    }).catch(e => { setWhy(e instanceof Error ? e.message : String(e)); setFailed(true); setCard(null) })
  }
  useEffect(() => { setCard(undefined); void load() }, [t.prospect_id]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Sheet open onClose={onClose} title="Conversation agent" sub={t.prospect_name}>
      <div className="dm-ctx">
        {card === undefined ? <Skeleton lines={3} />
          : failed ? <Failed what="the conversation agent" detail={why ?? undefined} onRetry={() => { setCard(undefined); void load() }} />
            : card === null ? <>
              {why && <p className="dm-meta">{why}</p>}
              {!why && <p className="dm-meta">The agent is not on this conversation.</p>}
              {!why && seatOf(t.client_id) === 'ivan' && <AgentEnrollment />}
            </>
              : <AgentPanel card={card} onChanged={async () => { await load(); onChanged?.() }} />}
      </div>
    </Sheet>
  )
}
