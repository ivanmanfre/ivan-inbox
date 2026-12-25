import { PGlite } from '@electric-sql/pglite'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { canonicalBriefPayload } from '../lib/editorialBriefs'
import { normalizeCollectorRow } from '../lib/editorialCollectorBridge'
import { buildSynthesisBriefs } from '../lib/editorialSynthesis'
import type { EditorialBrief } from '../lib/editorialTypes'

// An INVENTED first batch for the 105/106/107 tests (the repo is public, so the real one is not in it). It is written
// by the shipped path only: normalizeCollectorRow, buildSynthesisBriefs, begin/finish refresh, then commit_review.

const sql = (name: string) => readFileSync(`db/${name}`, 'utf8')
function slice(name: string, from: string, to: string, keepEnd = false) {
  const text = sql(name), start = text.indexOf(from), end = text.indexOf(to, start)
  if (start < 0 || end < 0) throw new Error(`${name}: marker not found`)
  return text.slice(start, keepEnd ? end + to.length : end)
}
/** The shipped 206 view that 106 reads, with the projection table it joins. */
export const eligibleOutcomesView = slice('206_editorial_collector_observations.sql',
  'create table if not exists public.editorial_observation_projection',
  'create or replace function public.editorial_audn_payload')

export async function editorialDb() {
  const db = new PGlite()
  await db.exec(`create role anon; create role authenticated; create role service_role;
    create table public.client_registry(client_id text primary key,display_name text,is_active boolean,platform jsonb);
    create or replace function public.operator_gate_ok(p_gate text) returns boolean language sql stable
    as $$ select coalesce(p_gate,'')='clientops' $$;`)
  await db.exec(slice('088_lane_allowed.sql', 'create or replace function public.lane_allowed',
    'grant execute on function public.lane_allowed(text) to service_role;', true))
  await db.exec(sql('105_editorial_brief_contract.sql'))
  await db.exec(eligibleOutcomesView)
  await db.exec(sql('106_editorial_refresh.sql'))
  await db.exec(`insert into public.client_registry(client_id,display_name,is_active,platform) values
    ('ivan','Ivan',true,'{"measurement":{"roster":[{"account":"ivan"}]}}'),
    ('risedtc','RISE',true,'{"measurement":{"roster":[{"account":"rise"}]}}'),
    ('arch','ARCH',true,'{"measurement":{"roster":[{"account":"arch"}]}}')`)
  return db
}

export async function putSource(db: PGlite, source: object) {
  const entries = Object.entries(source)
  await db.query(`insert into public.editorial_sources(${entries.map(([k]) => k).join(',')})
    values(${entries.map((_, i) => `$${i + 1}`).join(',')})`,
  entries.map(([, v]) => v && typeof v === 'object' ? JSON.stringify(v) : v))
}

/** The same brief with its content hash worked out again after an edit. */
export function rehash(brief: EditorialBrief): EditorialBrief {
  brief.identity.content_hash = ''
  brief.identity.content_hash = createHash('sha256').update(canonicalBriefPayload(brief)).digest('hex')
  return brief
}

const QUOTE = 'We moved the size chart above the buy button.'
const PROMO_HOLD = 'A permission decision on the example quote before it is published'
const ASSET = { id: 'example-checklist', version: '1', access_route: 'https://example.test/checklist',
  permission_basis: 'own asset', status: 'ready' }

const suggestion = (sourceId: string, topic: string, over: object = {}) => ({
  source_ids: [sourceId], topic, angle: `What one shop learned: ${topic}`, hook: 'One small change to one page.',
  format: 'text', objective: 'Explain one observation', intended_audience: 'Shop owners', why_now: 'A new example',
  structural_beats: ['The change', 'The limit'], missing_material: [], tone: 'Plain',
  overlap_with_existing_content: 'None', novelty_reason: 'First use of this example',
  claims: [{ source_id: sourceId, supporting_quote: QUOTE, statement: `The author moved the size chart (${topic}).`,
    allowed_phrasing: 'One shop moved its size chart.', prohibited_inference: 'Do not claim a lift.', status: 'fact' }],
  measurements: [],
  resource: { asset_id: '', version: '', artifact_role: 'none', readiness: 'not_needed', access_route: '',
    permission_basis: '', required_missing_material: [], draft_state: 'not_needed', public_catalog_state: 'not_needed' },
  distribution: { channel: 'LinkedIn', cta: 'Check your own page.', route: 'ungated', fulfillment_requirements: [] },
  production: { structure: 'Change, limit', required_materials: [], critical_constraints: [], effort_category: 'low' },
  evaluation: { primary_metric: 'replies', secondary_metrics: [], comparator: 'none', window: '7 days',
    earliest_valid_observation: 'after 7 days', event_source_availability: 'own post metrics',
    attribution_limitations: 'No causal comparison' },
  ...over,
})

