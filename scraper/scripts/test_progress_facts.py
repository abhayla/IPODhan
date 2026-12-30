"""The scheduled progress checks (D152) read scripts/ops/progress-facts.py: a fact it cannot read must never look read."""
import contextlib
import datetime as dt
import importlib.util
import io
import json
import pathlib
import unittest

import pytest

SPEC = importlib.util.spec_from_file_location(
    "progress_facts", pathlib.Path(__file__).resolve().parents[2] / "scripts/ops/progress-facts.py")
facts = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(facts)


@pytest.fixture(autouse=True)
def _fixed_log_window(monkeypatch):
    """The window moves with the clock; the fixed December dates below must stay inside it."""
    monkeypatch.setattr(facts, "RELEASE_BASELINE_SINCE", dt.datetime(2026, 12, 22, tzinfo=dt.timezone.utc))


def at(day, hour=0):
    return dt.datetime(2026, 12, day, hour, tzinfo=dt.timezone.utc)


def test_unreadable_section_prints_not_measured_and_exits_2(monkeypatch, capsys, tmp_path):
    monkeypatch.setattr(facts, "merged_prs", lambda: [])
    monkeypatch.setattr("sys.argv", ["progress-facts.py", "tokens", "--records", str(tmp_path / "none")])
    with pytest.raises(SystemExit) as stop:
        facts.main()
    out = capsys.readouterr().out
    assert stop.value.code == 2
    assert "NOT MEASURED" in out and "Sections not measured: token records" in out


def test_tokens_used_counts_only_the_growth_inside_the_window():
    rec = {"total_tokens": 900, "last_activity": "2026-12-26T00:00:00Z",
           "history": [{"at": "2026-12-24T00:00:00Z", "total": 100}, {"at": "2026-12-26T00:00:00Z", "total": 900}]}
    assert facts.used_between(rec, at(25), at(27)) == (800, False)


def test_session_with_no_earlier_reading_is_marked_undercounted():
    rec = {"total_tokens": 900, "last_activity": "2026-12-26T00:00:00Z"}
    assert facts.used_between(rec, at(25), at(27)) == (0, True)


def test_review_time_reads_the_hand_written_ist_shapes_and_skips_dates_without_a_time():
    want = dt.datetime(2026, 12, 14, 13, 56, tzinfo=facts.IST)
    assert facts.review_time("14 Dec 2026 13:56 IST") == want
    assert facts.review_time("14 Dec 2026, 13:56 IST") == want
    assert facts.review_time("2026-12-14 13:56 IST") == want
    assert facts.review_time("2026-12-14") is None


def write_records(path, *records):
    lines = []
    for n, rec in enumerate(records):
        data = {"verdict": "PASS", "stage": "R", **rec}
        lines.append(json.dumps({"data": data, "id": f"r{n}", "version": rec.get("version", 1),
                                 "updatedAt": rec.get("updatedAt", "2026-12-26T08:00:00Z")}))
    path.write_text("\n".join(lines), encoding="utf-8")
    return [str(path)]


def test_group_record_gives_every_pr_a_pass_time(tmp_path):
    files = write_records(tmp_path / "r.jsonl",
                          {"pr": "2345, 2344", "date": "26 Dec 2026, 13:35 IST"},
                          {"pr": [2301, "#2302"], "date": "2026-12-25 10:00 IST"},
                          {"pr": None, "shas": {"2303": "abc"}, "date": "2026-12-25 10:00 IST"},
                          {"pr": None, "prs_in_group": [2304], "date": "2026-12-25 10:00 IST"})
    found, _, _ = facts.pass_times(files)
    assert sorted(found) == [2301, 2302, 2303, 2304, 2344, 2345]


def test_skipped_pass_records_are_counted_with_the_reason(tmp_path, capsys):
    files = write_records(tmp_path / "r.jsonl",
                          {"pr": 2300, "date": "26 Dec 2026, 13:35 IST"},
                          {"pr": "none yet (branch claude/holding-layout-guard-1798112608)", "date": "26 Dec 2026, 13:35 IST"},
                          {"pr": 2301, "date": "24 Dec 2026", "version": 2, "updatedAt": "2026-12-24T08:00:00Z"})
    found, _, _ = facts.pass_times(files)
    out = capsys.readouterr().out
    assert sorted(found) == [2300]
    assert "2 PASS records skipped" in out
    assert "1 name no PR number" in out and "1 have no time of day" in out


