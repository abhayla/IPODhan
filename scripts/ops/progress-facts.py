#!/usr/bin/env python3
"""Collects, in one call, the facts the three scheduled progress checks (D152) can get from a script.

Read only. Each model step of a scheduled check re-reads everything loaded before it, so facts are
gathered here instead of one tool call at a time. A section that cannot be read prints
"NOT MEASURED" and the exit code is 2: a check must never turn a missing fact into a PASS.

  python3 -I progress-facts.py approach|delivery|tokens [--records DIR]
"""
import argparse, datetime as dt, glob, json, os, re, statistics, subprocess, sys, tempfile

REPO = "abhayla/ipodhan"
RECORDS = "/mnt/project-files/tokens/"
NIGHTLY = "/mnt/project-files/checks/nightly-page-check/"
IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
NOW = dt.datetime.now(dt.timezone.utc)
RELEASE_BASELINE_SINCE = dt.datetime(2026, 12, 22, tzinfo=dt.timezone.utc)
TOKEN_WINDOW_START = dt.datetime(2026, 12, 24, tzinfo=dt.timezone.utc)
FAILED = []


def when(text):
    return dt.datetime.fromisoformat(text.replace("Z", "+00:00"))


def ist(t):
    return t.astimezone(IST).strftime("%d %b %H:%M")


def run(*args):
    done = subprocess.run(args, capture_output=True, text=True, timeout=180)
    if done.returncode:
        raise RuntimeError(f"{' '.join(args[:3])}: {done.stderr.strip()[:200]}")
    return done.stdout


def api(path, raw=False):
    accept = ["-H", "Accept: application/vnd.github.raw"] if raw else []
    out = run("gh", "api", *accept, f"repos/{REPO}/{path}")
    return out if raw else json.loads(out)


def section(name, fn, *args):
    print(f"\n== {name}")
    try:
        fn(*args)
    except Exception as err:  # every failure must reach the report, never stop the other sections
        FAILED.append(name)
        print(f"NOT MEASURED: {type(err).__name__}: {str(err)[:200]}")


def merged_prs():
    prs = []
    for page in (1, 2, 3, 4):
        batch = api(f"pulls?state=closed&base=main&sort=updated&direction=desc&per_page=100&page={page}")
        prs += [p for p in batch if p["merged_at"]]
        if len(batch) < 100 or when(batch[-1]["updated_at"]) < RELEASE_BASELINE_SINCE - dt.timedelta(days=2):
            break
    return prs


def show_merged(prs, hours=24):
    recent = sorted((p for p in prs if NOW - when(p["merged_at"]) < dt.timedelta(hours=hours)), key=lambda p: p["merged_at"])
    print(f"{len(recent)} pull requests merged in the last {hours} h")
    for p in recent:
        print(f"  #{p['number']} {ist(when(p['merged_at']))} {p['title'][:90]}")


def open_prs():
    got = api("pulls?state=open&base=main&per_page=100")
    fresh = [p for p in got if NOW - when(p["updated_at"]) < dt.timedelta(days=2)]
    print(f"{len(got)} open pull requests; {len(fresh)} updated in the last 48 h:")
    for p in fresh:
        print(f"  #{p['number']} {'draft ' if p['draft'] else ''}updated {ist(when(p['updated_at']))} {p['title'][:80]}")


def runs(hours=24):
    since = (NOW - dt.timedelta(hours=hours)).strftime("%Y-%m-%dT%H:%M:%SZ")
    found = {}
    queries = [("failure", f"status={c}&{f}") for c in ("failure", "timed_out", "startup_failure")
               for f in ("branch=main", "event=schedule", "event=workflow_dispatch")]
    queries += [(s, f"status={s}") for s in ("in_progress", "queued")]
    for key, query in queries:
        got = api(f"actions/runs?per_page=100&{query}&created=%3E%3D{since}")
        if got["total_count"] > 100:
            print(f"only 100 of {got['total_count']} runs read for {query}")
        found.setdefault(key, {}).update({r["id"]: r for r in got["workflow_runs"]})
    bad = [r for r in found["failure"].values()
           if r["head_branch"] == "main" or r["head_branch"].startswith("release/") or r["event"] == "schedule"]
    stuck = [r for s in ("in_progress", "queued") for r in found.get(s, {}).values()
             if NOW - when(r["created_at"]) > dt.timedelta(minutes=60)]
    print(f"last {hours} h: failed on main, release or schedule: {len(bad)}; unfinished over 60 min: {len(stuck)}")
    by_name = {}
    for r in sorted(bad + stuck, key=lambda r: r["created_at"]):
        by_name.setdefault(r["name"], []).append(r)
    for name, group in by_name.items():
        r = group[-1]
        print(f"  {name}: {len(group)}, latest {r['head_branch']} {r['conclusion'] or r['status']} {ist(when(r['created_at']))} run {r['id']}")


