// In-memory stand-in for the member_* SQL functions, for the gateway tests and the local dev server. It holds TWO
// invented campaigns (seats "alpha" and "beta") and one member on each, and applies the same scoping the SQL does:
// every method resolves the seat from the member row and finds nothing outside it. Every method returns the same
// JSON shape as its SQL function (db/20261212_member_mode.sql), so docs/member/API-SHAPES.md holds for both.
// All names and texts are invented. The SQL's own scoping is proved by db/tests/member_mode.sql.

import { sha256Hex } from './crypto.ts'
import type { AuditRow, EnrolResult, Json, MemberCtx, MemberData, Obj, RateKind } from './types.ts'

export const u = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

export const ID = {
  memberA: u(1), memberB: u(2),
  prospectA: u(11), prospectB: u(12),
  inboundA: u(21), sentA: u(22), draftA: u(23), scanDraftA: u(24), prospectA2: u(25),
  inboundB: u(31), sentB: u(32), draftB: u(33),
  seatPostA: u(41), seatPostB: u(42),
  contentIvan: u(51), contentClient: u(52),
  questionA: u(61), questionB: u(62),
} as const

export const HASH = { draftA: 'a'.repeat(32), scanDraftA: 'c'.repeat(32), draftB: 'b'.repeat(32) }

/** Every string that belongs to campaign beta or member beta. A response to member alpha must contain none. */
export const BETA_MARKERS = [
  ID.memberB, ID.prospectB, ID.inboundB, ID.sentB, ID.draftB, ID.seatPostB, ID.questionB, HASH.draftB,
  'Beta Prospecto', 'BETA-SECRET', 'Tomas Ejemplo',
]

type Seat = 'alpha' | 'beta'

interface Member {
  id: string; display_name: string; seat: Seat; stage: 'learn' | 'prepare' | 'send'; can_send: boolean
  daily_send_cap: number; locale: string; access_rev: number; revoked: boolean
}
interface Session { id: string; member_id: string; token_hash: string; access_rev: number; expires_at: number; hard_expires_at: number; revoked: boolean }
interface Code { member_id: string; code_hash: string; expires_at: number; used: boolean }
interface Prospect { id: string; seat: Seat; name: string; company: string; headline: string; linkedin_url: string }
export interface Msg { id: string; prospect_id: string; direction: 'inbound' | 'outbound'; text: string; at: number; sent: boolean; held: boolean; hash?: string; scan?: boolean }
export interface SeatPost { id: string; seat: Seat; text: string; status: string; scheduled_at?: number; posted_at?: number | null }
export interface Question {
  id: string; member_id: string; kind: string; ref: string | null; snapshot: Obj; question: string; status: string
  answer: string | null; saved: boolean; read: boolean; created_at?: number; answered_at?: number | null
}
export interface Suggestion {
  id: string; member_id: string; message_id: string; prospect_id: string; status: string; suggested_text: string
  note: string | null; final_text: string | null; created_at: number; decided_at: number | null
}
export interface Note { id: string; member_id: string; target_kind: string; target_ref: string; verdict: string; note: string | null; created_at: number }

const iso = (t: number | null | undefined): string | null => (t === null || t === undefined ? null : new Date(t).toISOString())

export class FakeData implements MemberData {
  t = Date.parse('2026-12-12T12:00:00Z')
  members = new Map<string, Member>()
  sessions: Session[] = []
  codes: Code[] = []
  prospects: Prospect[] = []
  messages: Msg[] = []
  seatPostsRows: SeatPost[] = []
  contentRows: { id: string; ivanLane: boolean; title: string; text: string; format?: string; planned_for?: number | null }[] = [
    { id: ID.contentIvan, ivanLane: true, title: 'Borrador de prueba', text: 'Texto inventado del borrador.' },
    { id: ID.contentClient, ivanLane: false, title: 'Client lane draft', text: 'BETA-SECRET client lane text' },
  ]
  questionsRows: Question[] = []
  suggestions: Suggestion[] = []
  notes: Note[] = []
  guesses: { member_id: string; case_ref: string; guess: string; verdict: string | null }[] = []
  progressRows: { member_id: string; module_key: string; done_at?: number }[] = []
  audits: (AuditRow & { at: number })[] = []
  gate: { ip: string; at: number }[] = []
  reservations: { member_id: string; kind: RateKind; at: number }[] = []
  commits: { member_id: string; message_id: string; text: string; at: number }[] = []
  calls: { fn: string; args: unknown[] }[] = []
  private seq = 1000

