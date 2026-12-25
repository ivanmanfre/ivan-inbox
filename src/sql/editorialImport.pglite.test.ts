import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { buildSynthesisBriefs } from '../lib/editorialSynthesis'
import { canonicalBriefPayload } from '../lib/editorialBriefs'
import { normalizeCollectorRow } from '../lib/editorialCollectorBridge'
import { editorialDb, putSource, seedBriefs } from './editorialSeed.fixture'

// The one-time importer and its seed are private files that are not in this public repo.
const importer = new URL('../../../../tools/import-initial-batch.mjs', import.meta.url)
const seedFile = '../../../content-brain-01-evidence-briefs-2026-09-20-out/INITIAL-BATCH-IMPORT.json'

describe('editorial refresh, review and draft reservation against local FK-enforced 105/106', { timeout: 120_000 }, () => {
  it.skipIf(!existsSync(importer) || !existsSync(seedFile))(
    'imports the private first batch once and replays without duplicates (skipped: the importer and its seed are not in this repo)', async () => {
    const { importInitialBatch, validateInitialBatchSeed } = await import(/* @vite-ignore */ importer.href)
    const seed = JSON.parse(readFileSync(seedFile, 'utf8'))
    const db = await editorialDb()
    const checked = validateInitialBatchSeed(seed)
    expect(checked.brief_hashes.length).toBe(38)
    await importInitialBatch(db, seed)
    await importInitialBatch(db, seed)
    for (const [table, count] of Object.entries(checked.rows)) {
      const result = await db.query<{ n: number }>(`select count(*)::int n from public.${table}`)
      expect(result.rows[0].n).toBe(count)
    }
    const pointers = await db.query<{ n: number }>(`select count(*)::int n from public.editorial_current_batch`)
    expect(pointers.rows[0].n).toBe(3)
    const malicious = structuredClone(seed)
    malicious.plan[3].records[0].content_hash = '0'.repeat(64)
    expect(() => validateInitialBatchSeed(malicious)).toThrow(/hash mismatch/)
  })

  it('reserves only exact reviewed briefs, then refreshes, reviews and revokes', async () => {
    const db = await editorialDb()
    const seed = await seedBriefs(db)
    const pointers = await db.query<{ n: number }>(`select count(*)::int n from public.editorial_current_batch`)
    expect(pointers.rows[0].n).toBe(2)
    const { ready, unfinished } = seed
    const stale = await db.query<{ result: any }>(`select public.editorial_reserve_draft('clientops','ivan',
      $2,2,$1,'draft-test-1','post') result`, ['0'.repeat(64), ready.identity.brief_id])
    expect(stale.rows[0].result).toMatchObject({ state: 'conflict', blocked_reason: 'content_hash_mismatch' })
    const firstDraft = await db.query<{ result: any }>(`select public.editorial_reserve_draft('clientops','ivan',
      $2,2,$1,'draft-test-1','post') result`, [ready.identity.content_hash, ready.identity.brief_id])
    expect(firstDraft.rows[0].result.state).toBe('accepted')
    const replayDraft = await db.query<{ result: any }>(`select public.editorial_reserve_draft('clientops','ivan',
      $2,2,$1,'draft-test-1','post') result`, [ready.identity.content_hash, ready.identity.brief_id])
    expect(replayDraft.rows[0].result.artifact_id).toBe(firstDraft.rows[0].result.artifact_id)
    expect(replayDraft.rows[0].result.idempotent_replay).toBe(true)
    const blocked = await db.query<{ result: any }>(`select public.editorial_reserve_draft('clientops','ivan',
      $2,1,$1,'draft-blocked','post') result`,
      [unfinished.identity.content_hash, unfinished.identity.brief_id])
    expect(blocked.rows[0].result).toMatchObject({ state: 'blocked', blocked_reason: 'essential_material_missing' })
    const heldPromo = seed.promo
    const publicPromo = await db.query<{ result: any }>(`select public.editorial_reserve_draft('clientops','risedtc',
      $2,2,$1,'promo-public','promotion') result`, [heldPromo.identity.content_hash, heldPromo.identity.brief_id])
    expect(publicPromo.rows[0].result).toMatchObject({ state: 'blocked', blocked_reason: 'essential_material_missing' })
    const internalPromo = await db.query<{ result: any }>(`select public.editorial_reserve_draft('clientops','risedtc',
      $2,2,$1,'promo-internal','internal_copy') result`, [heldPromo.identity.content_hash, heldPromo.identity.brief_id])
    expect(internalPromo.rows[0].result.state).toBe('accepted')
    const promoRead = await db.query<{ result: any }>(`select editorial_brief_json('risedtc',$1,2) result`,
      [heldPromo.identity.brief_id])
    const promoReviewed = structuredClone(promoRead.rows[0].result)
    promoReviewed.identity.version = 3
    promoReviewed.identity.content_hash = ''
    promoReviewed.review = { reviewer_seat: 'operator:other-human', reviewer_model: 'human',
      verdict: 'pass', reviewed_at: '2026-09-21T00:00:00Z', notes: 'Internal copy only' }
    promoReviewed.missing_material = promoReviewed.missing_material.filter(
      (x: string) => x !== 'Explicit independent editorial review')
    promoReviewed.readiness = 'needs_material'
    promoReviewed.identity.content_hash = createHash('sha256').update(canonicalBriefPayload(promoReviewed)).digest('hex')
    const reviewedHeld = await db.query<{ result: any }>(`select editorial_commit_review('clientops','risedtc',
      $4,2,$1,'review-held-copy','pass','Internal copy only',
      'operator:other-human',$2::jsonb,$3) result`, [heldPromo.identity.content_hash,
      JSON.stringify(promoReviewed), promoReviewed.identity.content_hash, heldPromo.identity.brief_id])
    expect(reviewedHeld.rows[0].result).toMatchObject({ state: 'accepted', version: 3 })
    const heldAfterReview = await db.query<{ result: any }>(`select editorial_reserve_draft('clientops','risedtc',
      $2,3,$1,'promo-reviewed-internal','internal_copy') result`,
      [promoReviewed.identity.content_hash, heldPromo.identity.brief_id])
    expect(heldAfterReview.rows[0].result.state).toBe('accepted')
    const invalidInternal = await db.query<{ result: any }>(`select public.editorial_reserve_draft('clientops','ivan',
      $2,1,$1,'uncorrected-internal','internal_copy') result`, [unfinished.identity.content_hash, unfinished.identity.brief_id])
    expect(invalidInternal.rows[0].result).toMatchObject({ state: 'blocked', blocked_reason: 'essential_material_missing' })

    // A second batch consumes new evidence, an existing scoped decision and an
    // own-outcome snapshot. A decision landing DURING synthesis is kept and
    // marked for reconciliation; it cannot overwrite the old proposal.
    await db.exec(`create table public.own_posts(id text primary key,post_text text,linkedin_url text,
      posted_at timestamptz,metrics_updated_at timestamptz,num_likes integer,num_comments integer,
      num_impressions integer)`)
    await db.query(`insert into public.own_posts values('new-own-observation',
      'A new own post records five qualified replies from a defined cohort.',
      'https://example.test/own-post','2026-09-20T00:00:00Z','2026-09-21T00:00:00Z',7,5,240)`)
    const collector = await db.query<Record<string, unknown>>(`select * from public.own_posts
      where id='new-own-observation'`)
    const source = await normalizeCollectorRow('ivan','own_posts',collector.rows[0],new Date().toISOString())
    await putSource(db, source)
    await db.query(`select public.editorial_record_decision('clientops','ivan','brief',$1,2,2,
      'defer','Prefer a source-backed next topic','angle','decision-before-refresh')`, [ready.identity.brief_id])
    await db.query(`insert into public.editorial_outcome_snapshots(client_id,snapshot_id,brief_id,brief_version,
      metric,observed_value,denominator,scope,event_definition,attribution)
      values('ivan','outcome-next',$1,2,'qualified replies',5,'225 warm sends',
      'own lane','qualified reply recorded','direct')`, [ready.identity.brief_id])
    const direction = seed.direction
    const started = await db.query<{ result: any }>(`select public.editorial_begin_refresh('clientops','ivan',$1,'second-input') result`, [direction])
    const receipt = started.rows[0].result
    expect(receipt.status).toBe('running')
    const manifest = await db.query<{ source_refs: any[]; decision_ids: string[]; outcome_snapshot_ids: string[] }>(
      `select source_refs,decision_ids,outcome_snapshot_ids from public.editorial_input_manifests
       where client_id='ivan' and input_manifest_hash=(select input_manifest_hash from public.editorial_batches
       where client_id='ivan' and batch_id=$1)`, [receipt.batch_id])
    expect(manifest.rows[0].source_refs).toContainEqual({ source_id: 'new-own-observation', seen_version: 1 })
    expect(manifest.rows[0].decision_ids).toHaveLength(1)
    expect(manifest.rows[0].outcome_snapshot_ids).toContain('outcome-next')
    await db.query(`select public.editorial_record_decision('clientops','ivan','brief',$1,1,1,
      'defer','Need another comparison','candidate','decision-during-refresh')`, [unfinished.identity.brief_id])
    const briefs = await buildSynthesisBriefs({ clientId: 'ivan', batchId: receipt.batch_id,
      directionVersion: direction, sourceCutoff: new Date().toISOString(), sources: [source as never],
      voiceRefs: [{ prompt_id: 'voice-fixture', version: '1', hash: 'c'.repeat(64) }],
      suggestions: [{ source_ids: ['new-own-observation'], topic: 'Qualified replies in the new own observation',
        angle: 'After the prior angle was deferred, inspect the five replies before adapting outreach', hook: 'Five qualified replies, one narrow cohort.',
        format: 'text', objective: 'Explain what was observed', intended_audience: 'Agency operators',
        why_now: 'A new own observation and an outcome snapshot arrived after the previous batch; the earlier angle was deferred.',
        structural_beats: ['State the own observation', 'Explain the denominator and missing comparator'],
        missing_material: [], tone: 'Direct and measured',
        overlap_with_existing_content: 'The earlier follower-tier proposal was deferred; this examines reply quality in a new cohort.',
        novelty_reason: 'The newly captured post and own outcome did not exist in the first batch.',
        claims: [{ source_id: 'new-own-observation',
          supporting_quote: 'A new own post records five qualified replies from a defined cohort.',
          statement: 'This one own post records five qualified replies.',
          allowed_phrasing: 'Ivan observed five qualified replies on this post.',
          prohibited_inference: 'Do not claim a lift or repeatable outcome.', status: 'fact' }],
        measurements: [{ source_id: 'new-own-observation', metric_name: 'comments', observed_value: 5,
          formula: 'comments on this post', denominator: 'one own post', comparison_population: 'none established',
          observation_window: '2026-09-20 to 2026-09-21', comparison_method_version: 'local-test-v1',
          unknowns: ['buyer share', 'age-matched lift'] }],
        resource: { asset_id: '', version: '', artifact_role: 'none', readiness: 'not_needed',
          access_route: '', permission_basis: '', required_missing_material: [],
          draft_state: 'not_needed', public_catalog_state: 'not_needed' },
        distribution: { channel: 'LinkedIn', cta: 'Compare your own reply quality by cohort.',
          route: 'ungated', fulfillment_requirements: [] },
        production: { structure: 'Observation, denominator, limitation, question', required_materials: [],
          critical_constraints: ['No causal lift claim'], effort_category: 'low' },
        evaluation: { primary_metric: 'qualified replies per send', secondary_metrics: ['profile visits'],
          comparator: 'none until age-matched cohort is available', window: '7 days after publication',
          earliest_valid_observation: 'after 7 days', event_source_availability: 'own post metrics',
          attribution_limitations: 'No buyer classification or causal comparison.' } }] })
    expect(briefs[0].measurements[0].observed_value).toBe(5)
    expect(briefs[0].claim_ledger[0].supporting_refs).toEqual(['ev-1'])
    expect(briefs[0].editorial_direction.angle).toContain('deferred')
    expect(briefs[0].production.voice_references).toHaveLength(1)
    const finished = await db.query<{ result: any }>(`select public.editorial_finish_refresh('clientops','ivan',$1,$2::jsonb,
      'local-builder-test','editorial-synthesis-v1','[]'::jsonb,null) result`,
      [receipt.refresh_id, JSON.stringify(briefs)])
    expect(finished.rows[0].result.status).toBe('complete')
    expect(finished.rows[0].result.last_usable_batch_id).toBe(receipt.batch_id)
    expect(finished.rows[0].result.awaiting_reconciliation).toBe(true)
    const inspected = await db.query<{ result: any }>(`select public.editorial_read_brief('clientops','ivan',$1,1) result`,
      [briefs[0].identity.brief_id])
    expect(inspected.rows[0].result.found).toBe(true)
    expect(inspected.rows[0].result.brief.claim_ledger[0].allowed_phrasing).toContain('five qualified replies')
    const reviewed = structuredClone(briefs[0])
    reviewed.identity.version = 2
    reviewed.identity.created_at = new Date().toISOString()
    reviewed.identity.content_hash = ''
    reviewed.readiness = 'ready_to_draft'
    reviewed.missing_material = []
    reviewed.review = { reviewer_seat: 'operator:local-human', reviewer_model: 'human',
      verdict: 'pass', reviewed_at: reviewed.identity.created_at,
      notes: 'Checked exact source quotation, denominator, client voice and no public release.' }
    reviewed.revises = { brief_id: reviewed.identity.brief_id, version: 1,
      changed_evidence: 'Explicit editorial review; evidence unchanged.' }
    reviewed.identity.content_hash = createHash('sha256').update(canonicalBriefPayload(reviewed)).digest('hex')
    const reviewReceipt = await db.query<{ result: any }>(`select public.editorial_commit_review('clientops','ivan',
      $1,1,$2,'review-local','pass','Checked source and denominator','operator:local-human',$3::jsonb,$4) result`,
      [reviewed.identity.brief_id, briefs[0].identity.content_hash, JSON.stringify(reviewed), reviewed.identity.content_hash])
    expect(reviewReceipt.rows[0].result).toMatchObject({ state: 'accepted', version: 2,
      content_hash: reviewed.identity.content_hash })
    const queue = await db.query<{ result: any }>(`select public.editorial_read_briefs('clientops','ivan',null,null,1) result`)
    expect(queue.rows[0].result.total).toBe(1)
    expect(queue.rows[0].result.items).toHaveLength(1)
    expect(queue.rows[0].result.items[0].identity.version).toBe(2)
    const requested = await db.query<{ result: any }>(`select public.editorial_reserve_draft('clientops','ivan',
      $1,2,$2,'explicit-draft-local','post') result`, [reviewed.identity.brief_id, reviewed.identity.content_hash])
    expect(requested.rows[0].result.state).toBe('accepted')
    expect(requested.rows[0].result.artifact_id).toMatch(/^draft-/)
    const reviewedRetry = await db.query<{ result: any }>(`select public.editorial_commit_review('clientops','ivan',
      $1,1,$2,'review-local','pass','Checked source and denominator','operator:local-human',$3::jsonb,$4) result`,
      [reviewed.identity.brief_id, briefs[0].identity.content_hash, JSON.stringify(reviewed), reviewed.identity.content_hash])
    expect(reviewedRetry.rows[0].result.idempotent_replay).toBe(true)
    const retained = await db.query<{ n: number }>(`select count(*)::int n from public.editorial_decisions
      where client_id='ivan' and request_id='decision-during-refresh'`)
    expect(retained.rows[0].n).toBe(1)
    await db.query(`select public.editorial_record_decision('clientops','ivan','brief',$1,2,2,
      'reject','Do not recycle this exact proposal','candidate','reject-reviewed')`, [reviewed.identity.brief_id])
    const recycledStart = await db.query<{ result: any }>(`select public.editorial_begin_refresh('clientops','ivan',$1,'recycle-check') result`, [direction])
    const recycled = structuredClone(briefs[0])
    recycled.identity.brief_id = 'a-new-id-does-not-clear-a-rejection'
    recycled.identity.content_hash = createHash('sha256').update(canonicalBriefPayload(recycled)).digest('hex')
    await expect(db.query(`select public.editorial_finish_refresh('clientops','ivan',$1,$2::jsonb,'test','v1')`,
      [recycledStart.rows[0].result.refresh_id, JSON.stringify([recycled])]))
      .rejects.toThrow(/existing scoped editorial decision/)
    const pointerBefore = await db.query<{ batch_id: string }>(`select batch_id from editorial_current_batch where client_id='ivan'`)
    await db.query(`select public.editorial_adopt_direction('clientops','ivan',$1,
      '{"audience":"A newly adopted audience"}'::jsonb,'operator','Changed direction while a model ran','direction-race')`, [direction])
    const staleDirection = await db.query<{ result: any }>(`select public.editorial_finish_refresh('clientops','ivan',$1,$2::jsonb,'test','v1') result`,
      [recycledStart.rows[0].result.refresh_id, JSON.stringify([recycled])])
    expect(staleDirection.rows[0].result.status).toBe('failed')
    expect(staleDirection.rows[0].result.awaiting_reconciliation).toBe(true)
    expect(staleDirection.rows[0].result.last_usable_batch_id).toBe(pointerBefore.rows[0].batch_id)
    const denied = { ...source, seen_version: 2, permission_state: 'denied', snapshot_hash: 'd'.repeat(64) }
    await db.query(`insert into editorial_sources(${Object.keys(denied).join(',')}) values(${Object.keys(denied).map((_,i)=>'$'+(i+1)).join(',')})`,
      Object.values(denied).map(value => value && typeof value === 'object' ? JSON.stringify(value) : value))
    const revoked = await db.query<{ result: any }>(`select editorial_reserve_draft('clientops','ivan',
      $1,2,$2,'revoked-source-attempt','post') result`, [reviewed.identity.brief_id, reviewed.identity.content_hash])
    expect(revoked.rows[0].result).toMatchObject({ state: 'blocked', blocked_reason: 'source_access_missing' })
    const researchAfterRevocation = await db.query<{ result: any }>(
      `select editorial_read_research('clientops','ivan','{}'::jsonb,null,200) result`)
    const protectedSource = researchAfterRevocation.rows[0].result.items.find(
      (item: any) => item.source_id === source.source_id)
    expect(protectedSource).toMatchObject({ permission_state: 'denied', passage: null,
      source_content_hash: null, retained_context: '', candidate_fields: null,
      snapshot_hash_scope: 'immutable_original', gap_state: { reason: 'permission_denied' } })
    expect(researchAfterRevocation.rows[0].result.total).toBeGreaterThan(0)
    expect(researchAfterRevocation.rows[0].result.gaps.some(
      (gap: any) => gap.source_id === source.source_id && gap.reason === 'permission_denied')).toBe(true)
    const readAfterRevocation = await db.query<{ result: any }>(
      `select editorial_read_brief('clientops','ivan',$1,2) result`, [reviewed.identity.brief_id])
    expect(readAfterRevocation.rows[0].result).toMatchObject({ found: true,
      access: 'permission_unavailable', gap: {
        access: 'permission_unavailable', content_hash_scope: 'immutable_original',
        identity: { brief_id: reviewed.identity.brief_id, content_hash: reviewed.identity.content_hash },
      } })
    const briefPage = await db.query<{ result: any }>(
      `select editorial_read_briefs('clientops','ivan',null,null,100) result`)
    const opaque = briefPage.rows[0].result.items.find(
      (item: any) => item.identity.brief_id === reviewed.identity.brief_id)
    expect(opaque?.access).toBe('permission_unavailable')
    expect(briefPage.rows[0].result.items.length).toBe(briefPage.rows[0].result.total)
    for (const wire of [researchAfterRevocation.rows[0].result, readAfterRevocation.rows[0].result, briefPage.rows[0].result]) {
      expect(JSON.stringify(wire)).not.toContain(String(source.passage))
    }
  })
})
