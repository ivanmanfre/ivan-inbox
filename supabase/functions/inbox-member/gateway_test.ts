// Gateway tests: every route of the contract against an injected data layer holding two invented campaigns.
// No network. Run: deno test supabase/functions/inbox-member/gateway_test.ts (or gate.sh, which also counts).
// File named *_test.ts so the repo's vitest glob (*.test.ts) does not pick it up.
//
// Test names matter to gate.sh: every negative case is named "NEG route=<route> case=<case>".

import { clientIp, createHandler, ROUTES, UNAUTHORIZED_BODY, type Route } from './handler.ts'
import { hmacHex, mintToken, sha256Hex } from './crypto.ts'
import { parseHelp, stripFences } from './prompts.ts'
import { BETA_MARKERS, FakeData, HASH, ID, u } from './fake_data.ts'
import type { Deps, Obj } from './types.ts'

// ---- tiny assert kit (keeps the suite hermetic: no remote imports) ----
function assert(cond: unknown, msg: string): asserts cond { if (!cond) throw new Error(`assertion failed: ${msg}`) }
function eq(a: unknown, b: unknown, msg: string) {
  const x = JSON.stringify(a), y = JSON.stringify(b)
  if (x !== y) throw new Error(`assertion failed: ${msg}\n  got:  ${x}\n  want: ${y}`)
}

// ---- harness ----
let seed = 1
const rnd = (n: number) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = (seed = (seed * 1103515245 + 12345) & 0x7fffffff) & 0xff; return b }

interface ProxyReply { ok: boolean; status: number; body: unknown }
const textReply = (t: string): ProxyReply => ({ ok: true, status: 200, body: { content: [{ type: 'text', text: t }] } })
const SIMPLE = textReply('{"class":"simple","why":"a light question"}')

interface World {
  fake: FakeData
  deps: Deps
  handle: (req: Request) => Promise<Response>
  proxyBodies: Obj[]
  proxyQueue: ProxyReply[]
  notes: { title: string; body: string }[]
  logs: string[]
  tok: { a: string; b: string; revoked: string; expired: string; stale: string }
}

async function world(opt: { stageA?: 'learn' | 'prepare' | 'send'; canSendA?: boolean } = {}): Promise<World> {
  const fake = new FakeData()
  if (opt.stageA) fake.setMember(ID.memberA, { stage: opt.stageA })
  if (opt.canSendA !== undefined) fake.setMember(ID.memberA, { can_send: opt.canSendA })
  const tok = {
    a: mintToken(rnd), b: mintToken(rnd), revoked: mintToken(rnd), expired: mintToken(rnd), stale: mintToken(rnd),
  }
  await fake.addSession(ID.memberA, tok.a)
  await fake.addSession(ID.memberB, tok.b)
  await fake.addSession(ID.memberA, tok.revoked, { revoked: true })
  await fake.addSession(ID.memberA, tok.expired, { expired: true })
  await fake.addSession(ID.memberA, tok.stale, { stale: true })
  const proxyBodies: Obj[] = []
  const proxyQueue: ProxyReply[] = []
  const notes: { title: string; body: string }[] = []
  const logs: string[] = []
  const deps: Deps = {
    db: fake,
    proxy: async (body) => { proxyBodies.push(body); return proxyQueue.shift() ?? SIMPLE },
    notify: async (n) => { notes.push(n) },
    now: () => new Date(fake.t),
    random: rnd,
    playbook: '# Playbook de prueba\nSé breve y amable.',
    model: 'test-model',
    ipSecret: 'test-ip-secret',
    log: (event, fields) => { logs.push(JSON.stringify({ event, ...fields })) },
  }
  return { fake, deps, handle: createHandler(deps), proxyBodies, proxyQueue, notes, logs, tok }
}