  constructor() {
    this.members.set(ID.memberA, { id: ID.memberA, display_name: 'Lucia Prueba', seat: 'alpha', stage: 'prepare', can_send: false, daily_send_cap: 2, locale: 'es', access_rev: 2, revoked: false })
    this.members.set(ID.memberB, { id: ID.memberB, display_name: 'Tomas Ejemplo', seat: 'beta', stage: 'prepare', can_send: false, daily_send_cap: 2, locale: 'es', access_rev: 1, revoked: false })
    const day = 86_400_000
    this.prospects.push(
      { id: ID.prospectA, seat: 'alpha', name: 'Alba Ficticia', company: 'Inventada SL', headline: 'Head of Growth', linkedin_url: 'https://www.linkedin.com/in/alba-ficticia-example' },
      { id: ID.prospectA2, seat: 'alpha', name: 'Bruno Ficticio', company: 'Otra Inventada', headline: 'Founder', linkedin_url: 'https://www.linkedin.com/in/bruno-ficticio-example' },
      { id: ID.prospectB, seat: 'beta', name: 'Beta Prospecto', company: 'BETA-SECRET Co', headline: 'CEO', linkedin_url: 'https://www.linkedin.com/in/beta-prospecto-example' },
    )
    this.messages.push(
      { id: u(20), prospect_id: ID.prospectA, direction: 'outbound', text: 'Hi Alba, thanks for connecting.', at: this.t - 5 * day, sent: true, held: false },
      { id: ID.inboundA, prospect_id: ID.prospectA, direction: 'inbound', text: 'Thanks! What do you do exactly?', at: this.t - 4 * day, sent: true, held: false },
      { id: ID.sentA, prospect_id: ID.prospectA, direction: 'outbound', text: 'We help teams post consistently. How do you handle it today?', at: this.t - 3 * day, sent: true, held: false },
      { id: u(26), prospect_id: ID.prospectA, direction: 'inbound', text: 'Mostly ad hoc, to be honest.', at: this.t - 2 * day, sent: true, held: false },
      { id: ID.draftA, prospect_id: ID.prospectA, direction: 'outbound', text: 'Makes sense. What would good look like for you?', at: this.t - day, sent: false, held: true, hash: HASH.draftA },
      { id: u(27), prospect_id: ID.prospectA2, direction: 'inbound', text: 'Can you send me the report?', at: this.t - day, sent: true, held: false },
      { id: ID.scanDraftA, prospect_id: ID.prospectA2, direction: 'outbound', text: 'Here is your report link.', at: this.t - day / 2, sent: false, held: true, hash: HASH.scanDraftA, scan: true },
      { id: ID.inboundB, prospect_id: ID.prospectB, direction: 'inbound', text: 'BETA-SECRET inbound', at: this.t - 4 * day, sent: true, held: false },
      { id: ID.sentB, prospect_id: ID.prospectB, direction: 'outbound', text: 'BETA-SECRET reply', at: this.t - 3 * day, sent: true, held: false },
      { id: u(34), prospect_id: ID.prospectB, direction: 'inbound', text: 'BETA-SECRET second inbound', at: this.t - 2 * day, sent: true, held: false },
      { id: ID.draftB, prospect_id: ID.prospectB, direction: 'outbound', text: 'BETA-SECRET draft', at: this.t - day, sent: false, held: true, hash: HASH.draftB },
    )
    this.seatPostsRows.push(
      { id: ID.seatPostA, seat: 'alpha', text: 'Una publicación inventada para la prueba.', status: 'scheduled' },
      { id: ID.seatPostB, seat: 'beta', text: 'BETA-SECRET seat post', status: 'scheduled' },
    )
    this.questionsRows.push(
      { id: ID.questionA, member_id: ID.memberA, kind: 'general', ref: null, snapshot: {}, question: '¿Qué es un DM?', status: 'answered', answer: 'Un mensaje directo.', saved: true, read: false },
      { id: ID.questionB, member_id: ID.memberB, kind: 'general', ref: null, snapshot: {}, question: 'BETA-SECRET question', status: 'answered', answer: 'BETA-SECRET answer', saved: true, read: false },
    )
  }

