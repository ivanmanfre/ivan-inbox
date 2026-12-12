// Local dev server for simulator screenshots. NOT part of the function: index.ts never imports it (a gateway test
// checks that), it talks to no database, no proxy and no notifier, and it refuses to start unless MEMBER_DEV=1.
//
//   MEMBER_DEV=1 MEMBER_DEV_STAGE=prepare MEMBER_DEV_CAN_SEND=0 deno run --allow-net --allow-env dev_server.ts
//
// Serves the REAL handler (handler.ts) on http://127.0.0.1:8787/functions/v1/inbox-member/<route> over the in-memory
// data layer (fake_data.ts), seeded below with invented people and texts. The enrol code DEMO-CODE works every
// time, in dev only. The model is faked: the send judge answers `simple` for one thread and `price` for another
// (picked by thread, see fakeProxy), the learn verdict answers `close`, the helper answers in Spanish.

import { normalizeCode } from './crypto.ts'
import { FakeData, type Msg, type Question, type SeatPost, type Suggestion, u } from './fake_data.ts'
import { createHandler } from './handler.ts'
import { helpPrompt, judgePrompt, learnPrompt } from './prompts.ts'
import type { EnrolResult, Obj } from './types.ts'

const PORT = 8787
const HOST = '127.0.0.1'
/** What the member types. Normalises to DEMOCODE, which is outside the real code alphabet (no O), so the dev server
 * swaps it for DEV_CODE before the real handler sees it. No real code can ever be DEMO-CODE. */
const DEMO_CODE = 'DEMOCODE'
const DEV_CODE = 'DEVXC9DE'

const day = 86_400_000
const hour = 3_600_000

/** The ids the seed uses (all invented). */
export const DEV = {
  member: u(0xd01),
  marta: u(0xd11), daniel: u(0xd12), kofi: u(0xd13), elena: u(0xd14), tom: u(0xd15), ines: u(0xd16),
  draftMarta: u(0xd21), draftDaniel: u(0xd22), sentElena: u(0xd23),
  suggestionMarta: u(0xd31), suggestionElena: u(0xd32),
  qOpen: u(0xd41), qAnswered: u(0xd42), qSaved: u(0xd43),
} as const

/** The data layer with dev-only enrolment: the gate always passes and DEMO-CODE never gets used up. */
export class DevData extends FakeData {
  override async enrolGate(_ip: string): Promise<boolean> {
    this.log('enrolGate')
    return true
  }
  override async enrol(codeHash: string, tokenHash: string, device: string | null): Promise<EnrolResult | null> {
    const r = await super.enrol(codeHash, tokenHash, device)
    for (const c of this.codes) c.used = false
    return r
  }
}