def versions():
    for host in ("ipodhan.com", "staging.ipodhan.com"):
        data = json.loads(run("curl", "-sf", "--max-time", "30", f"https://{host}/api/version"))["data"]
        print(f"{host}: {data['sha']} built {ist(when(data['builtAt']))}")


def page_counts():
    last = api("actions/workflows/page-completeness.yml/runs?status=completed&per_page=1")["workflow_runs"][0]
    job = api(f"actions/runs/{last['id']}/jobs")["jobs"][0]["id"]
    log = api(f"actions/jobs/{job}/logs", raw=True)
    lines = [l.split("RESULT_JSON ", 1)[1] for l in log.splitlines() if "RESULT_JSON {" in l]
    if not lines:
        raise RuntimeError(f"run {last['id']} ({last['conclusion']}) printed no RESULT_JSON")
    result = json.loads(lines[-1])
    print(f"nightly run {last['id']} {last['conclusion']}, generated {ist(when(result['generatedAt']))}: ok={result['ok']} "
          f"problems={json.dumps(result['problems'])[:600]}")
    print(f"totals: {json.dumps(result['total'])[:900]}")
    print("new rows: " + ", ".join(r["id"] for r in result["newRows"])[:600])
    for pattern in ("*by-type*.md", "*settled-count*.md"):
        files = sorted(glob.glob(NIGHTLY + pattern), key=os.path.basename)
        if not files:
            raise RuntimeError(f"no {pattern} count file")
        print(f"--- newest {pattern}: {files[-1]}")
        with open(files[-1], encoding="utf-8") as f:
            print(f.read().split("\n## Before")[0].strip()[:3000])


def spec_numbers():
    names = [e["name"] for e in api("contents/docs/modules?ref=main") if e["name"].endswith(".md")]
    found = {}
    for name in names:
        for n in re.findall(r"(?<![A-Za-z-])D(\d{3})\b", api(f"contents/docs/modules/{name}?ref=main", raw=True)):
            found.setdefault(int(n), set()).add(name)
    seen = sorted(n for n in found if n >= 130)
    print(f"{len(names)} files in docs/modules on main. D130+ named there: "
          + ("; ".join(f"D{n} ({', '.join(sorted(found[n]))})" for n in seen) or "none"))


def contains(clone, commit, head):
    return subprocess.run(["git", "-C", clone, "merge-base", "--is-ancestor", commit, head], capture_output=True).returncode == 0


def deploys():
    """Successful deploy jobs, oldest first: (slot, sha, finished, branch, run id)."""
    out = []
    listed = api("actions/workflows/deploy-linux.yml/runs?status=success&per_page=100")["workflow_runs"]
    for r in listed:
        if when(r["created_at"]) < RELEASE_BASELINE_SINCE - dt.timedelta(days=2):
            continue
        for job in api(f"actions/runs/{r['id']}/jobs")["jobs"]:
            slot = re.match(r"Deploy \((prod|staging)\)", job["name"])
            if slot and job["conclusion"] == "success":
                out.append((slot.group(1), r["head_sha"], when(job["completed_at"]), r["head_branch"], r["id"]))
    return sorted(out, key=lambda d: d[2])