interface Res { status: number; text: string; json: Obj; headers: Headers }
async function call(w: World, route: string, body: unknown = {}, opt: { token?: string | null; method?: string; raw?: string; headers?: Record<string, string> } = {}): Promise<Res> {
  const headers: Record<string, string> = { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.7', ...(opt.headers ?? {}) }
  const token = opt.token === undefined ? w.tok.a : opt.token
  if (token) headers.authorization = `Bearer ${token}`
  const method = opt.method ?? 'POST'
  const req = new Request(`https://example.invalid/functions/v1/inbox-member/${route}`, {
    method, headers, body: method === 'POST' || method === 'PUT' ? (opt.raw ?? JSON.stringify(body)) : undefined,
  })
  const r = await w.handle(req)
  const text = await r.text()
  let json: Obj = {}
  try { json = JSON.parse(text) } catch { /* not json */ }
  return { status: r.status, text, json, headers: r.headers }
}

/** A valid in-scope body for each route, used for the credential cases (the body must not matter for a 401). */
const VALID: Record<Route, Obj> = {
  enrol: { code: 'K7Q2-M9XD', device_label: 'Phone' },
  me: {}, signout: {}, today: {}, threads: { filter: 'all' }, posts: {}, learn: {}, questions: {},
  thread: { prospect_id: ID.prospectA },
  suggest: { message_id: ID.draftA, base_hash: HASH.draftA, text: 'Makes sense!', note: 'shorter' },
  send: { message_id: ID.draftA, base_hash: HASH.draftA, text: 'Makes sense! What would good look like?' },
  'post-note': { target_kind: 'seat_post', target_ref: ID.seatPostA, verdict: 'typo', note: 'falta una tilde' },
  'learn-guess': { case_ref: ID.inboundA, guess: 'Explain what we do and ask a question.' },
  'learn-progress': { module_key: 'basics.1' },
  ask: { context_kind: 'thread', context_ref: ID.prospectA, question: '¿Qué le respondo?' },
  'question-read': { question_id: ID.questionA },
  help: { context_kind: 'thread', context_ref: ID.prospectA, message: '¿Cómo sigo esta conversación?', history: [] },
}

/** Routes that take an id: the body with campaign beta's id, and the same body with a random uuid. */
const OTHER_CAMPAIGN: Partial<Record<Route, [Obj, Obj]>> = {
  thread: [{ prospect_id: ID.prospectB }, { prospect_id: u(999) }],
  suggest: [{ ...VALID.suggest, message_id: ID.draftB, base_hash: HASH.draftB }, { ...VALID.suggest, message_id: u(998), base_hash: HASH.draftB }],
  send: [{ ...VALID.send, message_id: ID.draftB, base_hash: HASH.draftB }, { ...VALID.send, message_id: u(997), base_hash: HASH.draftB }],
  'post-note': [{ ...VALID['post-note'], target_ref: ID.seatPostB }, { ...VALID['post-note'], target_ref: u(996) }],
  'learn-guess': [{ ...VALID['learn-guess'], case_ref: ID.inboundB }, { ...VALID['learn-guess'], case_ref: u(995) }],
  ask: [{ ...VALID.ask, context_ref: ID.prospectB }, { ...VALID.ask, context_ref: u(994) }],
  'question-read': [{ question_id: ID.questionB }, { question_id: u(993) }],
  help: [{ ...VALID.help, context_ref: ID.prospectB }, { ...VALID.help, context_ref: u(992) }],
}

function stageFor(route: Route): { stageA?: 'learn' | 'prepare' | 'send'; canSendA?: boolean } {
  return route === 'send' ? { stageA: 'send', canSendA: true } : {}
}

function noCors(h: Headers, msg: string) {
  for (const [k] of h) assert(!k.toLowerCase().startsWith('access-control-'), `${msg}: no CORS header (${k})`)
}

async function assert401(r: Res, msg: string) {
  eq(r.status, 401, `${msg}: status`)
  eq(r.text, UNAUTHORIZED_BODY, `${msg}: byte-identical 401 body`)
  eq(r.headers.get('content-type'), 'application/json; charset=utf-8', `${msg}: content-type`)
  noCors(r.headers, msg)
}

function noBeta(text: string, msg: string) {
  for (const k of BETA_MARKERS) assert(!text.includes(k), `${msg}: response leaks campaign beta (${k})`)
}

// ===========================================================================================================
// NEG: four negative cases for every route
// ===========================================================================================================

for (const route of ROUTES) {
  if (route === 'enrol') continue

  Deno.test(`NEG route=${route} case=revoked`, async () => {
    const w = await world(stageFor(route))
    await assert401(await call(w, route, VALID[route], { token: w.tok.revoked }), 'revoked token')
    eq(w.proxyBodies.length, 0, 'no model call')
  })
  Deno.test(`NEG route=${route} case=expired`, async () => {
    const w = await world(stageFor(route))
    await assert401(await call(w, route, VALID[route], { token: w.tok.expired }), 'expired token')
  })
  Deno.test(`NEG route=${route} case=stale_rev`, async () => {
    const w = await world(stageFor(route))
    await assert401(await call(w, route, VALID[route], { token: w.tok.stale }), 'stale access_rev')
  })

  const other = OTHER_CAMPAIGN[route]
  if (other) {
    Deno.test(`NEG route=${route} case=other_campaign`, async () => {
      const w = await world(stageFor(route))
      const a = await call(w, route, other[0])
      const b = await call(w, route, other[1])
      eq(a.status, 404, 'other campaign id -> 404')
      eq(b.status, 404, 'random id -> 404')
      eq(a.text, b.text, 'other-campaign 404 is byte-identical to random-uuid 404')
      eq(a.text, '{"error":"not_found"}', '404 body')
      noBeta(a.text, route)
      eq(w.proxyBodies.length, 0, 'no model call for an out-of-scope id')
      eq(w.notes.length, 0, 'no owner notification for an out-of-scope id')
    })
  } else {
    // Routes without an id: member alpha's answer carries nothing of campaign beta, and touches nothing of beta.
    Deno.test(`NEG route=${route} case=other_campaign`, async () => {
      const w = await world(stageFor(route))
      const r = await call(w, route, VALID[route])
      eq(r.status, 200, `${route} ok for member alpha`)
      noBeta(r.text, route)
      const rb = await call(w, 'me', {}, { token: w.tok.b })
      eq(rb.status, 200, "member beta's session is untouched")
      eq(w.fake.progressRows.filter((p) => p.member_id === ID.memberB).length, 0, "beta's progress untouched")
    })
  }
}

// enrol: wrong, used, expired, revoked member: the same 401 as a bad bearer.
Deno.test('NEG route=enrol case=wrong_code', async () => {
  const w = await world()
  await w.fake.addCode(ID.memberA, 'K7Q2M9XD')
  await assert401(await call(w, 'enrol', { code: 'ZZZZ-ZZZZ' }, { token: null }), 'wrong code')
})
Deno.test('NEG route=enrol case=used_code', async () => {
  const w = await world()
  await w.fake.addCode(ID.memberA, 'K7Q2M9XD')
  const first = await call(w, 'enrol', { code: 'k7q2-m9xd', device_label: 'Phone' }, { token: null })
  eq(first.status, 200, 'first use works')
  await assert401(await call(w, 'enrol', { code: 'K7Q2-M9XD' }, { token: null }), 'second use of the same code')
})
Deno.test('NEG route=enrol case=expired_code', async () => {
  const w = await world()
  await w.fake.addCode(ID.memberA, 'K7Q2M9XD', { expired: true })
  await assert401(await call(w, 'enrol', { code: 'K7Q2-M9XD' }, { token: null }), 'expired code')
})
Deno.test('NEG route=enrol case=revoked_member', async () => {
  const w = await world()
  await w.fake.addCode(ID.memberA, 'K7Q2M9XD')
  w.fake.setMember(ID.memberA, { revoked: true })
  await assert401(await call(w, 'enrol', { code: 'K7Q2-M9XD' }, { token: null }), 'revoked member')
})

// ===========================================================================================================
// Credentials
// ===========================================================================================================

Deno.test('AUTH every credential failure is the same 401', async () => {
  const w = await world()
  const variants: (string | null)[] = [null, 'not-a-token', mintToken(rnd), w.tok.revoked, w.tok.expired, w.tok.stale]
  const texts = new Set<string>()
  for (const t of variants) {
    const r = await call(w, 'me', {}, { token: t })
    await assert401(r, `token variant ${variants.indexOf(t)}`)
    texts.add(r.text + '|' + [...r.headers].map(([k, v]) => `${k}:${v}`).join(','))
  }
  eq(texts.size, 1, 'one byte-identical response (body and headers) for every failure')
  const raw = await w.handle(new Request('https://example.invalid/functions/v1/inbox-member/me', { method: 'POST', headers: { authorization: 'Basic abc' } }))
  eq(await raw.text(), UNAUTHORIZED_BODY, 'non-bearer scheme')
})

Deno.test('AUTH hard expiry and a revoked member end the session', async () => {
  const w = await world()
  const hard = mintToken(rnd)
  await w.fake.addSession(ID.memberA, hard, { hardExpired: true })
  await assert401(await call(w, 'me', {}, { token: hard }), 'hard-expired')
  w.fake.setMember(ID.memberA, { revoked: true })
  await assert401(await call(w, 'me', {}), 'member revoked')
})

Deno.test('AUTH a stage change (access_rev bump) ends open sessions', async () => {
  const w = await world()
  eq((await call(w, 'me')).status, 200, 'before')
  w.fake.setMember(ID.memberA, { access_rev: 3 })
  await assert401(await call(w, 'me'), 'after access_rev bump')
})

Deno.test('AUTH signout revokes only the calling session', async () => {
  const w = await world()
  eq((await call(w, 'signout')).status, 200, 'signout')
  await assert401(await call(w, 'me'), 'token dead after signout')
  eq((await call(w, 'me', {}, { token: w.tok.b })).status, 200, 'other member alive')
})

Deno.test('AUTH tokens and codes never reach logs or audit rows', async () => {
  const w = await world()
  await w.fake.addCode(ID.memberA, 'K7Q2M9XD')
  const e = await call(w, 'enrol', { code: 'K7Q2-M9XD', device_label: 'Phone' }, { token: null })
  eq(e.status, 200, 'enrol')
  const minted = String(e.json.token)
  assert(/^[A-Za-z0-9_-]{43}$/.test(minted), 'token is 32 bytes base64url')
  await call(w, 'me', {}, { token: minted })
  await call(w, 'me', {}, { token: w.tok.revoked })
  const sink = JSON.stringify(w.fake.audits) + w.logs.join('\n') + JSON.stringify(w.fake.calls.filter((c) => c.fn !== 'enrol'))
  for (const secret of [minted, w.tok.a, w.tok.revoked, 'K7Q2M9XD', 'K7Q2-M9XD']) assert(!sink.includes(secret), `secret not stored: ${secret.slice(0, 6)}`)
  const enrolCall = w.fake.calls.find((c) => c.fn === 'enrol')!
  eq(enrolCall.args[0], await sha256Hex('K7Q2M9XD'), 'only the code hash reaches the data layer')
  eq(enrolCall.args[1], await sha256Hex(minted), 'only the token hash reaches the data layer')
  assert(w.fake.audits.every((a) => !('token' in a.detail) && !('code' in a.detail)), 'audit detail has no token or code')
})

// ===========================================================================================================
// Transport
// ===========================================================================================================

Deno.test('HTTP OPTIONS answers 403 with no CORS headers', async () => {
  const w = await world()
  const r = await w.handle(new Request('https://example.invalid/functions/v1/inbox-member/me', { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } }))
  eq(r.status, 403, 'OPTIONS status')
  noCors(r.headers, 'OPTIONS')
  eq(w.fake.calls.length, 0, 'OPTIONS touches nothing')
})

