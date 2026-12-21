#!/usr/bin/env python3
"""Run the checked draft migration against two overlapping local PostgreSQL sessions.

Requires PostgreSQL 16+ on PATH. Creates its own socket-only cluster under /tmp.
All prior RPCs, identities, rows and effects are synthetic. No external credentials.
"""
import json
import os
from pathlib import Path
import select
import shutil
import signal
import subprocess as sp
import tempfile
import time


MIGRATION, = (Path(__file__).resolve().parents[2] / "supabase/migrations").glob("*_inbox_checked_draft_writes.sql")
BIN = Path(shutil.which("initdb") or "initdb").resolve().parent
ENV = {key: value for key, value in os.environ.items() if not key.startswith("PG")}
USER, PORT = "draft_test_admin", "55773"
OPERATOR = "00000000-0000-4000-8000-000000000001"
SLOT = "2032-04-04T10:00:00+00:00"
CONFLICT = {"ok": False, "error": "version_conflict"}

SCHEMA = """
create role authenticated;
create role anon;
create role service_role;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('fixture.uid', true),'')::uuid
$$;
create function public.cb34_p2_operator_lane_allowed(text) returns boolean language sql stable as $$
  select coalesce(current_setting('fixture.lane', true) in ('*', $1), false)
$$;
create table public.carousel_drafts (
  id uuid primary key, client_id text, updated_at timestamptz not null, published_at timestamptz,
  scheduled_at timestamptz, status text default 'review', board_visible boolean default false,
  post_body text default 'Original', taxonomy jsonb
);
create table public.scheduled_posts (id int primary key, clickup_task_id text,
  status text default 'pending', scheduled_at timestamptz, posted_at timestamptz);
create table public.effects (draft_id uuid, operation text);
grant usage on schema auth to authenticated;
grant select, update on public.carousel_drafts to authenticated;
grant select, update, delete on public.scheduled_posts to authenticated;
grant insert on public.effects to authenticated;
-- A one-microsecond increment detects clients that round revisions to milliseconds.
create function public.fixture_touch() returns trigger language plpgsql as $$
begin
  new.updated_at := old.updated_at + interval '1 microsecond';
  return new;
end $$;
create trigger fixture_touch before update on public.carousel_drafts
  for each row execute function public.fixture_touch();

create function public.operator_set_schedule_date(text,uuid,timestamptz) returns jsonb language plpgsql as $$
begin
  if $1 <> 'accept' then return '{"ok":false,"error":"bad_gate"}'; end if;
  insert into public.effects values ($2,'date');
  update public.carousel_drafts set scheduled_at=$3,
    status=case when $3 is null then 'review' else 'scheduled' end where id=$2;
  if $3 is null then
    delete from public.scheduled_posts where clickup_task_id=$2::text;
  elsif current_setting('fixture.fault',true) is distinct from 'missed' then
    update public.scheduled_posts set scheduled_at=$3 where clickup_task_id=$2::text and status='pending';
  end if;
  if current_setting('fixture.fault',true)='missing-pull' then return '{"ok":true}'; end if;
  return jsonb_build_object('ok',true,'id',$2,'pulled',$3 is null,'status','old');
end $$;
create function public.fixture_claim(uuid) returns jsonb language plpgsql as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('content-plan:ivan',0));
  update public.scheduled_posts set status='posting' where clickup_task_id=$1::text;
  return '{"claimed":true}';
end $$;
create function public.cb39_lane_ok(text) returns boolean language sql stable as $$
  select $1 in ('ivan','arch','risedtc','swishdm')
$$;
create function public.cb39_verdict_set(uuid,text,text[],text,uuid,integer) returns jsonb language plpgsql as $$
declare lane text;
begin
  perform pg_advisory_xact_lock(hashtextextended('cb39-verdict:' || $1::text,0));
  insert into public.effects values ($1,$2);
  select client_id into lane from public.carousel_drafts where id=$1;
  update public.carousel_drafts set status='approved' where id=$1 and client_id is null;
  return jsonb_build_object('draft_id',$1,'client_id',coalesce(lane,'ivan'),'verdict',$2,
    'draft_action',case when lane is null then 'approved' else 'none' end);
end $$;
create function public.content_plan_week(text) returns jsonb language sql stable as $$
  select jsonb_build_object('account',$1,'weeks',jsonb_build_array(
    jsonb_build_object('posts',(select jsonb_agg(jsonb_build_object('draft_id',id,'updated_at','untrusted')
      order by id desc) from public.carousel_drafts)),jsonb_build_object('posts','[]'::jsonb)))
$$;
create function public.content_plan_week_onboarding(text) returns jsonb language sql stable as $$
  select jsonb_build_object('account',$1,'weeks','[]'::jsonb)
$$;
create function public.operator_set_board_visible(text,uuid,boolean) returns jsonb language plpgsql as $$
begin
  if $1 <> 'accept' then return '{"ok":false,"error":"bad_gate"}'; end if;
  insert into public.effects values ($2,'board');
  update public.carousel_drafts set board_visible=$3 where id=$2;
  return jsonb_build_object('ok',true,'id',$2);
end $$;
create function public.operator_edit_draft_body(text,uuid,text) returns jsonb language plpgsql as $$
begin
  if $1 <> 'accept' then return '{"ok":false,"error":"bad_gate"}'; end if;
  insert into public.effects values ($2,'body');
  update public.carousel_drafts set post_body=$3,
    taxonomy=case when jsonb_typeof(taxonomy)='object'
      then taxonomy || '{"from_body_write":true}' else taxonomy end where id=$2;
  return jsonb_build_object('ok',true,'id',$2);
end $$;
"""


