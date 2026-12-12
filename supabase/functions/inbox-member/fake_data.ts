// In-memory stand-in for the member_* SQL functions, for gateway tests only. It holds TWO invented campaigns
// (seats "alpha" and "beta") and one member on each, and applies the same scoping the SQL does: every method
// resolves the seat from the member row and finds nothing outside it. All names and texts are invented.
// The SQL's own scoping is proved separately by db/tests/member_mode.sql against the real schema.

import { sha256Hex } from './crypto.ts'
import type { AuditRow, EnrolResult, Json, MemberCtx, MemberData, Obj } from './types.ts'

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
interface Msg { id: string; prospect_id: string; direction: 'inbound' | 'outbound'; text: string; at: number; sent: boolean; held: boolean; hash?: string; scan?: boolean }
interface SeatPost { id: string; seat: Seat; text: string; status: string }
interface Question { id: string; member_id: string; kind: string; ref: string | null; snapshot: Obj; question: string; status: string; answer: string | null; saved: boolean; read: boolean }

export class FakeData implements MemberData {
  t = Date.parse('2026-12-12T12:00:00Z')
  members = new Map<string, Member>()
  sessions: Session[] = []
  codes: Code[] = []
  prospects: Prospect[] = []
  messages: Msg[] = []
  seatPostsRows: SeatPost[] = []
  contentRows = [
    { id: ID.contentIvan, ivanLane: true, title: 'Borrador de prueba', text: 'Texto inventado del borrador.' },
    { id: ID.contentClient, ivanLane: false, title: 'Client lane draft', text: 'BETA-SECRET client lane text' },
  ]
  questionsRows: Question[] = []
  suggestions: Obj[] = []
  notes: Obj[] = []
  guesses: { member_id: string; case_ref: string; guess: string; verdict: string | null }[] = []
  progressRows: { member_id: string; module_key: string }[] = []
  audits: (AuditRow & { at: number })[] = []
  gate: { ip: string; at: number }[] = []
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

