import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { editorialDb, seedBriefs } from './editorialSeed.fixture'

const sql = (name: string) => readFileSync(`db/${name}`,'utf8')

describe('native draft bridge', { timeout: 120_000 }, () => {
  it('maps one exact reservation to one unscheduled UUID draft and refuses drift', async () => {
    const db = await editorialDb()
    await db.exec(`create table public.carousel_drafts(
      id uuid primary key,client_id text,title text not null default '',type text not null default 'carousel',
      topic text,description text,status text not null default 'draft',source_detail jsonb,
      scheduled_at timestamptz,published_at timestamptz,board_visible boolean not null default false)`)
    await db.exec(`create table public.video_ideas(id uuid primary key,title text not null,
      description text,status text default 'idea');
      create table public.lm_drafts_v2(id uuid primary key,client_id text,topic text,
      format text,status text not null,spec jsonb)`)
    await db.exec(sql('107_editorial_native_draft_bridge.sql'))
    const { ready, image, promo } = await seedBriefs(db)
    const reserve = await db.query<{ result: any }>(`select public.editorial_reserve_draft('clientops','ivan',
      $2,2,$1,'bridge-request','text') result`,[ready.identity.content_hash,ready.identity.brief_id])
    const artifact = reserve.rows[0].result.artifact_id
    expect(reserve.rows[0].result.state).toBe('accepted')
    const args = [artifact,ready.identity.content_hash,ready.identity.brief_id]
    const begin = await db.query<{ result: any }>(`select public.editorial_begin_native_draft('clientops','ivan',
      $1,$3,2,$2,'bridge-request','A guarded title','text','A guarded topic') result`,args)
    expect(begin.rows[0].result).toMatchObject({ artifact_id: artifact,should_dispatch: true,
      idempotent_replay: false })
    const again = await db.query<{ result: any }>(`select public.editorial_begin_native_draft('clientops','ivan',
      $1,$3,2,$2,'bridge-request','A guarded title','text','A guarded topic') result`,args)
    expect(again.rows[0].result).toMatchObject({ native_draft_id: begin.rows[0].result.native_draft_id,
      should_dispatch: false,idempotent_replay: true })
    const rows = await db.query<any>(`select * from public.carousel_drafts`)
    expect(rows.rows).toHaveLength(1)
    expect(rows.rows[0]).toMatchObject({ editorial_brief_artifact_id: artifact,
      status: 'draft',scheduled_at: null,published_at: null,board_visible: false })
    expect(rows.rows[0].source_detail).toMatchObject({ brief_hash: ready.identity.content_hash,internal_only: true })
    await expect(db.query(`select public.editorial_begin_native_draft('clientops','arch',
      $1,$3,2,$2,'bridge-request','A guarded title','text','A guarded topic')`,args))
      .rejects.toThrow(/exact editorial reservation required/)
    await expect(db.query(`select public.editorial_begin_native_draft('clientops','ivan',
      $1,$3,2,$2,'bridge-request','A guarded title','text','A guarded topic')`,[artifact,'0'.repeat(64),ready.identity.brief_id]))
      .rejects.toThrow(/brief version\/hash mismatch/)
    await expect(db.query(`select public.editorial_begin_native_draft('clientops','ivan',
      $1,$3,2,$2,'bridge-request','A guarded title','video','A guarded topic')`,args))
      .rejects.toThrow(/native format differs from reserved brief/)
    expect(image.editorial_direction.format).toBe('single_image')
    const imageReserve = await db.query<{ result: any }>(`select public.editorial_reserve_draft('clientops','ivan',
      $2,2,$1,'image-copy-request','post') result`,[image.identity.content_hash,image.identity.brief_id])
    expect(imageReserve.rows[0].result.state).toBe('accepted')
    const imageArtifact = imageReserve.rows[0].result.artifact_id
    const imageBegin = await db.query<{ result: any }>(`select public.editorial_begin_native_draft('clientops','ivan',
      $1,$3,2,$2,'image-copy-request','Image copy','single_image','Follower example') result`,
      [imageArtifact,image.identity.content_hash,image.identity.brief_id])
    expect(imageBegin.rows[0].result.should_dispatch).toBe(true)
    const imageNative = await db.query<any>(`select * from public.carousel_drafts where editorial_brief_artifact_id=$1`,
      [imageArtifact])
    expect(imageNative.rows).toHaveLength(1)
    expect(imageNative.rows[0].type).toBe('text')
    expect(imageNative.rows[0].source_detail).toMatchObject({
      source_format:'single_image',brief_hash:image.identity.content_hash,internal_only:true})
    const promoReserve = await db.query<{ result: any }>(`select public.editorial_reserve_draft('clientops','risedtc',
      $2,2,$1,'promo-bridge','internal_copy') result`,[promo.identity.content_hash,promo.identity.brief_id])
    expect(promoReserve.rows[0].result.state).toBe('accepted')
    const promoArtifact = promoReserve.rows[0].result.artifact_id
    const promoNative = await db.query<{ result: any }>(`select public.editorial_begin_native_draft('clientops','risedtc',
      $1,$3,2,$2,'promo-bridge','Ungated skills promo','lm_promo','Existing skills kit') result`,
      [promoArtifact,promo.identity.content_hash,promo.identity.brief_id])
    expect(promoNative.rows[0].result.should_dispatch).toBe(true)
    const lm = await db.query<any>(`select * from public.lm_drafts_v2 where editorial_brief_artifact_id=$1`,[promoArtifact])
    expect(lm.rows).toHaveLength(1)
    expect(lm.rows[0]).toMatchObject({client_id:'risedtc',status:'draft',format:'promo'})
    expect(lm.rows[0].spec).toMatchObject({brief_hash:promo.identity.content_hash,internal_only:true})
    const after = await db.query<{ n: number }>(`select count(*)::int n from public.carousel_drafts`)
    expect(after.rows[0].n).toBe(2)
    await db.close()
  })
})