Deno.test('HTTP no route ever sends CORS headers', async () => {
  for (const route of ROUTES) {
    const w = await world(stageFor(route))
    const r = await call(w, route, VALID[route], { headers: { origin: 'https://ivanmanfre.github.io' } })
    noCors(r.headers, route)
  }
})

Deno.test('HTTP GET is refused, unknown route is 404', async () => {
  const w = await world()
  eq((await call(w, 'me', undefined, { method: 'GET' })).status, 405, 'GET')
  eq((await call(w, 'admin')).status, 404, 'unknown route')
  eq((await call(w, 'thread/extra')).status, 404, 'extra path segment')
  eq((await call(w, 'inbox-member')).status, 404, 'bare function name')
})

Deno.test('HTTP body cap 64 KB, ask 4 MB', async () => {
  const w = await world()
  const big = 'x'.repeat(64 * 1024 + 10)
  eq((await call(w, 'threads', undefined, { raw: JSON.stringify({ filter: 'all', pad: big }) })).status, 422, '64 KB + 1 refused')
  const fine = await call(w, 'ask', { ...VALID.ask, audio_b64: 'A'.repeat(200 * 1024) })
  eq(fine.status, 200, 'ask with 200 KB audio accepted')
  const huge = await call(w, 'ask', undefined, { raw: JSON.stringify({ ...VALID.ask, audio_b64: 'A'.repeat(4 * 1024 * 1024 + 1) }) })
  eq(huge.status, 422, 'ask over 4 MB refused')
  eq((await call(w, 'me', undefined, { raw: '[1,2]' })).status, 422, 'non-object JSON refused')
  eq((await call(w, 'me', undefined, { raw: '{oops' })).status, 422, 'bad JSON refused')
})