def waits(prs):
    done = deploys()
    prod, staging = [], [d for d in done if d[0] == "staging"]
    for d in done:
        if d[0] == "prod" and d[1] not in [p[1] for p in prod]:
            prod.append(d)
    if len(prod) < 4 or not staging:
        raise RuntimeError(f"only {len(prod)} production releases and {len(staging)} staging deploys found")
    with tempfile.TemporaryDirectory() as tmp:
        run("git", "clone", "-q", "--bare", "--filter=tree:0", f"https://github.com/{REPO}", tmp)
        missing = [d[1] for d in prod + staging if subprocess.run(
            ["git", "-C", tmp, "cat-file", "-e", d[1]], capture_output=True).returncode]
        if missing:
            run("git", "-C", tmp, "fetch", "-q", "origin", *sorted(set(missing)))
        per_release = []
        for before, this in zip(prod, prod[1:]):
            if this[2] < RELEASE_BASELINE_SINCE:
                continue
            found = []
            for p in prs:
                sha = p["merge_commit_sha"]
                if not contains(tmp, sha, this[1]) or contains(tmp, sha, before[1]):
                    continue
                first = next((s for s in staging if s[2] <= this[2] and contains(tmp, sha, s[1])), None)
                found.append((p["number"], (this[2] - first[2]).total_seconds() / 3600 if first else None))
            per_release.append((this, found))
    for this, found in per_release[-3:]:
        hours = [h for _, h in found if h is not None]
        print(f"release {this[1][:9]} {ist(this[2])} {this[3]} run {this[4]}: {len(found)} PRs, median wait "
              f"{statistics.median(hours):.1f} h" if hours else f"release {this[1][:9]} {ist(this[2])} {this[3]} run {this[4]}: {len(found)} PRs")
    for label, chosen in (("LAST 3 RELEASES", per_release[-3:]), ("all releases since 22 Dec", per_release)):
        hours = [h for _, found in chosen for _, h in found if h is not None]
        unseen = [n for _, found in chosen for n, h in found if h is None]
        if not hours:
            raise RuntimeError(f"no pull request matched for {label}")
        print(f"{label}: median staging-to-live wait {statistics.median(hours):.1f} h over {len(hours)} PRs; "
              f"{len(unseen)} shipped with no staging deploy seen {unseen[:10]}")
    day = [d for d in prod if NOW - d[2] < dt.timedelta(hours=24)]
    print(f"production releases in the last 24 h: {len(day)}")
    newest_merge = max(when(p["merged_at"]) for p in prs)
    print(f"newest merge {ist(newest_merge)}; newest staging deploy {ist(staging[-1][2])} ({staging[-1][1][:9]})")


def enforcement_files():
    tree = api("git/trees/main?recursive=1")["tree"]
    wanted = re.compile(r"paperwork|release|lean|context|size|staging|handover|group", re.I)
    names = [e["path"] for e in tree if e["type"] == "blob" and wanted.search(os.path.basename(e["path"]))
             and e["path"].startswith((".github/workflows/", "scripts/"))]
    print("files on main that could enforce a D150 step (name match only, open one to prove it): " + ", ".join(names))


def records(directory):
    rows = []
    for p in glob.glob(os.path.join(directory, "sessions", "*.json")):
        with open(p, encoding="utf-8") as f:
            r = json.load(f)
        r["id"] = os.path.basename(p)[:-5]
        rows.append(r)
    if not rows:
        raise RuntimeError(f"no records under {directory}")
    return rows


def used_between(rec, start, end):
    """Same counting as usage_ledger.py per-pr: a session with no earlier reading is undercounted."""
    readings = rec.get("history") or [{"at": rec["last_activity"], "total": rec["total_tokens"]}]
    inside = [r for r in readings if start < when(r["at"]) <= end]
    if not inside:
        return None, False
    before = [r for r in readings if when(r["at"]) <= start]
    if before:
        return max(0, inside[-1]["total"] - before[-1]["total"]), False
    if rec.get("created") and when(rec["created"]) >= start:
        return inside[-1]["total"], False
    return max(0, inside[-1]["total"] - inside[0]["total"]), True


