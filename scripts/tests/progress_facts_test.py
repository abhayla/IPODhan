"""Release stage timings of scripts/ops/progress-facts.py (requirement 14.1). Standard library only."""
import contextlib, datetime as dt, importlib.util, io, pathlib, unittest

spec = importlib.util.spec_from_file_location(
    "progress_facts", pathlib.Path(__file__).resolve().parents[1] / "ops" / "progress-facts.py")
pf = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pf)


def t(text):
    return pf.when(f"2026-12-30T{text}:00Z")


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
        self.assertEqual(pf.version_fixed(runs), t("08:37"))

    def test_pre_flight_counts(self):
        self.assertEqual(pf.version_fixed([run("Release pre-flight slot=prod", "claude/f", "07:00"),
                                           run("CI", "claude/f", "08:37")]), t("07:00"))

    def test_no_such_run_is_missing(self):
        self.assertIsNone(pf.version_fixed([run("CI", "main", "08:00")]))


class ReviewGo(unittest.TestCase):
    def test_newest_go_of_that_version_before_live(self):
        docs = [record(SHA, "GO", "15:00"), record(SHA, "GO", "15:59"), record(SHA, "NO-GO", "16:00"),
                record("a" * 40, "GO", "15:58"), record(SHA, "GO", "17:00")]
        go, row = pf.release_go(docs, SHA, t("10:38"))
        self.assertEqual((go, row), (t("10:29"), "E-release-x"))

    def test_no_record_is_missing(self):
        self.assertEqual(pf.release_go([record(SHA, "GO", None)], SHA, t("10:38")), (None, None))


class Hold(unittest.TestCase):
    holds = [hold(2459, "staging hold (by hand): release proofs of E-release-after-older-22", "02:00", "08:13"),
             hold(2471, "staging hold (by hand): release proofs of E-release-x", "08:28", "10:39"),
             hold(2472, "staging hold: 34d14f3c9547", "08:38", "09:15"),
             hold(2480, "staging hold (by hand): release proofs of E-release-x-2", "01:00", "02:00")]

    def test_only_this_version_and_row(self):
        self.assertEqual(pf.release_hold(self.holds, SHA, "E-release-x", t("10:38")), (t("08:28"), t("10:39"), [2471, 2472]))

    def test_hold_opened_after_live_is_not_counted(self):
        self.assertEqual(pf.release_hold(self.holds, SHA, "E-release-x", t("08:30")), (t("08:28"), t("10:39"), [2471]))

    def test_open_hold_has_no_end(self):
        got = pf.release_hold([hold(1, "staging hold: 34d14f3c9547", "08:00", None)], SHA, None, t("10:38"))
        self.assertEqual(got, (t("08:00"), None, [1]))

    def test_none_is_missing(self):
        self.assertEqual(pf.release_hold(self.holds, "b" * 40, None, t("10:38")), (None, None, []))


class Report(unittest.TestCase):
    def report(self, **fix):
        marks = dict(passed=t("01:00"), merged=t("02:00"), fixed=t("08:00"), held=t("08:30"), tested=t("09:00"),
                     go=t("10:00"), live=t("10:30"))
        marks.update(fix)
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            pf.stage_report([{"sha": SHA, "live": marks["live"], "fixed": marks["fixed"], "go": marks["go"],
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


if __name__ == "__main__":
    unittest.main()