  // ---- fixture helpers (tests only) ----
  async addSession(memberId: string, token: string, opt: { expired?: boolean; revoked?: boolean; stale?: boolean; hardExpired?: boolean } = {}): Promise<void> {
    const m = this.members.get(memberId)!
    this.sessions.push({
      id: u(this.seq++), member_id: memberId, token_hash: await sha256Hex(token),
      access_rev: opt.stale ? m.access_rev - 1 : m.access_rev,
      expires_at: opt.expired ? this.t - 1000 : this.t + 30 * 86_400_000,
      hard_expires_at: opt.hardExpired ? this.t - 1000 : this.t + 90 * 86_400_000,
      revoked: !!opt.revoked,
    })
  }
  async addCode(memberId: string, code: string, opt: { expired?: boolean; used?: boolean } = {}): Promise<void> {
    this.codes.push({ member_id: memberId, code_hash: await sha256Hex(code), expires_at: opt.expired ? this.t - 1000 : this.t + 600_000, used: !!opt.used })
  }
  setMember(id: string, patch: Partial<Member>): void { Object.assign(this.members.get(id)!, patch) }

  protected log(fn: string, ...args: unknown[]) { this.calls.push({ fn, args }) }
  private active(id: string): Member | null {
    const m = this.members.get(id)
    return m && !m.revoked ? m : null
  }
  private prospect(m: Member, id: string): Prospect | null {
    return this.prospects.find((p) => p.id === id && p.seat === m.seat) ?? null
  }
  /** member_visible_messages: the newest `limit` visible messages (before `before`), oldest first. */
  private visible(prospectId: string, before?: number, limit = 200): Json[] {
    return this.messages.filter((x) => x.prospect_id === prospectId && x.sent && (before === undefined || x.at < before))
      .sort((a, b) => a.at - b.at)
      .slice(-limit)
      .map((x) => ({ id: x.id, direction: x.direction, text: x.text, at: new Date(x.at).toISOString(), kind: 'message' }))
  }
  private firstName(name: string): string { return name.trim().split(' ')[0] }
  private myNote(memberId: string, kind: string, ref: string): Json {
    const n = this.notes.filter((x) => x.member_id === memberId && x.target_kind === kind && x.target_ref === ref)
      .sort((a, b) => b.created_at - a.created_at)[0]
    return n ? { id: n.id, verdict: n.verdict, note: n.note, created_at: iso(n.created_at) } : null
  }
  private campaignMessage(m: Member, id: string): Msg | null {
    const x = this.messages.find((y) => y.id === id && y.direction === 'outbound')
    return x && this.prospect(m, x.prospect_id) ? x : null
  }
  private cases(m: Member): { case_ref: string; prospect_id: string; at: number; inbound: string; reply: string }[] {
    const out: { case_ref: string; prospect_id: string; at: number; inbound: string; reply: string }[] = []
    for (const p of this.prospects.filter((q) => q.seat === m.seat)) {
      const vis = this.messages.filter((x) => x.prospect_id === p.id && x.sent).sort((a, b) => a.at - b.at)
      vis.forEach((x, i) => {
        const next = vis[i + 1]
        if (x.direction === 'inbound' && next?.direction === 'outbound') out.push({ case_ref: x.id, prospect_id: p.id, at: x.at, inbound: x.text, reply: next.text })
      })
    }
    return out
  }
  private snapshot(m: Member, kind: string, ref: string | null): Obj {
    if (kind === 'general') return ref === null ? { kind } : { error: 'invalid' }
    if (kind === 'lesson') return ref && /^[a-z0-9][a-z0-9_.-]{0,63}$/.test(ref) ? { kind, module_key: ref } : { error: 'invalid' }
    if (!ref || !/^[0-9a-f-]{36}$/.test(ref)) return { error: 'invalid' }
    if (kind === 'thread') {
      const p = this.prospect(m, ref)
      return p
        ? { kind, prospect_name: p.name, first_name: this.firstName(p.name), company: p.company, headline: p.headline, messages: this.visible(p.id, undefined, 8) }
        : { error: 'not_found' }
    }
    if (kind === 'draft') {
      const x = this.campaignMessage(m, ref)
      const p = x ? this.prospects.find((q) => q.id === x.prospect_id)! : null
      return x && p
        ? { kind, prospect_name: p.name, first_name: this.firstName(p.name), company: p.company, draft_text: x.text, messages: this.visible(x.prospect_id, undefined, 6) }
        : { error: 'not_found' }
    }
    if (kind === 'seat_post') {
      const s = this.seatPostsRows.find((y) => y.id === ref && y.seat === m.seat)
      return s ? { kind, text: s.text, status: s.status, scheduled_at: iso(s.scheduled_at) } : { error: 'not_found' }
    }
    if (kind === 'content_draft') {
      const c = this.contentRows.find((y) => y.id === ref && y.ivanLane)
      return c ? { kind, title: c.title, text: c.text, format: c.format ?? 'text' } : { error: 'not_found' }
    }
    return { error: 'invalid' }
  }