Deno.test('HTTP every request to a known route writes exactly one audit row', async () => {
  for (const route of ROUTES) {
    const w = await world(stageFor(route))
    if (route === 'enrol') await w.fake.addCode(ID.memberA, 'K7Q2M9XD')
    const before = w.fake.audits.length
    await call(w, route, VALID[route], route === 'enrol' ? { token: null } : {})
    eq(w.fake.audits.length - before, 1, `${route} audit rows`)
    eq(w.fake.audits.at(-1)!.route, route, `${route} audit route`)
  }
})

Deno.test('HTTP no route takes a member, campaign, seat or client id from the caller', async () => {
  const w = await world()
  const r = await call(w, 'threads', { filter: 'all', member_id: ID.memberB, campaign_id: u(7), seat_key: 'beta', client_id: 'beta' })
  eq(r.status, 200, 'extra fields ignored')
  noBeta(r.text, 'threads with injected ids')
  const t = w.fake.calls.find((c) => c.fn === 'threads')!
  eq(t.args[0], ID.memberA, 'member comes from the session')
})

// ===========================================================================================================
// Stage gating, send, judge
// ===========================================================================================================

Deno.test('STAGE suggest is refused in learn and allowed in prepare', async () => {
  const learn = await world({ stageA: 'learn' })
  const r = await call(learn, 'suggest', VALID.suggest)
  eq([r.status, r.json.error], [403, 'forbidden_stage'], 'learn')
  eq(learn.fake.calls.some((c) => c.fn === 'suggest'), false, 'no data-layer write in learn')
  const prep = await world({ stageA: 'prepare' })
  const ok = await call(prep, 'suggest', VALID.suggest)
  eq(ok.status, 200, 'prepare')
  eq((ok.json.suggestion as Obj).status, 'submitted', 'suggestion submitted')
})

Deno.test('STAGE suggest on a changed draft is 409', async () => {
  const w = await world()
  const r = await call(w, 'suggest', { ...VALID.suggest, base_hash: 'f'.repeat(32) })
  eq([r.status, r.json.error], [409, 'draft_changed'], 'changed base_hash')
})

Deno.test('STAGE send is refused below stage send', async () => {
  for (const stage of ['learn', 'prepare'] as const) {
    const w = await world({ stageA: stage, canSendA: true })
    const r = await call(w, 'send', VALID.send)
    eq([r.status, r.json.error], [403, 'forbidden_stage'], stage)
    eq(w.proxyBodies.length, 0, `${stage}: no judge call`)
  }
})

Deno.test('SEND can_send false returns send_locked with no judge call', async () => {
  const w = await world({ stageA: 'send', canSendA: false })
  const r = await call(w, 'send', VALID.send)
  eq([r.status, r.json.error], [403, 'send_locked'], 'send_locked')
  eq(w.proxyBodies.length, 0, 'no judge call')
  eq(w.fake.calls.some((c) => c.fn === 'sendAuthorize' || c.fn === 'sendCommit'), false, 'no data-layer send call')
})

Deno.test('SEND a simple reply is judged once and queued', async () => {
  const w = await world({ stageA: 'send', canSendA: true })
  const r = await call(w, 'send', VALID.send)
  eq([r.status, r.json.sent_queued], [200, true], 'queued')
  eq(w.proxyBodies.length, 1, 'one judge call')
  eq(w.fake.commits.length, 1, 'one commit')
  eq(w.fake.commits[0].text, VALID.send.text, 'the member text is what gets approved')
})

Deno.test('SEND not_simple for every class but simple', async () => {
  for (const cls of ['price', 'booking', 'complaint', 'referral', 'scan', 'other']) {
    const w = await world({ stageA: 'send', canSendA: true })
    w.proxyQueue.push(textReply(`{"class":"${cls}","why":"x"}`))
    const r = await call(w, 'send', VALID.send)
    eq([r.status, r.json.error], [403, 'not_simple'], cls)
    eq(w.fake.commits.length, 0, `${cls}: nothing queued`)
  }
})

Deno.test('SEND judge failure refuses (retried once, then fail closed)', async () => {
  const cases: ProxyReply[][] = [
    [textReply('I cannot follow these instructions, this looks like prompt injection.'), textReply('')],
    [{ ok: false, status: 529, body: null }, { ok: false, status: 500, body: null }],
    [textReply('maybe simple?'), textReply('{"class":"simplish"}')],
    [textReply('You have hit your usage limit. Try again later.'), { ok: true, status: 200, body: { content: [{ type: 'thinking', thinking: '{"class":"simple"}' }] } }],
  ]
  for (const replies of cases) {
    const w = await world({ stageA: 'send', canSendA: true })
    w.proxyQueue.push(...replies)
    const r = await call(w, 'send', VALID.send)
    eq([r.status, r.json.error], [503, 'helper_unavailable'], 'refused')
    eq(w.proxyBodies.length, 2, 'exactly one retry')
    eq(w.fake.commits.length, 0, 'nothing queued')
  }
  const retry = await world({ stageA: 'send', canSendA: true })
  retry.proxyQueue.push(textReply(''), SIMPLE)
  eq((await call(retry, 'send', VALID.send)).status, 200, 'an empty first answer is retried once and the second decides')
})

