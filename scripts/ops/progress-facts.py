#!/usr/bin/env python3
"""Collects, in one call, the facts the three scheduled progress checks (D152) can get from a script.

Read only. Each model step of a scheduled check re-reads everything loaded before it, so facts are
gathered here instead of one tool call at a time. A section that cannot be read prints
"NOT MEASURED" and the exit code is 2: a check must never turn a missing fact into a PASS.

  python3 -I progress-facts.py approach|delivery|releases|tokens [--records DIR] [--reviews FILE ...]

releases prints, for each production release of the last 24 h, the time of every stage of every fix in it
(review PASS, merged, version fixed, test site, hold, release review go, live) and names each fix over 4 h
with its slowest stage (requirement 14.1). delivery prints the same inside its wider report.

--reviews takes the files a db_query of the tracker's "reviews" collection saved (as_file), one JSON
document per line: a script cannot read the tracker itself. Pass every page: the script marks the waits
NOT MEASURED when the newest record it was given is older than the newest release.
"""
import argparse, atexit, datetime as dt, functools, glob, json, os, re, shutil, statistics, subprocess, sys, tempfile

REPO = "abhayla/ipodhan"
RECORDS = "/mnt/project-files/tokens/"
NIGHTLY = "/mnt/project-files/checks/nightly-page-check/"
IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
NOW = dt.datetime.now(dt.timezone.utc)
BASELINE_FIRST_DAY = dt.datetime(2026, 12, 22, tzinfo=dt.timezone.utc)
# Deploy job logs are deleted after the repository's retention period (default 90 days, setting not readable
# from here), and one missing log fails the whole waits section.
LOG_WINDOW = dt.timedelta(days=30)


def log_window_start(now):
    return max(BASELINE_FIRST_DAY, now - LOG_WINDOW)


RELEASE_BASELINE_SINCE = log_window_start(NOW)
TOKEN_WINDOW_START = dt.datetime(2026, 12, 24, tzinfo=dt.timezone.utc)
PAGE_CAP = 30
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


def pages(path, key, stamp):
    """Every item back to the start date. A list that is longer than PAGE_CAP pages is an error, never a shorter list."""
    for page in range(1, PAGE_CAP + 1):
        got = api(f"{path}&per_page=100&page={page}")
        batch = got[key] if key else got
        yield from batch
        if len(batch) < 100 or when(batch[-1][stamp]) < RELEASE_BASELINE_SINCE - dt.timedelta(days=2):
            return
    raise RuntimeError(f"page cap of {PAGE_CAP} hit before reaching the start date: {path}")


def merged_prs():
    listed = pages("pulls?state=closed&base=main&sort=updated&direction=desc", None, "updated_at")
    return [p for p in listed if p["merged_at"]]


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


def served(host):
    return json.loads(run("curl", "-sf", "--max-time", "30", f"https://{host}/api/version"))["data"]


def versions():
    for host in ("ipodhan.com", "staging.ipodhan.com"):
        data = served(host)
        print(f"{host}: {data['sha']} built {ist(when(data['builtAt']))}")
    # `data` is the test site's. A build time newer than the last merge says nothing about what it was built from.
    print(f"TEST SITE AGAINST MAIN: {against_main(api(f"commits/{data['sha']}")['sha'])}")


@functools.cache
def clone():
    tmp = tempfile.mkdtemp()
    atexit.register(shutil.rmtree, tmp, True)
    run("git", "clone", "-q", "--bare", "--filter=tree:0", f"https://github.com/{REPO}", tmp)
    return tmp


def have(repo, shas):
    missing = sorted({s for s in shas if subprocess.run(
        ["git", "-C", repo, "cat-file", "-e", s], capture_output=True).returncode})
    if missing:
        run("git", "-C", repo, "fetch", "-q", "origin", *missing)


def off_main(repo, head, *exclude):
    """(sha, message) of every commit on `head` that main does not have, leaving out what `exclude` already has."""
    out = run("git", "-C", repo, "log", "--format=%H%x1f%B%x1e", head, "--not", "main", *exclude)
    return [tuple(c.strip().split("\x1f", 1)) for c in out.split("\x1e") if c.strip()]