def test_date_without_time_uses_the_first_write_of_the_same_ist_day(tmp_path, capsys):
    files = write_records(tmp_path / "r.jsonl",
                          {"pr": 2156, "date": "2026-12-24", "updatedAt": "2026-12-23T19:04:00Z"},
                          {"pr": 2157, "date": "2026-12-24", "updatedAt": "2026-12-25T19:04:00Z"})
    found, _, _ = facts.pass_times(files)
    assert found == {2156: [dt.datetime(2026, 12, 23, 19, 4, tzinfo=dt.timezone.utc)]}
    assert "1 timed from the record's first write" in capsys.readouterr().out


def test_reviews_older_than_the_newest_release_are_not_measured(tmp_path, capsys):
    files = write_records(tmp_path / "r.jsonl", {"pr": 2300, "date": "24 Dec 2026, 10:00 IST"})
    with pytest.raises(RuntimeError, match="no review record is newer than the newest production release"):
        facts.pass_waits([({"number": 2300, "merged_at": "2026-12-24T06:00:00Z", "title": "x"}, None, at(25, 12))],
                         files, at(25, 12))
    out = capsys.readouterr().out
    assert "1 review records read, oldest 24 Dec 10:00, newest 24 Dec 10:00" in out


def test_merged_prs_reads_past_four_pages_to_the_start_date(monkeypatch):
    def fake_api(path, raw=False):
        page = int(path.rsplit("page=", 1)[1])
        stamp = "2026-12-25T00:00:00Z" if page < 6 else "2026-12-01T00:00:00Z"
        return [{"merged_at": stamp, "updated_at": stamp, "number": page * 1000 + i} for i in range(100)]
    monkeypatch.setattr(facts, "api", fake_api)
    assert len(facts.merged_prs()) == 600


def test_merged_prs_fails_loudly_at_the_page_cap(monkeypatch):
    stamp = "2026-12-25T00:00:00Z"
    monkeypatch.setattr(facts, "api", lambda path, raw=False: [{"merged_at": stamp, "updated_at": stamp}] * 100)
    with pytest.raises(RuntimeError, match="page cap"):
        facts.merged_prs()


def test_deploys_reads_every_page_back_to_the_start_date(monkeypatch):
    def fake_api(path, raw=False):
        if path.endswith("/logs"):
            return "==> Deploy complete: abc1234 is live via x"
        if path.startswith("commits/"):
            return {"sha": "abc1234" + "0" * 33}
        if path.endswith("/jobs"):
            run_id = int(path.split("/")[2])
            return {"jobs": [{"id": run_id, "name": "Deploy (staging)", "conclusion": "success", "completed_at": "2026-12-25T00:00:00Z"}]
                    if run_id % 100 == 0 else []}
        page = int(path.rsplit("page=", 1)[1])
        stamp = "2026-12-25T00:00:00Z" if page < 3 else "2026-12-01T00:00:00Z"
        return {"workflow_runs": [{"id": page * 100 + i, "created_at": stamp, "conclusion": "success", "head_sha": "s", "head_branch": "main"}
                                  for i in range(100)]}
    monkeypatch.setattr(facts, "api", fake_api)
    assert [d[4] for d in facts.deploys()] == [100, 200]


def test_no_merged_pr_figure_when_the_merged_section_failed(monkeypatch, capsys, tmp_path):
    (tmp_path / "sessions").mkdir()
    (tmp_path / "sweep-state.json").write_text('{"last_sweep": "2026-12-26T00:00:00Z"}', encoding="utf-8")
    (tmp_path / "sessions" / "a.json").write_text(json.dumps(
        {"total_tokens": 900, "total_usd": 1, "last_activity": "2026-12-26T00:00:00Z", "models": {}}), encoding="utf-8")

    def boom():
        raise RuntimeError("api down")
    monkeypatch.setattr(facts, "merged_prs", boom)
    monkeypatch.setattr("sys.argv", ["progress-facts.py", "tokens", "--records", str(tmp_path)])
    with pytest.raises(SystemExit) as stop:
        facts.main()
    out = capsys.readouterr().out
    assert stop.value.code == 2
    assert "tokens per PR: NOT MEASURED" in out
    assert "0 merged PRs" not in out and " per PR; " not in out


def shipped_pr(number, merged):
    return ({"number": number, "merged_at": merged, "title": "x"}, None, at(25, 12))


def test_missing_older_review_pages_are_not_measured(tmp_path):
    files = write_records(tmp_path / "r.jsonl", {"pr": 2300, "date": "26 Dec 2026, 10:00 IST"})
    with pytest.raises(RuntimeError, match="earlier pages are missing"):
        facts.pass_waits([shipped_pr(2300, "2026-12-24T06:00:00Z")], files, at(25, 12))