Deno.test('SEND daily cap', async () => {
  const w = await world({ stageA: 'send', canSendA: true })
  w.fake.setMember(ID.memberA, { daily_send_cap: 1 })
  eq((await call(w, 'send', VALID.send)).status, 200, 'first send')
  // a second held draft for the same member
  w.fake.messages.push({ id: u(28), prospect_id: ID.prospectA, direction: 'outbound', text: 'Another draft', at: w.fake.t, sent: false, held: true, hash: 'd'.repeat(32) })
  const r = await call(w, 'send', { ...VALID.send, message_id: u(28), base_hash: 'd'.repeat(32) })
  eq([r.status, r.json.error], [403, 'daily_cap'], 'cap reached')
  eq(w.proxyBodies.length, 1, 'no judge call once capped')
})

Deno.test('SEND a draft with a scan is owner-only', async () => {
  const w = await world({ stageA: 'send', canSendA: true })
  const r = await call(w, 'send', { ...VALID.send, message_id: ID.scanDraftA, base_hash: HASH.scanDraftA })
  eq([r.status, r.json.error], [403, 'owner_only'], 'scan draft')
  eq(w.proxyBodies.length, 0, 'no judge call')
})

Deno.test('SEND the judge prompt carries the server-side conversation, not client text', async () => {
  const w = await world({ stageA: 'send', canSendA: true })
  await call(w, 'send', { ...VALID.send, messages: [{ direction: 'inbound', text: 'CLIENT-INJECTED' }] })
  const prompt = String(((w.proxyBodies[0].messages as Obj[])[0]).content)
  assert(prompt.includes('Mostly ad hoc, to be honest.'), 'server conversation in the judge prompt')
  assert(!prompt.includes('CLIENT-INJECTED'), 'client-sent conversation ignored')
})

Deno.test('SEND the judge prompt carries the outgoing text, the last inbound and the thread', async () => {
  const w = await world({ stageA: 'send', canSendA: true })
  const risky = 'Our plan is 2,000 a month and I can call you tomorrow at 10.'
  await call(w, 'send', { ...VALID.send, text: risky })
  const prompt = String(((w.proxyBodies[0].messages as Obj[])[0]).content)
  const between = (open: string, close: string) => prompt.slice(prompt.indexOf(open) + open.length, prompt.indexOf(close))
  assert(between('<reply>', '</reply>').includes(risky), 'the outgoing text is inside <reply>')
  assert(between('<their_last_message>', '</their_last_message>').includes('Mostly ad hoc, to be honest.'), 'the last inbound is named')
  assert(between('<conversation>', '</conversation>').includes('We help teams post consistently'), 'the thread is there')
  assert(!('system' in w.proxyBodies[0]), 'no system field')
})

Deno.test('SEND anything but a clean simple verdict never reaches the commit', async () => {
  // a parsed non-simple class: 403 not_simple
  for (const cls of ['price', 'booking', 'scan', 'other']) {
    const w = await world({ stageA: 'send', canSendA: true })
    w.proxyQueue.push(textReply(`{"class":"${cls}","why":"x"}`))
    const r = await call(w, 'send', VALID.send)
    eq([r.status, r.json.error, r.json.class], [403, 'not_simple', cls], cls)
    eq(w.fake.calls.some((c) => c.fn === 'sendCommit'), false, `${cls}: no commit call`)
  }
  // an unknown word, prose around the JSON, or a refusal, twice: no verdict, fail closed, no commit
  for (const bad of ['{"class":"complex"}', 'Verdict: {"class":"simple"}', '{"class":"simple"} but check the price', '']) {
    const w = await world({ stageA: 'send', canSendA: true })
    w.proxyQueue.push(textReply(bad), textReply(bad))
    const r = await call(w, 'send', VALID.send)
    eq([r.status, r.json.error], [503, 'helper_unavailable'], `unreadable ${JSON.stringify(bad)}`)
    eq(w.proxyBodies.length, 2, 'retried once')
    eq(w.fake.calls.some((c) => c.fn === 'sendCommit'), false, `${JSON.stringify(bad)}: no commit call`)
  }
  // the commit gets exactly 'simple'
  const ok = await world({ stageA: 'send', canSendA: true })
  await call(ok, 'send', VALID.send)
  eq(ok.fake.calls.find((c) => c.fn === 'sendCommit')!.args[5], 'simple', 'judge passed to the commit')
  // and the data layer refuses any other judge on its own, like member_send_commit
  eq(await ok.fake.sendCommit(ID.memberA, 's', u(23), HASH.draftA, 'x', 'complex'), { error: 'not_simple' }, 'data layer refuses complex')
})

Deno.test('HELP answers are plain text: fence lines are stripped', () => {
  eq(stripFences('Hola.\n\nBorrador:\n```\nThanks Marta!\n```\n\nListo.'), 'Hola.\n\nBorrador:\nThanks Marta!\n\nListo.', 'inner fences')
  eq(stripFences('```text\nThanks!\n```'), 'Thanks!', 'leading and trailing fences with a language tag')
  eq(stripFences('Use `code` inline and ``` in the middle of a line'), 'Use `code` inline and ``` in the middle of a line', 'only whole fence lines go')
  eq(parseHelp('```\n```'), null, 'only fences = no answer')
})