def copied_prs(commits):
    """Which pull requests a list of copied commits came from: ({number: [shas]}, [unmatched commit lines])."""
    found, unmatched = {}, []
    for sha, message in commits:
        subject = message.splitlines()[0]
        named = re.match(r"Merge (?:PR|pull request) #?(\d+)\b", subject) or re.search(r"\(#(\d+)\)$", subject)
        numbers = [int(named.group(1))] if named else []
        source = re.findall(r"\(cherry picked from commit ([0-9a-f]{7,40})\)", message)
        if not numbers and source:
            numbers = [p["number"] for p in api(f"commits/{source[-1]}/pulls")]
        if not numbers:
            unmatched.append(f"{sha[:9]} {subject[:70]}")
        for number in numbers:
            found.setdefault(number, []).append(sha)
    return found, unmatched


def against_main(sha):
    """Whether a commit is on main, judged by what it contains."""
    repo = clone()
    have(repo, [sha])
    short = sha[:9]
    if contains(repo, sha, "main"):
        behind = run("git", "-C", repo, "rev-list", "--count", f"{sha}..main").strip()
        return f"{short} is on main, {behind} commits behind its head"
    tree = run("git", "-C", repo, "rev-parse", f"{sha}^{{tree}}").strip()
    for line in run("git", "-C", repo, "log", "--format=%H %T", "-1000", "main").splitlines():
        same, its_tree = line.split()
        if its_tree == tree:
            return f"{short} has exactly the files of main commit {same[:9]}"
    own = off_main(repo, sha)
    copies, unmatched = copied_prs(own)
    lacks = run("git", "-C", repo, "rev-list", "--count", f"{sha}..main").strip()
    differ = len(run("git", "-C", repo, "diff", "--name-only", "--no-renames", sha, "main").splitlines())
    return (f"{short} is NOT on main: {differ} files differ from main's head; it has {len(own)} commits main does not "
            f"(copied from PRs {sorted(copies)}, {len(unmatched)} matched to no PR) and lacks {lacks} commits of main")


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
    # The module specs are private pages (D214); docs/modules/*-spec.md only point to them. A script cannot open the
    # pages, so it must not report a count: the check saves the pages and counts the D numbers there.
    print("D numbers: NOT COUNTED by this script. The module specs are pages; count on the saved pages.")


@functools.cache
def ancestors(clone, head):
    return frozenset(run("git", "-C", clone, "rev-list", head).split())


def contains(clone, commit, head):
    """One history read per head: a git process per (commit, head) pair takes over 10 minutes on a month of releases."""
    return commit in ancestors(clone, head)


def deployed_sha(job_id, head_sha):
    """The commit a deploy job put live. A run's head_sha is the workflow branch, not the `ref` input it deployed."""
    done = re.findall(r"==> Deploy complete: ([0-9a-f]{7,40}) is live", api(f"actions/jobs/{job_id}/logs", raw=True))
    if not done:
        raise RuntimeError(f"deploy job {job_id} succeeded but its log names no deployed commit")
    return head_sha if head_sha.startswith(done[-1]) else api(f"commits/{done[-1]}")["sha"]


def deploys():
    """Successful deploy jobs, oldest first: (slot, sha, finished, branch, run id)."""
    out = []
    # No status filter: GitHub stops a filtered run list at 1,000 results without saying so.
    for r in pages("actions/workflows/deploy-linux.yml/runs?exclude_pull_requests=true", "workflow_runs", "created_at"):
        if r["conclusion"] != "success" or when(r["created_at"]) < RELEASE_BASELINE_SINCE - dt.timedelta(days=2):
            continue
        for job in api(f"actions/runs/{r['id']}/jobs")["jobs"]:
            slot = re.match(r"Deploy \((prod|staging)\)", job["name"])
            if slot and job["conclusion"] == "success":
                out.append((slot.group(1), deployed_sha(job["id"], r["head_sha"]), when(job["completed_at"]), r["head_branch"], r["id"]))
    return sorted(out, key=lambda d: d[2])


def review_time(text):
    """A review record's "date" field, written by hand in a few IST shapes; None when it has no time."""
    m = re.match(r"(\d{4}-\d{2}-\d{2}|\d{1,2} [A-Z][a-z]{2} \d{4}),? (?:about )?(\d{2}:\d{2})", text or "")
    if not m:
        return None
    return dt.datetime.combine(review_day(text), dt.time.fromisoformat(m.group(2)), IST)


def review_day(text):
    m = re.match(r"(\d{4}-\d{2}-\d{2}|\d{1,2} [A-Z][a-z]{2} \d{4})", text or "")
    if not m:
        return None
    return dt.datetime.strptime(m.group(1), "%Y-%m-%d" if "-" in m.group(1) else "%d %b %Y").date()


