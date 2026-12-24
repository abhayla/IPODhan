"""Atomberg's RHP gave no yearly figures at all: the table is headed "Summary of profit and loss", and
only its two six-month columns take their year from the line below the dates (page 94)."""
import json
from pathlib import Path

from extract_financials_pdf import _stacked_header_columns, extract_from_texts

FIXTURE = Path(__file__).resolve().parents[1] / "tests/fixtures/extractor/atomberg-rhp-summary-pnl-page.json"


def read():
    return extract_from_texts([tuple(p) for p in json.loads(FIXTURE.read_text(encoding="utf-8"))])


def test_the_three_full_years_are_read_and_the_part_years_are_not():
    result = read()
    assert result["unit"] == "millions"
    assert result["metrics"]["revenue"] == {2026: 12937.67, 2025: 9595.12, 2024: 7969.76}
    assert result["metrics"]["totalIncome"] == {2026: 13240.34, 2025: 10006.53, 2024: 8259.25}


def test_part_period_columns_take_the_years_from_the_line_below():
    assert _stacked_header_columns([
        "September 30, September 30, March 31, 2026 March 31, 2025 March 31, 2024", "2026 2025"]) == [
        None, None, 2026, 2025, 2024]


def test_a_year_line_that_does_not_pair_with_the_part_periods_is_not_guessed():
    assert _stacked_header_columns([
        "September 30, September 30, March 31, 2026 March 31, 2025 March 31, 2024",
        "2026 2025 2024"]) == "UNRESOLVED"
    assert _stacked_header_columns([
        "September 30, March 31, 2026 March 31, March 31, 2024", "2026 2025"]) == "UNRESOLVED"


def test_part_periods_to_the_right_of_the_full_years_are_refused():
    assert _stacked_header_columns([
        "March 31, 2026 March 31, 2025 March 31, 2024 September 30, September 30,", "2026 2025"]) == "UNRESOLVED"