def test_pass_recorded_only_after_merge_is_listed_apart_from_no_record(tmp_path, capsys, monkeypatch):
    monkeypatch.setattr(facts, "reader_change", lambda number: False)
    files = write_records(tmp_path / "r.jsonl",
                          {"pr": 1999, "date": "20 Dec 2026, 10:00 IST"},
                          {"pr": 2231, "date": "26 Dec 2026, 06:30 IST"})
    facts.pass_waits([shipped_pr(2231, "2026-12-24T18:33:00Z"), shipped_pr(2232, "2026-12-24T18:33:00Z")],
                     files, at(25, 12))
    out = capsys.readouterr().out
    assert "1 of them have no PASS record and are timed from merge (a lower bound): [2232]" in out
    assert "1 have a PASS record only after their merge, also timed from merge: [2231]" in out


def test_deploy_counts_the_commit_it_served_not_the_workflow_branch_commit(monkeypatch):
    served, branch = "2f77f1463b" + "a" * 30, "ab87d03040" + "b" * 30

    def fake_api(path, raw=False):
        if path.endswith("/logs"):
            return "2026-12-26T07:26Z ==> Deploy complete: 2f77f1463b is live via /var/www/x"
        if path.startswith("commits/"):
            return {"sha": served}
        if path.endswith("/jobs"):
            return {"jobs": [{"id": 1, "name": "Deploy (staging)", "conclusion": "success", "completed_at": "2026-12-26T07:26:00Z"}]}
        return {"workflow_runs": [{"id": 7, "created_at": "2026-12-26T07:24:00Z", "conclusion": "success",
                                   "head_sha": branch, "head_branch": "main"}]}
    monkeypatch.setattr(facts, "api", fake_api)
    assert [d[1] for d in facts.deploys()] == [served]


def test_deploy_log_without_a_deployed_commit_is_an_error(monkeypatch):
    monkeypatch.setattr(facts, "api", lambda path, raw=False: "no such line")
    with pytest.raises(RuntimeError, match="names no deployed commit"):
        facts.deployed_sha(1, "ab" * 20)


def test_a_page_file_passed_twice_counts_each_record_once(tmp_path, capsys):
    files = write_records(tmp_path / "r.jsonl",
                          {"pr": 2300, "date": "26 Dec 2026, 13:35 IST"},
                          {"pr": 2301, "date": "24 Dec 2026"})
    found, _, _ = facts.pass_times(files * 2)
    out = capsys.readouterr().out
    assert "2 review records read" in out and "1 PASS records skipped" in out
    assert [len(found[2300])] == [1]


def test_the_later_version_of_a_record_wins_over_an_older_copy(tmp_path):
    old = write_records(tmp_path / "old.jsonl", {"pr": 2300, "date": "26 Dec 2026, 13:35 IST"})
    new = write_records(tmp_path / "new.jsonl",
                        {"pr": 2300, "date": "26 Dec 2026, 13:35 IST", "verdict": "FAIL", "version": 2})
    for order in (old + new, new + old):
        with pytest.raises(RuntimeError, match="no usable PASS record"):
            facts.pass_times(order)


def test_deploy_logs_are_only_read_inside_the_retention_window():
    early = dt.datetime(2026, 12, 26, tzinfo=dt.timezone.utc)
    assert facts.log_window_start(early) == dt.datetime(2026, 12, 22, tzinfo=dt.timezone.utc)
    # GitHub deletes job logs after its retention period (default 90 days): the start must move forward.
    late = dt.datetime(2027, 6, 1, tzinfo=dt.timezone.utc)
    assert facts.log_window_start(late) == late - dt.timedelta(days=30)


def git(repo, *args):
    return facts.run("git", "-C", str(repo), "-c", "user.name=t", "-c", "user.email=t@t", *args).strip()


def commit(repo, name, message):
    (repo / name).write_text(name, encoding="utf-8")
    git(repo, "add", name)
    git(repo, "commit", "-q", "-m", message)
    return git(repo, "rev-parse", "HEAD")


@pytest.fixture
def history(tmp_path, monkeypatch):
    """main: base, #11, #12, #13. `off` is base plus copies of #11 (subject), #12 (cherry-pick trailer) and #13 (merge title)."""
    repo = tmp_path / "repo"
    repo.mkdir()
    git(repo, "init", "-q", "-b", "main")
    base = commit(repo, "base", "base")
    merged = {n: commit(repo, f"f{n}", f"fix: thing {n} (#{n})" if n != 12 else "fix: thing twelve") for n in (11, 12, 13)}
    git(repo, "checkout", "-q", "-b", "release", base)
    git(repo, "cherry-pick", "-x", merged[11])
    git(repo, "cherry-pick", "-x", merged[12])
    off = commit(repo, "f13", "Merge PR 13 (claude/x) into group 1")
    monkeypatch.setattr(facts, "clone", lambda: str(repo))
    monkeypatch.setattr(facts, "api", lambda path, raw=False: [{"number": 12}] if path == f"commits/{merged[12]}/pulls" else [])
    return repo, base, merged, off


