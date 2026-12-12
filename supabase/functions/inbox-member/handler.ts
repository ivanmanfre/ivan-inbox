// inbox-member: the member gateway's HTTP handler. Pure over its injected Deps (data layer, proxy, notifier,
// clock, random), so every route is testable without a network. index.ts wires the live implementations.
//
// Shape (contract section 3):
//   POST only, JSON, body cap 64 KB (ask: 4 MB). No CORS headers at all; OPTIONS answers 403 (native clients only).
//   `Authorization: Bearer <opaque>` on every route but enrol. The token is 32 random bytes base64url; only its
//   sha256 hex reaches the database. No route takes a table, RPC, member, campaign, seat or client id.
//   Every request from a resolved member writes one member_audit row (session id only; never a token or a code);
//   a 401 writes nothing, and enrol writes a row only when its rate gate let the attempt through.
//   401 is byte-identical for every credential failure. An id outside the member's scope answers exactly like an
//   id that does not exist (404 {"error":"not_found"}).

import { bearer, hmacHex, mintToken, normalizeCode, sha256Hex } from './crypto.ts'
import {
  askModel, helpPrompt, judgePrompt, learnPrompt, parseHelp, parseJudge, parseVerdict, type HelpTurn,
} from './prompts.ts'
import type { Deps, Json, MemberCtx, Obj } from './types.ts'

export const ROUTES = [
  'enrol', 'me', 'signout', 'today', 'threads', 'thread', 'suggest', 'send', 'posts', 'post-note', 'learn',
  'learn-guess', 'learn-progress', 'ask', 'questions', 'question-read', 'help',
] as const
export type Route = (typeof ROUTES)[number]

export const BODY_CAP = 64 * 1024
export const ASK_BODY_CAP = 4 * 1024 * 1024

const HEADERS: Record<string, string> = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
}

/** The one 401 body. Missing, unknown, expired, revoked and stale-revision tokens all get exactly this. */
export const UNAUTHORIZED_BODY = '{"error":"unauthorized"}'

const STATUS: Record<string, number> = {
  unauthorized: 401,
  forbidden_stage: 403, send_locked: 403, not_simple: 403, daily_cap: 403, owner_only: 403, forbidden: 403,
  not_found: 404, method_not_allowed: 405, draft_changed: 409, invalid: 422, rate_limited: 429,
  internal: 500, helper_unavailable: 503,
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const HASH32_RE = /^[0-9a-f]{32}$/
const MODULE_RE = /^[a-z0-9][a-z0-9_.-]{0,63}$/
const CONTEXT_KINDS = ['thread', 'draft', 'seat_post', 'content_draft', 'lesson', 'general']

interface Out { status: number; body: Json; outcome: string }

const ok = (body: Json): Out => ({ status: 200, body, outcome: 'ok' })
const err = (code: string): Out => ({ status: STATUS[code] ?? 500, body: { error: code }, outcome: code })

/** A refusal from the data layer ({"error": code}) mapped to the contract's codes; anything unknown is internal. */
function fromDb(r: Obj): Out | null {
  if (typeof r.error !== 'string') return null
  return err(r.error in STATUS ? r.error : 'internal')
}

function respond(o: Out): Response {
  const text = o.status === 401 ? UNAUTHORIZED_BODY : JSON.stringify(o.body)
  return new Response(text, { status: o.status, headers: HEADERS })
}

class Invalid extends Error {}

const str = (b: Obj, k: string, min: number, max: number): string => {
  const v = b[k]
  if (typeof v !== 'string') throw new Invalid(k)
  const t = v.trim()
  if (t.length < min || t.length > max) throw new Invalid(k)
  return t
}
const optStr = (b: Obj, k: string, max: number): string | null => {
  const v = b[k]
  if (v === undefined || v === null || v === '') return null
  if (typeof v !== 'string' || v.length > max) throw new Invalid(k)
  return v.trim() || null
}
const uuid = (b: Obj, k: string): string => {
  const v = b[k]
  if (typeof v !== 'string' || !UUID_RE.test(v)) throw new Invalid(k)
  return v.toLowerCase()
}
const oneOf = <T extends string>(b: Obj, k: string, allowed: readonly T[]): T => {
  const v = b[k]
  if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v)) throw new Invalid(k)
  return v as T
}