  private log(fn: string, ...args: unknown[]) { this.calls.push({ fn, args }) }
  private active(id: string): Member | null {
    const m = this.members.get(id)
    return m && !m.revoked ? m : null
  }
  private prospect(m: Member, id: string): Prospect | null {
    return this.prospects.find((p) => p.id === id && p.seat === m.seat) ?? null
  }
  private visible(prospectId: string, before?: number): Json[] {
    return this.messages.filter((x) => x.prospect_id === prospectId && x.sent && (before === undefined || x.at < before))
      .sort((a, b) => a.at - b.at)
      .map((x) => ({ id: x.id, direction: x.direction, text: x.text, at: new Date(x.at).toISOString(), kind: 'message' }))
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
      return p ? { kind, first_name: p.name.split(' ')[0], company: p.company, messages: this.visible(p.id) } : { error: 'not_found' }
    }
    if (kind === 'draft') {
      const x = this.campaignMessage(m, ref)
      return x ? { kind, draft_text: x.text, messages: this.visible(x.prospect_id) } : { error: 'not_found' }
    }
    if (kind === 'seat_post') {
      const s = this.seatPostsRows.find((y) => y.id === ref && y.seat === m.seat)
      return s ? { kind, text: s.text, status: s.status } : { error: 'not_found' }
    }
    if (kind === 'content_draft') {
      const c = this.contentRows.find((y) => y.id === ref && y.ivanLane)
      return c ? { kind, title: c.title, text: c.text } : { error: 'not_found' }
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
  async helpAllowed(id: string): Promise<boolean> {
    this.log('helpAllowed', id)
    return this.audits.filter((a) => a.member_id === id && a.route === 'help' && ['ok', 'helper_unavailable'].includes(a.outcome) && a.at > this.t - 3_600_000).length < 30
  }

  async today(id: string): Promise<Obj | null> {
    this.log('today', id)
    const m = this.active(id); if (!m) return null
    const cards: Json[] = []
    for (const q of this.questionsRows.filter((x) => x.member_id === id && x.status === 'answered' && !x.read)) cards.push({ kind: 'answer_new', title_ref: q.question.slice(0, 60), ref: q.id })
    for (const x of this.messages.filter((y) => y.held && this.campaignMessage(m, y.id))) cards.push({ kind: 'reply_waiting', title_ref: this.prospects.find((p) => p.id === x.prospect_id)!.name.split(' ')[0], ref: x.prospect_id })
    for (const s of this.seatPostsRows.filter((y) => y.seat === m.seat)) cards.push({ kind: 'post_to_read', title_ref: s.text.slice(0, 60), ref: s.id })
    return { cards: cards.slice(0, 5) }
  }
  async threads(id: string, filter: 'all' | 'waiting', cursor: string | null): Promise<Obj | null> {
    this.log('threads', id, filter, cursor)
    const m = this.active(id); if (!m) return null
    if (cursor !== null && !cursor.includes('|')) return { error: 'invalid' }
    const rows = this.prospects.filter((p) => p.seat === m.seat).map((p) => {
      const vis = this.messages.filter((x) => x.prospect_id === p.id && x.sent).sort((a, b) => b.at - a.at)
      return { prospect_id: p.id, name: p.name, company: p.company, headline: p.headline, last_at: new Date(vis[0].at).toISOString(), last_direction: vis[0].direction, waiting: vis[0].direction === 'inbound', suggestion_status: null }
    }).filter((r) => filter === 'all' || r.waiting)
    return { rows, next_cursor: null }
  }
  async thread(id: string, prospectId: string): Promise<Obj | null> {
    this.log('thread', id, prospectId)
    const m = this.active(id); if (!m) return null
    const p = this.prospect(m, prospectId); if (!p) return null
    const d = this.messages.find((x) => x.prospect_id === p.id && x.held)
    return {
      prospect: { id: p.id, name: p.name, company: p.company, headline: p.headline, linkedin_url: p.linkedin_url },
      messages: this.visible(p.id),
      draft: d ? { message_id: d.id, text: d.text, base_hash: d.hash!, has_scan: !!d.scan } : null,
      suggestion: null, questions: [],
    }
  }
  async learnCases(id: string): Promise<Obj | null> {
    this.log('learnCases', id)
    const m = this.active(id); if (!m) return null
    return {
      progress: this.progressRows.filter((p) => p.member_id === id).map((p) => ({ module_key: p.module_key })),
      cases: this.cases(m).map((c) => ({ case_ref: c.case_ref, prospect_first_name: this.prospects.find((p) => p.id === c.prospect_id)!.name.split(' ')[0], inbound_text: c.inbound, context: this.visible(c.prospect_id, c.at).slice(-4), guessed: this.guesses.some((g) => g.member_id === id && g.case_ref === c.case_ref) })),
    }
  }
  async learnCase(id: string, caseRef: string): Promise<Obj | null> {
    this.log('learnCase', id, caseRef)
    const m = this.active(id); if (!m) return null
    const c = this.cases(m).find((x) => x.case_ref === caseRef); if (!c) return null
    const g = this.guesses.find((x) => x.member_id === id && x.case_ref === caseRef)
    return { case_ref: c.case_ref, inbound_text: c.inbound, actual_reply_text: c.reply, context: this.visible(c.prospect_id, c.at).slice(-4), previous: g ? { guess: g.guess, verdict: g.verdict } : null }
  }
  async seatPosts(id: string): Promise<Json[] | null> {
    this.log('seatPosts', id)
    const m = this.active(id); if (!m) return null
    return this.seatPostsRows.filter((s) => s.seat === m.seat).map((s) => ({ id: s.id, text: s.text, status: s.status, scheduled_at: null, posted_at: null, my_note: null }))
  }
  async contentDrafts(id: string): Promise<Json[] | null> {
    this.log('contentDrafts', id)
    if (!this.active(id)) return null
    return this.contentRows.filter((c) => c.ivanLane).map((c) => ({ id: c.id, title: c.title, text: c.text, format: 'text', planned_for: null, my_note: null }))
  }
  async questions(id: string): Promise<Obj | null> {
    this.log('questions', id)
    const m = this.active(id); if (!m) return null
    const mine = this.questionsRows.filter((q) => q.member_id === id)
    const sameSeat = this.questionsRows.filter((q) => q.saved && this.members.get(q.member_id)?.seat === m.seat)
    return {
      questions: mine.map((q) => ({ id: q.id, question: q.question, status: q.status, answer: q.answer })),
      saved_answers: sameSeat.map((q) => ({ id: q.id, question: q.question, answer: q.answer })),
    }
  }
  async helpContext(id: string, kind: string, ref: string | null): Promise<Obj | null> {
    this.log('helpContext', id, kind, ref)
    const m = this.active(id); if (!m) return null
    const v = this.snapshot(m, kind, ref)
    if (v.error) return v
    const saved = this.questionsRows.filter((q) => q.saved && this.members.get(q.member_id)?.seat === m.seat).map((q) => ({ question: q.question, answer: q.answer }))
    return { context: v, saved_answers: saved }
  }

  async suggest(id: string, messageId: string, baseHash: string, text: string, note: string | null): Promise<Obj> {
    this.log('suggest', id, messageId, baseHash, text, note)
    const m = this.active(id); if (!m) return { error: 'not_found' }
    if (m.stage === 'learn') return { error: 'forbidden_stage' }
    const x = this.campaignMessage(m, messageId); if (!x) return { error: 'not_found' }
    if (!x.held || x.hash !== baseHash) return { error: 'draft_changed' }
    const s = { id: u(this.seq++), message_id: x.id, status: 'submitted', suggested_text: text, note }
    this.suggestions.push(s)
    return { suggestion: s }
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
    return { ok: true, draft_text: x.text, messages: this.visible(x.prospect_id) }
  }
  async sendCommit(id: string, sessionId: string, messageId: string, baseHash: string, text: string, judge: string): Promise<Obj> {
    this.log('sendCommit', id, sessionId, messageId, baseHash, text, judge)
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
    const q: Question = { id: u(this.seq++), member_id: id, kind, ref, snapshot: v, question, status: 'open', answer: null, saved: false, read: false }
    this.questionsRows.push(q)
    return { question: { id: q.id, context_kind: kind, context_ref: ref, question, status: 'open' } }
  }
  async note(id: string, kind: string, ref: string, verdict: string, note: string | null): Promise<Obj> {
    this.log('note', id, kind, ref, verdict, note)
    const m = this.active(id); if (!m) return { error: 'not_found' }
    const v = this.snapshot(m, kind, ref)
    if (v.error) return v
    const n = { id: u(this.seq++), target_kind: kind, target_ref: ref, verdict, note }
    this.notes.push(n)
    return { note: n }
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
    if (!this.progressRows.some((p) => p.member_id === id && p.module_key === moduleKey)) this.progressRows.push({ member_id: id, module_key: moduleKey })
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