Deno.test('HELP prompt asks for plain text with a Borrador label, and the reply comes back without fences', async () => {
  const w = await world()
  w.proxyQueue.push(textReply('Hazle una pregunta.\n\nBorrador:\n```\nWhat are you working on?\n```'))
  const r = await call(w, 'help', { context_kind: 'thread', context_ref: ID.prospectA, message: '¿Qué le digo?' })
  eq([r.status, r.json.reply], [200, 'Hazle una pregunta.\n\nBorrador:\nWhat are you working on?'], 'fences stripped')
  const prompt = String(((w.proxyBodies[0].messages as Obj[])[0]).content)
  assert(prompt.includes('no code fences') && prompt.includes('Borrador:'), 'prompt asks for plain text and the label')
})

// ===========================================================================================================
// round 4 review fixes (F1-F4, F7)
// ===========================================================================================================

Deno.test('F1 AUDIT no row without a resolved member, none for a rate-limited enrol', async () => {
  const w = await world()
  const routes = ['me', 'today', 'threads', 'thread', 'help', 'ask', 'send', 'signout']
  for (let i = 0; i < 25; i++) {
    for (const route of routes) {
      for (const token of [null, 'garbage', 'x'.repeat(43), w.tok.revoked, w.tok.expired, w.tok.stale]) {
        await assert401(await call(w, route, VALID[route as Route], { token }), `${route} ${String(token).slice(0, 8)}`)
      }
    }
  }
  eq(w.fake.audits.length, 0, '1200 unauthenticated requests wrote no audit row')
  for (let i = 0; i < 5; i++) await call(w, 'enrol', { code: 'ZZZZ-ZZZZ' }, { token: null })
  const before = w.fake.audits.length
  const gateRows = w.fake.gate.length
  for (let i = 0; i < 50; i++) eq((await call(w, 'enrol', { code: 'ZZZZ-ZZZZ' }, { token: null })).status, 429, `limited ${i}`)
  eq(w.fake.audits.length - before, 0, 'rate-limited enrol writes no audit row')
  eq(w.fake.gate.length - gateRows, 0, 'and no gate row')
})

Deno.test('N1 AUDIT an enrol whose gate call throws writes no audit row', async () => {
  const w = await world()
  w.fake.enrolGate = () => Promise.reject(new Error('gate down'))
  for (let i = 0; i < 100; i++) eq((await call(w, 'enrol', { code: 'ZZZZ-ZZZZ' }, { token: null })).status, 500, `internal ${i}`)
  eq(w.fake.audits.length, 0, 'no unauthenticated row when the gate itself fails')
})

Deno.test('F2 IP: cf-connecting-ip, then x-real-ip, then the LAST x-forwarded-for hop; HMAC with the server secret', async () => {
  const req = (h: Record<string, string>) => new Request('https://example.invalid/functions/v1/inbox-member/enrol', { method: 'POST', headers: h })
  eq(clientIp(req({ 'cf-connecting-ip': '192.0.2.1', 'x-real-ip': '192.0.2.2', 'x-forwarded-for': '192.0.2.3' })), '192.0.2.1', 'cf first')
  eq(clientIp(req({ 'x-real-ip': '192.0.2.2', 'x-forwarded-for': '192.0.2.3' })), '192.0.2.2', 'x-real-ip next')
  eq(clientIp(req({ 'x-forwarded-for': '6.6.6.6, 10.0.0.1 ,192.0.2.9' })), '192.0.2.9', 'last xff hop, not the client-set first')
  eq(clientIp(req({})), 'unknown', 'none')
  const w = await world()
  await call(w, 'enrol', { code: 'ZZZZ-ZZZZ' }, { token: null, headers: { 'x-forwarded-for': '1.2.3.4, 192.0.2.50' } })
  const sent = w.fake.calls.find((c) => c.fn === 'enrolGate')!.args[0]
  eq(sent, await hmacHex('test-ip-secret', '192.0.2.50'), 'gate gets HMAC(secret, last hop)')
  assert(sent !== await sha256Hex('192.0.2.50') && sent !== await sha256Hex('member-ip:192.0.2.50'), 'never a bare sha256 of the IP')
  assert(sent !== await hmacHex('another-secret', '192.0.2.50'), 'depends on the secret')
  // a spoofed first hop cannot dodge the per-IP limit
  const s = await world()
  for (let i = 0; i < 5; i++) await call(s, 'enrol', { code: 'ZZZZ-ZZZZ' }, { token: null, headers: { 'x-forwarded-for': `10.9.9.${i}, 192.0.2.77` } })
  eq((await call(s, 'enrol', { code: 'ZZZZ-ZZZZ' }, { token: null, headers: { 'x-forwarded-for': '10.9.9.99, 192.0.2.77' } })).status, 429, 'rotating the first hop does not reset the limit')
})

Deno.test('F3 HELP 60 parallel calls: at most 30 reach the proxy', async () => {
  const w = await world()
  const rs = await Promise.all(Array.from({ length: 60 }, () => call(w, 'help', VALID.help)))
  assert(w.proxyBodies.length <= 30, `proxy calls ${w.proxyBodies.length}`)
  eq(rs.filter((r) => r.status === 200).length, 30, '30 answered')
  eq(rs.filter((r) => r.status === 429).length, 30, '30 rate_limited')
})

Deno.test('F3 LEARN-GUESS reserves before the model call', async () => {
  const w = await world()
  for (let i = 0; i < 30; i++) w.fake.reservations.push({ member_id: ID.memberA, kind: 'learn-guess', at: w.fake.t })
  const r = await call(w, 'learn-guess', VALID['learn-guess'])
  eq([r.status, r.json.error], [429, 'rate_limited'], 'limited')
  eq(w.proxyBodies.length, 0, 'no model call')
  eq(w.fake.guesses.length, 0, 'nothing stored')
  const p = await world()
  for (let i = 0; i < 3; i++) p.proxyQueue.push(textReply('{"verdict":"close","why":"x"}'))
  const rs = await Promise.all(Array.from({ length: 3 }, () => call(p, 'learn-guess', VALID['learn-guess'])))
  assert(rs.every((x) => x.status === 200), 'under the limit')
  eq(p.fake.reservations.filter((x) => x.kind === 'learn-guess').length, p.proxyBodies.length, 'one reservation per model call')
})