def pr_numbers(rec):
    """Every pull request a record names: one number, a list, "2345, 2344", or the keys of a shas map."""
    found = set()
    for value in (rec.get("pr"), rec.get("prs"), rec.get("prs_in_group"), rec.get("group_members"), list(rec.get("shas") or {})):
        for item in value if isinstance(value, list) else [value]:
            found.update(int(n) for n in re.findall(r"(?<![\w/.-])#?([1-9]\d{3})(?![\w-])", str(item or "")))
    return found


def review_docs(paths):
    """Each record once, however often its page was passed; an older copy never beats a newer version."""
    docs = {}
    for path in paths:
        with open(path, encoding="utf-8") as f:
            for line in f:
                if not line.strip():
                    continue
                doc = json.loads(line)
                key = doc.get("id") or doc["data"].get("id") or line
                if key not in docs or doc.get("version", 0) > docs[key].get("version", 0):
                    docs[key] = doc
    return docs.values()


def pass_times(paths):
    """PR number to its PASS times, then the oldest and newest record times."""
    found, read, oldest, newest, by_write = {}, 0, None, None, 0
    no_pr, no_time = [], []
    for doc in review_docs(paths):
        rec = doc["data"]
        read += 1
        at, day = review_time(rec.get("date")), review_day(rec.get("date"))
        wrote = when(doc["updatedAt"]) if doc.get("version") == 1 and doc.get("updatedAt") else None
        if not at and day and wrote and wrote.astimezone(IST).date() == day:
            at, fallback = wrote, True
        else:
            fallback = False
        seen = at or (dt.datetime.combine(day, dt.time(), IST) if day else None)
        oldest, newest = (min(filter(None, (oldest, seen)), default=None), max(filter(None, (newest, seen)), default=None))
        if rec.get("stage") == "D" or rec.get("verdict") != "PASS":
            continue
        numbers = pr_numbers(rec)
        label = doc.get("id") or rec.get("id") or "?"
        if not numbers:
            no_pr.append(label)
        elif not at:
            no_time.append(label)
        else:
            by_write += fallback
            for number in numbers:
                found.setdefault(number, []).append(at)
    print(f"{read} review records read, oldest {ist(oldest) if oldest else 'undated'}, newest {ist(newest) if newest else 'undated'}; "
          f"{len(no_pr) + len(no_time)} PASS records skipped: {len(no_pr)} name no PR number {no_pr[-5:]}, "
          f"{len(no_time)} have no time of day {no_time[-5:]}; {by_write} timed from the record's first write "
          f"because the date field has none")
    if not found:
        raise RuntimeError("no usable PASS record in " + ", ".join(paths))
    return found, oldest, newest


def reader_change(number):
    files = [f["filename"] for f in api(f"pulls/{number}/files?per_page=100")]
    return any(re.search(r"scraper/scripts/(extract_filing|read_)[^/]*\.py$|extractor-version-floors\.ts$", f) for f in files)


def passed_at(passes, number, cutoff):
    """The newest review PASS of a pull request up to its merge or first deploy; None when no record shows one."""
    return max((t for t in passes.get(number, []) if t <= cutoff + dt.timedelta(minutes=10)), default=None)


def version_fixed(found):
    """When the released commit was first checked, pre-flighted or deployed by hand off main: GitHub records no
    moment for the choice of a version itself."""
    return min((when(r["created_at"]) for r in found
                if r["event"] == "workflow_dispatch" and r["head_branch"] != "main"
                and (r["name"] == "CI" or r["name"].startswith(("Deploy Linux", "Release")))), default=None)


def release_go(docs, sha, live):
    """(go_at, release row) of the newest release review GO of this commit given before it went live."""
    found = []
    for doc in docs:
        rec = doc["data"]
        reviewed = str(rec.get("sha") or "")
        if rec.get("stage") == "REL" and rec.get("verdict") == "GO" and rec.get("go_at") \
                and len(reviewed) >= 9 and sha.startswith(reviewed) and when(rec["go_at"]) <= live:
            found.append((when(rec["go_at"]), rec.get("row")))
    return max(found, key=lambda f: f[0], default=(None, None))