async function refresh(db: PGlite, client: 'ivan' | 'risedtc', suggestions: object[], edit: (briefs: EditorialBrief[]) => void) {
  const call = async (text: string, args: unknown[]) => (await db.query<{ r: any }>(`select ${text} r`, args)).rows[0].r
  const source = await normalizeCollectorRow(client, 'client_research_study_posts', {
    client_id: client, study_id: 'example-study', canonical_source_id: `example-post-${client}`,
    source_url: 'https://example.test/post', author_id: 'example-author', published_at: '2026-09-18T00:00:00Z',
    last_captured_at: '2026-09-19T00:00:00Z', post_text: `${QUOTE} Fewer people asked about sizes after that.`,
    population: 'market', inclusion: 'included',
  }, '2026-09-21T00:00:00Z')
  await putSource(db, source)
  const direction = (await call(`public.editorial_adopt_direction('clientops',$1,null,'{"audience":"shop owners"}'::jsonb,
    'operator','Example direction','seed-direction')`, [client])).active_version as string
  const receipt = await call(`public.editorial_begin_refresh('clientops',$1,$2,'seed-refresh')`, [client, direction])
  const briefs = await buildSynthesisBriefs({ clientId: client, batchId: receipt.batch_id, directionVersion: direction,
    sourceCutoff: '2026-09-21T00:00:00Z', sources: [source as never], assets: [ASSET],
    suggestions: suggestions as never })
  edit(briefs)
  briefs.forEach(rehash)
  const done = await call(`public.editorial_finish_refresh('clientops',$1,$2,$3::jsonb,'fixture','v1')`,
    [client, receipt.refresh_id, JSON.stringify(briefs)])
  if (done.status !== 'complete') throw new Error(`seed refresh: ${JSON.stringify(done)}`)
  return { direction, briefs }
}

/** A person's pass on version 1, written as version 2 by the shipped review function. */
async function review(db: PGlite, brief: EditorialBrief, missing: string[]) {
  const next = structuredClone(brief)
  next.identity.version = 2
  next.review = { reviewer_seat: 'operator:example-reviewer', reviewer_model: 'human', verdict: 'pass',
    reviewed_at: '2026-09-21T00:00:00Z', notes: 'Example review' }
  next.missing_material = missing
  next.readiness = missing.length ? 'needs_material' : 'ready_to_draft'
  rehash(next)
  const r = (await db.query<{ r: any }>(`select public.editorial_commit_review('clientops',$1,$2,1,$3,$4,'pass',
    'Example review','operator:example-reviewer',$5::jsonb,$6) r`, [brief.identity.client_id, brief.identity.brief_id,
    brief.identity.content_hash, `seed-review-${brief.identity.brief_id}`, JSON.stringify(next), next.identity.content_hash])).rows[0].r
  if (r.state !== 'accepted') throw new Error(`seed review: ${JSON.stringify(r)}`)
  return next
}

/** ready: reviewed text post (v2). image: the same for a single image (v2). unfinished: a post that still lacks
 * material (v1). promo: a reviewed promotion held for a permission decision, so internal copy only (v2). */
export async function seedBriefs(db: PGlite) {
  const own = await refresh(db, 'ivan', [
    suggestion('example-post-ivan', 'size charts'),
    suggestion('example-post-ivan', 'size chart photos'),
    suggestion('example-post-ivan', 'size chart results', { missing_material: ['The before and after numbers'] }),
  ], ([, image]) => { image.editorial_direction.format = 'single_image' })
  const rise = await refresh(db, 'risedtc', [
    suggestion('example-post-risedtc', 'a page checklist', { format: 'lm_promo', missing_material: [PROMO_HOLD],
      resource: { asset_id: ASSET.id, version: ASSET.version, artifact_role: 'lead magnet', readiness: 'ready',
        access_route: ASSET.access_route, permission_basis: ASSET.permission_basis, required_missing_material: [],
        draft_state: 'ready', public_catalog_state: 'listed' } }),
  ], () => {})
  return {
    direction: own.direction,
    ready: await review(db, own.briefs[0], []),
    image: await review(db, own.briefs[1], []),
    unfinished: own.briefs[2],
    promo: await review(db, rise.briefs[0], [PROMO_HOLD]),
  }
}
