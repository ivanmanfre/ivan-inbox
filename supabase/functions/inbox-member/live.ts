// Live implementations of the gateway's Deps. The data layer calls ONLY the fixed member_* SQL functions through
// `rpc` with a service-role client (no `.from(table)` here); scoping lives in those functions. The proxy caller
// posts to the Railway proxy exactly as inbox-fast does (x-api-key, anthropic-version, no `system` field; the
// handler builds the body). The notifier raises one owner notification through _shared/notify.ts.

import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { notify } from '../_shared/notify.ts'
import type { AuditRow, EnrolResult, Json, MemberCtx, MemberData, Notifier, Obj, ProxyPost } from './types.ts'

const DB_TIMEOUT_MS = 15_000
const PROXY_TIMEOUT_MS = 60_000

export function serviceClient(): SupabaseClient {
  const url = Deno.env.get('SUPABASE_URL')
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!url || !key) throw new Error('not_configured')
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(DB_TIMEOUT_MS) }) },
  })
}

class DbError extends Error {
  constructor(public fn: string) { super(`rpc_failed:${fn}`) }
}

export function liveData(db: SupabaseClient): MemberData {
  async function call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
    const { data, error } = await db.rpc(fn, args)
    if (error) throw new DbError(fn)
    return data as T
  }
  return {
    session: (h) => call<MemberCtx | null>('member_session', { p_token_hash: h }),
    enrolGate: (ip) => call<boolean>('member_enrol_gate', { p_ip_hash: ip }).then((v) => v === true),
    enrol: (c, t, d) => call<EnrolResult | null>('member_enrol', { p_code_hash: c, p_token_hash: t, p_device: d }),
    signout: (s) => call<Obj>('member_signout', { p_session: s }),
    audit: (r: AuditRow) => call<null>('member_audit_write', {
      p_member: r.member_id, p_session: r.session_id, p_route: r.route, p_outcome: r.outcome, p_detail: r.detail,
    }).then(() => undefined),
    reserve: (m, k) => call<boolean>('member_rate_reserve', { p_member: m, p_kind: k }).then((v) => v === true),

    today: (m) => call<Obj | null>('member_today', { p_member: m }),
    threads: (m, f, c) => call<Obj | null>('member_threads', { p_member: m, p_filter: f, p_cursor: c }),
    thread: (m, p) => call<Obj | null>('member_thread', { p_member: m, p_prospect: p }),
    learnCases: (m) => call<Obj | null>('member_learn_cases', { p_member: m }),
    learnCase: (m, c) => call<Obj | null>('member_learn_case', { p_member: m, p_case: c }),
    seatPosts: (m) => call<Json[] | null>('member_seat_posts', { p_member: m }),
    contentDrafts: (m) => call<Json[] | null>('member_content_drafts', { p_member: m }),
    questions: (m) => call<Obj | null>('member_questions', { p_member: m }),
    helpContext: (m, k, r) => call<Obj | null>('member_help_context', { p_member: m, p_kind: k, p_ref: r }),

    suggest: (m, id, h, t, n) => call<Obj>('member_suggest', { p_member: m, p_message_id: id, p_base_hash: h, p_text: t, p_note: n }),
    sendAuthorize: (m, id, h) => call<Obj>('member_send_authorize', { p_member: m, p_message_id: id, p_base_hash: h }),
    sendCommit: (m, s, id, h, t, j) => call<Obj>('member_send_commit', {
      p_member: m, p_session: s, p_message_id: id, p_base_hash: h, p_text: t, p_judge: j,
    }),
    ask: (m, k, r, q) => call<Obj>('member_ask', { p_member: m, p_kind: k, p_ref: r, p_question: q }),
    note: (m, k, r, v, n) => call<Obj>('member_note', { p_member: m, p_kind: k, p_ref: r, p_verdict: v, p_note: n }),
    guess: (m, c, g, v) => call<Obj>('member_guess', { p_member: m, p_case: c, p_guess: g, p_verdict: v }),
    progress: (m, k) => call<Obj>('member_progress', { p_member: m, p_module: k }),
    questionRead: (m, q) => call<Obj>('member_question_read', { p_member: m, p_question: q }),
  }
}

export function liveProxy(): ProxyPost {
  const base = (Deno.env.get('RAILWAY_CLAUDE_URL') ?? '').replace(/\/$/, '')
  const key = Deno.env.get('RAILWAY_CLAUDE_API_KEY') ?? ''
  return async (body: Obj) => {
    if (!base || !key) return { ok: false, status: 503, body: null }
    const r = await fetch(`${base}/v1/messages`, {
      method: 'POST',
      headers: {
        'x-api-key': key, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json',
        'x-proxy-caller': 'inbox-member',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(PROXY_TIMEOUT_MS),
    })
    const raw = await r.text().catch(() => '')
    let parsed: unknown = null
    try { parsed = JSON.parse(raw) } catch { parsed = null }
    return { ok: r.ok, status: r.status, body: parsed }
  }
}

/** One owner notification per question: family member_question, push on. The row is the owner's feed. */
export function liveNotifier(db: SupabaseClient): Notifier {
  return async ({ title, body }) => {
    await notify(db, {
      family: 'member_question', source: 'inbox-member', severity: 'attention',
      title: title.slice(0, 200), body, url: './', push: true,
    })
  }
}

export function liveLog(event: string, fields: Record<string, string | number | boolean | null>): void {
  console.log(JSON.stringify({ fn: 'inbox-member', event, ...fields }))
}
