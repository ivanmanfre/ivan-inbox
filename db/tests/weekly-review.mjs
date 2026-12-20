import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
const db = new PGlite()
try {
  await db.exec(`create role anon; create role authenticated; create role service_role;
    create schema auth;
    create function auth.uid() returns uuid language sql as $$select '11111111-1111-1111-1111-111111111111'::uuid$$;
    create function auth.role() returns text language sql as $$select current_setting('mock.role')$$;
    create function public.anna_assert_operator() returns void language plpgsql as $$
    begin if current_setting('mock.owner') is distinct from 'yes' then raise insufficient_privilege; end if; end $$;`)
  await db.exec(readFileSync('db/319_intel_weekly.sql','utf8'))
  const week = (await db.query('select intel_weekly.week_start()::text w')).rows[0].w
  const role = name => db.exec("reset role; set role "+name+"; set mock.role='"+name+"'")
  const rpc = async (q,args=[]) => (await db.query("select public.intel_weekly_"+q+" response",args)).rows[0].response
  const read = () => rpc('v1()')
  const sync = rows => rpc('sync_v1($1)',[JSON.stringify(rows)])
  const act = (id,choice) => rpc('v1($1,$2)',[id,choice])
  const buyer={week,sample:'1'.repeat(64),person:'a'.repeat(64),lane:'ivan',kind:'reply',focus:'price',before:'buyer',after:'hidden'}
  const edit={...buyer,person:'b'.repeat(64),sample:'2'.repeat(64),kind:'edit',focus:'multiple_questions'}
  await role('anon')
  await assert.rejects(read)
  await assert.rejects(()=>sync([buyer]))
  await role('service_role')
  await assert.rejects(read)
  await assert.rejects(()=>sync([buyer,buyer]))
  await assert.rejects(()=>sync(Array(5).fill(edit)))
  await assert.rejects(()=>sync([{...buyer,week:'2000-01-01'}]))
  const batch=await sync([buyer,edit])
  assert.equal(batch.items.length,2)
  assert.deepEqual(await sync([edit]),batch)
  assert.ok(!JSON.stringify(batch).includes('hidden'))
  await role('authenticated')
  await db.exec("set mock.owner='no'")
  await assert.rejects(read)
  await db.exec("set mock.owner='yes'")
  await assert.rejects(()=>sync([buyer]))
  await assert.rejects(()=>db.query("select * from intel_weekly.examples"))
  const [a,b]=(await read()).items
  assert.ok(!('after' in a) && !('sample' in a) && !('person' in a))
  assert.equal(b.after,'hidden')
  await assert.rejects(()=>act(a.id,'covered'))
  await assert.rejects(()=>act(a.id,'preference'))
  await assert.rejects(()=>act(b.id,'required'))
  assert.equal((await act(a.id,'required')).items[0].after,'hidden')
  assert.equal((await read()).items[0].after,'hidden')
  await assert.rejects(()=>act(a.id,'optional'))
  await act(a.id,'missing')
  await act(a.id,'missing')
  await assert.rejects(()=>act(a.id,'covered'))
  const done=await act(b.id,'skip')
  assert.deepEqual(done.items.map(r=>r.decision),['missing','skip'])
  assert.ok(done.items.every(r=>!('before' in r) && !('after' in r)))
  await role('service_role')
  assert.deepEqual((await rpc('sync_v1()')).items.map(r=>r.decision),['missing','skip'])
  await db.exec("reset role; update intel_weekly.examples set week_start=week_start-7")
  await role('authenticated')
  await assert.rejects(()=>act(b.id,'skip'))
  assert.deepEqual((await read()).items,[])
  await role('service_role')
  await rpc('sync_v1()')
  await db.exec("reset role")
  assert.equal((await db.query("select count(*) n from intel_weekly.examples where before_text is not null or after_text is not null")).rows[0].n,0)
  console.log('Weekly review permissions, answers, retries, visibility and expiry passed.')
} finally { await db.close() }