export async function seed(stage: 'learn' | 'prepare' | 'send', canSend: boolean): Promise<DevData> {
  const f = new DevData()
  const t = Date.now()
  f.t = t
  f.members.clear()
  f.sessions = []; f.codes = []; f.prospects = []; f.messages = []; f.seatPostsRows = []; f.contentRows = []
  f.questionsRows = []; f.suggestions = []; f.notes = []; f.guesses = []; f.progressRows = []; f.commits = []

  f.members.set(DEV.member, {
    id: DEV.member, display_name: 'Sofia Ejemplo', seat: 'alpha', stage, can_send: canSend, daily_send_cap: 3,
    locale: 'es', access_rev: 1, revoked: false,
  })
  await f.addCode(DEV.member, DEV_CODE)

  const p = (id: string, name: string, company: string, headline: string) =>
    f.prospects.push({ id, seat: 'alpha', name, company, headline, linkedin_url: `https://www.linkedin.com/in/${name.toLowerCase().replace(' ', '-')}-example` })
  p(DEV.marta, 'Marta Inventada', 'Estudio Ficticio', 'Founder, Estudio Ficticio (brand design for SaaS)')
  p(DEV.daniel, 'Daniel Ejemplar', 'Pixel Ficticio', 'Co-founder, Pixel Ficticio')
  p(DEV.kofi, 'Kofi Prueba', 'Ejemplo Growth Partners', 'Managing Director, Ejemplo Growth Partners')
  p(DEV.elena, 'Elena Muestra', 'Muestra Creative', 'Owner, Muestra Creative')
  p(DEV.tom, 'Tom Ficticio', 'Ficticio Studio', 'Founder, Ficticio Studio')
  p(DEV.ines, 'Ines Ejemplo', 'Ejemplo Content Co', 'CEO, Ejemplo Content Co')

  let n = 0xe00
  const m = (prospect: string, direction: 'inbound' | 'outbound', text: string, ago: number, extra: Partial<Msg> = {}) =>
    f.messages.push({ id: extra.id ?? u(n++), prospect_id: prospect, direction, text, at: t - ago, sent: true, held: false, ...extra })

  // 1-3: waiting on us (last visible message is theirs)
  m(DEV.marta, 'outbound', 'Hi Marta, thanks for connecting. How are you finding new clients for the studio these days?', 6 * day)
  m(DEV.marta, 'inbound', 'Mostly referrals to be honest. LinkedIn is on my list but I never get to it.', 27 * hour)
  m(DEV.marta, 'outbound', 'Makes sense. Referrals are great until they slow down. What kind of clients do you want more of?', 2 * hour,
    { id: DEV.draftMarta, sent: false, held: true, hash: 'e1'.repeat(16) })
  m(DEV.daniel, 'outbound', 'Hi Daniel, saw your post on onboarding new clients. How long does it usually take your team?', 5 * day)
  m(DEV.daniel, 'inbound', 'About two weeks. Quick question though, what does your service cost?', 20 * hour)
  m(DEV.daniel, 'outbound', 'Good question. It depends on the plan. What are you hoping to fix first?', 3 * hour,
    { id: DEV.draftDaniel, sent: false, held: true, hash: 'e2'.repeat(16) })
  m(DEV.kofi, 'outbound', 'Hi Kofi, thanks for connecting. What does growth look like for the agency this year?', 4 * day)
  m(DEV.kofi, 'inbound', 'Honestly we want fewer but bigger clients. Open to ideas.', 6 * hour)
  // 4-6: we answered last (each gives one learn case)
  m(DEV.elena, 'outbound', 'Hi Elena, thanks for connecting. Are you still running the agency from Lisbon?', 9 * day)
  m(DEV.elena, 'inbound', 'Yes! Small team of six now. Why do you ask?', 8 * day)
  m(DEV.elena, 'outbound', 'We work with agency owners on LinkedIn. Curious how u get most of your clients today?', 7 * day, { id: DEV.sentElena })
  m(DEV.tom, 'outbound', 'Hi Tom, thanks for connecting. How is the new studio going?', 12 * day)
  m(DEV.tom, 'inbound', 'Busy but good. We just hired two designers.', 11 * day)
  m(DEV.tom, 'outbound', 'Congrats, that is a big step. Where do most of your new projects come from?', 10 * day)
  m(DEV.ines, 'outbound', 'Hi Ines, thanks for connecting. What kind of agencies do you work with?', 15 * day)
  m(DEV.ines, 'inbound', 'Mostly B2B SaaS. We do content and paid social.', 14 * day)
  m(DEV.ines, 'outbound', 'Nice mix. Do u post on LinkedIn yourself or is it mostly the company page?', 13 * day)

  const sug: Suggestion[] = [
    { id: DEV.suggestionMarta, member_id: DEV.member, message_id: DEV.draftMarta, prospect_id: DEV.marta, status: 'submitted',
      suggested_text: 'Referrals are the best kind haha. Do u get enough of them or would u like another way in?',
      note: 'Más corto y con una pregunta abierta.', final_text: null, created_at: t - hour, decided_at: null },
    { id: DEV.suggestionElena, member_id: DEV.member, message_id: DEV.sentElena, prospect_id: DEV.elena, status: 'changed',
      suggested_text: 'Because we help agencies get clients from LinkedIn. Want me to send you more info?',
      note: null, final_text: 'We work with agency owners on LinkedIn. Curious how u get most of your clients today?',
      created_at: t - 8 * day + hour, decided_at: t - 7 * day },
  ]
  f.suggestions.push(...sug)

  const sp: SeatPost[] = [
    { id: u(0xf01), seat: 'alpha', status: 'posted', scheduled_at: t - 3 * day, posted_at: t - 3 * day,
      text: 'Most agency owners I talk to say the same thing. Referrals slow down right when you hire. Here is what we changed.' },
    { id: u(0xf02), seat: 'alpha', status: 'posted', scheduled_at: t - 6 * day, posted_at: t - 6 * day,
      text: 'Three things I check before writing a single LinkedIn post for an agency owner.' },
    { id: u(0xf03), seat: 'alpha', status: 'scheduled', scheduled_at: t + day, posted_at: null,
      text: 'Why we answer every comment within a day, and what it changed for our conversations.' },
    { id: u(0xf04), seat: 'alpha', status: 'scheduled', scheduled_at: t + 3 * day, posted_at: null,
      text: 'A short checklist for your LinkedIn profile before you start posting.' },
  ]
  f.seatPostsRows.push(...sp)

  f.contentRows.push(
    { id: u(0xf11), ivanLane: true, title: 'Why referrals stall', format: 'text', planned_for: t + 2 * day,
      text: 'Referrals feel free until they stop. Most agencies notice only when the pipeline is already empty.' },
    { id: u(0xf12), ivanLane: true, title: 'The three-message rule', format: 'text', planned_for: t + 4 * day,
      text: 'One idea per message. Three messages at most. Then wait for them.' },
    { id: u(0xf13), ivanLane: true, title: 'A good first reply', format: 'carousel', planned_for: null,
      text: 'Thank them, answer what they asked, ask one question about their work. That is the whole job.' },
  )

  const qs: Question[] = [
    { id: DEV.qOpen, member_id: DEV.member, kind: 'thread', ref: DEV.kofi, snapshot: { kind: 'thread', prospect_name: 'Kofi Prueba' },
      question: '¿Le pregunto a Kofi qué tipo de clientes quiere o le ofrezco el audit?', status: 'open', answer: null,
      saved: false, read: false, created_at: t - hour, answered_at: null },
    { id: DEV.qAnswered, member_id: DEV.member, kind: 'draft', ref: DEV.draftDaniel, snapshot: { kind: 'draft', prospect_name: 'Daniel Ejemplar' },
      question: '¿Por qué este borrador no menciona el precio?', status: 'answered',
      answer: 'Porque el precio lo hablamos en la llamada. Si alguien pregunta por precio, pasámelo con Preguntar.',
      saved: false, read: false, created_at: t - 5 * hour, answered_at: t - 30 * 60_000 },
    { id: DEV.qSaved, member_id: DEV.member, kind: 'general', ref: null, snapshot: { kind: 'general' },
      question: '¿Qué hago si alguien responde solo con un emoji?', status: 'answered',
      answer: 'Un emoji es una respuesta. Prepará un borrador corto y amable, siempre.',
      saved: true, read: true, created_at: t - 3 * day, answered_at: t - 2 * day },
  ]
  f.questionsRows.push(...qs)
  return f
}

