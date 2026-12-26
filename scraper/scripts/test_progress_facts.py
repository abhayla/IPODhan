"""The scheduled progress checks (D152) read scripts/ops/progress-facts.py: a fact it cannot read must never look read."""
import datetime as dt
import importlib.util
import pathlib

import pytest

SPEC = importlib.util.spec_from_file_location(
    "progress_facts", pathlib.Path(__file__).resolve().parents[2] / "scripts/ops/progress-facts.py")
facts = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(facts)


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