  // ---- MemberData ----
  async session(h: string): Promise<MemberCtx | null> {
    this.log('session')
    const s = this.sessions.find((x) => x.token_hash === h)
    if (!s || s.revoked || s.expires_at <= this.t || s.hard_expires_at <= this.t) return null
    const m = this.active(s.member_id)
    if (!m || m.access_rev !== s.access_rev) return null
    return {
      member_id: m.id, session_id: s.id, display_name: m.display_name, seat_key: m.seat, seat_label: m.display_name,
      stage: m.stage, can_send: m.can_send, locale: m.locale, access_rev: m.access_rev, daily_send_cap: m.daily_send_cap,
    }
  }
  async enrolGate(ip: string): Promise<boolean> {
    this.log('enrolGate', ip)
    const hour = this.gate.filter((g) => g.at > this.t - 3_600_000)
    if (hour.length >= 20 || hour.filter((g) => g.ip === ip && g.at > this.t - 600_000).length >= 5) return false
    this.gate.push({ ip, at: this.t })
    return true
  }
  async enrol(codeHash: string, tokenHash: string, device: string | null): Promise<EnrolResult | null> {
    this.log('enrol', codeHash, tokenHash, device)
    const c = this.codes.find((x) => x.code_hash === codeHash && !x.used && x.expires_at > this.t)
    if (!c) return null
    const m = this.active(c.member_id)
    if (!m) return null
    c.used = true
    const s: Session = { id: u(this.seq++), member_id: m.id, token_hash: tokenHash, access_rev: m.access_rev, expires_at: this.t + 30 * 86_400_000, hard_expires_at: this.t + 90 * 86_400_000, revoked: false }
    this.sessions.push(s)
    return {
      session_id: s.id, expires_at: new Date(s.expires_at).toISOString(),
      member: { member_id: m.id, display_name: m.display_name, seat_key: m.seat, seat_label: m.display_name, stage: m.stage, can_send: m.can_send, locale: m.locale, access_rev: m.access_rev, daily_send_cap: m.daily_send_cap },
    }
  }
  async signout(sessionId: string): Promise<Obj> {
    this.log('signout', sessionId)
    for (const s of this.sessions) if (s.id === sessionId) s.revoked = true
    return { ok: true }
  }
  async audit(row: AuditRow): Promise<void> { this.audits.push({ ...row, at: this.t }) }
  /** member_rate_reserve: count and insert in one synchronous step (the SQL does it under an advisory lock). */
  async reserve(id: string, kind: RateKind): Promise<boolean> {
    this.log('reserve', id, kind)
    const limit = { help: 30, 'learn-guess': 30, ask: 10 }[kind]
    if (!limit || !this.active(id)) return false
    if (this.reservations.filter((r) => r.member_id === id && r.kind === kind && r.at > this.t - 3_600_000).length >= limit) return false
    this.reservations.push({ member_id: id, kind, at: this.t })
    return true
  }

