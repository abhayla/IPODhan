"""Row E-atomberg-statement-heading: a restated summary headed "SUMMARY OF PROFIT AND LOSS" whose column
header wraps only the two six-month years to a second line ("September 30, September 30, March 31, 2026
..." over "2026 2025"). Neither was understood, so revenue, total income and profit read nothing.

Fixture: Atomberg RHP (NSE) PDF page 94, text by pdfplumber page.extract_text().

Run:  cd scraper && python -m pytest scripts/test_extract_financials_wrapped_interim_years.py -q
"""
import io
import os

import pytest

from extract_financials_pdf import _mixed_wrapped_columns, extract_from_texts

FIXTURE = os.path.join(os.path.dirname(__file__), "..", "tests", "fixtures",
                       "financial-statements", "nse-rhp-summary-pnl-wrapped-interim-years.txt")


def test_summary_page_reads_the_three_full_years_only():
    with io.open(FIXTURE, encoding="utf-8") as handle:
        text = handle.read().replace("\r\n", "\n").split(">>>\n", 1)[1]
    metrics = extract_from_texts([(93, text)])["metrics"]
    assert metrics["revenue"] == {2026: 12937.67, 2025: 9595.12, 2024: 7969.76}
    assert metrics["totalIncome"] == {2026: 13240.34, 2025: 10006.53, 2024: 8259.25}
    assert metrics["profit"] == {2026: -1488.81, 2025: -1174.05, 2024: -1990.80}


@pytest.mark.parametrize("window, expected", [
    (["September 30, September 30, March 31, 2026 March 31, 2025", "2026 2025"], [None, None, 2026, 2025]),
    (["June 30, March 31, 2026 March 31, 2025", "2026"], [None, 2026, 2025]),
    # Two dates lack a year but one is printed below: they cannot be paired.
    (["June 30, June 30, March 31, 2026 March 31, 2025", "2026"], "UNRESOLVED"),
    (["June 30, March 31, 2025 March 31, 2026", "2026"], "UNRESOLVED"),
    # Not this layout: every date carries its year, none does, or prose sits on the line.
    (["March 31, 2026 March 31, 2025", "2024 2023"], None),
    (["March 31, March 31,", "2026 2025"], None),
    (["As at June 30, we had March 31, 2026 loans", "2026"], None),
])
def test_wrapped_year_pairing(window, expected):
    assert _mixed_wrapped_columns(window) == expected
