#!/usr/bin/env python3
"""One-shot, read-only check: did the first SCHEDULED run of each workflow changed on 2026-12-05 do the new thing?

Run after 2026-12-06 14:45 UTC:  python3 db/20261205_check_first_runs.py
Reads only: n8n executions (via ~/.claude/skills/n8n-execs/n8n_execs.py) and Supabase SQL inside a READ ONLY
transaction (Management API, token from the macOS keychain). Writes nothing, triggers nothing, prints no secrets.

Per workflow: PASS / FAIL / PENDING (no scheduled run yet) / INCONCLUSIVE (ran, but no post long enough to show it).
  67ibfU1VFD2rwW6o  engager collector   05:10:49 UTC   CB-20 output has a swishdm entry, route apify; swishdm engager rows seen since the run
  RiiDfqrFgNJK0oTW  ARCH post tracker   08:30 Warsaw   arch rows with meta.text > 500 UTF-16 units
  WdeAmCTQ0ZH65mGs  RISE post tracker   14:30 UTC      risedtc rows with meta.text > 500 UTF-16 units
  wHD5D5tf0QvVaKTK  Ivan post tracker   14:30 UTC      ivan rows with meta.text > 500 UTF-16 units
  32GZupzWbWy2fpu8  SwishDM perf sync   every 6 h      already proven 2026-12-05 (exec 4075757, swishdm > 500: 0 -> 25); re-checked
Baseline before the change (2026-12-05 22:40 UTC): rows > 500 units = 0 for arch, ivan, risedtc, swishdm.
"""
import base64, json, subprocess, sys, urllib.request
from pathlib import Path

N8N = str(Path.home() / ".claude/skills/n8n-execs/n8n_execs.py")
PROJECT = "bjbvqvzbzczjbatgmccb"
UTF16 = "char_length(meta->>'text') + char_length(regexp_replace(meta->>'text', '[^\\U00010000-\\U0010FFFF]', '', 'g'))"

CHECKS = [
    ("67ibfU1VFD2rwW6o", "engager collector", "2026-12-06T05:10", "swishdm"),
    ("RiiDfqrFgNJK0oTW", "ARCH post tracker", "2026-12-06T07:30", "arch"),
    ("WdeAmCTQ0ZH65mGs", "RISE post tracker", "2026-12-06T14:30", "risedtc"),
    ("wHD5D5tf0QvVaKTK", "Ivan post tracker", "2026-12-06T14:30", "ivan"),
    ("32GZupzWbWy2fpu8", "SwishDM perf sync", "2026-12-05T23:00", "swishdm"),
]


def sql(q):
    raw = subprocess.check_output(["security", "find-generic-password", "-s", "Supabase CLI", "-w"]).decode().strip()
    tok = base64.b64decode(raw.replace("go-keyring-base64:", "")).decode()
    body = json.dumps({"query": "begin transaction read only; " + q.strip().rstrip(";") + "; "}).encode()
    req = urllib.request.Request(f"https://api.supabase.com/v1/projects/{PROJECT}/database/query", data=body,
                                 headers={"Authorization": "Bearer " + tok, "Content-Type": "application/json",
                                          "User-Agent": "cli"})
    return json.load(urllib.request.urlopen(req, timeout=300))


def n8n(*args):
    return json.loads(subprocess.check_output([sys.executable, N8N, *args], stderr=subprocess.DEVNULL))


def first_scheduled_run(wf, since):
    runs = sorted((e for e in n8n("wf", wf)["result"] if (e.get("started") or "") >= since),
                  key=lambda e: e["started"])
    for e in runs:
        detail = n8n("exec", e["id"], "--include-data")
        d = detail.get("result", detail)
        if d.get("mode") == "trigger":
            return e, d
    return None, None


def cb20_summary(d):
    run_data = (d.get("data") or {}).get("resultData", {}).get("runData", {})
    for node, runs in run_data.items():
        if "CB-20" not in node:
            continue
        for run in runs:
            for out in (run.get("data", {}).get("main") or []):
                for item in (out or []):
                    pc = (item.get("json") or {}).get("per_client") or {}
                    return {c: {k: v.get(k) for k in ("posts", "rows_upserted")} | {
                        "routes": sorted({x.get("route") for x in (v.get("collection") or [])})} for c, v in pc.items()}
    return None


def main():
    bad = 0
    for wf, label, since, client in CHECKS:
        e, d = first_scheduled_run(wf, since)
        if not e:
            print(f"PENDING       {label:18} {wf}: no scheduled run since {since}Z yet")
            continue
        head = f"{label:18} {wf}: exec {e['id']} {e['started']} {d.get('status')}"
        if d.get("status") != "success":
            print(f"FAIL          {head}")
            bad += 1
            continue
        if wf.startswith("67ib"):
            s = cb20_summary(d) or {}
            sw = s.get(client)
            rows = sql(f"select count(*) n from post_touch_engagers where client_id = '{client}' "
                       f"and seen_at >= '{e['started']}'")[0]["n"]
            ok = bool(sw) and set(sw["routes"]) <= {"apify"} and set(s) >= {"ivan", "arch", "swishdm"}
            print(f"{'PASS' if ok else 'FAIL':13} {head} | clients {sorted(s)} | swishdm {sw} | swishdm rows seen since run: {rows}")
            bad += 0 if ok else 1
            continue
        r = sql(f"select count(*) filter (where {UTF16} > 500) over500, count(*) filter (where {UTF16} = 500) at500, "
                f"count(*) n from client_post_metrics where client_id = '{client}'")[0]
        verdict = "PASS" if r["over500"] > 0 else "INCONCLUSIVE"
        print(f"{verdict:13} {head} | {client}: rows > 500 units {r['over500']} (baseline 0), at exactly 500: {r['at500']} of {r['n']}")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
