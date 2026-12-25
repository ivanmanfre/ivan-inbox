import { supabase } from './supabase'

// n8nClaw — the WhatsApp-mirrored assistant. Same four tables the dashboard's
// AgentPanel reads (personal-site/hooks/useAgentData.ts), same column names,
// same filters. Everything else that lives under the dashboard's "Agent"
// heading (the retired Agent-Ready blueprint pipeline) is deliberately absent.

export type ChatRole = 'user' | 'assistant' | string

export type AgentMessage = {
  // bigint PK, not a uuid — the dashboard compares ids numerically to detect a
  // fresh assistant reply (useAgentData.ts:91).
  id: number
  role: ChatRole
  content: string
  created_at: string
}

export type AgentAlert = {
  id: string
  alert_type: string
  title: string
  body: string | null
  sent: boolean
  sent_at: string | null
  created_at: string
}

// Alerts are windowed. The first tournament render was two 60+day-old unsent
// pipeline_stall rows sitting at the top of the Agent screen as if they were
// today's news — nothing had acknowledged them because nobody was ever going to
// act on them. Stale unsent ≠ actionable today. So the screen shows the last 14
// days and the older unsent rows collapse to a count.
export const ALERT_WINDOW_DAYS = 14

// Cutoff as an ISO instant. Pure so the window is testable without a clock or a
// network. UTC 'Z', never '+00:00' — a literal '+' in a PostgREST filter is
// read as a space unless it is encoded.
export function alertWindowCutoff(now: number | Date = Date.now(), days = ALERT_WINDOW_DAYS): string {
  const ms = now instanceof Date ? now.getTime() : now
  return new Date(ms - days * 24 * 60 * 60 * 1000).toISOString()
}

// ---------- acks ----------

// dashboard_action is a generic SECURITY DEFINER field-setter whose allowlist
// reaches far past this domain — it will happily set outreach_campaigns.is_active
// or outreach_prospects.stage, i.e. arm outreach, if handed those arguments
// (client_autofix.sql:37-38). This module therefore never exposes the table or
// field as parameters: the two pairs the inbox is allowed to touch are consts,
// the dispatcher is module-private, and there is no code path from a caller to
// an arbitrary field. Widening it is a deliberate edit here, not a call-site
// argument.
export const ALERT_TABLE = 'n8nclaw_proactive_alerts'
export const ALERT_FIELD = 'sent'
export const REMINDER_TABLE = 'n8nclaw_reminders'
export const REMINDER_FIELD = 'status'

async function dashboardAction(table: string, id: string, field: string, value: string): Promise<void> {
  const { error } = await supabase.rpc('dashboard_action', {
    p_table: table, p_id: id, p_field: field, p_value: value,
  })
  if (error) throw error
}

// Acknowledging an alert means "I have seen this", which the schema spells
// sent=true — the same write the dashboard's Ack button makes
// (useAgentData.ts:205).
export async function ackAlert(id: string): Promise<void> {
  return dashboardAction(ALERT_TABLE, id, ALERT_FIELD, 'true')
}

// Integer PK: dashboard_action casts p_id::integer for n8nclaw_reminders and
// ::uuid for everything else, so the id must arrive as a plain numeric string.
export async function ackReminder(id: number, status = 'completed'): Promise<void> {
  return dashboardAction(REMINDER_TABLE, String(id), REMINDER_FIELD, status)
}

// ---------- pure helpers ----------

// Local calendar day. Two messages either side of midnight get a separator
// between them; everything else in the same day does not.
export function chatDayKey(iso: string): string {
  const d = new Date(iso)
  if (!Number.isFinite(d.getTime())) return ''
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`
}

export function needsDaySeparator(currentIso: string, prevIso: string | null): boolean {
  if (!prevIso) return true
  return chatDayKey(currentIso) !== chatDayKey(prevIso)
}

// Consecutive messages from the same speaker read as one turn; only the first
// of a run carries the avatar/timestamp.
export function startsTurn(msgs: Array<{ role: ChatRole }>, i: number): boolean {
  if (i <= 0) return true
  return msgs[i].role !== msgs[i - 1].role
}

// Alerts the agent raised that nobody has acknowledged — the badge number.
export function unsentAlerts(rows: AgentAlert[]): AgentAlert[] {
  return rows.filter(a => a.sent !== true)
}

// The newest assistant message, used to tell "still waiting on a reply" from
// "the reply landed". A run of user messages with nothing after it is a stalled
// send, not a finished one.
export function latestAssistantId(msgs: AgentMessage[]): number | null {
  let best: number | null = null
  for (const m of msgs) {
    if (m.role === 'assistant' && (best === null || m.id > best)) best = m.id
  }
  return best
}
