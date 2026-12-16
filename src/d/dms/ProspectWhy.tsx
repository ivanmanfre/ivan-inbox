import { DecisionHistory } from '../../components/DecisionHistory'
import { useEffect, useState } from 'react'
import { DecisionBody, DecisionNote } from '../../components/DecisionNote'
import { supabase } from '../../lib/supabase'
import { PROSPECT_ORIGIN } from '../../lib/context'
import { fitDecision, type FitRecord } from '../../lib/decisionEvidence'

type Props = { id: string; client: string; score: number | null; signal?: string | null }

/** No extra list traffic. Mount a scoped lookup only while a person is expanded. */
export function ProspectWhy(props: Props) {
  return <Lookup key={props.client + ':' + props.id} {...props} />
}
function Lookup({ id, client, score, signal }: Props) {
  const [open, setOpen] = useState(false)
  const [attempt, retry] = useState(0)
  const [record, setRecord] = useState<FitRecord | null | undefined>()
  useEffect(() => {
    if (!open) return
    let current = true
    const controller = new AbortController()
    async function read() {
      const { data, error } = await supabase.from('outreach_prospects')
        .select(`id,icp_score,icp_reasoning,icp_score_at_send,scored_at,trigger_type,last_engaged_at,last_reply_at,last_dm_sent_at,connection_sent_at,connected_at,campaign:outreach_campaigns!inner(client_id),${PROSPECT_ORIGIN}`)
        .eq('id', id).abortSignal(controller.signal).single()
      const row = data as unknown as (FitRecord & { id: string; campaign: { client_id: string | null } }) | null
      if (!current) return
      // Same legacy null tenant as lanes_harvest_logs_v1. A missing join never establishes a match.
      setRecord(!error && row?.id === id && row.campaign && (row.campaign.client_id === null ? 'ivan' : row.campaign.client_id) === client ? row : null)
    }
    void read().catch(() => { if (current) setRecord(null) })
    return () => { current = false; controller.abort() }
  }, [id, client, open, attempt])
  return <DecisionNote title="Why this prospect" onOpenChange={next => { setOpen(next); if (!next) setRecord(undefined) }}>
    {open && (record === undefined ? <span role="status">Reading fit and timing…</span> : record === null
      ? <div>Fit details unavailable. <button type="button" className="d-btn" onClick={() => { setRecord(undefined); retry(n => n + 1) }}>Try again</button></div>
      : <DecisionBody decision={fitDecision(record, signal, score)} />)}
    <DecisionHistory surface="prospect" client={client} id={id} />
  </DecisionNote>
}