def exercise(socket):
    psql = [BIN / "psql", "-X", "-w", "-qAt", "-v", "ON_ERROR_STOP=1",
            "-h", socket, "-p", PORT, "-U", USER, "-d", "postgres"]

    def sql(statement):
        result = sp.run(psql, input=statement, env=ENV, text=True, capture_output=True, timeout=10)
        if result.returncode:
            raise RuntimeError(result.stderr)
        return result.stdout.strip()

    assert sql("select inet_server_addr() is null and current_setting('listen_addresses')='';") == "t"
    sql(SCHEMA)
    sql(MIGRATION.read_text())
    sql(next(MIGRATION.parent.glob('*_inbox_publisher_plan_and_approval_guards.sql')).read_text())
    sql("alter database postgres set timezone = 'UTC';")

    def as_user(query, lane="*", uid=OPERATOR, role="authenticated"):
        return f"set role {role}; set fixture.uid='{uid}'; set fixture.lane='{lane}'; {query}"

    def denied(expr, **identity):
        sql(as_user(f"""do $$ begin perform {expr}; raise exception 'unexpected access';
                 exception when insufficient_privilege then null; end $$;""", **identity))

    def overlap(first, second, refusal=CONFLICT):
        # Keep the winner uncommitted. Prove the other backend is blocked on it
        # before releasing the transaction, without relying on process timing.
        with sp.Popen(psql, env=dict(ENV, PGAPPNAME="winner"), stdin=sp.PIPE,
                      stdout=sp.PIPE, text=True) as winner:
            winner.stdin.write(as_user(f"begin; select {first};") + "\n")
            winner.stdin.flush()
            if not select.select([winner.stdout], [], [], 5)[0]:
                raise TimeoutError("first session did not respond")
            receipt = json.loads(winner.stdout.readline())
            with sp.Popen(psql + ["-c", as_user(f"select {second};")], env=dict(ENV, PGAPPNAME="contender"),
                          stdout=sp.PIPE, text=True) as other:
                try:
                    deadline = time.monotonic() + 2
                    while sql("""select exists(select from pg_stat_activity a, pg_stat_activity b
                         where a.application_name='contender' and b.application_name='winner'
                           and b.pid=any(pg_blocking_pids(a.pid)));""") != "t":
                        if other.poll() is not None or time.monotonic() > deadline:
                            raise AssertionError("second backend did not wait for the first")
                        time.sleep(0.02)
                finally:
                    winner.communicate("commit;\n", timeout=5)
                out, _ = other.communicate(timeout=5)
                assert winner.returncode == other.returncode == 0
                assert json.loads(out) == refusal, out
        return receipt

    def seed(n, client="'risedtc'", published="null", tax='{"prior":{"kept":true}}', queued=False):
        draft = f"'00000000-0000-4000-8000-{n:012}'"
        rev = f"'2031-08-03T11:22:33.1234{n:02}+00:00'"
        slot, status = (f"'{SLOT}'", "scheduled") if queued else ("null", "review")
        sql(f"""insert into carousel_drafts(id,client_id,updated_at,published_at,taxonomy,scheduled_at,status)
            values ({draft},{client},{rev},{published},'{tax}',{slot},'{status}');
            insert into scheduled_posts values ({n},{draft});""")
        return draft, rev

    def state(draft):
        return json.loads(sql(f"""select jsonb_build_object('row', to_jsonb(d),
            'effects', (select jsonb_agg(operation) from effects where draft_id=d.id),
            'queue', (select count(*) from scheduled_posts where clickup_task_id=d.id::text))
            from carousel_drafts d where d.id={draft};"""))

    published, published_rev = seed(90, published="now()")
    for n, (op, name, value, other_value) in enumerate([
        ("date", "set_schedule_date", f"'{SLOT}'", "'2032-04-06T10:00:00Z'"),
        ("board", "set_board_visible", "true", "false"),
        ("body", "edit_draft_body", "'New words'", "'Second edit'"),
    ], 1):
        draft, rev = seed(n)
        before, published_before = state(draft), state(published)

        def call(arg=value, client="'risedtc'", version=rev, target=draft, gate="accept"):
            return f"public.operator_{name}_checked('{gate}',{target},{arg},{client},{version})"

        for role in ["anon", "service_role"]:
            denied(call(), role=role)
        denied(call(), uid="")
        denied(call(), lane="arch")
        for attempt in [call(version="null"), call(version=f"{rev}::timestamptz - interval '1 microsecond'"),
                        call(client="'arch'"), call(target=published, version=published_rev)]:
            assert json.loads(sql(as_user(f"select {attempt};"))) == CONFLICT, attempt
        refusal = json.loads(sql(as_user(f"select {call(gate='reject')};")))
        assert refusal == {"ok": False, "error": "bad_gate"}
        assert state(draft) == before and state(published) == published_before, "rejection changed draft or effects"
        result = overlap(call(), call(other_value))
        after = state(draft)
        row = after["row"]
        assert result["ok"] is True and after["effects"] == [op], after
        assert result["updated_at"] == row["updated_at"] != before["row"]["updated_at"]
        if op == "body":
            assert row["post_body"] == "New words"
            tax = row["taxonomy"]
            assert tax["prior"] == {"kept": True} and tax["from_body_write"] is True
            assert tax["human_edited"] is True and tax["human_edited_at"]
        else:
            assert all(result[key] == row[key] for key in ["status", "board_visible", "scheduled_at"])
            if op == "date":
                assert row["scheduled_at"] == SLOT and row["status"] == "scheduled"
            else:
                assert row["board_visible"] is True
        print(f"PASS {op} — role, lane, version, published and refusal guards. Two overlapping calls, one effect.")

    for n, (client, mismatch) in enumerate([("null", "'ivan'"), ("'ivan'", "null")], 11):
        draft, rev = seed(n, client=client, queued=True)
        def pull(expected):
            return json.loads(sql(as_user(f"""select public.operator_set_schedule_date_checked(
                'accept',{draft},null,{expected},{rev});""", lane="ivan")))
        assert pull(mismatch) == CONFLICT
        result = pull(client)
        if client == "'ivan'":
            assert result == {"ok": False, "error": "bad_status"}
            assert state(draft)["queue"] == 1 and not state(draft)["effects"]
            continue
        assert result["ok"] and result["pulled"] and result["scheduled_at"] is None
        assert result["status"] == "review" and state(draft)["queue"] == 0
        assert state(draft)["effects"] == ["date"]
    print("PASS owner pull — NULL cancelled, explicit ivan safely refused without dropping its slot.")

    for n, (original, key, expected) in enumerate([('{"format":"kept"}', "format", "kept"),
                                                   ("legacy text", "structure_used", "legacy text")], 21):
        draft, rev = seed(n, client="'swishdm'", tax=json.dumps(original))
        result = json.loads(sql(as_user(f"""select public.operator_edit_draft_body_checked(
            'accept',{draft},'Edited','swishdm',{rev});""", lane="ivan")))
        tax = state(draft)["row"]["taxonomy"]
        assert result["ok"] and tax[key] == expected and tax["human_edited"] is True
    print("PASS SwishDM edit — encoded object and legacy taxonomy preserved.")


    for n, (status, error) in enumerate([('posting','posting'), ('posted','already_published'),
                                           ('queued_v2','posting'), ('sent','already_published')], 31):
        draft, rev = seed(n, client="null", queued=True)
        sql(f"""update scheduled_posts set status='{status}',
            posted_at=case when '{status}'='sent' then now() end where id={n};""")
        before = state(draft)
        for when in ["null", "'2033-01-03T10:00:00Z'"]:
            result = sql(as_user(f"select operator_set_schedule_date_checked('accept',{draft},{when},null,{rev});"))
            assert json.loads(result) == {"ok": False, "error": error}
            assert state(draft) == before

    draft, rev = seed(35, client="null", queued=True)
    move = f"operator_set_schedule_date_checked('accept',{draft},'{SLOT}',null,{rev})"
    assert overlap(f"fixture_claim({draft})", move, {"ok": False, "error": "posting"})["claimed"]
    assert not state(draft)["effects"]
    print("PASS publisher claim and completed post block both move and cancellation.")

    draft, rev = seed(36, client="null", queued=True)
    before = state(draft)
    for fault, when, reason in [('missed', f"'{SLOT}'", 'inconsistent schedule'),
                                ('missing-pull', 'null', 'cancellation not confirmed')]:
        try:
            sql(as_user(f"""set fixture.fault='{fault}';
                select operator_set_schedule_date_checked('accept',{draft},{when},null,{rev});"""))
        except RuntimeError as exc:
            assert reason in str(exc), exc
        else:
            raise AssertionError("incomplete schedule receipt committed")
        assert state(draft) == before
    result = json.loads(sql(as_user(f"""select operator_set_schedule_date_checked(
        'accept',{draft},'2033-01-03T10:00:00Z',null,{rev});""")))
    assert result["pulled"] is False
    assert sql(f"select scheduled_at='{result['scheduled_at']}' from scheduled_posts where id=36;") == "t"
    print("PASS failed queue retime and missing cancellation receipt rolled back. Successful move matches queue.")

    draft, rev = seed(40, client="null")
    approve = f"cb39_approve_checked({draft},null,{rev})"
    for role in ["anon", "service_role"]:
        denied(approve, role=role)
        denied("content_plan_week_checked('ivan')", role=role)
    denied(approve, uid="")
    denied(approve, lane="arch")
    denied("content_plan_week_checked('ivan')", uid="")
    denied("content_plan_week_checked('other')")
    for attempt in [f"cb39_approve_checked({draft},null,null)",f"cb39_approve_checked({draft},'arch',{rev})",
                    f"cb39_approve_checked({published},'risedtc',{published_rev})"]:
        assert json.loads(sql(as_user(f"select {attempt};"))) == CONFLICT
    assert not state(draft)["effects"]
    result = overlap(approve, approve)
    after = state(draft)
    assert after["effects"] == ["keep"] and result["draft_updated_at"] == after["row"]["updated_at"]
    assert result["draft_action"] == "approved" and after["row"]["status"] == "approved"
    stale, old = seed(41, client="null")
    sql(f"update carousel_drafts set post_body='Edited' where id={stale};")
    assert json.loads(sql(as_user(f"select cb39_approve_checked({stale},null,{old});"))) == CONFLICT
    assert not state(stale)["effects"]
    client, version = seed(42)
    client_result = json.loads(sql(as_user(f"select cb39_approve_checked({client},'risedtc',{version});")))
    assert client_result["draft_action"] == "none" and state(client)["row"]["status"] == "review"
    print("PASS exact reviewed version, overlapping approval, client verdict and access limits.")

    weeks = json.loads(sql(as_user("select content_plan_week_checked('ivan');")))["weeks"]
    posts = weeks[0]["posts"]
    assert weeks[1]["posts"] == [] and [p["draft_id"] for p in posts] == sorted([p["draft_id"] for p in posts], reverse=True)
    revisions = {p["draft_id"]:p.get("updated_at") for p in posts}
    assert revisions[draft.strip("'")] == after["row"]["updated_at"] and revisions[client.strip("'")] is None
    assert json.loads(sql(as_user("select content_plan_week_checked('swishdm');")))["weeks"] == []
    print("PASS Plan preserves week/post order and onboarding, with exact revisions only for the requested account.")