const JUDGE_HEAD = judgePrompt(null, '').slice(0, 60)
const LEARN_HEAD = learnPrompt({}, '').slice(0, 60)
const HELP_HEAD = helpPrompt('', {}, [], '').slice(0, 60)
/** The one seeded thread the fake judge treats as a price thread (a fixture lookup by thread, not a meaning check). */
const PRICE_THREAD_LINE = 'what does your service cost?'

const HELP_REPLY = `Buena pregunta. En esta conversación la persona todavía no aceptó ninguna oferta, así que no mandes el audit. Hacele una pregunta simple sobre su trabajo para que siga hablando.

Borrador (en inglés, listo para copiar):
\`\`\`
Makes sense. What kind of clients would you like more of this year?
\`\`\`

Si pregunta por precio, una llamada o un informe, usá el botón Preguntar.`

/** Fake Railway proxy: recognises which of the three prompts it got by the builder's own opening text. */
export function fakeProxy(body: Obj): Promise<{ ok: boolean; status: number; body: unknown }> {
  const msgs = Array.isArray(body.messages) ? body.messages as Obj[] : []
  const prompt = String(msgs[0]?.content ?? '')
  let text: string
  if (prompt.startsWith(JUDGE_HEAD)) {
    text = prompt.includes(PRICE_THREAD_LINE)
      ? '{"class":"price","why":"The person asked what the service costs."}'
      : '{"class":"simple","why":"A short friendly reply with one light question."}'
  } else if (prompt.startsWith(LEARN_HEAD)) {
    text = '{"verdict":"close","why":"Same direction, but the real reply asks a different kind of question."}'
  } else if (prompt.startsWith(HELP_HEAD)) {
    text = HELP_REPLY
  } else {
    text = ''
  }
  return Promise.resolve({ ok: true, status: 200, body: { type: 'message', role: 'assistant', content: [{ type: 'text', text }] } })
}