def release_hold(issues, sha, row, live):
    """(first opened, last closed or None while open, issue numbers) of the test-site holds of this release.
    A hold opened by a deploy names the commit; one opened by hand names the release row. One opened after the
    release went live (a way-back proof, a later test deploy) is not part of its wait."""
    named = row and re.compile(rf"(?<![\w-]){re.escape(row)}(?![\w-])")
    mine = [i for i in issues if when(i["created_at"]) <= live and
            (i["title"] == f"staging hold: {sha[:12]}" or (named and named.search(f"{i['title']}\n{i.get('body') or ''}")))]
    if not mine:
        return None, None, []
    closed = [i["closed_at"] for i in mine]
    return (min(when(i["created_at"]) for i in mine), None if None in closed else max(map(when, closed)),
            sorted(i["number"] for i in mine))


def shown(t):
    return ist(t) if t else "missing"


def stage_report(releases):
    """Every stage of every fix of each release, then the fixes over 4 h with their slowest stage."""
    over, unknown, total_fixes = [], [], 0
    for rel in releases:
        start, end, numbers = rel["hold"]
        held = f"{ist(start)} to {ist(end) if end else 'still open'} (issues {numbers})" if start else "missing"
        print(f"release {rel['sha'][:9]} live {ist(rel['live'])}: version fixed {shown(rel['fixed'])}, "
              f"release review go {shown(rel['go'])}, test site held {held}")
        if rel["copied"]:
            print("  built off main, copied: " + " ".join(f"#{n}" for n in rel["copied"]))
        for fix in rel["fixes"]:
            total_fixes += 1
            marks = [("review PASS", fix["passed"]), ("merged", fix["merged"]), ("on test site", fix["tested"]),
                     ("version fixed", rel["fixed"]), ("test site held", start), ("review go", rel["go"]),
                     ("live", rel["live"])]
            print(f"  #{fix['number']} {fix['title'][:60]}: " + ", ".join(f"{n} {shown(t)}" for n, t in marks))
            began = fix["passed"] or min(fix["merged"], fix["tested"] or rel["live"])
            path = sorted(((n, t) for n, t in marks if t and began <= t <= rel["live"]), key=lambda m: m[1])
            if path[0][1] > began:
                path.insert(0, ("merged", began))
            hours = (rel["live"] - began).total_seconds() / 3600
            gap, first, last = max((((b[1] - a[1]).total_seconds() / 3600, a[0], b[0]) for a, b in zip(path, path[1:])),
                                   default=(hours, "start", "live"), key=lambda g: g[0])
            bound = "" if fix["passed"] else "at least "
            line = f"#{fix['number']} {bound}{hours:.1f} h, slowest: {first} -> {last} {gap:.1f} h"
            if hours > 4:
                over.append(line)
            elif not fix["passed"]:
                unknown.append(f"#{fix['number']} ({hours:.1f} h from merge, review PASS missing)")
    print(f"OVER 4 HOURS: {len(over)} of {total_fixes} fixes released")
    for line in over:
        print(f"  {line}")
    if unknown:
        print("CANNOT TELL whether over 4 hours: " + ", ".join(unknown))


def recent_releases(per_release, shipped, off, passes, records, hours=24):
    recent = [this for this, _ in per_release if NOW - this[2] < dt.timedelta(hours=hours)]
    if not recent:
        print(f"no production release in the last {hours} h")
        return
    holds = list(pages("issues?labels=staging-hold&state=all&sort=created&direction=desc", None, "created_at"))
    out = []
    for this in recent:
        sha, live = this[1], this[2]
        go, row = release_go(records, sha, live)
        fixes = [{"number": p["number"], "title": p["title"], "merged": when(p["merged_at"]), "tested": tested,
                  "passed": passed_at(passes, p["number"], min(when(p["merged_at"]), tested or live))}
                 for p, tested, _ in shipped.get(sha, [])]
        runs_of = api(f"actions/runs?head_sha={sha}&event=workflow_dispatch&per_page=100")["workflow_runs"]
        out.append({"sha": sha, "live": live, "fixed": version_fixed(runs_of), "go": go,
                    "hold": release_hold(holds, sha, row, live), "copied": off[sha][0], "fixes": fixes})
    stage_report(out)