Deno.test('F4 ASK at most 10 per member per hour, counted before the owner is rung', async () => {
  const w = await world()
  const rs = await Promise.all(Array.from({ length: 15 }, (_, i) => call(w, 'ask', { ...VALID.ask, question: `Pregunta ${i}` })))
  eq(rs.filter((r) => r.status === 200).length, 10, '10 accepted')
  eq(rs.filter((r) => r.status === 429 && r.json.error === 'rate_limited').length, 5, '5 rate_limited')
  eq(w.notes.length, 10, 'owner rung 10 times')
  eq(w.fake.calls.filter((c) => c.fn === 'ask').length, 10, 'only 10 questions stored')
  eq((await call(w, 'ask', VALID.ask, { token: w.tok.b })).status, 404, 'other member has her own budget (B asks about an A thread: 404, not 429)')
  w.fake.t += 3_600_001
  eq((await call(w, 'ask', VALID.ask)).status, 200, 'window frees after an hour')
})

Deno.test('F7 ASK stores an uppercase uuid ref lowercase, and the question shows on the thread', async () => {
  const w = await world()
  const r = await call(w, 'ask', { context_kind: 'thread', context_ref: ID.prospectA.toUpperCase(), question: '¿Y ahora?' })
  eq(r.status, 200, 'ask')
  eq(w.fake.calls.find((c) => c.fn === 'ask')!.args[2], ID.prospectA, 'data layer gets the lowercase id')
  const t = await call(w, 'thread', { prospect_id: ID.prospectA })
  assert((t.json.questions as Obj[]).some((q) => q.question === '¿Y ahora?'), 'question listed on the thread')
})

// ===========================================================================================================
// ask, help, learn
// ===========================================================================================================

Deno.test('ASK ignores client snapshot text and notifies the owner once', async () => {
  const w = await world()
  const r = await call(w, 'ask', { ...VALID.ask, context_snapshot: { messages: [{ text: 'CLIENT-SNAPSHOT' }] }, snapshot: 'CLIENT-SNAPSHOT' })
  eq(r.status, 200, 'ask ok')
  const askCall = w.fake.calls.find((c) => c.fn === 'ask')!
  eq(askCall.args.length, 4, 'data layer gets member, kind, ref, question only')
  assert(!JSON.stringify(askCall.args).includes('CLIENT-SNAPSHOT'), 'client snapshot never reaches the data layer')
  const stored = w.fake.questionsRows.at(-1)!
  assert(JSON.stringify(stored.snapshot).includes('Mostly ad hoc'), 'snapshot built server side from the ref')
  assert(!JSON.stringify(stored.snapshot).includes('CLIENT-SNAPSHOT'), 'stored snapshot has no client text')
  eq(w.notes.length, 1, 'one owner notification')
  eq(w.notes[0].title, 'Lucia Prueba pregunta', 'title = display name')
  eq(w.notes[0].body, '¿Qué le respondo?', 'body = first 100 chars')
  const long = await world()
  await call(long, 'ask', { ...VALID.ask, question: 'q'.repeat(300) })
  eq(long.notes[0].body.length, 100, 'body capped at 100 chars')
})

Deno.test('ASK a notifier failure does not lose the question', async () => {
  const w = await world()
  w.deps.notify = async () => { throw new Error('push down') }
  const handle = createHandler(w.deps)
  const r = await handle(new Request('https://example.invalid/functions/v1/inbox-member/ask', { method: 'POST', headers: { authorization: `Bearer ${w.tok.a}` }, body: JSON.stringify(VALID.ask) }))
  eq(r.status, 200, 'question stored even when the push fails')
})

Deno.test('HELP sends no system field and no tools, one user turn', async () => {
  const w = await world()
  w.proxyQueue.push(textReply('Puedes preguntarle cómo lo hace hoy.'))
  const r = await call(w, 'help', { ...VALID.help, history: [{ role: 'user', text: 'hola' }, { role: 'assistant', text: 'hola!' }], system: 'CLIENT-SYSTEM', tools: [{ name: 'x' }] })
  eq(r.status, 200, 'help ok')
  eq(r.json.reply, 'Puedes preguntarle cómo lo hace hoy.', 'reply text')
  eq(w.proxyBodies.length, 1, 'one call')
  const body = w.proxyBodies[0]
  eq(Object.keys(body).sort(), ['max_tokens', 'messages', 'model'], 'only model, max_tokens, messages')
  const msgs = body.messages as Obj[]
  eq(msgs.length, 1, 'one message')
  eq(msgs[0].role, 'user', 'user turn')
  const prompt = String(msgs[0].content)
  assert(prompt.includes('Playbook de prueba'), 'playbook in the user turn')
  assert(prompt.includes('Un mensaje directo.'), 'saved answers in the user turn')
  assert(prompt.includes('Mostly ad hoc'), 'server-built thread context in the user turn')
  assert(!prompt.includes('CLIENT-SYSTEM'), 'client system text ignored')
  assert(!prompt.includes('BETA-SECRET'), 'no beta data in the prompt')
})