  async today(id: string): Promise<Obj | null> {
    this.log('today', id)
    const m = this.active(id); if (!m) return null
    const cards: Json[] = []
    // Same order and limits as member_today: welcome, 2 new answers, 2 replies waiting, 1 post, 1 lesson; max 5.
    if (!this.progressRows.some((p) => p.member_id === id) && !this.guesses.some((g) => g.member_id === id)
        && !this.questionsRows.some((q) => q.member_id === id)) cards.push({ kind: 'welcome', title_ref: m.display_name, ref: null })
    this.questionsRows.filter((x) => x.member_id === id && x.status === 'answered' && !x.read)
      .sort((a, b) => (b.answered_at ?? 0) - (a.answered_at ?? 0)).slice(0, 2)
      .forEach((q) => cards.push({ kind: 'answer_new', title_ref: q.question.slice(0, 60), ref: q.id }))
    const waiting = new Map<string, Msg>()
    for (const x of this.messages.filter((y) => y.held && !y.sent && this.campaignMessage(m, y.id))) {
      const prev = waiting.get(x.prospect_id)
      if (!prev || x.at > prev.at) waiting.set(x.prospect_id, x)
    }
    ;[...waiting.values()].sort((a, b) => b.at - a.at).slice(0, 2)
      .forEach((x) => cards.push({ kind: 'reply_waiting', title_ref: this.firstName(this.prospects.find((p) => p.id === x.prospect_id)!.name), ref: x.prospect_id }))
    this.seatPostsRows.filter((y) => y.seat === m.seat && y.status === 'scheduled'
        && !this.notes.some((n) => n.member_id === id && n.target_kind === 'seat_post' && n.target_ref === y.id))
      .sort((a, b) => (a.scheduled_at ?? 0) - (b.scheduled_at ?? 0)).slice(0, 1)
      .forEach((s) => cards.push({ kind: 'post_to_read', title_ref: s.text.slice(0, 60), ref: s.id }))
    this.cases(m).filter((c) => !this.guesses.some((g) => g.member_id === id && g.case_ref === c.case_ref))
      .sort((a, b) => b.at - a.at).slice(0, 1)
      .forEach((c) => cards.push({ kind: 'lesson_next', title_ref: this.firstName(this.prospects.find((p) => p.id === c.prospect_id)!.name), ref: c.case_ref }))
    return { cards: cards.slice(0, 5) }
  }
  async threads(id: string, filter: 'all' | 'waiting', cursor: string | null): Promise<Obj | null> {
    this.log('threads', id, filter, cursor)
    const m = this.active(id); if (!m) return null
    if (cursor !== null && !cursor.includes('|')) return { error: 'invalid' }
    const rows = this.prospects.filter((p) => p.seat === m.seat).flatMap((p) => {
      const vis = this.messages.filter((x) => x.prospect_id === p.id && x.sent).sort((a, b) => b.at - a.at)
      if (!vis.length) return []
      const s = this.suggestions.filter((x) => x.member_id === id && x.prospect_id === p.id).sort((a, b) => b.created_at - a.created_at)[0]
      return [{
        prospect_id: p.id, name: p.name, company: p.company, headline: p.headline, last_at: new Date(vis[0].at).toISOString(),
        last_direction: vis[0].direction, waiting: vis[0].direction === 'inbound', suggestion_status: s?.status ?? null,
        _at: vis[0].at,
      }]
    }).filter((r) => filter === 'all' || r.waiting).sort((a, b) => b._at - a._at).map(({ _at, ...r }) => r)
    return { rows, next_cursor: null }
  }
  async thread(id: string, prospectId: string): Promise<Obj | null> {
    this.log('thread', id, prospectId)
    const m = this.active(id); if (!m) return null
    const p = this.prospect(m, prospectId); if (!p) return null
    const d = this.messages.filter((x) => x.prospect_id === p.id && x.held && !x.sent).sort((a, b) => b.at - a.at)[0]
    const s = this.suggestions.filter((x) => x.member_id === id && x.prospect_id === p.id).sort((a, b) => b.created_at - a.created_at)[0]
    const msgIds = new Set(this.messages.filter((x) => x.prospect_id === p.id).map((x) => x.id))
    const qs = this.questionsRows.filter((q) => q.member_id === id
        && ((q.kind === 'thread' && q.ref === p.id) || (q.kind === 'draft' && q.ref !== null && msgIds.has(q.ref))))
      .sort((a, b) => (a.created_at ?? 0) - (b.created_at ?? 0))
    return {
      prospect: { id: p.id, name: p.name, company: p.company, headline: p.headline, linkedin_url: p.linkedin_url },
      messages: this.visible(p.id),
      draft: d ? { message_id: d.id, text: d.text, base_hash: d.hash!, has_scan: !!d.scan } : null,
      suggestion: s
        ? { id: s.id, message_id: s.message_id, status: s.status, suggested_text: s.suggested_text, note: s.note, final_text: s.final_text, created_at: iso(s.created_at), decided_at: iso(s.decided_at) }
        : null,
      questions: qs.map((q) => ({ id: q.id, question: q.question, status: q.status, answer: q.answer, answered_at: iso(q.answered_at), created_at: iso(q.created_at ?? this.t) })),
    }
  }
  async learnCases(id: string): Promise<Obj | null> {
    this.log('learnCases', id)
    const m = this.active(id); if (!m) return null
    return {
      progress: this.progressRows.filter((p) => p.member_id === id).map((p) => ({ module_key: p.module_key, done_at: iso(p.done_at ?? this.t) })),
      cases: this.cases(m).sort((a, b) => b.at - a.at).slice(0, 20).map((c) => {
        const p = this.prospects.find((q) => q.id === c.prospect_id)!
        return {
          case_ref: c.case_ref, prospect_first_name: this.firstName(p.name), company: p.company, inbound_text: c.inbound,
          at: iso(c.at), context: this.visible(c.prospect_id, c.at, 4),
          guessed: this.guesses.some((g) => g.member_id === id && g.case_ref === c.case_ref),
        }
      }),
    }
  }
  async learnCase(id: string, caseRef: string): Promise<Obj | null> {
    this.log('learnCase', id, caseRef)
    const m = this.active(id); if (!m) return null
    const c = this.cases(m).find((x) => x.case_ref === caseRef); if (!c) return null
    const g = this.guesses.find((x) => x.member_id === id && x.case_ref === caseRef)
    return { case_ref: c.case_ref, inbound_text: c.inbound, actual_reply_text: c.reply, context: this.visible(c.prospect_id, c.at, 4), previous: g ? { guess: g.guess, verdict: g.verdict } : null }
  }
  async seatPosts(id: string): Promise<Json[] | null> {
    this.log('seatPosts', id)
    const m = this.active(id); if (!m) return null
    return this.seatPostsRows.filter((s) => s.seat === m.seat).sort((a, b) => (b.scheduled_at ?? 0) - (a.scheduled_at ?? 0)).slice(0, 30)
      .map((s) => ({ id: s.id, text: s.text, status: s.status, scheduled_at: iso(s.scheduled_at), posted_at: iso(s.posted_at), my_note: this.myNote(id, 'seat_post', s.id) }))
  }
  async contentDrafts(id: string): Promise<Json[] | null> {
    this.log('contentDrafts', id)
    if (!this.active(id)) return null
    return this.contentRows.filter((c) => c.ivanLane).slice(0, 30)
      .map((c) => ({ id: c.id, title: c.title, text: c.text, format: c.format ?? 'text', planned_for: iso(c.planned_for), my_note: this.myNote(id, 'content_draft', c.id) }))
  }
  async questions(id: string): Promise<Obj | null> {
    this.log('questions', id)
    const m = this.active(id); if (!m) return null
    const mine = this.questionsRows.filter((q) => q.member_id === id).sort((a, b) => (b.created_at ?? 0) - (a.created_at ?? 0)).slice(0, 50)
    const sameSeat = this.questionsRows.filter((q) => q.saved && q.status === 'answered' && this.members.get(q.member_id)?.seat === m.seat)
      .sort((a, b) => (b.answered_at ?? 0) - (a.answered_at ?? 0)).slice(0, 50)
    return {
      questions: mine.map((q) => ({
        id: q.id, context_kind: q.kind, context_ref: q.ref, question: q.question, status: q.status, answer: q.answer,
        answered_at: iso(q.answered_at), read_at: q.read ? iso(q.answered_at ?? this.t) : null, created_at: iso(q.created_at ?? this.t),
      })),
      saved_answers: sameSeat.map((q) => ({ id: q.id, question: q.question, answer: q.answer, answered_at: iso(q.answered_at) })),
    }
  }
  async helpContext(id: string, kind: string, ref: string | null): Promise<Obj | null> {
    this.log('helpContext', id, kind, ref)
    const m = this.active(id); if (!m) return null
    const v = this.snapshot(m, kind, ref)
    if (v.error) return v
    const saved = this.questionsRows.filter((q) => q.saved && q.status === 'answered' && this.members.get(q.member_id)?.seat === m.seat).slice(0, 20).map((q) => ({ question: q.question, answer: q.answer }))
    return { context: v, saved_answers: saved }
  }