/** Reads at most `cap` bytes; null when the body is larger (the rest is never read). */
async function readCapped(req: Request, cap: number): Promise<string | null> {
  const declared = Number(req.headers.get('content-length') ?? '')
  if (Number.isFinite(declared) && declared > cap) return null
  if (!req.body) return ''
  const reader = req.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > cap) { await reader.cancel().catch(() => {}); return null }
    chunks.push(value)
  }
  const all = new Uint8Array(total)
  let off = 0
  for (const c of chunks) { all.set(c, off); off += c.byteLength }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(all)
  } catch {
    return null
  }
}

function parseBody(text: string): Obj | null {
  if (text.trim() === '') return {}
  try {
    const v = JSON.parse(text)
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : null
  } catch {
    return null
  }
}

function routeOf(req: Request): Route | null {
  const path = new URL(req.url).pathname
  const i = path.lastIndexOf('/inbox-member/')
  const tail = i >= 0 ? path.slice(i + '/inbox-member/'.length) : ''
  const name = tail.replace(/\/+$/, '')
  return (ROUTES as readonly string[]).includes(name) ? name as Route : null
}

/** cf-connecting-ip, then x-real-ip, then the LAST x-forwarded-for hop (the one the platform appended; earlier
 * hops are whatever the client sent). Which of these Supabase Edge sets is unverified: see ENROL-NOTES.md. */
export function clientIp(req: Request): string {
  const cf = req.headers.get('cf-connecting-ip')?.trim()
  if (cf) return cf
  const real = req.headers.get('x-real-ip')?.trim()
  if (real) return real
  const hops = (req.headers.get('x-forwarded-for') ?? '').split(',').map((h) => h.trim()).filter(Boolean)
  return hops.at(-1) ?? 'unknown'
}

function memberView(m: MemberCtx): Obj {
  return {
    display_name: m.display_name, stage: m.stage, can_send: m.can_send, locale: m.locale,
    seat_label: m.seat_label, access_rev: m.access_rev,
  }
}