/** DEMO-CODE becomes DEV_CODE before the real handler reads the body; every other request passes untouched. */
async function remapDemoCode(req: Request): Promise<Request> {
  if (req.method !== 'POST' || !new URL(req.url).pathname.endsWith('/inbox-member/enrol')) return req
  const text = await req.text()
  let b: unknown = null
  try { b = JSON.parse(text) } catch { /* leave it to the handler */ }
  const o = b && typeof b === 'object' && !Array.isArray(b) ? b as Obj : null
  const raw = typeof o?.code === 'string' ? o.code.toUpperCase().replace(/[^A-Z0-9]/g, '') : ''
  const body = o && raw === DEMO_CODE ? JSON.stringify({ ...o, code: DEV_CODE }) : text
  const headers = new Headers(req.headers)
  headers.delete('content-length')
  return new Request(req.url, { method: 'POST', headers, body })
}

if (import.meta.main) {
  if (Deno.env.get('MEMBER_DEV') !== '1') {
    console.error('dev_server: refusing to start. This is a local fake for screenshots; set MEMBER_DEV=1 to run it.')
    Deno.exit(1)
  }
  const stage = (Deno.env.get('MEMBER_DEV_STAGE') ?? 'prepare') as 'learn' | 'prepare' | 'send'
  if (!['learn', 'prepare', 'send'].includes(stage)) {
    console.error('dev_server: MEMBER_DEV_STAGE must be learn, prepare or send')
    Deno.exit(1)
  }
  const canSendRaw = Deno.env.get('MEMBER_DEV_CAN_SEND') ?? '0'
  if (canSendRaw !== '0' && canSendRaw !== '1') {
    console.error('dev_server: MEMBER_DEV_CAN_SEND must be 0 or 1')
    Deno.exit(1)
  }
  if (normalizeCode(DEV_CODE) !== DEV_CODE) throw new Error('dev code outside the code alphabet')

  const data = await seed(stage, canSendRaw === '1')
  const handler = createHandler({
    db: data,
    proxy: fakeProxy,
    notify: ({ title }) => { console.log(JSON.stringify({ dev: 'notify', title })); return Promise.resolve() },
    now: () => new Date(),
    random: (n) => crypto.getRandomValues(new Uint8Array(n)),
    playbook: '# Dev playbook\nInvented text for the local fake.',
    model: 'dev-fake',
    log: (event, fields) => console.log(JSON.stringify({ dev: event, ...fields })),
  })
  console.log(`dev_server: http://${HOST}:${PORT}/functions/v1/inbox-member/<route>  stage=${stage} can_send=${canSendRaw}  code=DEMO-CODE`)
  Deno.serve({ hostname: HOST, port: PORT, onListen: () => {} }, async (req) => handler(await remapDemoCode(req)))
}
