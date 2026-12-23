import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'

// db/20261212_intel_schema.sql and db/20261212_intel_rpcs.sql on top of the three intel base migrations, in an
// in-memory database. Every name, title and id below is invented. The sections run in order and share one database.
const base = ['db/240_intel_feed.sql', 'db/20261106_intel_seen.sql', 'db/20261112_intel_kinds.sql'].map((p) => readFileSync(p, 'utf8')).join('\n')
const schema = readFileSync('db/20261212_intel_schema.sql', 'utf8')
const schemaRb = readFileSync('db/20261212_intel_schema_rollback.sql', 'utf8')
const rpcs = readFileSync('db/20261212_intel_rpcs.sql', 'utf8')
const rpcsRb = readFileSync('db/20261212_intel_rpcs_rollback.sql', 'utf8')
// db/20261212b_intel_fixes.sql is applied part way down, after the bug it fixes has been shown on the two files above.
const fixes = readFileSync('db/20261212b_intel_fixes.sql', 'utf8')
const fixesRb = readFileSync('db/20261212b_intel_fixes_rollback.sql', 'utf8')
const daily = readFileSync('db/20261223_intel_card_check.sql', 'utf8')
const dailyRb = readFileSync('db/20261223_intel_card_check_rollback.sql', 'utf8')

const OP = '11111111-1111-1111-1111-111111111111'
const stub = `
create role anon; create role authenticated; create role service_role;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function auth.role() returns text language sql stable as $$ select nullif(current_setting('test.role', true), '') $$;
create function public.anna_assert_operator() returns void language plpgsql as $f$
begin
  if coalesce(auth.role(), '') = 'service_role' or auth.uid() = '${OP}'::uuid then return; end if;
  raise exception 'operator_denied' using errcode = '42501';
end $f$;
create table public.claude_memory (id uuid primary key default gen_random_uuid(), client_id text, file_path text, content text, updated_at timestamptz default now());
`

type Check = { owed_by: string | null; status: string }
type Row = { id: string; id8: string; group: string | null; stale: boolean; bucket: string | null; external_id: string; title: string; check: Check | null }
type Pass = { pass_key: string; source: string; n_cards: number }
type Desk = { counts: Record<string, number>; totals: Record<string, number>; closed_by_status: Record<string, number>; last_pass: Pass | null; rows: Row[] }
type Lib = { total: number; rows: Row[]; facets: { status: Record<string, number>; bucket: Record<string, number> } }
type Rec = { recorded: number; refused: { item_id: string; why: string }[]; counts: Record<string, number> }
type Card = {
  item: (Row & { url: string | null; kind: string; segments?: unknown[]; review_scope?: object }) | null
  checks: { status: string; pass: { source: string } }[]
  notes: { kind: string; body: string | null }[]
  memory: { title: string }[]
}
type Note = { found: boolean; body: string | null }
type Open = { rows: (Row & { url?: string })[] }
type Ins = { src?: string; url?: string; title?: string; verdict?: string; headline?: string; what?: string; try?: string; kind?: string; meta?: unknown; seen?: string; bucket?: string; src_label?: string; age?: number; paths?: string[]; drop?: string }
type LibArgs = { scope?: string; status?: string; bucket?: string; notes?: boolean; limit?: number }

let db: PGlite
const results: { name: string; cond: boolean; extra?: unknown }[] = []
const ok = (name: string, cond: boolean, extra?: unknown) => { results.push({ name, cond, extra: cond ? undefined : extra }) }
const failed = (from: number) => results.slice(from).filter((r) => !r.cond)
const actAs = async (role: string, uid = '') => { await db.exec(`select set_config('test.role', '${role}', false); select set_config('test.uid', '${uid}', false);`) }
const one = async <T>(sql: string, p: unknown[] = []): Promise<T> => (await db.query<T>(sql, p)).rows[0]
const err = async (sql: string, p: unknown[] = []): Promise<string | null> => { try { await db.query(sql, p); return null } catch (x) { return x instanceof Error ? x.message : String(x) } }
const id = (k: number) => `00000000-0000-0000-0000-${String(k).padStart(12, '0')}`
const ins = (k: number, o: Ins = {}) => db.query(
  `insert into intel_items (id, source_name, external_id, url, title, verdict, headline, what_new, try_this, kind, meta, ivan_seen_at, bucket, label_src, created_at, note_paths, drop_reason)
   values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14, now() - ($15 || ' days')::interval, $16, $17)`,
  [id(k), o.src ?? 'Channel One', 'x:' + k, o.url ?? 'https://example.com/' + k, o.title ?? 'Source title ' + k, o.verdict ?? 'keep', o.headline ?? 'Headline ' + k,
    o.what ?? 'What is new ' + k, o.try ?? null, o.kind ?? 'youtube', o.meta ? JSON.stringify(o.meta) : null, o.seen ?? null, o.bucket ?? null, o.src_label ?? null, String(o.age ?? 1), o.paths ?? null, o.drop ?? null])
const desk = async () => (await one<{ j: Desk }>('select intel_desk_v1() as j')).j
const rec = async (pass: object, checks: object[]) => (await one<{ j: Rec }>('select intel_record_pass_v1($1::jsonb, $2::jsonb) as j', [JSON.stringify(pass), JSON.stringify(checks)])).j
const lib = async (a: LibArgs = {}) => (await one<{ j: Lib }>(`select intel_library_v1(p_scope => $1, p_status => $2, p_bucket => $3, p_notes => $4, p_limit => $5) as j`,
  [a.scope ?? 'keeps', a.status ?? null, a.bucket ?? null, a.notes ?? false, a.limit ?? 1000])).j
