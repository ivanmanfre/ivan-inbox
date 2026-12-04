import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, expect, it } from 'vitest'

// lane_spend_report is stubbed with invented rows and the 62-day cap the real one enforces,
// so the fold, the windows and the chunking are tested without any real spend.
let pg: PGlite
beforeAll(async () => {
  pg = new PGlite()
  await pg.exec(`create role anon; create role authenticated; create role service_role;
    create table stub_calls(s date, e date);
    create table stub_rows(day date, lane text, total_usd numeric);
    create function public.lane_spend_report(p_start date, p_end date) returns jsonb language plpgsql as $$
    begin
      if p_start >= p_end or p_end - p_start > 62 then raise exception 'invalid UTC window'; end if;
      insert into stub_calls values (p_start, p_end);
      return jsonb_build_object('start', p_start, 'end', p_end, 'rows', coalesce((select jsonb_agg(jsonb_build_object('day', day, 'lane', lane, 'total_usd', total_usd))
        from stub_rows where day >= p_start and day < p_end), '[]'::jsonb));
    end $$;`)
  await pg.exec(readFileSync('db/20261204_client_spend_trend.sql', 'utf8'))
  // as_of 2026-03-19: days 03-12..03-18 are the last 7; 03-05..03-11 the 7 before.
  // Ivan spends 2/day in the last 7 and 1/day in the 7 before; Feb 2026 has 28 days.
  await pg.exec(`insert into stub_rows select d::date, 'ivan', case when d >= date '2026-03-12' then 2 else 1 end
      from generate_series(date '2026-01-10', date '2026-03-19', interval '1 day') d where d < date '2026-03-12';
    insert into stub_rows select d::date, 'ivan', 2 from generate_series(date '2026-03-12', date '2026-03-19', interval '1 day') d;
    insert into stub_rows values ('2026-03-18', 'arch', 5), ('2026-03-19', 'arch', 1.5), ('2026-03-18', 'unassigned', 0.25), ('2026-03-18', 'newlane', 3);`)
})
afterAll(async () => { await pg.close() })
const trend = async (asOf: string) => (await pg.query<{ r: any }>('select public.client_spend_trend($1::date) r', [asOf])).rows[0].r
const lane = (t: any, name: string) => t.lanes.find((l: any) => l.lane === name)

it('folds today, yesterday, week, month and 30-day windows on complete UTC days', async () => {
  const t = await trend('2026-03-19')
  expect(t).toMatchObject({ schema_version: 1, timezone: 'UTC', as_of: '2026-03-19', mtd_days: 18 })
  const ivan = lane(t, 'ivan')
  expect(ivan).toMatchObject({ today: 2, yesterday: 2, last7: 14, prev7: 7, last7_delta: 7, last7_pct: 100 })
  expect(ivan.days).toHaveLength(7)
  expect(ivan.days[0].day).toBe('2026-03-12')
  expect(ivan.days[6].day).toBe('2026-03-18')
  // month to date = 03-01..03-18 (11 days at 1, 7 at 2 = 25) vs 02-01..02-18 (18 days at 1 = 18)
  expect(ivan).toMatchObject({ mtd: 25, mtd_prev: 18, mtd_delta: 7, mtd_pct: 38.9 })
  expect(ivan).toMatchObject({ last30: 14 + 23, prev30: 30, last30_delta: 7 })
})

it('has a row for every lane even with no spend, null pct on a zero base, an extra lane, and an all total', async () => {
  const t = await trend('2026-03-19')
  expect(t.lanes.map((l: any) => l.lane)).toEqual(['ivan', 'risedtc', 'arch', 'swishdm', 'unassigned', 'newlane', 'all'])
  expect(lane(t, 'risedtc')).toMatchObject({ today: 0, yesterday: 0, last7: 0, last7_pct: null, mtd_pct: null })
  expect(lane(t, 'arch')).toMatchObject({ today: 1.5, yesterday: 5, last7: 5, prev7: 0, last7_pct: null })
  const all = lane(t, 'all')
  expect(all.yesterday).toBe(2 + 5 + 0.25 + 3)
  expect(all.last7).toBe(14 + 5 + 0.25 + 3)
})

it('on the 1st there is no full month day, and the stub never sees a window over 62 days', async () => {
  const t = await trend('2026-03-01')
  expect(t.mtd_days).toBe(0)
  expect(lane(t, 'ivan')).toMatchObject({ mtd: 0, mtd_prev: 0, mtd_pct: null })
  const widest = (await pg.query<{ w: number }>('select max(e - s) w from stub_calls')).rows[0].w
  expect(widest).toBeLessThanOrEqual(62)
  const t2 = await trend('2026-03-31')
  expect(t2.mtd_days).toBe(30)
})

it('is read-only and executable by the app role but not anon', async () => {
  const acl = (await pg.query<{ a: string }>(`select string_agg(grantee::text || ':' || privilege_type, ',' order by grantee::text) a
    from information_schema.routine_privileges where routine_name = 'client_spend_trend' and grantee in ('anon','authenticated','service_role','public')`)).rows[0].a
  expect(acl).toContain('authenticated:EXECUTE')
  expect(acl).toContain('service_role:EXECUTE')
  expect(acl).not.toContain('anon')
  expect(acl).not.toContain('PUBLIC')
  const vol = (await pg.query<{ v: string }>(`select provolatile v from pg_proc where proname = 'client_spend_trend'`)).rows[0].v
  expect(vol).toBe('s')
})
