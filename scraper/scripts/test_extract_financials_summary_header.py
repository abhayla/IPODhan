"""Atomberg's RHP gave no yearly figures at all: the table is headed "Summary of profit and loss", and
only its two six-month columns take their year from the line below the dates (page 94)."""
import json
from pathlib import Path

import pytest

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


HEADER = ["September 30, September 30, March 31, 2026 March 31, 2025 March 31, 2024", "2026 2025"]
CLEAN = ["Particulars March 31, 2026 March 31, 2025 March 31, 2024"]


def another_companys_page(title, header=CLEAN):
    lines = [title, "(\u20b9 in million)", *header,
             "Revenue from operations 120.67 110.00 100.00", "Total income 121.00 111.00 101.00",
             "Profit after tax 12.30 11.00 10.00", "Earnings per share 1.23 1.10 1.00"]
    return extract_from_texts([(1, "\n".join(lines))])["metrics"]


@pytest.mark.parametrize("title", [
    "Summary of profit and loss of our Material Subsidiary, XYZ Private Limited",
    "PROFORMA SUMMARY OF PROFIT AND LOSS",
    "SUMMARY OF PROFIT AND LOSS (STANDALONE)",
    "Interest in joint venture\nSummary of profit and loss",
])
def test_a_summary_that_is_not_the_issuers_statement_is_not_read(title):
    assert another_companys_page(title) == {}


def test_a_joint_venture_note_under_the_part_year_header_is_not_read():
    note = "Note 45: Interest in joint venture\nSummarised statement of profit and loss"
    assert another_companys_page(note, ["Particulars " + HEADER[0], HEADER[1]]) == {}


def test_the_issuers_own_summary_is_read():
    assert another_companys_page("SUMMARY OF PROFIT AND LOSS")["revenue"][2026] == 120.67


def test_full_years_printed_oldest_first_under_part_years_are_refused():
    assert _stacked_header_columns([
        "September 30, September 30, March 31, 2024 March 31, 2025 March 31, 2026",
        "2026 2025"]) == "UNRESOLVED"


@pytest.mark.parametrize("header", [
    ["Particulars " + HEADER[0], "Particulars", HEADER[1]],
    ["Particulars 30 September 30 September 31 March 2026 31 March 2025 31 March 2024", "2026 2025"],
])
@pytest.mark.parametrize("title", [
    "PROFORMA STATEMENT OF PROFIT AND LOSS",
    "STANDALONE STATEMENT OF PROFIT AND LOSS",
    "Statement of profit and loss of our Material Subsidiary",
])
def test_every_newly_paired_header_refuses_what_is_not_the_issuers(title, header):
    assert another_companys_page(title, header) == {}


def test_a_summary_naming_another_limited_company_is_not_read():
    assert another_companys_page("Summary of profit and loss of XYZ Private Limited") == {}