  async suggest(id: string, messageId: string, baseHash: string, text: string, note: string | null): Promise<Obj> {
    this.log('suggest', id, messageId, baseHash, text, note)
    const m = this.active(id); if (!m) return { error: 'not_found' }
    if (m.stage === 'learn') return { error: 'forbidden_stage' }
    const x = this.campaignMessage(m, messageId); if (!x) return { error: 'not_found' }
    if (!x.held || x.hash !== baseHash) return { error: 'draft_changed' }
    for (const o of this.suggestions) if (o.message_id === x.id && o.status === 'submitted') { o.status = 'superseded'; o.decided_at = this.t }
    const s: Suggestion = { id: u(this.seq++), member_id: id, message_id: x.id, prospect_id: x.prospect_id, status: 'submitted', suggested_text: text, note, final_text: null, created_at: this.t, decided_at: null }
    this.suggestions.push(s)
    return { suggestion: { id: s.id, message_id: s.message_id, status: s.status, suggested_text: s.suggested_text, note: s.note, created_at: iso(s.created_at) } }
  }
  async sendAuthorize(id: string, messageId: string, baseHash: string): Promise<Obj> {
    this.log('sendAuthorize', id, messageId, baseHash)
    const m = this.active(id); if (!m) return { error: 'not_found' }
    if (m.stage !== 'send') return { error: 'forbidden_stage' }
    if (!m.can_send) return { error: 'send_locked' }
    if (this.commits.filter((c) => c.member_id === id && c.at > this.t - 86_400_000).length >= m.daily_send_cap) return { error: 'daily_cap' }
    const x = this.campaignMessage(m, messageId); if (!x) return { error: 'not_found' }
    if (!x.held || x.hash !== baseHash) return { error: 'draft_changed' }
    if (x.scan) return { error: 'owner_only' }
    return { ok: true, draft_text: x.text, messages: this.visible(x.prospect_id, undefined, 8) }
  }
  async sendCommit(id: string, sessionId: string, messageId: string, baseHash: string, text: string, judge: string): Promise<Obj> {
    this.log('sendCommit', id, sessionId, messageId, baseHash, text, judge)
    if (judge !== 'simple') return { error: 'not_simple' } // same first check as member_send_commit
    const r = await this.sendAuthorize(id, messageId, baseHash)
    if (r.error) return r
    this.commits.push({ member_id: id, message_id: messageId, text, at: this.t })
    const x = this.messages.find((y) => y.id === messageId)!
    x.held = false
    return { ok: true, sent_queued: true }
  }
  async ask(id: string, kind: string, ref: string | null, question: string): Promise<Obj> {
    this.log('ask', id, kind, ref, question)
    const m = this.active(id); if (!m) return { error: 'not_found' }
    const v = this.snapshot(m, kind, ref)
    if (v.error) return v
    const q: Question = { id: u(this.seq++), member_id: id, kind, ref, snapshot: v, question, status: 'open', answer: null, saved: false, read: false, created_at: this.t, answered_at: null }
    this.questionsRows.push(q)
    return { question: { id: q.id, context_kind: kind, context_ref: ref, question, status: 'open', created_at: iso(q.created_at) } }
  }
  async note(id: string, kind: string, ref: string, verdict: string, note: string | null): Promise<Obj> {
    this.log('note', id, kind, ref, verdict, note)
    const m = this.active(id); if (!m) return { error: 'not_found' }
    const v = this.snapshot(m, kind, ref)
    if (v.error) return v
    const n: Note = { id: u(this.seq++), member_id: id, target_kind: kind, target_ref: ref.toLowerCase(), verdict, note, created_at: this.t }
    this.notes.push(n)
    return { note: { id: n.id, target_kind: n.target_kind, target_ref: n.target_ref, verdict: n.verdict, note: n.note, created_at: iso(n.created_at) } }
  }
  async guess(id: string, caseRef: string, guess: string, verdict: string | null): Promise<Obj> {
    this.log('guess', id, caseRef, guess, verdict)
    const c = await this.learnCase(id, caseRef); if (!c) return { error: 'not_found' }
    if (!this.guesses.some((g) => g.member_id === id && g.case_ref === caseRef)) this.guesses.push({ member_id: id, case_ref: caseRef, guess, verdict })
    const g = this.guesses.find((x) => x.member_id === id && x.case_ref === caseRef)!
    return { actual_reply_text: c.actual_reply_text, verdict: g.verdict, guess: g.guess }
  }
  async progress(id: string, moduleKey: string): Promise<Obj> {
    this.log('progress', id, moduleKey)
    if (!this.active(id)) return { error: 'not_found' }
    if (!this.progressRows.some((p) => p.member_id === id && p.module_key === moduleKey)) this.progressRows.push({ member_id: id, module_key: moduleKey, done_at: this.t })
    return { ok: true }
  }
  async questionRead(id: string, questionId: string): Promise<Obj> {
    this.log('questionRead', id, questionId)
    const q = this.questionsRows.find((x) => x.id === questionId && x.member_id === id)
    if (!q || !this.active(id)) return { error: 'not_found' }
    q.read = true
    return { ok: true }
  }
}