export function createHandler(deps: Deps): (req: Request) => Promise<Response> {
  const audit = async (m: MemberCtx | null, route: Route, o: Out, extra: Obj = {}) => {
    try {
      await deps.db.audit({
        member_id: m?.member_id ?? null, session_id: m?.session_id ?? null, route, outcome: o.outcome,
        detail: { status: o.status, ...extra },
      })
    } catch (e) {
      deps.log('audit_failed', { route, name: e instanceof Error ? e.name : 'unknown' })
    }
  }

  // ---- enrol (no bearer) -----------------------------------------------------------------------------------
  // `audit` is false when the gate refused: the gate's own 'attempt' row is the only trace of a counted try, and a
  // refused one writes nothing at all.
  async function enrol(req: Request): Promise<{ o: Out; extra: Obj; audit?: boolean }> {
    const ipHash = await hmacHex(deps.ipSecret, clientIp(req))
    const extra: Obj = { ip: ipHash }
    if (!(await deps.db.enrolGate(ipHash))) return { o: err('rate_limited'), extra, audit: false }
    const text = await readCapped(req, BODY_CAP)
    const b = text === null ? null : parseBody(text)
    if (!b) return { o: err('invalid'), extra }
    let device: string | null
    try { device = optStr(b, 'device_label', 60) } catch { return { o: err('invalid'), extra } }
    const code = normalizeCode(b.code)
    if (!code) return { o: err('unauthorized'), extra }
    const token = mintToken(deps.random)
    const r = await deps.db.enrol(await sha256Hex(code), await sha256Hex(token), device)
    if (!r) return { o: err('unauthorized'), extra }
    return {
      o: ok({
        token, expires_at: r.expires_at,
        member: { display_name: r.member.display_name, stage: r.member.stage, locale: r.member.locale, seat_label: r.member.seat_label },
      }),
      extra,
    }
  }

  // ---- routes behind a session -----------------------------------------------------------------------------
  async function routeFor(route: Route, m: MemberCtx, b: Obj): Promise<Out> {
    const id = m.member_id
    switch (route) {
      case 'me':
        return ok({ member: memberView(m) })

      case 'signout':
        await deps.db.signout(m.session_id)
        return ok({ ok: true })

      case 'today': {
        const r = await deps.db.today(id)
        return r ? ok({ cards: Array.isArray(r.cards) ? r.cards.slice(0, 5) : [] }) : err('unauthorized')
      }

      case 'threads': {
        const filter = b.filter === undefined || b.filter === null ? 'all' : oneOf(b, 'filter', ['all', 'waiting'] as const)
        const cursor = optStr(b, 'cursor', 120)
        const r = await deps.db.threads(id, filter, cursor)
        if (!r) return err('unauthorized')
        return fromDb(r) ?? ok({ rows: r.rows ?? [], next_cursor: r.next_cursor ?? null })
      }

      case 'thread': {
        const r = await deps.db.thread(id, uuid(b, 'prospect_id'))
        return r ? ok(r) : err('not_found')
      }

      case 'suggest': {
        if (m.stage === 'learn') return err('forbidden_stage')
        const messageId = uuid(b, 'message_id')
        const baseHash = str(b, 'base_hash', 32, 32)
        if (!HASH32_RE.test(baseHash)) throw new Invalid('base_hash')
        const r = await deps.db.suggest(id, messageId, baseHash, str(b, 'text', 1, 8000), optStr(b, 'note', 2000))
        return fromDb(r) ?? ok({ suggestion: r.suggestion ?? null })
      }

      case 'send': {
        if (m.stage !== 'send') return err('forbidden_stage')
        if (!m.can_send) return err('send_locked') // before any judge call
        const messageId = uuid(b, 'message_id')
        const baseHash = str(b, 'base_hash', 32, 32)
        if (!HASH32_RE.test(baseHash)) throw new Invalid('base_hash')
        const text = str(b, 'text', 1, 8000)
        const auth = await deps.db.sendAuthorize(id, messageId, baseHash)
        const refused = fromDb(auth)
        if (refused) return refused
        if (auth.ok !== true) return err('internal')
        const verdict = await askModel(deps, judgePrompt(auth.messages ?? null, text), 200, parseJudge)
        if (verdict === null) return err('helper_unavailable') // fail closed
        if (verdict !== 'simple') return { ...err('not_simple'), body: { error: 'not_simple', class: verdict } }
        const r = await deps.db.sendCommit(id, m.session_id, messageId, baseHash, text, verdict)
        return fromDb(r) ?? (r.ok === true ? ok({ sent_queued: true }) : err('internal'))
      }

      case 'posts': {
        const [seat, drafts] = await Promise.all([deps.db.seatPosts(id), deps.db.contentDrafts(id)])
        if (!seat || !drafts) return err('unauthorized')
        return ok({ seat_posts: seat, content_drafts: drafts })
      }

      case 'post-note': {
        const kind = oneOf(b, 'target_kind', ['seat_post', 'content_draft'] as const)
        const ref = uuid(b, 'target_ref')
        const verdict = oneOf(b, 'verdict', ['ok', 'typo', 'unclear', 'claim'] as const)
        const r = await deps.db.note(id, kind, ref, verdict, optStr(b, 'note', 2000))
        return fromDb(r) ?? ok({ note: r.note ?? null })
      }

      case 'learn': {
        const r = await deps.db.learnCases(id)
        return r ? ok({ progress: r.progress ?? [], cases: r.cases ?? [] }) : err('unauthorized')
      }

      case 'learn-guess': {
        const caseRef = uuid(b, 'case_ref')
        const guess = str(b, 'guess', 1, 2000)
        const c = await deps.db.learnCase(id, caseRef)
        if (!c) return err('not_found')
        let verdict: string | null = null
        const previous = c.previous as Obj | null | undefined
        if (!previous) {
          // Reserve before the model call (30 per hour), then one reasoned call; a refused or failed call stores
          // null and still returns the actual reply.
          if (!(await deps.db.reserve(id, 'learn-guess'))) return err('rate_limited')
          verdict = await askModel(deps, learnPrompt(c, guess), 200, parseVerdict)
        }
        const r = await deps.db.guess(id, caseRef, guess, verdict)
        return fromDb(r) ?? ok({ actual_reply_text: r.actual_reply_text ?? null, verdict: r.verdict ?? null })
      }

      case 'learn-progress': {
        const key = str(b, 'module_key', 1, 64)
        if (!MODULE_RE.test(key)) throw new Invalid('module_key')
        const r = await deps.db.progress(id, key)
        return fromDb(r) ?? ok({ ok: true })
      }

      case 'ask': {
        const kind = oneOf(b, 'context_kind', CONTEXT_KINDS)
        const rawRef = optStr(b, 'context_ref', 80)
        const ref = rawRef !== null && UUID_RE.test(rawRef) ? rawRef.toLowerCase() : rawRef
        const question = str(b, 'question', 1, 2000)
        if (b.audio_b64 !== undefined && b.audio_b64 !== null && typeof b.audio_b64 !== 'string') throw new Invalid('audio_b64')
        // 10 questions per member per hour, reserved before the question is stored and the owner is rung.
        if (!(await deps.db.reserve(id, 'ask'))) return err('rate_limited')
        // Any client-sent snapshot (context_snapshot or otherwise) is ignored: the server builds it from the ref.
        const r = await deps.db.ask(id, kind, ref, question)
        const refused = fromDb(r)
        if (refused) return refused
        try {
          await deps.notify({ title: `${m.display_name} pregunta`, body: question.slice(0, 100) })
        } catch (e) {
          deps.log('notify_failed', { name: e instanceof Error ? e.name : 'unknown' })
        }
        return ok({ question: r.question ?? null })
      }

      case 'questions': {
        const r = await deps.db.questions(id)
        return r ? ok({ questions: r.questions ?? [], saved_answers: r.saved_answers ?? [] }) : err('unauthorized')
      }

      case 'question-read': {
        const r = await deps.db.questionRead(id, uuid(b, 'question_id'))
        return fromDb(r) ?? ok({ ok: true })
      }

      case 'help': {
        const kind = oneOf(b, 'context_kind', CONTEXT_KINDS)
        const ref = optStr(b, 'context_ref', 80)
        const message = str(b, 'message', 1, 4000)
        const rawHist = b.history ?? []
        if (!Array.isArray(rawHist) || rawHist.length > 6) throw new Invalid('history')
        const history: HelpTurn[] = rawHist.map((h) => {
          const o = (h ?? {}) as Obj
          if ((o.role !== 'user' && o.role !== 'assistant') || typeof o.text !== 'string' || o.text.length > 4000) {
            throw new Invalid('history')
          }
          return { role: o.role, text: o.text }
        })
        if (!(await deps.db.reserve(id, 'help'))) return err('rate_limited') // reserved before the model call
        const ctx = await deps.db.helpContext(id, kind, ref)
        if (!ctx) return err('unauthorized')
        const refused = fromDb(ctx)
        if (refused) return refused
        const reply = await askModel(deps, helpPrompt(deps.playbook, ctx, history, message), 900, parseHelp)
        return reply === null ? err('helper_unavailable') : ok({ reply })
      }

      default:
        return err('not_found')
    }
  }

  return async (req: Request): Promise<Response> => {
    if (req.method === 'OPTIONS') return respond(err('forbidden'))
    if (req.method !== 'POST') return respond(err('method_not_allowed'))
    const route = routeOf(req)
    if (!route) return respond(err('not_found'))
    const started = deps.now().getTime()

    if (route === 'enrol') {
      let o: Out
      let extra: Obj = {}
      let write = true
      try {
        const r = await enrol(req)
        ;({ o, extra } = r)
        write = r.audit !== false
      } catch (e) {
        deps.log('route_error', { route, name: e instanceof Error ? e.name : 'unknown' })
        o = err('internal')
        write = false // an enrol that threw (the gate itself may have failed) leaves no unauthenticated row
      }
      if (write) await audit(null, route, o, { ...extra, ms: deps.now().getTime() - started })
      return respond(o)
    }

    let m: MemberCtx | null = null
    let o: Out
    try {
      const token = bearer(req)
      m = token ? await deps.db.session(await sha256Hex(token)) : null
      if (!m) {
        o = err('unauthorized')
      } else {
        const text = await readCapped(req, route === 'ask' ? ASK_BODY_CAP : BODY_CAP)
        const b = text === null ? null : parseBody(text)
        if (!b) {
          o = err('invalid')
        } else {
          try {
            o = await routeFor(route, m, b)
          } catch (e) {
            if (e instanceof Invalid) o = err('invalid')
            else throw e
          }
        }
      }
    } catch (e) {
      deps.log('route_error', { route, name: e instanceof Error ? e.name : 'unknown' })
      o = err('internal')
    }
    // Only a resolved member gets an audit row: a missing or bad token writes nothing, so nobody without a session
    // can grow the append-only table.
    if (m) await audit(m, route, o, { ms: deps.now().getTime() - started })
    return respond(o)
  }
}