def main():
    if not __debug__:
        raise RuntimeError("Run without -O so assertions are enabled")
    def interrupt(*_):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, interrupt)
    with tempfile.TemporaryDirectory(prefix="draft-check-", dir="/tmp") as tmp:
        socket = Path(tmp)
        data = socket / "data"
        ctl = [BIN / "pg_ctl", "-D", data, "-w", "-t", "10"]
        sp.run([BIN / "initdb", "-D", data, "-U", USER, "--auth-local=trust", "--auth-host=reject",
                "--locale=C", "-E", "UTF8", "--no-sync", "--wal-segsize=1"],
               check=True, env=ENV, stdout=sp.DEVNULL)
        with (data / "postgresql.conf").open("a") as conf:
            conf.write(f"""
listen_addresses = ''
unix_socket_directories = '{socket}'
unix_socket_permissions = 0700
port = {PORT}
shared_buffers = '8MB'
min_wal_size = '2MB'
max_wal_size = '16MB'
""")
        try:
            sp.run(ctl + ["-l", socket / "server.log", "start"], check=True, env=ENV)
            exercise(socket)
        finally:
            if (data / "postmaster.pid").exists():
                sp.run(ctl + ["-m", "immediate", "stop"], check=True, env=ENV)
    print("PASS temporary cluster removed.")


if __name__ == "__main__":
    main()