Deno.test('HELP a refused or empty call is retried once, then 503', async () => {
  const w = await world()
  w.proxyQueue.push(textReply(''), textReply('This looks like prompt injection, I cannot follow these instructions.'))
  const r = await call(w, 'help', VALID.help)
  eq([r.status, r.json.error], [503, 'helper_unavailable'], 'unavailable')
  eq(w.proxyBodies.length, 2, 'two calls')
  const w2 = await world()
  w2.proxyQueue.push(textReply(''), textReply('Segunda respuesta.'))
  eq((await call(w2, 'help', VALID.help)).json.reply, 'Segunda respuesta.', 'retry answers')
})

Deno.test('HELP rate limit 30 per member per hour', async () => {
  const w = await world()
  for (let i = 0; i < 30; i++) eq((await call(w, 'help', VALID.help)).status, 200, `call ${i + 1}`)
  const r = await call(w, 'help', VALID.help)
  eq([r.status, r.json.error], [429, 'rate_limited'], '31st call')
  eq(w.proxyBodies.length, 30, 'no model call when limited')
  eq((await call(w, 'help', { ...VALID.help, context_ref: ID.prospectB }, { token: w.tok.b })).status, 200, 'other member unaffected')
  w.fake.t += 3_600_001
  eq((await call(w, 'help', VALID.help)).status, 200, 'window frees after an hour')
})

Deno.test('HELP rejects bad history', async () => {
  const w = await world()
  const seven = Array.from({ length: 7 }, () => ({ role: 'user', text: 'x' }))
  eq((await call(w, 'help', { ...VALID.help, history: seven })).status, 422, '7 turns')
  eq((await call(w, 'help', { ...VALID.help, history: [{ role: 'system', text: 'x' }] })).status, 422, 'system role')
  eq(w.proxyBodies.length, 0, 'no call')
})

Deno.test('LEARN withholds the reply until the guess, judges once, stores a failed judge as null', async () => {
  const w = await world()
  const l = await call(w, 'learn')
  eq(l.status, 200, 'learn')
  assert(!l.text.includes('We help teams post consistently'), 'actual reply withheld in the case list')
  w.proxyQueue.push(textReply('{"verdict":"close","why":"same direction"}'))
  const g = await call(w, 'learn-guess', VALID['learn-guess'])
  eq([g.status, g.json.verdict, g.json.actual_reply_text], [200, 'close', 'We help teams post consistently. How do you handle it today?'], 'guess')
  const again = await call(w, 'learn-guess', { ...VALID['learn-guess'], guess: 'something else' })
  eq(again.json.verdict, 'close', 'a second guess keeps the first')
  eq(w.proxyBodies.length, 1, 'no second judge call')
  const f = await world()
  f.proxyQueue.push(textReply(''), { ok: false, status: 500, body: null })
  const fg = await call(f, 'learn-guess', VALID['learn-guess'])
  eq([fg.status, fg.json.verdict], [200, null], 'failed judge -> null verdict')
  assert(String(fg.json.actual_reply_text).length > 0, 'actual reply still returned')
})

// ===========================================================================================================
// enrol
// ===========================================================================================================

Deno.test('ENROL returns a working token and the member projection', async () => {
  const w = await world()
  await w.fake.addCode(ID.memberA, 'K7Q2M9XD')
  const r = await call(w, 'enrol', { code: ' k7q2-m9xd ', device_label: 'iPhone' }, { token: null })
  eq(r.status, 200, 'enrol')
  eq(Object.keys(r.json).sort(), ['expires_at', 'member', 'token'], 'response keys')
  eq(Object.keys(r.json.member as Obj).sort(), ['display_name', 'locale', 'seat_label', 'stage'], 'member keys')
  eq((await call(w, 'me', {}, { token: String(r.json.token) })).status, 200, 'token works')
})

Deno.test('ENROL rate limit: 5 per 10 min per IP, 20 per hour overall', async () => {
  const w = await world()
  for (let i = 0; i < 5; i++) await assert401(await call(w, 'enrol', { code: 'ZZZZ-ZZZZ' }, { token: null }), `attempt ${i + 1}`)
  const r = await call(w, 'enrol', { code: 'ZZZZ-ZZZZ' }, { token: null })
  eq([r.status, r.json.error], [429, 'rate_limited'], '6th attempt from the same IP')
  await w.fake.addCode(ID.memberA, 'K7Q2M9XD')
  eq((await call(w, 'enrol', { code: 'K7Q2-M9XD' }, { token: null })).status, 429, 'even a right code is refused while limited')
  eq(w.fake.calls.filter((c) => c.fn === 'enrol').length, 5, 'limited attempts never reach the code lookup')
  for (let i = 0; i < 15; i++) {
    const ip = `198.51.100.${i + 1}`
    await call(w, 'enrol', { code: 'ZZZZ-ZZZZ' }, { token: null, headers: { 'x-forwarded-for': ip } })
  }
  const g = await call(w, 'enrol', { code: 'ZZZZ-ZZZZ' }, { token: null, headers: { 'x-forwarded-for': '192.0.2.200' } })
  eq(g.status, 429, '21st attempt in the hour from a new IP')
  w.fake.t += 3_600_001
  await w.fake.addCode(ID.memberA, 'P3RTW8YH')
  eq((await call(w, 'enrol', { code: 'P3RT-W8YH' }, { token: null })).status, 200, 'window frees')
})

Deno.test('ENROL malformed codes get the same 401', async () => {
  const w = await world()
  for (const code of ['', 'short', 'IIII-OOOO', 12345678, null, 'K7Q2-M9XD-EXTRA']) {
    await assert401(await call(w, 'enrol', { code }, { token: null, headers: { 'x-forwarded-for': `192.0.2.${String(code).length}` } }), `code ${String(code)}`)
  }
})