def releases(monkeypatch, shas):
    """One production release per sha, each deployed to staging an hour earlier."""
    done = []
    for n, sha in enumerate(shas):
        done.append(("staging", sha, at(23 + n, 1), "main", n))
        done.append(("prod", sha, at(23 + n, 2), "release/x", n))
    monkeypatch.setattr(facts, "deploys", lambda: done)
    monkeypatch.setattr(facts, "NOW", at(27))


def merged_list(merged):
    return [{"number": n, "merge_commit_sha": sha, "merged_at": "2026-12-22T01:00:00Z", "title": "x"} for n, sha in merged.items()]


def run_waits(prs, capsys):
    with pytest.raises(RuntimeError, match="no --reviews"):
        facts.waits(prs, [])
    return capsys.readouterr().out


def test_release_built_off_main_counts_the_prs_it_copied_once(history, monkeypatch, capsys):
    repo, base, merged, off = history
    git(repo, "checkout", "-q", "main")
    later = commit(repo, "f14", "fix: thing 14 (#14)")
    done = [("prod", sha, at(day, 2), "release/x", n) for n, (day, sha) in enumerate(
        [(22, base), (24, off), (25, later), (26, commit(repo, "f15", "fix: thing 15 (#15)"))])]
    first = done[-1][1]
    done.append(("staging", off, at(24, 1), "main", 7))
    monkeypatch.setattr(facts, "deploys", lambda: sorted(done, key=lambda d: d[2]))
    monkeypatch.setattr(facts, "NOW", at(27))
    out = run_waits(merged_list({**merged, 14: later, 15: first}), capsys)
    assert f"release {off[:9]} 24 Dec 07:30 release/x run 1: 3 PRs, median wait 1.0 h" in out
    assert "built off main: copied PRs [11, 12, 13]" in out
    # the next release, from main, ships only what the copies did not
    assert f"release {later[:9]} 25 Dec 07:30 release/x run 2: 1 PRs" in out


def test_release_from_main_counts_by_merge_commit_and_says_nothing_about_copies(history, monkeypatch, capsys):
    _, base, merged, _ = history
    releases(monkeypatch, [base, merged[11], merged[12], merged[13]])
    out = run_waits(merged_list(merged), capsys)
    assert out.count(": 1 PRs, median wait 1.0 h") == 3
    assert "built off main" not in out and "on main)" in out and "NOT on main" not in out


def test_test_site_serving_a_commit_off_main_is_reported_as_not_on_main(history):
    repo, _, merged, off = history
    assert facts.against_main(merged[13]).endswith("is on main, 0 commits behind its head")
    assert "is on main, 2 commits behind" in facts.against_main(merged[11])
    # same files as main's head, so content decides even though the commit is not on main
    assert "has exactly the files of main commit" in facts.against_main(off)
    git(repo, "checkout", "-q", "release")
    extra = commit(repo, "extra", "fix: only on the branch")
    said = facts.against_main(extra)
    assert "is NOT on main: 1 files differ" in said and "copied from PRs [11, 12, 13], 1 matched to no PR" in said


# Release stage timings (requirement 14.1).
def t(text):
    return facts.when(f"2026-12-30T{text}:00Z")


SHA = "34d14f3c95479ba95223faccb6f69908a71de6e3"


def run(name, branch, created, event="workflow_dispatch"):
    return {"name": name, "head_branch": branch, "created_at": f"2026-12-30T{created}:00Z", "event": event}


def hold(number, title, created, closed, body=""):
    return {"number": number, "title": title, "body": body, "created_at": f"2026-12-30T{created}:00Z",
            "closed_at": closed and f"2026-12-30T{closed}:00Z"}


def record(sha, verdict, go_at, stage="REL", row="E-release-x"):
    return {"id": go_at, "data": {"stage": stage, "verdict": verdict, "sha": sha, "row": row,
                                  "go_at": go_at and f"2026-12-30T{go_at}:00+05:30"}}


