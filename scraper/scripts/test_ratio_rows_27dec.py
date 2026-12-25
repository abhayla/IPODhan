"""E-read-ratio-rows-27dec: debt to equity rows the reader missed. Rows copied from the named filings."""
import pytest

import extract_filing as X
import kpi_table as K

END = "2026-03-31"


def _cells(*pages, metric="debtToEquity"):
    rows, _ = K.period_rows(list(enumerate(pages)))
    return {r["periodEnd"]: r[metric] for r in rows if metric in r}


def _table(label):
    return ("Key Performance Indicators\nParticulars March 31, 2026 March 31, 2025\n"
            "%s 0.53 0.55" % label)


# Hotel Polo RHP p49, Meta Tech PRO p100, Supreet RHP p300's label.
@pytest.mark.parametrize("label", [
    "Debt equity ratio(2) (in times)",
    "Debt Equity Ratio (Total Borrowing/TNW)",
    "Debt-to-equity ratio",
])
def test_debt_to_equity_is_recognised_however_it_is_hyphenated(label):
    assert _cells(_table(label), _table(label))[END] == 0.53


@pytest.mark.parametrize("label", ["Net Debt to Equity", "Net debt to equity ratio (A) / (B)", "Debt equity share"])
def test_net_debt_to_equity_is_another_measure(label):
    assert _cells(_table(label), _table(label)) == {}


# Supreet Chemicals RHP p63 (balance sheet) and p300 (the Schedule III ratio note).
SHEET = """RESTATED STATEMENT OF ASSETS AND LIABILITIES
(All amounts in ₹ millions, unless otherwise stated)
Particulars As at March 31, 2026 As at March 31, 2025
Total Equity (A) 2,941.87 2,372.13
Non-current liabilities
- Borrowings 369.98 481.11
Current liabilities
- Borrowings 1,563.52 1,525.92
TOTAL EQUITY AND LIABILITIES (A)+(B)+(C) 5,733.40 5,191.48"""

NOTE = """Notes to restated financial statements
(All amounts in ₹ millions, unless otherwise stated)
50 Ratios
Sr. Ratio Numerator Denominator Measurement Numerator Denominator As at As at Variance
No (Rs.) (Rs.) 31 March 2026 31 March 2025 %
2 Debt-to-equity ratio Total debt Total equity Times 1,933.50 2,941.87 0.66 0.85 -22.32% NA
6 Trade payables turnover ratio Cost of goods sold Average trade payables Times 2,985.47 646.89 4.62 4.31"""


def test_a_ratio_note_row_stands_when_both_its_legs_are_the_balance_sheets():
    assert _cells(SHEET, NOTE) == {END: 0.66}


@pytest.mark.parametrize("old,new", [
    ("1,933.50 2,941.87 0.66", "2,100.00 2,941.87 0.71"),  # total debt is not the sheet's borrowings (leases)
    ("1,933.50 2,941.87 0.66", "1,933.50 3,100.00 0.62"),  # another equity
    ("1,933.50 2,941.87 0.66", "1,933.50 2,941.87 0.76"),  # the quotient is not the printed ratio
    ("1,933.50 2,941.87 0.66", "1,563.52 2,941.87 0.53"),  # one borrowing row only
    ("in ₹ millions", "in ₹ lakhs"),  # another unit
])
def test_a_ratio_note_row_without_that_proof_gives_nothing(old, new):
    assert _cells(SHEET, NOTE.replace(old, new)) == {}


def test_without_a_balance_sheet_the_note_never_decides():
    assert _cells(NOTE) == {}


def test_a_table_that_prints_another_figure_leaves_the_year_blank():
    other = _table("Debt Equity Ratio").replace("0.53", "0.28")
    assert END not in _cells(SHEET, NOTE, other)


def test_a_sheet_naming_no_basis_is_checked_against_every_table():
    other = "Based on Restated Consolidated Financial Information\n" + _table("Debt Equity Ratio").replace("0.53", "0.28")
    assert END not in _cells(SHEET, NOTE, other)


# InCred price band advert, the row a 14 Dec read stored as revenue (E-incred-revenue-misread).
def test_an_adverts_contribution_percentages_are_not_amounts():
    row = ("IFSL's contribution to our total revenue from operations (%) 99.65 99.81 99.85 99.91 99.72")
    assert not X._row_holds_amounts(row)
    assert X._row_holds_amounts("Total revenue from operations (in million) 25,499.26 18,736.21 12,727.01")


def test_nav_label_with_equity_share_wrapped_under_the_figures():
    """Harit p32."""
    lines = ["7. Net Asset Value per 47.45 42.93 27.98 19.29", "Equity Share (in \u20b9)**"]
    assert K._join_wrapped(lines) == ["7. Net Asset Value per Equity Share 47.45 42.93 27.98 19.29", ""]


def test_a_figure_after_per_without_the_share_line_is_left_alone():
    lines = ["Net Asset Value per 47.45 42.93", "Unit of measure"]
    assert K._join_wrapped(lines) == lines
