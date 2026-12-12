// Types shared by the member gateway's handler, its live wiring and its tests.
// The handler never touches the network: everything outside it arrives through `Deps`.

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json }
export type Obj = { [k: string]: Json }
export type RateKind = 'help' | 'learn-guess' | 'ask'

/** The member row as member_session / member_enrol project it. Never carries a token or a code. */
export interface MemberCtx {
  member_id: string
  session_id: string
  display_name: string
  seat_key: string
  seat_label: string
  stage: 'learn' | 'prepare' | 'send'
  can_send: boolean
  locale: string
  access_rev: number
  daily_send_cap: number
}

export interface EnrolResult {
  session_id: string
  expires_at: string
  member: Omit<MemberCtx, 'session_id'>
}

export interface AuditRow {
  member_id: string | null
  session_id: string | null
  route: string
  outcome: string
  detail: Obj
}

/**
 * The data layer. Each method is exactly one fixed `member_*` SQL function (see live.ts for the name map).
 * Scoping lives in SQL: every method gets the member id the gateway resolved from the session, never an id the
 * caller chose. A null from a reader means "outside this member's scope or not there" and becomes 404 (or 401 for
 * the member-level readers). Writers return {"error": code} or a result object.
 */
export interface MemberData {
  session(tokenHash: string): Promise<MemberCtx | null>
  enrolGate(ipHash: string): Promise<boolean>
  enrol(codeHash: string, tokenHash: string, device: string | null): Promise<EnrolResult | null>
  signout(sessionId: string): Promise<Obj>
  audit(row: AuditRow): Promise<void>
  /** Atomic per-member hourly reservation (member_rate_reserve): help 30, learn-guess 30, ask 10. */
  reserve(memberId: string, kind: RateKind): Promise<boolean>

  today(memberId: string): Promise<Obj | null>
  threads(memberId: string, filter: 'all' | 'waiting', cursor: string | null): Promise<Obj | null>
  thread(memberId: string, prospectId: string): Promise<Obj | null>
  learnCases(memberId: string): Promise<Obj | null>
  learnCase(memberId: string, caseRef: string): Promise<Obj | null>
  seatPosts(memberId: string): Promise<Json[] | null>
  contentDrafts(memberId: string): Promise<Json[] | null>
  questions(memberId: string): Promise<Obj | null>
  helpContext(memberId: string, kind: string, ref: string | null): Promise<Obj | null>

  suggest(memberId: string, messageId: string, baseHash: string, text: string, note: string | null): Promise<Obj>
  sendAuthorize(memberId: string, messageId: string, baseHash: string): Promise<Obj>
  sendCommit(memberId: string, sessionId: string, messageId: string, baseHash: string, text: string, judge: string): Promise<Obj>
  ask(memberId: string, kind: string, ref: string | null, question: string): Promise<Obj>
  note(memberId: string, kind: string, ref: string, verdict: string, note: string | null): Promise<Obj>
  guess(memberId: string, caseRef: string, guess: string, verdict: string | null): Promise<Obj>
  progress(memberId: string, moduleKey: string): Promise<Obj>
  questionRead(memberId: string, questionId: string): Promise<Obj>
}

/** One raw POST to the Railway proxy's /v1/messages. The handler builds the body; tests record it. */
export type ProxyPost = (body: Obj) => Promise<{ ok: boolean; status: number; body: unknown }>

/** One owner notification (family member_question). */
export type Notifier = (n: { title: string; body: string }) => Promise<void>

export interface Deps {
  db: MemberData
  proxy: ProxyPost
  notify: Notifier
  now: () => Date
  random: (n: number) => Uint8Array
  playbook: string
  model: string
  /** HMAC key for the enrol IP hash, derived from the service key (never stored, never logged). */
  ipSecret: string
  /** Structured log line. Never receives a token, a code, a question or thread text. */
  log: (event: string, fields: Record<string, string | number | boolean | null>) => void
}