const card = async (k: number) => (await one<{ j: Card }>('select intel_card_v1($1) as j', [id(k)])).j
const text = async (sql: string, p: unknown[] = []) => String((await one<{ s: string | null }>(sql, p)).s)
const num = async (sql: string, p: unknown[] = []) => (await one<{ n: number }>(sql, p)).n
const rowOf = (d: Desk, k: number): Row => { const r = d.rows.find((x) => x.id === id(k)); if (!r) throw new Error('row ' + k + ' is not on the desk'); return r }
const grp = (d: Desk, g: string) => d.rows.filter((x) => x.group === g).map((x) => x.id)
const SEEN = '2026-12-01T10:00:00Z'
const STAMP = 'update intel_items set ivan_seen_at = now() where id = $1'

describe('intel desk SQL: schema, RPCs, seen-stamp trigger, rollback', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.exec(stub); await db.exec(base)
    await db.exec(schema); await db.exec(schema) // twice: safe to run again
    await db.exec(rpcs); await db.exec(rpcs)
    await ins(1, { bucket: 'sales', src_label: 'judge', age: 0 }) // new, newest
    await ins(2, { bucket: 'system' }) // new; a bucket with no source must not show
    await ins(3, { seen: SEEN }) // seen_only
    await ins(4, { seen: SEEN, bucket: 'content', src_label: 'batch' }) // will be do owed by ivan (yours)
    await ins(5, { seen: SEEN }) // will be test in the newest pass (last)
    await ins(6, { seen: '2026-11-20T10:00:00Z' }) // old do from a recovered pass, no owed_by
    await ins(7, { seen: SEEN }) // will be line in the newest pass (last)
    await ins(8, { seen: SEEN }) // test (recovered) then built (newest pass)
    await ins(9, { seen: SEEN, kind: 'kyle', url: 'https://example.com/dashboard-v2?x=1', paths: ['project/some-note.md'] }) // clean
    await ins(10, { verdict: 'drop', headline: '', drop: 'Already built: the thing' })
    await ins(12, { seen: SEEN }) // will be proposed
    await ins(13, {}) // not seen; the chat pass checks it and must stamp it
    await db.query(`insert into claude_memory (client_id, file_path, content) values ('ivan','project/some-note.md', E'---\\nname: x\\n---\\n# Some note title\\nBody words here'), ('ivan','project/secret.md','# Secret\\nno')`)
    await db.query(`insert into intel_notes (item_id, kind, title, body, source_key, at_label, tag) values ($1,'insight','Extra insight','The zebra pricing trick','wide:1','06:05','NEW'), ($1,'deep_read','Deep read','Long body of the deep read','deep:x:9',null,null)`, [id(9)])
  }, 120_000)

  it('refuses the wrong caller and reads day zero', async () => {
    const from = results.length
    await actAs('authenticated', '22222222-2222-2222-2222-222222222222')
    ok('desk refuses a non operator', /operator_denied/.test(await err('select intel_desk_v1()') ?? ''))
    await actAs('authenticated', OP)
    ok('record refuses authenticated', /service_only/.test(await err(`select intel_record_pass_v1('{"pass_key":"chat:x"}'::jsonb, '[]'::jsonb)`) ?? ''))
    ok('pass_open refuses authenticated', /service_only/.test(await err('select intel_pass_open_v1()') ?? ''))
    const d = await desk()
    ok('desk day zero counts', d.counts.new === 3 && d.counts.new_older === 0 && d.counts.yours === 0 && d.counts.last === 0 && d.totals.keeps === 11 && d.totals.drops === 1 && d.totals.seen_only === 8 && d.last_pass === null, d)
    ok('new is newest first', d.rows[0].id === id(1) && d.rows.length === 3, d.rows.map((r) => r.id8))
    ok('bucket shows only with a source', rowOf(d, 1).bucket === 'sales' && rowOf(d, 2).bucket === null)
    ok('rows carry no url, no lane, no rank; they carry external_id', d.rows.every((r) => !('url' in r) && !('lane' in r) && !('rank' in r) && !('purpose' in r) && r.external_id.startsWith('x:')))
    expect(failed(from)).toEqual([])
  }, 60_000)

  it('the seen-stamp trigger refuses a bare stamp and allows the named paths', async () => {
    const from = results.length
    await actAs('service_role')
    const m = await err(STAMP, [id(1)])
    ok('bare stamp by the service role is refused and names the command', /Seen stamp refused/.test(m ?? '') && /intel-pass record/.test(m ?? ''), m)
    await actAs('', '')
    ok('bare stamp with no role (postgres) is refused', /Seen stamp refused/.test(await err(STAMP, [id(1)]) ?? ''))
    ok('set back to null is allowed', (await err('update intel_items set ivan_seen_at = null where id = $1', [id(3)])) === null)
    ok('other columns update freely', (await err('update intel_items set headline = headline where id = $1', [id(1)])) === null)
    await db.exec(`begin; set local intel.pass_write = 'manual'; update intel_items set ivan_seen_at = '${SEEN}' where id = '${id(3)}'; commit;`)
    ok('manual flag lets a hand stamp through', (await text('select ivan_seen_at::text s from intel_items where id=$1', [id(3)])).startsWith('2026-12-01'))
    ok('the flag does not leak into the next transaction', /Seen stamp refused/.test(await err(STAMP, [id(1)]) ?? ''))
    expect(failed(from)).toEqual([])
  }, 60_000)

  it('records a backfill pass and a chat pass, refuses bad rows, never doubles', async () => {
    const from = results.length
    await actAs('service_role')
    let r = await rec({ pass_key: 'backfill:2026-11-25', source: 'backfill', ran_at: '2026-11-25T12:00:00Z', asked: 'old pass' }, [
      { item_id: id(6), status: 'do', reason: 'Old open item from an old pass', confidence: 'high' },
      { item_id: id(8), status: 'test', reason: 'Old test owed from an old pass', confidence: 'exact' },
      { item_id: id(12), status: 'proposed', reason: 'Proposed only; no result was written', confidence: 'exact' },
    ])
    ok('backfill recorded 3 with no proof, owed or wake_on', r.recorded === 3 && r.refused.length === 0, r)
    ok('backfill does not change the seen stamp', (await text('select ivan_seen_at::text s from intel_items where id=$1', [id(6)])).startsWith('2026-11-20'))
    ok('backfill checked_at is the pass date', (await text('select checked_at::text s from intel_checks where item_id=$1', [id(6)])).startsWith('2026-11-25'))
    const d = await desk()
    ok('last_pass is set by a backfill pass (any source)', d.last_pass !== null && d.last_pass.source === 'backfill' && d.last_pass.n_cards === 3, d.last_pass)
    ok('proposed is never on the desk and never counted', !d.rows.some((x) => x.id === id(12)) && d.totals.proposed === 1 && d.counts.owed + d.counts.owed_stale === 2, d.counts)
    ok('new cards after the newest pass are fresh', d.counts.new === 3 && d.counts.new_older === 0)
    r = await rec({ pass_key: 'chat:2026-12-12T12:00Z', asked: 'check the intel cards' }, [
      { item_id: id(4), status: 'do', reason: 'Checked the sales call notes, a real gap', owed: 'Pick a price to test', owed_by: 'ivan' },
      { item_id: id(5), status: 'test', reason: 'Checked the note lane, not tested yet', owed: 'Run 20 notes' },
      { item_id: id(7), status: 'line', reason: 'Good line for a post', line: 'Nine of ten cold notes never get read.' },
      { item_id: id(8), status: 'built', reason: 'Shipped in the scan page', proof: { pr: 12 } },
      { item_id: id(9), status: 'clean', reason: 'Checked, nothing to do here', bucket: 'sales' },
      { item_id: id(13), status: 'clean', reason: 'Checked, we already run this' },
      { item_id: id(1), status: 'do', reason: 'No owed given so refuse' },
      { item_id: id(2), status: 'built', reason: 'No proof given so refuse' },
      { item_id: id(3), status: 'wat', reason: 'Bad status so refuse' },
      { item_id: 'not-a-uuid', status: 'clean', reason: 'Bad id so refuse it' },
      { item_id: id(99), status: 'clean', reason: 'Missing card so refuse' },
      { item_id: id(3), status: 'clean', reason: 'short' },
      { item_id: id(3), status: 'clean', reason: 'Bad bucket so refuse', bucket: 'pricing' },
    ])
    ok('chat pass recorded 6 refused 7', r.recorded === 6 && r.refused.length === 7, r)
    // The refusals say why, in plain words (a bad status, a short reason and an unknown id are among them).
    expect(r.refused.map((x) => x.why)).toEqual(expect.arrayContaining([
      'an open check needs what is owed', 'a built check needs proof', 'status is not on the list', 'no such card', 'reason is too short', 'bucket is not on the list']))
    const r2 = await rec({ pass_key: 'chat:2026-12-12T12:00Z' }, [{ item_id: id(5), status: 'test', reason: 'Checked the note lane, not tested yet', owed: 'Run 30 notes' }])
    ok('same key twice updates, no doubles', (await num('select count(*)::int n from intel_checks')) === 9 && r2.counts.test === 1, r2)
    const lab = await one<{ bucket: string | null; label_src: string | null }>('select bucket, label_src from intel_items where id=$1', [id(9)])
    ok('pass relabel sets bucket and label_src', lab.bucket === 'sales' && lab.label_src === 'pass')
    ok('chat pass keeps an existing seen stamp', (await text('select ivan_seen_at::text s from intel_items where id=$1', [id(4)])).startsWith('2026-12-01'))
    ok('chat pass stamps a card that was not seen (through the trigger)', (await one<{ b: boolean }>('select ivan_seen_at is not null as b from intel_items where id=$1', [id(13)])).b === true)
    ok('verdicts untouched', (await num(`select count(*)::int n from intel_items where verdict='keep'`)) === 11)
    // verdict, drop_reason and ivan_verdict are never written by a pass.
    expect(await one('select verdict, drop_reason, ivan_verdict from intel_items where id=$1', [id(10)])).toEqual({ verdict: 'drop', drop_reason: 'Already built: the thing', ivan_verdict: null })
    expect(await num('select count(*)::int n from intel_items where ivan_verdict is not null')).toBe(0)
    // The newest check wins the pointer: card 8 has an old test and a new built.
    expect(await one('select i.check_status, c.status from intel_items i join intel_checks c on c.id = i.check_id where i.id=$1', [id(8)])).toEqual({ check_status: 'built', status: 'built' })
    await ins(11, { age: 0 }) // arrives after the newest pass
    expect(failed(from)).toEqual([])
  }, 60_000)

  it('puts each status in the desk group the plan names', async () => {
    const from = results.length
    await actAs('authenticated', OP)
    const d = await desk()
    ok('yours = card 4 (owed_by ivan only)', grp(d, 'yours').join() === id(4) && d.counts.yours === 1)
    ok('new = 11 fresh, then 1 and 2 older', grp(d, 'new').join() === [id(11), id(1), id(2)].join() && d.counts.new === 1 && d.counts.new_older === 2 && rowOf(d, 11).stale === false && rowOf(d, 1).stale === true, grp(d, 'new'))
    ok('last = newest pass, built first: 8, 5, 7', grp(d, 'last').join() === [id(8), id(5), id(7)].join() && d.counts.last === 3, grp(d, 'last'))
    ok('owed = 6 (old do with no owed_by is Claude\'s, stale)', grp(d, 'owed').join() === id(6) && rowOf(d, 6).check?.owed_by === 'claude' && rowOf(d, 6).stale === true)
    ok('Claude owes: 1 fresh (card 5), 1 stale (card 6)', d.counts.owed === 1 && d.counts.owed_stale === 1, d.counts)
    ok('lines count 1; the line of the newest pass sits in last', d.counts.lines === 1 && grp(d, 'lines').length === 0)
    ok('closed = 9 and 13', grp(d, 'closed').slice().sort().join() === [id(9), id(13)].join() && d.counts.closed_7d === 2, grp(d, 'closed'))
    ok('group order yours, new, last, owed, closed', d.rows.map((x) => x.group).filter((g, i, a) => a.indexOf(g) === i).join() === 'yours,new,last,owed,closed')
    ok('last_pass is the newest pass', d.last_pass !== null && d.last_pass.pass_key === 'chat:2026-12-12T12:00Z' && d.last_pass.n_cards === 6, d.last_pass)
    expect(failed(from)).toEqual([])
  }, 60_000)

  it('lists the library by scope, status, area and notes', async () => {
    const from = results.length
    const L = await lib()
    ok('library keeps total 12', L.total === 12 && L.rows.length === 12 && !('q' in L), L.total)
    ok('library drops', (await lib({ scope: 'drops' })).total === 1)
    ok('library all', (await lib({ scope: 'all' })).total === 13)
    ok('drop with empty headline shows source title', (await lib({ scope: 'drops' })).rows[0].title === 'Source title 10')
    ok('status open', (await lib({ status: 'open' })).total === 3)
    ok('status seen_only', (await lib({ status: 'seen_only' })).total === 1)
    ok('status proposed', (await lib({ status: 'proposed' })).rows.map((x) => x.id).join() === id(12))
    ok('bucket sales = 1 and 9; bucket none counts the unsourced one', (await lib({ bucket: 'sales' })).total === 2 && (await lib({ bucket: 'none' })).rows.some((x) => x.id === id(2)))
    ok('notes only', (await lib({ notes: true })).rows.map((x) => x.id).join() === id(9))
    ok('limit clamps', (await lib({ limit: 99999 })).rows.length === 12 && (await lib({ limit: 2 })).rows.length === 2)
    ok('no args works', (await one<{ j: Lib }>('select intel_library_v1() as j')).j.total === 12)
    expect(L.facets).toEqual({ status: { do: 2, line: 1, test: 1, built: 1, clean: 2, proposed: 1, seen_only: 1, unchecked: 3 }, bucket: { none: 9, sales: 2, content: 1 } })
    expect(failed(from)).toEqual([])
  }, 60_000)

  it('reads one card, its notes and a linked memory note', async () => {
    const from = results.length
    let c = await card(9)
    ok('card kyle url is null', c.item !== null && c.item.url === null && c.item.kind === 'kyle')
    ok('card has checks, notes, memory', c.checks.length === 1 && c.notes.length === 2 && c.memory.length === 1 && c.memory[0].title === 'Some note title', c)
    ok('deep read body is not inline, insight is', c.notes[0].kind === 'deep_read' && c.notes[0].body === null && (c.notes[1].body ?? '').includes('zebra'))
    c = await card(8)
    ok('card 8 has two checks newest first', c.checks.length === 2 && c.checks[0].status === 'built' && c.checks[0].pass.source === 'chat' && c.item?.url === 'https://example.com/8')
    ok('card missing', (await card(77)).item === null)
    const nid = (await one<{ id: string }>(`select id from intel_notes where kind='deep_read'`)).id
    ok('note body', (await one<{ j: Note }>('select intel_note_body_v1(p_note_id => $1) as j', [nid])).j.body === 'Long body of the deep read')
    ok('memory body allowed when linked', (await one<{ j: Note }>(`select intel_note_body_v1(p_memory_path => 'project/some-note.md') as j`)).j.found === true)
    ok('memory body refused when not linked', (await one<{ j: Note }>(`select intel_note_body_v1(p_memory_path => 'project/secret.md') as j`)).j.found === false)
    ok('memory body refused on odd path', (await one<{ j: Note }>(`select intel_note_body_v1(p_memory_path => '../x') as j`)).j.found === false)
    ok('the app role may stamp seen (the old page still works)', (await err(STAMP, [id(2)])) === null)
    expect(failed(from)).toEqual([])
  }, 60_000)

  it('gives a pass its open list, and keeps grants and RLS tight', async () => {
    const from = results.length
    await actAs('service_role')
    let o = (await one<{ j: Open }>('select intel_pass_open_v1() as j')).j
    ok('pass_open fresh = yours 4, new 11, open 5', o.rows.map((x) => x.id).join() === [id(4), id(11), id(5)].join() && 'url' in o.rows[0], o.rows.map((x) => [x.id, x.group]))
    o = (await one<{ j: Open }>('select intel_pass_open_v1(true) as j')).j
    ok('pass_open all adds the older new card and the stale one', o.rows.length === 5 && o.rows.some((x) => x.id === id(1)) && o.rows.some((x) => x.id === id(6)), o.rows.map((x) => x.id8 + x.id.slice(-2)))

    const g = (await db.query<{ proname: string; rolname: string; x: boolean }>(`select p.proname, r.rolname, has_function_privilege(r.rolname, p.oid, 'execute') x from pg_proc p cross join (select rolname from pg_roles where rolname in ('anon','authenticated','service_role')) r where p.proname like 'intel\\_%' order by 1,2`)).rows
    const can = (f: string, role: string) => g.some((x) => x.proname === f && x.rolname === role && x.x)
    ok('anon can run nothing', g.filter((x) => x.rolname === 'anon').every((x) => !x.x), g.filter((x) => x.rolname === 'anon' && x.x))
    ok('authenticated runs the 4 reads only', can('intel_desk_v1', 'authenticated') && can('intel_library_v1', 'authenticated') && can('intel_card_v1', 'authenticated') && can('intel_note_body_v1', 'authenticated') && !can('intel_record_pass_v1', 'authenticated') && !can('intel_pass_open_v1', 'authenticated') && !can('intel_row_json', 'authenticated'), g)
    const tg = (await db.query<{ table_name: string; grantee: string; privilege_type: string }>(`select table_name, grantee, privilege_type from information_schema.role_table_grants where table_name in ('intel_passes','intel_checks','intel_notes','intel_cards_v') and grantee in ('anon','authenticated') order by 1,2,3`)).rows
    ok('table grants: authenticated select only, anon none', tg.every((x) => x.grantee === 'authenticated' && x.privilege_type === 'SELECT') && tg.length === 3, tg)
    const rls = (await db.query<{ relname: string; relrowsecurity: boolean; anon_sel: boolean }>(`select relname, relrowsecurity, has_table_privilege('anon', oid, 'select') as anon_sel from pg_class where relname in ('intel_passes','intel_checks','intel_notes') order by 1`)).rows
    ok('RLS on and anon cannot select on each new table', rls.length === 3 && rls.every((x) => x.relrowsecurity === true && x.anon_sel === false), rls)
    expect(failed(from)).toEqual([])
  }, 60_000)

  it('a one-card close or a rule pass is never the last pass, and no not-checked card is left out (db/20261212b)', async () => {
    const from = results.length
    const CHAT = 'chat:2026-12-12T12:00Z'
    const openList = async (all = false) => (await one<{ j: Open }>('select intel_pass_open_v1($1) as j', [all])).j
    const notChecked = async () => (await db.query<{ id: string }>(`select id from intel_items where verdict = 'keep' and check_id is null and ivan_seen_at is null order by created_at desc, id`)).rows.map((x) => x.id)
    const appSelect = async () => (await one<{ n: number }>(`select count(*)::int n from pg_class where relname in ('intel_passes','intel_checks','intel_notes') and has_table_privilege('authenticated', oid, 'select')`)).n
    await actAs('authenticated', OP)
    let d = await desk()
    ok('before: 1 new, 1 older, the last pass is the chat pass', d.counts.new === 1 && d.counts.new_older === 1 && d.last_pass?.pass_key === CHAT, [d.counts, d.last_pass])

    // The bug, on db/20261212_intel_rpcs.sql alone: one `intel-pass close` and one rule pass, each with one card.
    await actAs('service_role')
    await rec({ pass_key: 'close:00000000:2026-12-12T13:00Z', asked: 'closed by hand' }, [{ item_id: id(5), status: 'tested_no', reason: 'Ran 20 notes, no lift at all' }])
    await rec({ pass_key: 'rule:repeat-sweep', source: 'rule' }, [{ item_id: id(3), status: 'noted', reason: 'A rule pass noted this card' }])
    await actAs('authenticated', OP)
    d = await desk()
    ok('bug shown: a one-card pass took the last-pass slot and every new card turned older', /^(close|rule):/.test(d.last_pass?.pass_key ?? '') && d.counts.new === 0 && d.counts.new_older === 2, [d.counts, d.last_pass])
    await actAs('service_role')
    ok('bug shown: the open list of a pass held no not-checked card', !(await openList()).rows.some((x) => x.check === null))

    // The fix file, twice (safe to run again).
    await actAs('', '')
    await db.exec(fixes); await db.exec(fixes)
    await actAs('authenticated', OP)
    d = await desk()
    const direct = await notChecked()
    ok('fixed: the last pass is the chat pass again', d.last_pass?.pass_key === CHAT && d.last_pass.n_cards === 6, d.last_pass)
    ok('fixed: the new card is new again and the older one is still counted', d.counts.new === 1 && d.counts.new_older === 1 && rowOf(d, 11).stale === false && rowOf(d, 1).stale === true, d.counts)
    ok('fixed: every kept card with no check and no seen stamp is on the desk, newest first', direct.length === 2 && grp(d, 'new').join() === direct.join() && d.counts.new + d.counts.new_older === direct.length, [grp(d, 'new'), direct])
    ok('fixed: the card closed by hand is in closed and the last group is the real pass', rowOf(d, 5).group === 'closed' && grp(d, 'last').join() === [id(8), id(7)].join(), grp(d, 'last'))
    await actAs('service_role')
    let o = await openList()
    ok('fixed: the open list holds every not-checked card by default, the older one marked', direct.every((i) => o.rows.some((x) => x.id === i)) && o.rows.find((x) => x.id === id(1))?.stale === true && o.rows.find((x) => x.id === id(11))?.stale === false && !o.rows.some((x) => x.id === id(6)), o.rows.map((x) => [x.id, x.stale]))
    o = await openList(true)
    ok('the open list with all adds the open check over 14 days old', o.rows.some((x) => x.id === id(6)))
    const m = await err(STAMP, [id(1)])
    ok('the refusal names the record command and no way round it', /Seen stamp refused/.test(m ?? '') && /intel-pass record/.test(m ?? '') && !/pass_write|manual|set local/.test(m ?? ''), m)
    await db.exec(`begin; set local intel.pass_write = 'manual'; update intel_items set ivan_seen_at = ivan_seen_at where id = '${id(3)}'; commit;`)
    ok('a bare stamp is still refused after the fix', /Seen stamp refused/.test(await err(STAMP, [id(1)]) ?? ''))
    ok('the app role has no direct select on the three new tables', (await appSelect()) === 0)
    await actAs('authenticated', OP)
    ok('the reads still work for the operator', (await card(9)).checks.length === 1 && (await lib()).total === 12)

    // The fix rollback puts the old rule and the grant back; the fix file applies again after it.
    await actAs('', '')
    await db.exec(fixesRb)
    await actAs('authenticated', OP)
    ok('fix rollback: the old last-pass rule and the grant are back', (await desk()).counts.new === 0 && (await appSelect()) === 3)
    await actAs('', '')
    await db.exec(fixes)
    await actAs('authenticated', OP)
    ok('the fix file applies again after its rollback', (await desk()).counts.new === 1 && (await appSelect()) === 0)
    expect(failed(from)).toEqual([])
  }, 60_000)

  it('passes through all source notes and only the approved coverage fields to operators', async () => {
    const migration = readFileSync('db/317_intel_evidence.sql', 'utf8')
    await db.exec(migration)
    await db.exec(migration)
    await actAs('authenticated', '22222222-2222-2222-2222-222222222222')
    expect(await err('select intel_card_v1($1)', [id(1)])).toContain('operator_denied')
    await actAs('authenticated', OP)
    expect((await card(1)).item?.review_scope).toBeNull()
    const segments = Array.from({length: 48}, (_, i) => ({ topic: 'Topic ' + i, value: 'know', detail: 'Point ' + i }))
    const scope = {
      medium: 'transcript', available_chars: 12000, read_chars: 11000, notes: 48,
      topics: 50, topics_read: 49, topics_with_notes: 48, completeness: 'partial',
      explanation: 'linked', evidence_index: 16, visual_source: 'timed', visual_method: 'video',
      visuals: 'sampled', visual_frames: 8, completeness_notes: 3, limitations: ['One topic missing.'],
    }
    await db.query('update intel_items set meta=$2::jsonb where id=$1', [
      id(1), JSON.stringify({segments, review_scope: {...scope, private: 'hidden'}}),
    ])
    const detail = await card(1)
    expect(detail.item?.segments).toEqual(segments)
    expect(detail.item?.review_scope).toEqual(scope)
    expect(JSON.stringify(await desk())).not.toContain('review_scope')
    const before = { segments, review_scope: scope }
    await ins(870, { meta: before })
    const after = { ...before, segments: [...segments, { detail: 'A new visual' }] }
    const enrich = async (meta: object) => (await one<{ saved: boolean }>(
      "select intel_enrich_v1($1,'x:870',$2,$3,'What is new 870','Headline 870','keep') saved",
      [id(870), JSON.stringify(before), JSON.stringify(meta)])).saved
    expect(await enrich({...after, segments: segments.slice(1)})).toBe(false)
    expect(await enrich(after)).toBe(true)
    expect(await enrich(after)).toBe(false)
    expect((await one<{ ok: boolean }>("select has_function_privilege('authenticated','public.intel_enrich_v1(uuid,text,jsonb,jsonb,text,text,text)','execute') ok")).ok).toBe(false)
  }, 60_000)

  it('shows only checked cards, at most 3 a day, once the daily check runs (db/20261223)', async () => {
    const app = async () => { await actAs('authenticated', OP); return desk() }
    const waiting = async () => (await db.query<{ id: string }>(`select id from intel_items where verdict = 'keep' and check_id is null and ivan_seen_at is null`)).rows.map((x) => x.id)
    const pick = async (...k: number[]) => (await one<{ n: number }>('select intel_pick_v1($1::uuid[]) as n', ['{' + k.map(id).join() + '}'])).n
    const before = await app()
    expect(grp(before, 'new').slice().sort()).toEqual((await waiting()).sort())
    expect(before.counts.new + before.counts.new_older).toBeGreaterThan(2)
    expect(before.counts.closed_7d).toBeGreaterThan(0)

    await actAs('', '')
    await db.exec(daily); await db.exec(daily) // safe to run again
    for (const k of [501, 502, 503, 504, 505, 506, 507]) await ins(k, { age: 0 })
    let d = await app()
    const open = await waiting()
    expect(grp(d, 'new')).toEqual([])
    expect(d.counts).toMatchObject({ new: 0, new_older: 0, waiting: open.length, owed: before.counts.owed, last: before.counts.last })
    expect(d.last_pass?.pass_key).toBe(before.last_pass?.pass_key)

    // The daily check records what it found. It cannot take over a card, close one as built, or give anybody work.
    await actAs('service_role')
    const found = (k: number, status: string, more: object = {}) => ({ item_id: id(k), status, reason: 'Looked it up in our own data', ...more })
    const r = await rec({ pass_key: 'auto:2026-12-24', source: 'auto' }, [
      found(501, 'do', { owed: 'Change the note' }), found(502, 'test', { owed: 'Run 20 notes' }), found(503, 'test', { owed: 'Run 30 notes' }),
      found(504, 'do', { owed: 'Fix the read' }), found(505, 'covered'), found(506, 'repeat', { duplicate_of: id(8) }),
      found(507, 'built', { proof: { pr: 1 } }), found(507, 'do', { owed: 'Pick a price', owed_by: 'ivan' }), found(507, 'test'), found(5, 'clean'),
    ])
    expect(r.recorded).toBe(6)
    expect(r.refused.map((x) => x.why)).toEqual(['the daily check cannot give this status', 'the daily check gives nobody work', 'an open check needs what is owed', 'already checked'])
    expect(await num(`select count(*)::int n from intel_items where id = any($1::uuid[]) and ivan_seen_at is not null`, ['{' + [501, 502, 503, 504, 505, 506].map(id).join() + '}'])).toBe(0)
    d = await app()
    expect(d.last_pass?.pass_key).toBe(before.last_pass?.pass_key)
    expect(d.counts).toMatchObject({ new: 0, owed: before.counts.owed, yours: before.counts.yours, closed_7d: before.counts.closed_7d, waiting: open.length - 6 })
    expect(d.closed_by_status).toEqual(before.closed_by_status)
    expect(d.rows.filter((x) => x.group !== 'new').map((x) => x.id)).toEqual(before.rows.filter((x) => x.group !== 'new').map((x) => x.id)) // his reviews keep their places
    const auto = [501, 502, 503, 504, 505, 506].map(id)
    expect(d.rows.some((x) => auto.includes(x.id))).toBe(false)
    expect((await lib()).rows.filter((x) => auto.includes(x.id))).toHaveLength(6) // the Library has them all

    // Three picks a day, best first, and only the job may pick.
    expect(await err('select intel_pick_v1($1::uuid[])', ['{' + id(501) + '}'])).toMatch(/permission denied|service_only/)
    await actAs('service_role')
    expect(await pick(503, 505, 501)).toBe(2) // a covered card has nothing to show him
    expect(await pick(502, 504)).toBe(1)
    expect(await pick(504)).toBe(0)
    d = await app()
    expect(grp(d, 'new')).toEqual([id(503), id(501), id(502)])
    expect(d.counts.new).toBe(3)
    expect(rowOf(d, 503).check).toMatchObject({ status: 'test', source: 'auto', owed: 'Run 30 notes', owed_by: null })

    // The phone's list: nothing unchecked, and no result he was not shown.
    const phone = (await one<{ j: Desk }>('select inbox_intel_desk_v2() as j')).j.rows
    expect(phone.some((x) => open.includes(x.id) && !x.check)).toBe(false)
    expect(phone.filter((x) => auto.includes(x.id)).map((x) => x.id)).toEqual([id(503), id(501), id(502)])

    // A session's list holds the cards still waiting and the three he was shown.
    await actAs('service_role')
    const list = (await one<{ j: Open }>('select intel_pass_open_v1() as j')).j.rows.map((x) => x.id)
    expect(list).toEqual(expect.arrayContaining([id(501), id(502), id(503), id(507)]))
    expect(list).not.toContain(id(504))

    // Automatic repeats do not count against a channel. A pass with Ivan does, and it takes the card over.
    await db.exec(`insert into intel_sources (id, kind, name, url, feed_url) values ('yt:one', 'youtube', 'Channel One', 'https://example.com/one', 'https://example.com/one.xml');
      update intel_items set source_id = 'yt:one', kind = 'youtube' where id = '${id(506)}'`)
    const repeats = async () => num(`select repeats as n from inbox_channel_results_v1() where source_id = 'yt:one'`)
    expect(await repeats()).toBe(0)
    const reviewed = async () => num(`select reviewed as n from inbox_channel_results_v1() where source_id = 'yt:one'`)
    expect(await reviewed()).toBe(0)
    await rec({ pass_key: 'chat:later', asked: 'check these' }, [found(506, 'repeat', { duplicate_of: id(8) }), found(503, 'tested_no')])
    expect(await repeats()).toBe(1)
    expect(await reviewed()).toBe(1)
    d = await app()
    expect(grp(d, 'new')).toEqual([id(501), id(502)])
    expect(d.last_pass?.pass_key).toBe('chat:later')

    // A pass with Ivan and the daily check never share a key, and a checked card is never checked again automatically.
    const recErr = (key: string, source: string) => err('select intel_record_pass_v1($1::jsonb, $2::jsonb)', [JSON.stringify({ pass_key: key, source }), JSON.stringify([found(504, 'do', { owed: 'Pick a price', owed_by: 'ivan' })])])
    await actAs('service_role')
    expect(await recErr('auto:2026-12-24', 'chat')).toMatch(/pass_key_belongs_to_another_source/)
    expect(await recErr('chat:later', 'auto')).toMatch(/pass_key_belongs_to_another_source/)
    expect((await rec({ pass_key: 'auto:2026-12-24', source: 'auto' }, [found(505, 'clean'), found(503, 'clean')])).refused.map((x) => x.why)).toEqual(['already checked', 'already checked'])
    // A pass with Ivan counts even when it carries an older date than the automatic result.
    const checkOf = async (k: number) => one<{ status: string; source: string }>(`select check_status as status, check_source as source from intel_cards_v where id = '${id(k)}'`)
    await rec({ pass_key: 'chat:older', ran_at: '2026-12-01T10:00:00Z' }, [found(502, 'covered')])
    expect(await checkOf(502)).toEqual({ status: 'covered', source: 'chat' })
    const page = async (k: number) => { await actAs('authenticated', OP); return (await card(k)).checks.map((x) => x.status) }
    expect(await page(502)).toEqual(['covered', 'test']) // the card page takes the first one as the current one
    expect(grp(await app(), 'new')).toEqual([id(501)])
    await actAs('service_role')

    // After three days a pick leaves the desk. A new day allows three more.
    await db.exec(`update intel_checks set picked_on = picked_on - 3 where picked_on is not null`)
    expect(grp(await app(), 'new')).toEqual([])
    await actAs('service_role')
    expect(await pick(504)).toBe(1)
    expect(grp(await app(), 'new')).toEqual([id(504)])

    // Back to the old rules, where every unchecked card is on the desk. An automatic result is no review there: its card is
    // unchecked again, nobody owes it, and the last pass is still the one with Ivan. Then forward again.
    d = await app()
    const kept = { last: d.last_pass?.pass_key, owed: d.counts.owed, repeats: await repeats() }
    await actAs('', '')
    await db.exec(dailyRb)
    d = await app()
    expect(grp(d, 'new').slice().sort()).toEqual((await waiting()).sort())
    expect(grp(d, 'new')).toEqual(expect.arrayContaining([id(501), id(504), id(505)]))
    expect(d.counts.waiting).toBeUndefined()
    expect({ last: d.last_pass?.pass_key, owed: d.counts.owed, repeats: await repeats() }).toEqual(kept)
    expect([await page(502), await page(504)]).toEqual([['covered'], []])
    // The automatic results are still in the table. A review by hand wins under the old rules too, whatever its date, and it
    // cannot be saved under an automatic pass.
    await actAs('service_role')
    expect((await rec({ pass_key: 'chat:older' }, [found(505, 'tested_no')])).recorded).toBe(1)
    expect(await checkOf(505)).toEqual({ status: 'tested_no', source: 'chat' })
    expect(await page(505)).toEqual(['tested_no'])
    await actAs('service_role')
    expect(await recErr('auto:2026-12-24', 'chat')).toMatch(/pass_key_belongs_to_another_source/)
    expect(await recErr('auto:2026-12-25', 'auto')).toMatch(/bad_source/)
    await actAs('', '')
    await db.exec(daily)
    expect(await checkOf(505)).toEqual({ status: 'tested_no', source: 'chat' })
    expect([await page(502), await page(504), await page(505)]).toEqual([['covered', 'test'], [], ['tested_no', 'covered']])
    d = await app()
    expect(grp(d, 'new')).toEqual([])
    expect(d.counts.waiting).toBe((await waiting()).length)
    // Card 504 can be checked again. It was picked today, and that pick went with the old result.
    await actAs('service_role')
    expect((await rec({ pass_key: 'auto:2026-12-24', source: 'auto' }, [found(504, 'clean')])).recorded).toBe(1)
    expect(await page(504)).toEqual(['clean'])
    expect(grp(await app(), 'new')).toEqual([])
  }, 60_000)

  it('keeps old writers working, rolls back to 24 columns with every row, and applies again', async () => {
    const from = results.length
    ok('old style insert still works', (await err(`insert into intel_items (source_name, external_id, url, title, verdict) values ('S','x:old','https://example.com/o','T','keep')`)) === null)
    const before = await num('select count(*)::int n from intel_items')
    await db.exec(rpcsRb)
    ok('after rpc rollback the function is gone', /does not exist/.test(await err('select intel_desk_v1()') ?? ''))
    ok('after rpc rollback the trigger is gone (a bare stamp works again)', (await err(STAMP, [id(1)])) === null)
    await db.exec(schemaRb)
    const cols = (await db.query<{ column_name: string }>(`select column_name from information_schema.columns where table_name='intel_items' order by ordinal_position`)).rows.map((x) => x.column_name)
    ok('after schema rollback: 24 columns, rows kept', cols.length === 24 && (await num('select count(*)::int n from intel_items')) === before, cols)
    ok('new tables gone', (await num(`select count(*)::int n from information_schema.tables where table_name in ('intel_passes','intel_checks','intel_notes')`)) === 0)
    ok('apply again after rollback works', (await db.exec(schema).then(() => true, () => false)) && (await db.exec(rpcs).then(() => true, () => false)))
    expect(failed(from)).toEqual([])
  }, 60_000)

  it('ran every check of the contract smoke test', () => {
    expect(results.filter((r) => !r.cond)).toEqual([])
    expect(results.length).toBe(82) // 67 from the contract smoke test + 15 for db/20261212b
  })

  it('the forward files hold no removal statement (the mission says additive only)', () => {
    const removal = /\b(drop|truncate|delete\s+from)\b/i
    const code = (sql: string) => sql.split('\n').map((l) => l.replace(/--.*$/, '')).join('\n')
    expect(removal.test(code(schema))).toBe(false)
    expect(removal.test(code(rpcs))).toBe(false)
    expect(removal.test(code(fixes))).toBe(false)
  })
})