def pass_waits(shipped, paths, newest_release):
    """shipped: (pr, first staging deploy time, production deploy time) for the last 3 releases."""
    passes, oldest, newest = pass_times(paths)
    if not newest or newest < newest_release:
        raise RuntimeError(f"review PASS to production: no review record is newer than the newest production release "
                           f"({ist(newest_release)}), so the --reviews files may be incomplete; pass every page")
    if oldest > RELEASE_BASELINE_SINCE:
        raise RuntimeError(f"review PASS to production: no review record is older than {ist(RELEASE_BASELINE_SINCE)}, "
                           f"so earlier pages are missing from --reviews; pass every page")
    rows, no_record, after_merge = [], [], []
    for p, staged, live in shipped:
        # A copied fix can reach a site before its PR merges to main.
        merged = min(when(p["merged_at"]), staged or live)
        start = passed_at(passes, p["number"], merged)
        if not start:
            (after_merge if p["number"] in passes else no_record).append(p["number"])
            start = merged
        steps = {"PASS to merge": merged - start, "merge to staging": (staged or live) - merged,
                 "staging to production": live - (staged or live)}
        rows.append(((live - start).total_seconds() / 3600, p, {k: v.total_seconds() / 3600 for k, v in steps.items()}))
    rows.sort(key=lambda r: -r[0])
    late = [r for r in rows if r[0] > 4]
    by_step = {}
    for total, p, steps in late:
        by_step.setdefault(max(steps, key=steps.get), []).append(p["number"])
    print(f"REVIEW PASS TO PRODUCTION over {len(rows)} PRs: longest {rows[0][0]:.1f} h, median "
          f"{statistics.median(r[0] for r in rows):.1f} h, over 4 h: {len(late)}")
    print(f"{len(no_record)} of them have no PASS record and are timed from merge (a lower bound): {no_record[:40]}")
    print(f"{len(after_merge)} have a PASS record only after their merge, also timed from merge: {after_merge[:40]}")
    for step, numbers in sorted(by_step.items(), key=lambda x: -len(x[1])):
        print(f"late mainly in {step}: {len(numbers)} PRs {numbers[:50]}")
    print("worst 8:")
    for total, p, steps in rows[:8]:
        print(f"  #{p['number']} {total:.1f} h (" + ", ".join(f"{k} {v:.1f}" for k, v in steps.items()) + f") {p['title'][:60]}")
    readers = [r for r in rows if reader_change(r[1]["number"])]
    print(f"DOCUMENT READER CHANGES among them: {len(readers)} "
          + " ".join(f"#{p['number']}={total:.1f}h" for total, p, _ in readers)
          + ". Time until current IPO pages show the new value: not measured by this script.")


def waits(prs, reviews):
    if prs is None:
        raise RuntimeError("merged pull requests were not read")
    done = deploys()
    prod, staging = [], [d for d in done if d[0] == "staging"]
    for d in done:
        if d[0] == "prod" and d[1] not in [p[1] for p in prod]:
            prod.append(d)
    if len(prod) < 4 or not staging:
        raise RuntimeError(f"only {len(prod)} production releases and {len(staging)} staging deploys found")
    repo = clone()
    have(repo, [d[1] for d in prod + staging])
    per_release, shipped, off, already = [], {}, {}, set()
    merged_numbers = {p["number"] for p in prs}
    for before, this in zip(prod, prod[1:]):
        # A release built off main carries copies, so its PRs' merge commits are not in it.
        copies, unmatched = copied_prs(off_main(repo, this[1], before[1]))
        if this[2] >= RELEASE_BASELINE_SINCE:
            found = []
            for p in prs:
                sha, number = p["merge_commit_sha"], p["number"]
                if number in already or contains(repo, sha, before[1]):
                    continue
                if number not in copies and not contains(repo, sha, this[1]):
                    continue
                first = next((s for s in staging if s[2] <= this[2] and (
                    contains(repo, sha, s[1]) or
                    (number in copies and all(contains(repo, c, s[1]) for c in copies[number])))), None)
                found.append((number, (this[2] - first[2]).total_seconds() / 3600 if first else None))
                shipped.setdefault(this[1], []).append((p, first[2] if first else None, this[2]))
            per_release.append((this, found))
            off[this[1]] = (sorted(set(copies) & {n for n, _ in found}),
                            sorted(set(copies) - merged_numbers), unmatched)
        already |= set(copies)
    last3 = [item for this, _ in per_release[-3:] for item in shipped.get(this[1], [])]
    for this, found in per_release[-3:]:
        hours = [h for _, h in found if h is not None]
        print(f"release {this[1][:9]} {ist(this[2])} {this[3]} run {this[4]}: {len(found)} PRs, median wait "
              f"{statistics.median(hours):.1f} h" if hours else f"release {this[1][:9]} {ist(this[2])} {this[3]} run {this[4]}: {len(found)} PRs")
        copied, not_merged, unmatched = off[this[1]]
        if copied or not_merged or unmatched:
            print(f"  built off main: copied PRs {copied}; copied from PRs not merged to main {not_merged}; "
                  f"{len(unmatched)} copied commits matched to no PR {unmatched[:5]}")
    for label, chosen in (("LAST 3 RELEASES", per_release[-3:]), (f"all releases since {RELEASE_BASELINE_SINCE:%d %b}", per_release)):
        hours = [h for _, found in chosen for _, h in found if h is not None]
        unseen = [n for _, found in chosen for n, h in found if h is None]
        if not hours:
            raise RuntimeError(f"no pull request matched for {label}")
        print(f"{label}: median staging-to-live wait {statistics.median(hours):.1f} h over {len(hours)} PRs; "
              f"{len(unseen)} shipped with no staging deploy seen {unseen[:10]}")
    day = [d for d in prod if NOW - d[2] < dt.timedelta(hours=24)]
    print(f"production releases in the last 24 h: {len(day)}")
    newest_merge = max(when(p["merged_at"]) for p in prs)
    print(f"newest merge {ist(newest_merge)}; newest staging deploy {ist(staging[-1][2])} ({staging[-1][1][:9]}, "
          f"{'on main' if contains(repo, staging[-1][1], 'main') else 'NOT on main'})")
    if not reviews:
        raise RuntimeError("review PASS to production: no --reviews file given")
    passes = pass_times(reviews)[0]
    print("\nSTAGES OF EACH FIX, releases of the last 24 h (IST)")
    recent_releases(per_release, shipped, off, passes, list(review_docs(reviews)))
    print()
    pass_waits(last3, reviews, prod[-1][2])