class VersionFixed(unittest.TestCase):
    def test_first_manual_check_or_deploy_off_main(self):
        runs = [run("Deploy Linux (Migration M3)", "release/prod-x", "08:38"), run("CI", "claude/f", "08:37"),
                run("Test site follows main", "main", "08:27"), run("CI", "claude/f", "08:20", event="push"),
                run("Scraper log readings (read-only)", "claude/f", "08:10")]
        self.assertEqual(facts.version_fixed(runs), t("08:37"))

    def test_pre_flight_counts(self):
        self.assertEqual(facts.version_fixed([run("Release pre-flight slot=prod", "claude/f", "07:00"),
                                           run("CI", "claude/f", "08:37")]), t("07:00"))

    def test_no_such_run_is_missing(self):
        self.assertIsNone(facts.version_fixed([run("CI", "main", "08:00")]))


class ReviewGo(unittest.TestCase):
    def test_newest_go_of_that_version_before_live(self):
        docs = [record(SHA, "GO", "15:00"), record(SHA, "GO", "15:59"), record(SHA, "NO-GO", "16:00"),
                record("a" * 40, "GO", "15:58"), record(SHA, "GO", "17:00")]
        go, row = facts.release_go(docs, SHA, t("10:38"))
        self.assertEqual((go, row), (t("10:29"), "E-release-x"))

    def test_no_record_is_missing(self):
        self.assertEqual(facts.release_go([record(SHA, "GO", None)], SHA, t("10:38")), (None, None))


class Hold(unittest.TestCase):
    holds = [hold(2459, "staging hold (by hand): release proofs of E-release-after-older-22", "02:00", "08:13"),
             hold(2471, "staging hold (by hand): release proofs of E-release-x", "08:28", "10:39"),
             hold(2472, "staging hold: 34d14f3c9547", "08:38", "09:15"),
             hold(2480, "staging hold (by hand): release proofs of E-release-x-2", "01:00", "02:00")]

    def test_only_this_version_and_row(self):
        self.assertEqual(facts.release_hold(self.holds, SHA, "E-release-x", t("10:38")), (t("08:28"), t("10:39"), [2471, 2472]))

    def test_hold_opened_after_live_is_not_counted(self):
        self.assertEqual(facts.release_hold(self.holds, SHA, "E-release-x", t("08:30")), (t("08:28"), t("10:39"), [2471]))

    def test_open_hold_has_no_end(self):
        got = facts.release_hold([hold(1, "staging hold: 34d14f3c9547", "08:00", None)], SHA, None, t("10:38"))
        self.assertEqual(got, (t("08:00"), None, [1]))

    def test_none_is_missing(self):
        self.assertEqual(facts.release_hold(self.holds, "b" * 40, None, t("10:38")), (None, None, []))


class Report(unittest.TestCase):
    def report(self, **fix):
        marks = dict(passed=t("01:00"), merged=t("02:00"), fixed=t("08:00"), held=t("08:30"), tested=t("09:00"),
                     go=t("10:00"), live=t("10:30"))
        marks.update(fix)
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            facts.stage_report([{"sha": SHA, "live": marks["live"], "fixed": marks["fixed"], "go": marks["go"],
                              "hold": (marks["held"], t("10:40"), [2471]), "copied": [2460],
                              "fixes": [{"number": 2460, "title": "tell the owner", "passed": marks["passed"],
                                         "merged": marks["merged"], "tested": marks["tested"]}]}])
        return out.getvalue()

    def test_late_fix_listed_with_slowest_stage(self):
        text = self.report()
        self.assertIn("OVER 4 HOURS: 1 of 1", text)
        self.assertIn("#2460 9.5 h, slowest: merged -> version fixed 6.0 h", text)

    def test_stages_of_every_fix_are_printed(self):
        text = self.report()
        for label in ("review PASS 30 Dec 06:30", "merged 30 Dec 07:30", "version fixed 30 Dec 13:30",
                      "on test site 30 Dec 14:30", "review go 30 Dec 15:30", "live 30 Dec 16:00"):
            self.assertIn(label, text)

    def test_missing_record_prints_missing_not_zero(self):
        text = self.report(go=None, held=None)
        self.assertIn("review go missing", text)
        self.assertNotIn("0.0 h", text)
        self.assertIn("slowest: merged -> version fixed 6.0 h", text)

    def test_no_pass_record_is_a_lower_bound(self):
        text = self.report(passed=None, merged=t("07:00"), fixed=t("08:00"))
        self.assertIn("review PASS missing", text)
        self.assertIn("CANNOT TELL whether over 4 hours", text)

    def test_copied_fix_of_a_release_built_off_main_is_counted(self):
        self.assertIn("built off main, copied: #2460", self.report())