def token_facts(directory, prs):
    with open(os.path.join(directory, "sweep-state.json"), encoding="utf-8") as f:
        state = json.load(f)
    age = (NOW - when(state["last_sweep"])).total_seconds() / 3600
    print(f"last sweep {ist(when(state['last_sweep']))} ({age:.1f} h ago)")
    rows = records(directory)
    by_id = {r["id"]: r for r in rows}
    gaps = [s for s, last in state.get("finished", {}).items()
            if s not in by_id or when(by_id[s]["last_activity"]) + dt.timedelta(minutes=10) < when(last)]
    print(f"finished sessions the sweep has seen: {len(state.get('finished', {}))}, without an up-to-date record: {len(gaps)} {gaps[:20]}")
    day_start = NOW - dt.timedelta(hours=24)
    day = [r for r in rows if when(r["last_activity"]) > day_start]
    print(f"records with activity in 24 h: {len(day)}. Last 6 characters of each id, to match against the session list: "
          + " ".join(r["id"][-6:] for r in day))
    for label, start in (("last 24 h", day_start), ("since 24 Dec", TOKEN_WINDOW_START)):
        whole = sum(r["total_tokens"] for r in rows if when(r["last_activity"]) > start)
        counted = [used_between(r, start, NOW) for r in rows]
        used = sum(u for u, _ in counted if u is not None)
        merged = sum(1 for p in prs if start < when(p["merged_at"]) <= NOW)
        print(f"{label}: {used:,} tokens, {merged} merged PRs, {used // max(merged, 1):,} per PR; "
              f"{sum(n for _, n in counted)} sessions with no starting reading (undercounted). "
              f"Upper bound, whole-life tokens of sessions active then: {whole:,}, {whole // max(merged, 1):,} per PR")
    by_model, kinds = {}, {}
    for r in day:
        for model, c in r["models"].items():
            by_model[model] = by_model.get(model, 0) + sum(c[k] for k in c if k not in ("usd", "web"))
            for k, v in c.items():
                if k not in ("usd", "web"):
                    kinds[k] = kinds.get(k, 0) + v
    total = sum(kinds.values()) or 1
    print("records active in 24 h, whole-life tokens by model: " + ", ".join(f"{m} {v:,}" for m, v in by_model.items())
          + f"; re-reading {100 * kinds.get('cache_read', 0) / total:.0f}%")
    big = sorted((r for r in day if r["total_tokens"] > 25_000_000), key=lambda r: -r["total_tokens"])
    print(f"threads over 25M active in 24 h: {len(big)}")
    for r in big[:15]:
        print(f"  {r['total_tokens']:,} ${r['total_usd']:.2f} {r.get('title')}")
    print("checks and sweep, records active in 24 h:")
    for r in sorted(day, key=lambda r: r["last_activity"]):
        if re.search(r"^Check:|token record sweep|token sweep", r.get("title") or "", re.I):
            print(f"  {ist(when(r['last_activity']))} {r.get('title')}: {r['total_tokens']:,} ${r['total_usd']:.2f} {','.join(r['models'])}")
    titles = [(r.get("title") or "") for r in rows]
    print(f"D149 raw facts over {len(rows)} records: with an opus model (reviews) "
          f"{sum(any('opus' in m for m in r['models']) for r in rows)}; with a haiku model {sum(any('haiku' in m for m in r['models']) for r in rows)}; "
          f"title has Release {sum('release' in t.lower() for t in titles)}; scheduled check or sweep titles "
          f"{sum(bool(re.search(r'^Check:|sweep', t, re.I)) for t in titles)}; coordinator titles {sum('coordinator' in t.lower() for t in titles)}; "
          f"start_load filled {sum(r.get('start_load') is not None for r in rows)}; row filled {sum(bool(r.get('row')) for r in rows)}; "
          f"more than one reading {sum(len(r.get('history') or []) > 1 for r in rows)}; unverified model prices {sum(bool(r.get('unverified_models')) for r in rows)}")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("check", choices=("approach", "delivery", "tokens"))
    ap.add_argument("--records", default=RECORDS)
    a = ap.parse_args()
    print(f"FACTS for the {a.check} check, read {ist(NOW)} IST")
    prs = []
    section("merged pull requests", lambda: (prs.extend(merged_prs()), show_merged(prs)))
    if a.check in ("approach", "delivery"):
        section("open pull requests", open_prs)
        section("workflow runs", runs)
        section("live versions", versions)
    if a.check == "approach":
        section("page count by IPO type", page_counts)
        section("D numbers in module specs", spec_numbers)
    if a.check == "delivery":
        section("staging-to-live wait per pull request", waits, prs)
        section("enforcement files", enforcement_files)
    if a.check == "tokens":
        section("token records", token_facts, a.records, prs)
    print(f"\nEND. Sections not measured: {', '.join(FAILED) or 'none'}")
    sys.exit(2 if FAILED else 0)


if __name__ == "__main__":
    main()