def enforcement_files():
    tree = api("git/trees/main?recursive=1")["tree"]
    wanted = re.compile(r"paperwork|release|lean|context|size|staging|handover|group", re.I)
    names = [e["path"] for e in tree if e["type"] == "blob" and wanted.search(os.path.basename(e["path"]))
             and e["path"].startswith((".github/workflows/", "scripts/"))]
    print("files on main that could enforce a D150 step (name match only, open one to prove it): " + ", ".join(names))


def handovers(directory):
    path = os.path.join(directory, "handover")
    if not os.path.isdir(path):
        print("no handover folder (token-limit-guard is not on)")
        return
    files = sorted(os.listdir(path))
    print(f"{len(files)} files in {path}: " + ", ".join(files[-30:]))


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
        merged = None if prs is None else sum(1 for p in prs if start < when(p["merged_at"]) <= NOW)
        per_pr = (lambda n: f"{n // merged:,} per PR") if merged else (lambda n: "tokens per PR: NOT MEASURED")
        count = "merged PRs not read" if merged is None else f"{merged} merged PRs"
        print(f"{label}: {used:,} tokens, {count}, {per_pr(used)}; "
              f"{sum(n for _, n in counted)} sessions with no starting reading (undercounted). "
              f"Upper bound, whole-life tokens of sessions active then: {whole:,}, {per_pr(whole)}")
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
    ap.add_argument("check", choices=("approach", "delivery", "releases", "tokens"))
    ap.add_argument("--records", default=RECORDS)
    ap.add_argument("--reviews", nargs="+", default=[])
    a = ap.parse_args()
    print(f"FACTS for the {a.check} check, read {ist(NOW)} IST")
    prs = []
    section("merged pull requests", lambda: (prs.extend(merged_prs()), show_merged(prs)))
    merged = None if "merged pull requests" in FAILED else prs
    if a.check in ("approach", "delivery"):
        section("open pull requests", open_prs)
        section("workflow runs", runs)
        section("live versions", versions)
    if a.check == "approach":
        section("page count by IPO type", page_counts)
        section("D numbers in module specs", spec_numbers)
    if a.check == "releases":
        section("release stages", waits, merged, a.reviews)
    if a.check == "delivery":
        section("staging-to-live and review-PASS-to-live waits", waits, merged, a.reviews)
        section("handover notes", handovers, a.records)
        section("enforcement files", enforcement_files)
    if a.check == "tokens":
        section("token records", token_facts, a.records, merged)
        section("handover notes", handovers, a.records)
    print(f"\nEND. Sections not measured: {', '.join(FAILED) or 'none'}")
    sys.exit(2 if FAILED else 0)


if __name__ == "__main__":
    main()
